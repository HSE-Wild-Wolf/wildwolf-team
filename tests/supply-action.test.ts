import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as inventory from '../lib/inventory';
import * as alertErrors from '../lib/inventory-alert-errors';

// Copied into Team/tests, this reads the actual server action, not a test facsimile.
// An explicit source override permits local artifact verification when necessary.
const actionFile = process.env.WW_SUPPLY_ACTION_SOURCE
  || fileURLToPath(new URL('../lib/actions/inventory.ts', import.meta.url));
const sourceRequire = createRequire(actionFile);
const ts = sourceRequire('typescript') as typeof import('typescript');
const realZod = sourceRequire('zod');
const oldFetch=globalThis.fetch;let externalCalls=0;
globalThis.fetch=async()=>{externalCalls++;throw Error('No external transport in action tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(externalCalls,0);});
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
  authError?: Error;sourceError?: Error;findError?: Error;createError?: Error;notifyError?: Error;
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
      async requireUser() { if(scenario.authError)throw scenario.authError;return ACTOR; },
      async requireRole() { throw new Error('Unexpected manager action in supply submission'); },
      MANAGER_ROLES: ['ADMIN', 'MANAGER'],
    },
    '@/lib/inventory': inventory,
    '@/lib/inventory-alert-errors': alertErrors,
    '@/lib/supply-review-source': {
      async loadSupplyReview(...args: unknown[]) {
        calls.loads.push(args);
        if(scenario.sourceError)throw scenario.sourceError;
        return draft;
      },
    },
    '@/lib/push': {
      async notifyManagers(...args: unknown[]) { calls.notifications.push(args);if(scenario.notifyError)throw scenario.notifyError; },
    },
    '@/lib/db': {
      db: {
        inventoryAlert: {
          async findUnique(args: unknown) {
            calls.finds.push(clone(args));
            if(scenario.findError)throw scenario.findError;
            return scenario.existing || raced ? { id: 'existing-alert' } : null;
          },
          async create(args: any) {
            calls.createAttempts.push(clone(args));
            if(scenario.createError)throw scenario.createError;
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
  // Keep actual Zod issue/tag objects in the same realm as the pure classifier.
  // Only module imports are injected; direct external transport is forbidden above.
  const runModule=vm.runInThisContext('(function(module,exports,require){'+compiled+'})',{filename:actionFile});
  runModule(module,module.exports,requireMock);
  const action = module.exports.createAlertAction;
  assert.equal(typeof action, 'function', 'Actual createAlertAction must be exported');
  async function run(changes: Record<string, string|Blob|null> = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      category: 'SUPPLY', itemName: 'Tape', urgency: 'MEDIUM', notes: 'One roll remains',
      aiDraft: ID, draftLanguage: 'es', ...changes,
    })) if(value!==null)form.set(key, value);
    try {
      return { state: await action({}, form), redirected: false };
    } catch (error) {
      if ((error as { marker?: symbol }).marker === redirectMarker) return { state: undefined, redirected: true };
      throw error;
    }
  }
  return { calls, run, runtimeExports:module.exports };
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
test('all use-server runtime exports remain async actions',()=>{
 const h=harness();assert.deepEqual(Object.keys(h.runtimeExports).sort(),['createAlertAction','reopenAlertAction','resolveAlertAction']);
 for(const value of Object.values(h.runtimeExports))assert.equal((value as Function).constructor.name,'AsyncFunction');
});
test('stable metadata preserves policy precedence and blocks every operational effect',async()=>{
 for(const [scenario,changes,code]of [
  [{draft:null},{itemName:'',category:'INVALID'},'DRAFT_UNAVAILABLE'],
  [{draft:{...normalDraft,isTest:true}},{itemName:'',urgency:''},'TEST_DRAFT_BLOCKED'],
  [{},{category:'FINISHED_GOOD',stockLevel:'OUT_OF_STOCK'},'DRAFT_SUPPLY_ONLY'],
  [{},{category:'RAW_MATERIAL',rawMaterialStatus:'OUT',quantity:''},'RAW_QUANTITY_REQUIRED']
 ] as Array<[Scenario,Record<string,string>,string]>){
  const h=harness(scenario),result=await h.run(changes);assert.equal(result.state?.errorCode,code);assert.ok(result.state?.error);assertNoMutation(h);
 }
});
test('actual Zod built-in bounds/enums/types produce codes without accepting previously invalid input',async()=>{
 const cases:Array<[Record<string,string|Blob|null>,string]>=[
  [{category:'INVALID'},'CATEGORY_INVALID'],[{category:' SUPPLY '},'CATEGORY_INVALID'],
  [{itemName:'   '},'ITEM_NAME_REQUIRED'],[{itemName:'x'.repeat(201)},'ITEM_NAME_TOO_LONG'],
  [{notes:'x'.repeat(2001)},'NOTES_TOO_LONG'],[{quantity:'x'.repeat(201)},'QUANTITY_TOO_LONG'],
  [{supplySize:'x'.repeat(101)},'SUPPLY_SIZE_TOO_LONG'],[{urgency:'ALTA'},'URGENCY_INVALID'],
  [{stockLevel:'LOW'},'STOCK_LEVEL_INVALID'],[{rawMaterialStatus:'MISSING'},'RAW_STATUS_INVALID'],[{boxSize:'Caja traducida'},'BOX_SIZE_INVALID'],
  [{itemName:null},'INPUT_INVALID'],[{itemName:new Blob(['not a string'])},'INPUT_INVALID'],[{notes:new Blob(['bad type'])},'INPUT_INVALID']
 ];
 for(const [changes,code]of cases){const h=harness(),r=await h.run(changes);assert.equal(r.state?.errorCode,code,JSON.stringify(changes));assert.ok(r.state?.error);assertNoMutation(h);}
});
test('six existing custom issues keep exact prose, tag metadata and original first-issue ordering',async()=>{
 const cases:Array<[Record<string,string>,string,string]>=[
  [{aiDraft:'',category:'FINISHED_GOOD',stockLevel:''},'STOCK_LEVEL_REQUIRED','Select a stock level.'],
  [{aiDraft:'',category:'RAW_MATERIAL',rawMaterialStatus:'',quantity:''},'RAW_STATUS_REQUIRED','Select out or low.'],
  [{aiDraft:'',category:'RAW_MATERIAL',rawMaterialStatus:'OUT',quantity:'   '},'RAW_QUANTITY_REQUIRED','Enter the amount left (bags, boxes, pallets, or weight).'],
  [{urgency:'',itemName:'Boxes',boxSize:''},'URGENCY_REQUIRED','Select urgency.'],
  [{itemName:'Boxes',boxSize:''},'BOX_SIZE_REQUIRED','Select a box size.'],
  [{itemName:inventory.SIZED_SUPPLY_ITEMS[0],supplySize:'  '},'SUPPLY_SIZE_REQUIRED','Enter a size.'],
  [{itemName:' ',urgency:'',boxSize:'bad'},'ITEM_NAME_REQUIRED','Item name is required'],
  [{notes:'x'.repeat(2001),quantity:'x'.repeat(201)},'NOTES_TOO_LONG','Too big: expected string to have <=2000 characters']
 ];
 for(const [changes,code,message]of cases){const h=harness(),r=await h.run(changes);assert.equal(r.state?.errorCode,code);assert.equal(r.state?.error,message);assertNoMutation(h);}
});
test('trims, exact bounds and every valid canonical category/enum remain accepted with one synthetic create and notify',async()=>{
 const valid:Array<Record<string,string>>=[
  {itemName:'  '+'x'.repeat(200)+'  ',notes:'  '+'n'.repeat(2000)+'  '},
  ...['LOW','MEDIUM','HIGH'].map(urgency=>({urgency})),
  ...inventory.BOX_SIZES.map(size=>({itemName:'Boxes',boxSize:size.value})),
  ...inventory.SIZED_SUPPLY_ITEMS.map(itemName=>({itemName,supplySize:'  '+'s'.repeat(100)+'  '})),
  ...['UNDER_100','UNDER_50','UNDER_25','OUT_OF_STOCK'].map(stockLevel=>({aiDraft:'',category:'FINISHED_GOOD',stockLevel})),
  ...['OUT','LOW'].map(rawMaterialStatus=>({aiDraft:'',category:'RAW_MATERIAL',rawMaterialStatus,quantity:'  '+'q'.repeat(200)+'  '}))
 ];
 for(const changes of valid){const h=harness(),r=await h.run(changes);assert.equal(r.redirected,true);assert.equal(h.calls.created.length,1);assert.equal(h.calls.notifications.length,1);
  const data=h.calls.created[0].data;assert.equal(data.reportedById,ACTOR.id);assert.equal(data.itemName,(changes.itemName??'Tape').trim());assert.equal(data.notes,(changes.notes??'One roll remains').trim());
  if(changes.quantity)assert.equal(data.quantity,changes.quantity.trim());if(changes.supplySize)assert.equal(data.supplySize,changes.supplySize.trim());
 }
});
test('auth/source/query/create exceptions remain exact exceptions, never guessed or hidden as validation codes',async()=>{
 for(const key of ['authError','sourceError','findError','createError'] as const){
  const exception=new Error('Select a stock level. Unrelated backend failure'),h=harness({[key]:exception});
  await assert.rejects(h.run(),e=>e===exception);assert.equal(h.calls.notifications.length,0);assert.equal(h.calls.created.length,0);assert.equal(h.calls.redirects.length,0);
  if(key==='authError')assert.equal(h.calls.loads.length,0);
 }
 const unique=Object.assign(new Error('Unique failure without source receipt'),{code:'P2002'}),h=harness({createError:unique});
 await assert.rejects(h.run(),e=>e===unique);assert.equal(h.calls.finds.length,2);assert.equal(h.calls.notifications.length,0);
});
test('notification transport failure after valid create keeps existing successful redirect without duplicate writes',async()=>{
 const h=harness({notifyError:new Error('Synthetic notification transport failure')}),r=await h.run();
 assert.equal(r.redirected,true);assert.equal(h.calls.created.length,1);assert.equal(h.calls.notifications.length,1);assert.deepEqual(h.calls.redirects,['/inventory']);
});
