import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// Copied into Team/tests, this reads the actual server action, not a test facsimile.
// An explicit source override permits local artifact verification when necessary.
const actionFile = process.env.WW_SUPPLY_ACTION_SOURCE
  || fileURLToPath(new URL('../lib/actions/inventory.ts', import.meta.url));
const sourceRequire = createRequire(actionFile);
const ts = sourceRequire('typescript') as typeof import('typescript');
const realZod = sourceRequire('zod');
const source = readFileSync(actionFile, 'utf8');
const compiled = ts.transpileModule(source, {
  fileName: actionFile,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const ID = '8a1db44f-9cce-4702-9381-ff6f848a1135';
const ACTOR = { id: 'employee-a', name: 'Employee A', role: 'EMPLOYEE', preferredLang: 'EN' };
const normalDraft = { id: ID, actorId: ACTOR.id, isTest: false };
const clone = (value: unknown) => JSON.parse(JSON.stringify(value));

type Scenario = {
  draft?: Record<string, unknown> | null;
  existing?: boolean;
  race?: boolean;
};

function harness(scenario: Scenario = {}) {
  const calls = {
    loads: [] as unknown[][],
    finds: [] as unknown[],
    createAttempts: [] as any[],
    created: [] as any[],
    notifications: [] as unknown[][],
    revalidated: [] as string[],
    redirects: [] as string[],
  };
  const redirectMarker = Symbol('redirect');
  const draft = Object.hasOwn(scenario, 'draft') ? scenario.draft : normalDraft;
  let raced = false;
  const mocks: Record<string, unknown> = {
    'next/cache': { revalidatePath(path: string) { calls.revalidated.push(path); } },
    'next/navigation': {
      redirect(path: string) {
        calls.redirects.push(path);
        throw Object.assign(new Error('NEXT_REDIRECT test sentinel'), { marker: redirectMarker });
      },
    },
    '@/lib/auth': {
      async requireUser() { return ACTOR; },
      async requireRole() { throw new Error('Unexpected manager action in supply submission'); },
      MANAGER_ROLES: ['ADMIN', 'MANAGER'],
    },
    '@/lib/inventory': {
      BOX_SIZES: [{ value: 'BOX_12_6_6', label: '12 x 6 x 6' }],
      BOXES_ITEM_NAME: 'Boxes',
      SIZED_SUPPLY_ITEMS: ['Gloves'],
    },
    '@/lib/supply-review-source': {
      async loadSupplyReview(...args: unknown[]) {
        calls.loads.push(args);
        return draft;
      },
    },
    '@/lib/push': {
      async notifyManagers(...args: unknown[]) { calls.notifications.push(args); },
    },
    '@/lib/db': {
      db: {
        inventoryAlert: {
          async findUnique(args: unknown) {
            calls.finds.push(clone(args));
            return scenario.existing || raced ? { id: 'existing-alert' } : null;
          },
          async create(args: any) {
            calls.createAttempts.push(clone(args));
            if (scenario.race) {
              raced = true;
              throw Object.assign(new Error('Unique source constraint'), { code: 'P2002' });
            }
            calls.created.push(clone(args));
            return { id: 'new-alert', ...args.data };
          },
        },
      },
    },
    zod: realZod,
  };
  const module = { exports: {} as Record<string, any> };
  const requireMock = (name: string) => {
    assert.ok(Object.hasOwn(mocks, name), `Unexpected actual action dependency: ${name}`);
    return mocks[name];
  };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: requireMock }, { filename: actionFile });
  const action = module.exports.createAlertAction;
  assert.equal(typeof action, 'function', 'Actual createAlertAction must be exported');
  async function run(changes: Record<string, string> = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      category: 'SUPPLY', itemName: 'Tape', urgency: 'MEDIUM', notes: 'One roll remains',
      aiDraft: ID, draftLanguage: 'es', ...changes,
    })) form.set(key, value);
    try {
      return { state: await action({}, form), redirected: false };
    } catch (error) {
      if ((error as { marker?: symbol }).marker === redirectMarker) return { state: undefined, redirected: true };
      throw error;
    }
  }
  return { calls, run };
}

function assertNoMutation(h: ReturnType<typeof harness>) {
  assert.equal(h.calls.createAttempts.length, 0, 'Rejected source must never attempt an alert write');
  assert.equal(h.calls.created.length, 0);
  assert.equal(h.calls.notifications.length, 0, 'Rejected source must never notify managers');
  assert.equal(h.calls.redirects.length, 0);
}

test('actual action blocks test draft before alert write, manager notification or redirect', async () => {
  const h = harness({ draft: { ...normalDraft, isTest: true } });
  const result = await h.run();
  assert.equal(result.redirected, false);
  assert.ok(result.state?.error, 'Test source must produce an explicit rejection');
  assert.deepEqual(h.calls.loads, [[ID, ACTOR.id, 'es']]);
  assertNoMutation(h);
});

test('actual action rejects missing or other-actor source resolved as null', async () => {
  for (const reason of ['missing', 'other actor']) {
    const h = harness({ draft: null });
    const result = await h.run();
    assert.ok(result.state?.error, `${reason} source must reject`);
    assert.deepEqual(h.calls.loads, [[ID, ACTOR.id, 'es']], 'Server resolves using current actor');
    assertNoMutation(h);
  }
});

test('actual action blocks AI draft category tampering even with otherwise valid category fields', async () => {
  for (const changes of [
    { category: 'FINISHED_GOOD', stockLevel: 'OUT_OF_STOCK' },
    { category: 'RAW_MATERIAL', rawMaterialStatus: 'OUT', quantity: '0 bags' },
  ] as Array<Record<string,string>>) {
    const h = harness();
    const result = await h.run(changes);
    assert.ok(result.state?.error, 'AI supply draft cannot become another alert category');
    assertNoMutation(h);
  }
});

test('actual action retries existing source without creating or notifying again', async () => {
  const h = harness({ existing: true });
  const result = await h.run();
  assert.equal(result.redirected, true);
  assert.equal(h.calls.finds.length, 1);
  assert.deepEqual(h.calls.finds[0], { where: { aiChatRequestId: ID }, select: { id: true } });
  assert.equal(h.calls.createAttempts.length, 0);
  assert.equal(h.calls.notifications.length, 0);
  assert.deepEqual(h.calls.redirects, ['/inventory']);
});

test('actual action handles source unique race without duplicate persisted alert or notification', async () => {
  const h = harness({ race: true });
  const result = await h.run();
  assert.equal(result.redirected, true);
  assert.equal(h.calls.finds.length, 2, 'Unique race must reload the existing source-linked alert');
  assert.equal(h.calls.createAttempts.length, 1);
  assert.equal(h.calls.created.length, 0);
  assert.equal(h.calls.notifications.length, 0);
  for (const query of h.calls.finds) assert.deepEqual(query, { where: { aiChatRequestId: ID }, select: { id: true } });
  assert.deepEqual(h.calls.redirects, ['/inventory']);
});

test('actual action creates one reviewed production supply alert and notifies once with durable source binding', async () => {
  const h = harness();
  const result = await h.run({ aiActorId: 'forged-actor', isTest: 'false', itemName: 'Edited tape request' });
  assert.equal(result.redirected, true);
  assert.deepEqual(h.calls.loads, [[ID, ACTOR.id, 'es']]);
  assert.equal(h.calls.createAttempts.length, 1);
  assert.equal(h.calls.created.length, 1);
  const data = h.calls.created[0].data;
  assert.equal(data.aiChatRequestId, ID);
  assert.equal(data.reportedById, ACTOR.id);
  assert.equal(data.category, 'SUPPLY');
  assert.equal(data.itemName, 'Edited tape request', 'Review form edits remain employee-controlled');
  assert.equal(data.urgency, 'MEDIUM');
  assert.equal(data.notes, 'One roll remains');
  assert.equal(h.calls.notifications.length, 1);
  assert.equal(h.calls.notifications[0][0], ACTOR.id);
  assert.deepEqual(h.calls.redirects, ['/inventory']);
});