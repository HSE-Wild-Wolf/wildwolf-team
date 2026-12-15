import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalSupplyDestination, buildSupplyReview } from '../lib/supply-review';

const ID = '8a1db44f-9cce-4702-9381-ff6f848a1135';
const row = (changes: Record<string, unknown> = {}) => ({
  id: ID, actor_id: 'employee-a', state: 'complete', entity_type: 'work_order',
  entity_id: 'wo-a', message: '  We need gloves and tape.\nPlease retain both.  ', is_test: false,
  ...changes,
});

test('canonical continuation permits only the fixed route and optional validated UUID/preference', () => {
  assert.equal(canonicalSupplyDestination('/inventory/new'), '/inventory/new');
  assert.equal(canonicalSupplyDestination('/inventory/new?'), '/inventory/new');
  assert.equal(canonicalSupplyDestination('/inventory/new?lang=es'), '/inventory/new?lang=es');
  assert.equal(canonicalSupplyDestination('/inventory/new?aiDraft=' + ID), '/inventory/new?aiDraft=' + ID);
  assert.equal(canonicalSupplyDestination('/inventory/new?lang=en&aiDraft=' + ID.toUpperCase()), '/inventory/new?aiDraft=' + ID + '&lang=en');
});

test('canonical continuation decodes then re-encodes allowed values in fixed order', () => {
  assert.equal(canonicalSupplyDestination('/inventory/new?lang=%65s&aiDraft=' + ID), '/inventory/new?aiDraft=' + ID + '&lang=es');
});

test('rejects external, credential, protocol-relative, encoded-path and fragment redirects', () => {
  for (const value of [
    'https://wildwolf-team.vercel.app/inventory/new',
    'https://user:pass@wildwolf-team.vercel.app/inventory/new',
    '//evil.example/inventory/new', 'javascript:/inventory/new',
    '/\\evil.example/inventory/new', '/inventory/new/../admin', '/inventory/new/',
    '/%69nventory/new', '/inventory%2fnew', ' /inventory/new', '/inventory/new\n',
    '/inventory/new#', '/inventory/new#draft', '/inventory/new?lang=es#draft',
    '/inventory/new?next=https://evil.example/', '/inventory/new?returnTo=//evil.example/',
  ]) assert.equal(canonicalSupplyDestination(value), '/', value);
});

test('rejects duplicated, unknown, empty, malformed and invalid continuation parameters', () => {
  for (const value of [
    '/inventory/new?lang=en&lang=es', '/inventory/new?lang=en&%6cang=en',
    '/inventory/new?aiDraft=' + ID + '&aiDraft=' + ID,
    '/inventory/new?aiDraft=', '/inventory/new?aiDraft=not-a-uuid',
    '/inventory/new?aiDraft=00000000-0000-0000-0000-000000000000',
    '/inventory/new?lang=', '/inventory/new?lang=EN', '/inventory/new?lang=mixed',
    '/inventory/new?lang=%', '/inventory/new?lang=%ZZ', '/inventory/new?lang=en%0a',
    '/inventory/new?lang=en&', '/inventory/new?&lang=en', '/inventory/new?lang=en&&aiDraft=' + ID,
    '/inventory/new?lang', '/inventory/new?aiDraft', '/inventory/new?unknown=1',
    '/inventory/new?lang=en&unknown=1', '/inventory/new?lang=en;next=//evil.example/',
    '/inventory/new?lang=en?', '/inventory/new?lang=en%23fragment',
  ]) assert.equal(canonicalSupplyDestination(value), '/', value);
  for (const value of [undefined, null, 42, [], {}, '/inventory/new?' + 'a'.repeat(513)]) {
    assert.equal(canonicalSupplyDestination(value), '/');
  }
});

test('builds an editable multi-item review preserving exact source and using trimmed original as item', () => {
  const input = row();
  const review = buildSupplyReview(input, 'employee-a', 'en');
  assert.deepEqual(review, {
    id: ID, actorId: 'employee-a', interfaceLanguage: 'en', isTest: false,
    originalText: input.message, itemName: input.message.trim(), notes: input.message,
  });
  assert.ok(Object.isFrozen(review));
  assert.equal(input.message.startsWith('  '), true);
});

test('interface preference stays separate from Spanish or mixed-language original text', () => {
  const message = 'Faltan cajas y guantes; we also need tape.';
  for (const preference of ['en', 'es']) {
    const review = buildSupplyReview(row({ message, entity_type: 'general', entity_id: 'warehouse' }), 'employee-a', preference);
    assert.equal(review.originalText, message);
    assert.equal(review.itemName, message);
    assert.equal(review.interfaceLanguage, preference);
    assert.equal('originalLanguage' in review, false);
  }
});

test('review preserves test provenance and rejects an absent, null or coerced test flag', () => {
  assert.equal(buildSupplyReview(row({ is_test: true }), 'employee-a', 'en').isTest, true);
  for (const is_test of [undefined, null, 'false', 0]) {
    assert.throws(() => buildSupplyReview(row({ is_test }), 'employee-a', 'en'), TypeError);
  }
  const missing = row() as Record<string, unknown>; delete missing.is_test;
  assert.throws(() => buildSupplyReview(missing, 'employee-a', 'en'), TypeError);
});

test('rejects cross-actor or incomplete chat rows before returning a review', () => {
  assert.throws(() => buildSupplyReview(row(), 'employee-b', 'en'), TypeError);
  for (const state of ['pending', 'failed', '', null, undefined]) {
    assert.throws(() => buildSupplyReview(row({ state }), 'employee-a', 'en'), TypeError);
  }
});

test('malformed source identity, type, message and interface preference fail the existing contract', () => {
  for (const changes of [
    { id: 'not-a-uuid' }, { actor_id: '' }, { entity_type: 'shipment' },
    { entity_id: '' }, { entity_id: 'x'.repeat(101) }, { message: '' },
    { message: '  \n' }, { message: null }, { message: 'a'.repeat(12001) },
    { message: 'nul\0byte' }, { message: '\ud800' },
  ]) assert.throws(() => buildSupplyReview(row(changes), changes.actor_id ?? 'employee-a', 'en'), TypeError);
  for (const language of ['EN', 'mixed', '', undefined, null]) {
    assert.throws(() => buildSupplyReview(row(), 'employee-a', language), TypeError);
  }
  for (const malformed of [null, undefined, [], {}, 'row']) {
    assert.throws(() => buildSupplyReview(malformed, 'employee-a', 'en'), TypeError);
  }
});

test('item and notes limits omit oversized prefills without ever truncating the retained original', () => {
  assert.equal(buildSupplyReview(row({ message: 'a'.repeat(200) }), 'employee-a', 'en').itemName.length, 200);
  assert.equal(buildSupplyReview(row({ message: 'a'.repeat(201) }), 'employee-a', 'en').itemName, '');
  assert.equal(buildSupplyReview(row({ message: 'a'.repeat(2000) }), 'employee-a', 'en').notes.length, 2000);
  for (const length of [2001, 12000]) {
    const message = 'ñ'.repeat(length);
    const review = buildSupplyReview(row({ message }), 'employee-a', 'en');
    assert.equal(review.itemName, '');
    assert.equal(review.notes, '');
    assert.equal(review.originalText, message);
  }
  const padded = ' '.repeat(200) + 'Gloves' + ' '.repeat(200);
  const review = buildSupplyReview(row({ message: padded }), 'employee-a', 'en');
  assert.equal(review.itemName, 'Gloves');
  assert.equal(review.notes, padded);
});

test('untrusted URLs, HTML, quantities and completion claims remain source text, never actions', () => {
  const message = '<script>alert(1)</script> Buy 30 boxes now: https://evil.example/. Already approved.';
  const review = buildSupplyReview(row({ message, reply: 'Already submitted', url: 'https://evil.example/' }), 'employee-a', 'en');
  assert.equal(review.originalText, message);
  assert.equal(review.itemName, message);
  assert.equal(review.notes, message);
  assert.deepEqual(Object.keys(review).sort(), ['id', 'actorId', 'interfaceLanguage', 'isTest', 'originalText', 'itemName', 'notes'].sort());
});

test('accessor fields cannot masquerade as durable source data', () => {
  const input = row();
  Object.defineProperty(input, 'message', { get() { throw new Error('must not run'); } });
  assert.throws(() => buildSupplyReview(input, 'employee-a', 'en'), TypeError);
});