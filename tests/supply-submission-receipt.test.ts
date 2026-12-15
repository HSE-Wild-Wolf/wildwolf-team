import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildSupplyReview, type SupplyReview } from '../lib/supply-review';
import { loadSupplySubmissionReceipt, type SupplySubmissionQuery } from '../lib/supply-submission-receipt';

const ID = '8a1db44f-9cce-4702-9381-ff6f848a1135', OTHER = '9b2ec550-adcf-4813-a492-cc7f959b2246';
const draft = (message = '  We need gloves and tape.\nKeep the exact saved source.  ', isTest = false) =>
  buildSupplyReview({ id: ID, actor_id: 'employee-a', state: 'complete', entity_type: 'work_order',
    entity_id: 'work-order-a', message, is_test: isTest }, 'employee-a', 'es');
const saved = (changes: Record<string, unknown> = {}): Record<string, unknown> => ({
  aiChatRequestId: ID, reportedById: 'employee-a', category: 'SUPPLY', itemName: 'Boxes',
  notes: 'Employee edited these notes.\nExact saved wording.', urgency: 'HIGH', boxSize: 'SIZE_12X12X12',
  supplySize: null, status: 'OPEN', resolution: null, createdAt: new Date('2026-12-15T14:25:00.000Z'), resolvedAt: null,
  ...changes,
});
const selected = { itemName: true, notes: true, urgency: true, boxSize: true, supplySize: true,
  status: true, resolution: true, createdAt: true, resolvedAt: true, category: true, reportedById: true, aiChatRequestId: true };
const oldFetch = globalThis.fetch; let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw Error('Real network forbidden'); };
after(() => { globalThis.fetch = oldFetch; assert.equal(networkCalls, 0); });

test('canonical owner lookup uses only the exact unique source key and strict saved-field projection', async () => {
  const calls: SupplySubmissionQuery[] = [];
  const result = await loadSupplySubmissionReceipt(draft(), 'employee-a', async args => { calls.push(args); return null; });
  assert.deepEqual(result, { kind: 'unsubmitted' });
  assert.deepEqual(calls, [{ where: { aiChatRequestId: ID }, select: selected }]);
  assert.equal('id' in calls[0].select, false); assert.equal('reportedBy' in calls[0].select, false);
});

test('submitted receipt contains exact employee-edited saved values separately from original conversation', async () => {
  const source = draft(), originalText = source.originalText, row = saved({ id: 'not-selected', employeeName: 'private extra' });
  const before = structuredClone(row);
  const result = await loadSupplySubmissionReceipt(source, 'employee-a', async () => row);
  assert.equal(result.kind, 'submitted');
  if (result.kind !== 'submitted') return;
  assert.deepEqual(result.receipt, {
    itemName: 'Boxes', notes: row.notes, urgency: 'HIGH', boxSize: 'SIZE_12X12X12', supplySize: null,
    status: 'OPEN', resolution: null, createdAt: '2026-12-15T14:25:00.000Z', resolvedAt: null,
  });
  assert.equal(source.originalText, originalText); assert.notEqual(result.receipt.itemName, source.itemName);
  assert.deepEqual(row, before); assert.ok(Object.isFrozen(result.receipt));
  assert.doesNotMatch(JSON.stringify(result), /private extra|employeeName|reportedById|aiChatRequestId|originalText|physicalStock/);
});

test('recorded resolved marking preserves both reasons and all legacy unknown resolution/time combinations', async () => {
  for (const resolution of ['RESTOCKED', 'DISCONTINUED', null]) for (const resolvedAt of [new Date('2026-12-16T13:00:00.000Z'), null]) {
    const result = await loadSupplySubmissionReceipt(draft(), 'employee-a', async () => saved({ status: 'RESOLVED', resolution, resolvedAt }));
    assert.equal(result.kind, 'submitted');
    if (result.kind !== 'submitted') continue;
    assert.equal(result.receipt.status, 'RESOLVED'); assert.equal(result.receipt.resolution, resolution);
    assert.equal(result.receipt.resolvedAt, resolvedAt?.toISOString() ?? null);
    assert.equal('restocked' in result.receipt, false); assert.equal('quantity' in result.receipt, false);
  }
});

test('nullable saved fields remain explicitly unknown rather than inferred from source or current time', async () => {
  const result = await loadSupplySubmissionReceipt(draft(), 'employee-a', async () => saved({ notes: null, urgency: null, boxSize: null, supplySize: null }));
  assert.equal(result.kind, 'submitted');
  if (result.kind !== 'submitted') return;
  for (const field of ['notes', 'urgency', 'boxSize', 'supplySize', 'resolution', 'resolvedAt'] as const) assert.equal(result.receipt[field], null);
  assert.equal(result.receipt.createdAt, '2026-12-15T14:25:00.000Z');
});

test('test source returns test without lookup, and actor mismatch or malformed source never reads', async () => {
  let reads = 0; const lookup = async () => { reads++; return saved(); };
  assert.deepEqual(await loadSupplySubmissionReceipt(draft(undefined, true), 'employee-a', lookup), { kind: 'test' });
  assert.deepEqual(await loadSupplySubmissionReceipt(draft(undefined, true), 'employee-b', lookup), { kind: 'unavailable' });
  for (const changes of [
    { id: ID.toUpperCase() }, { id: 'not-a-uuid' }, { actorId: 'employee-b' }, { actorId: ' employee-a' },
    { isTest: undefined }, { isTest: 'false' }, { interfaceLanguage: 'ES' }, { originalText: '' },
    { originalText: '\ud800' }, { originalText: 'source\0bad' }, { originalText: 'x'.repeat(12001) },
    { itemName: 'guessed classification' }, { notes: 'changed source' }, { extra: 'not a canonical review' },
  ]) assert.deepEqual(await loadSupplySubmissionReceipt({ ...draft(), ...changes } as SupplyReview, 'employee-a', lookup), { kind: 'unavailable' });
  for (const actor of ['', 'employee-b', ' employee-a', 'a'.repeat(101)]) assert.deepEqual(await loadSupplySubmissionReceipt(draft(), actor, lookup), { kind: 'unavailable' });
  assert.equal(reads, 0);
});

test('long canonical source with bounded blank prefills can still recover the actual edited submission', async () => {
  const source = draft('original '.repeat(300)); assert.equal(source.itemName, ''); assert.equal(source.notes, '');
  const result = await loadSupplySubmissionReceipt(source, 'employee-a', async () => saved({ supplySize: 'XL', boxSize: null }));
  assert.equal(result.kind, 'submitted'); assert.equal(source.originalText.length, 2700);
  if (result.kind === 'submitted') assert.equal(result.receipt.supplySize, 'XL');
});

test('a wrong source, reporter or category cannot be shown as a receipt or reopened as a new form', async () => {
  for (const changes of [{ aiChatRequestId: OTHER }, { aiChatRequestId: ID.toUpperCase() }, { reportedById: 'employee-b' }, { category: 'RAW_MATERIAL' }, { category: 'FINISHED_GOOD' }]) {
    assert.deepEqual(await loadSupplySubmissionReceipt(draft(), 'employee-a', async () => saved(changes)), { kind: 'unavailable' });
  }
});

test('lookup exceptions, missing selected fields and non-row results fail unavailable without exception details', async () => {
  const secret = 'private database or credential sentinel';
  assert.deepEqual(await loadSupplySubmissionReceipt(draft(), 'employee-a', async () => { throw Error(secret); }), { kind: 'unavailable' });
  for (const value of [undefined, false, 0, '', [], new Date(), Object.create(null)]) {
    const result = await loadSupplySubmissionReceipt(draft(), 'employee-a', async () => value);
    assert.deepEqual(result, { kind: 'unavailable' }); assert.equal(JSON.stringify(result).includes(secret), false);
  }
  for (const key of Object.keys(selected)) {
    const row = saved(); delete row[key]; assert.deepEqual(await loadSupplySubmissionReceipt(draft(), 'employee-a', async () => row), { kind: 'unavailable' }, key);
  }
});

test('malformed enums, text or timestamps and contradictory open resolution never manufacture a receipt', async () => {
  for (const changes of [
    { itemName: '' }, { itemName: ' ' }, { itemName: 'x'.repeat(201) }, { notes: 'x'.repeat(2001) }, { notes: 'bad\0text' },
    { supplySize: 'x'.repeat(101) }, { urgency: 'URGENT' }, { boxSize: '12x12x12' }, { status: 'DONE' }, { resolution: 'UNKNOWN' },
    { createdAt: new Date('invalid') }, { createdAt: '2026-12-15T14:25:00.000Z' }, { resolvedAt: undefined },
    { status: 'RESOLVED', resolvedAt: new Date('invalid') }, { status: 'OPEN', resolution: 'RESTOCKED' },
    { status: 'OPEN', resolvedAt: new Date('2026-12-16T13:00:00.000Z') },
  ]) assert.deepEqual(await loadSupplySubmissionReceipt(draft(), 'employee-a', async () => saved(changes)), { kind: 'unavailable' });
});

test('accessor or inherited source/receipt fields are rejected without executing their getters', async () => {
  let getters = 0, reads = 0;
  const source = { ...draft() }; Object.defineProperty(source, 'id', { get() { getters++; return ID; }, enumerable: true });
  assert.deepEqual(await loadSupplySubmissionReceipt(source, 'employee-a', async () => { reads++; return saved(); }), { kind: 'unavailable' });
  const row = saved(); Object.defineProperty(row, 'notes', { get() { getters++; return 'private getter'; }, enumerable: true });
  assert.deepEqual(await loadSupplySubmissionReceipt(draft(), 'employee-a', async () => row), { kind: 'unavailable' });
  assert.deepEqual(await loadSupplySubmissionReceipt(Object.create(draft()), 'employee-a', async () => { reads++; return saved(); }), { kind: 'unavailable' });
  assert.equal(getters, 0); assert.equal(reads, 0);
});
