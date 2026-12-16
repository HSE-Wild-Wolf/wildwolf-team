import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {buildTaskReview,type TaskReview} from '../lib/task-review';
import * as receipts from '../lib/task-submission-receipt';
import * as voiceReferences from '../lib/recorded-voice-task-submission-reference';
import type {TaskSourceSubmissionResult} from '../lib/task-source-submission';

type Data=Record<string,unknown>;
type Query={where:Data;select:Data};
type Create={data:Data;select:Data};
type Store={row:unknown};
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',ACTOR='manager-a',PERSON='person-a',DEPT='department-a';
const CREATED='2026-12-15T13:00:00.000Z',ORIGINAL='  Raw <source> & español 😀  ';
const SELECT={title:true,details:true,assignedToId:true,departmentId:true,status:true,createdAt:true,completedAt:true,assignedById:true,aiChatRequestId:true};
function review():TaskReview{return buildTaskReview({
 source:{id:ID,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message:ORIGINAL,state:'complete',is_test:false,created_at:CREATED},
 callerBinding:{requestId:ID,actorId:ACTOR,mode:'copy_capable',hasVoiceSource:false},hasVoiceReservation:false,hasLiveDelegation:false,
},{id:ACTOR,role:'MANAGER',active:true,preferredLang:'ES'});}
function input(changes:Data={}):Data{return {title:'  Edited <title> & español 😀  ',details:'  Edited details\nnot original  ',target:'everyone',assignedToId:null,departmentId:null,...changes};}
function row(changes:Data={}):Data{return {title:'Previously saved title',details:null,assignedToId:null,departmentId:null,status:'OPEN',createdAt:new Date(CREATED),completedAt:null,assignedById:ACTOR,aiChatRequestId:ID,...changes};}
function receipt(value:TaskSourceSubmissionResult){assert.equal(value.kind,'submitted');assert.ok(value.kind==='submitted');return value.receipt;}
const FILE=fileURLToPath(new URL('../lib/task-source-submission.ts',import.meta.url)),from=createRequire(FILE);
const ts=from('typescript') as typeof import('typescript');
function evaluate(mocks:Record<string,unknown>){
 const code=ts.transpileModule(readFileSync(FILE,'utf8'),{fileName:FILE,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const loaded={exports:{} as Record<string,unknown>};
 const run=vm.runInThisContext('(function(module,exports,require){'+code+'})',{filename:FILE}) as (loaded:unknown,exports:unknown,require:(name:string)=>unknown)=>void;
 run(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Forbidden real dependency '+name);return mocks[name];});
 return loaded.exports;
}
type Options={
 store?:Store;source?:(id:unknown)=>Promise<unknown>;find?:(args:Query,index:number)=>Promise<unknown>;
 create?:(args:Create,store:Store)=>Promise<unknown>;person?:unknown;department?:unknown;members?:unknown;
 targetError?:Error;memberError?:Error;pushError?:Error;cacheError?:boolean;
};
function fixture(options:Options={}){
 const events:string[]=[],reads:Query[]=[],creates:Create[]=[],personReads:Query[]=[],departmentReads:Query[]=[],memberReads:Query[]=[];
 const pushes:Array<{ids:unknown;messages:unknown}>=[],caches:string[]=[],store=options.store??{row:null};
 let forbidden=0;
 const allowed=(methods:Record<string,unknown>)=>new Proxy(methods,{get(target,key){if(typeof key==='string'&&Object.hasOwn(target,key))return target[key];forbidden++;throw Error('Forbidden DB capability '+String(key));}});
 const db=allowed({
  task:allowed({
   findUnique:async(args:Query)=>{events.push('receipt');reads.push(structuredClone(args));return options.find?options.find(args,reads.length):store.row;},
   create:async(args:Create)=>{events.push('create');creates.push(structuredClone(args));if(options.create)return options.create(args,store);
    if(store.row!==null)throw Object.assign(Error('Synthetic unique conflict'),{code:'P2002'});
    store.row={...args.data,status:'OPEN',createdAt:new Date(CREATED),completedAt:null};return store.row;},
  }),
  user:allowed({
   findUnique:async(args:Query)=>{events.push('person');personReads.push(structuredClone(args));if(options.targetError)throw options.targetError;return Object.hasOwn(options,'person')?options.person:{id:PERSON,name:'Persona <raw>',active:true};},
   findMany:async(args:Query)=>{events.push('members');memberReads.push(structuredClone(args));if(options.memberError)throw options.memberError;return Object.hasOwn(options,'members')?options.members:[{id:PERSON},{id:'person-b'}];},
  }),
  department:allowed({findUnique:async(args:Query)=>{events.push('department');departmentReads.push(structuredClone(args));if(options.targetError)throw options.targetError;return Object.hasOwn(options,'department')?options.department:{id:DEPT,name:'Department <raw>'};}}),
 });
 const exports=evaluate({'server-only':{},'node:util':from('node:util'),'next/cache':{revalidatePath:(path:string)=>{events.push('cache:'+path);caches.push(path);if(options.cacheError)throw Error('Synthetic cache error');}},'@/lib/db':{db},
  '@/lib/push':{sendLocalizedPushToUsers:async(ids:unknown,messages:unknown)=>{events.push('push');assert.notEqual(store.row,null,'Notification must follow committed association');pushes.push({ids,messages});if(options.pushError)throw options.pushError;}},
  './task-review-native':{loadNativeTaskReview:async(id:unknown)=>{events.push('source');return options.source?options.source(id):review();}},'./recorded-voice-task-review-native':{loadNativeRecordedVoiceTaskReview:async()=>assert.fail('Typed entry must not invoke voice source')},'./recorded-voice-task-submission-reference':voiceReferences,'./task-submission-receipt':receipts});
 return {submit:exports.submitNativeTaskSource as (id:unknown,value:unknown)=>Promise<TaskSourceSubmissionResult>,exports,store,events,reads,creates,personReads,departmentReads,memberReads,pushes,caches,get forbidden(){return forbidden;}};
}
function noCreate(f:ReturnType<typeof fixture>){assert.equal(f.creates.length,0);assert.equal(f.pushes.length,0);assert.deepEqual(f.caches,[]);assert.equal(f.forbidden,0);}
function noTargets(f:ReturnType<typeof fixture>){assert.equal(f.personReads.length+f.departmentReads.length+f.memberReads.length,0);}
function exactReads(f:ReturnType<typeof fixture>){for(const args of f.reads)assert.deepEqual(args,{where:{aiChatRequestId:ID},select:SELECT});}
const originalFetch=globalThis.fetch;let network=0;
globalThis.fetch=async()=>{network++;throw Error('No network in source Task submission tests');};
after(()=>{globalThis.fetch=originalFetch;assert.equal(network,0);});

test('module initializes without DB/auth effects and exports only its async service',()=>{
 const f=fixture();assert.deepEqual(f.events,[]);assert.deepEqual(Object.keys(f.exports).sort(),['submitNativeTaskSource','submitNativeRecordedVoiceTaskSource'].sort());assert.equal((f.exports.submitNativeRecordedVoiceTaskSource as (id:unknown,value:unknown)=>Promise<unknown>).constructor.name,'AsyncFunction');
 assert.equal(f.submit.constructor.name,'AsyncFunction');assert.equal(f.forbidden,0);
});
test('fresh source/auth is awaited first and auth failures propagate without touching input or Task',async()=>{
 let traps=0;const hostile=new Proxy({}, {get(){traps++;throw Error('Input read');},ownKeys(){traps++;throw Error('Input keys');}});
 for(const failure of [new Error('Native auth denied'),Object.assign(Error('Native login redirect'),{digest:'NEXT_REDIRECT;synthetic'})]){
  const f=fixture({source:async()=>{throw failure;}});await assert.rejects(f.submit(null,hostile),error=>error===failure);assert.deepEqual(f.events,['source']);noCreate(f);noTargets(f);assert.equal(f.reads.length,0);
 }
 let release!:(value:unknown)=>void;const waiting=new Promise<unknown>(resolve=>{release=resolve;}),f=fixture({source:async()=>waiting});
 const pending=f.submit(ID,input());assert.deepEqual(f.events,['source']);release(review());receipt(await pending);assert.equal(traps,0);
});
test('ineligible or malformed source and initial receipt failures fail closed before payload access',async()=>{
 let traps=0;const hostile=new Proxy({}, {get(){traps++;throw Error('get');},ownKeys(){traps++;throw Error('keys');}});
 for(const value of [null,{}, {...review(),creationEnabled:true}]){const f=fixture({source:async()=>value});assert.deepEqual(await f.submit(ID,hostile),{kind:'unavailable'});assert.equal(f.reads.length,0);noCreate(f);noTargets(f);}
 for(const saved of [undefined,{},row({assignedById:'other-manager'}),row({aiChatRequestId:null}),row({status:'OPEN',completedAt:new Date(CREATED)})]){
  const f=fixture({store:{row:saved}});assert.deepEqual(await f.submit(ID,hostile),{kind:'unavailable'});assert.equal(f.reads.length,1);noCreate(f);noTargets(f);exactReads(f);
 }
 const failed=fixture({find:async()=>{throw Error('Private read failure');}});assert.deepEqual(await failed.submit(ID,hostile),{kind:'unavailable'});noCreate(failed);assert.equal(traps,0);
});
test('existing exact saved receipt precedes hostile input, targets and all writes on every fresh invocation',async()=>{
 let traps=0;const hostile=new Proxy({}, {get(){traps++;throw Error('get');},ownKeys(){traps++;throw Error('keys');}});
 const f=fixture({store:{row:row()}});assert.equal(receipt(await f.submit(ID,hostile)).title,'Previously saved title');
 f.store.row=row({status:'DONE',completedAt:null,title:'Later actual edited title'});const second=receipt(await f.submit(ID,input({title:''})));
 assert.equal(second.status,'DONE');assert.equal(second.completedAt,null);assert.equal(second.title,'Later actual edited title');assert.equal(f.events.filter(x=>x==='source').length,2);
 assert.equal(traps,0);noCreate(f);noTargets(f);exactReads(f);
});
test('input exact own-data shape rejects getters, proxies, missing, extra, symbol and nonplain records without traps',async()=>{
 let traps=0;const cases:unknown[]=[null,[],Object.assign(Object.create(null),input()),new Proxy(input(),{get(){traps++;throw Error('get');},ownKeys(){traps++;throw Error('keys');}})];
 for(const key of Object.keys(input())){const missing=input();delete missing[key];cases.push(missing);const accessor=input();Object.defineProperty(accessor,key,{get(){traps++;throw Error('getter');}});cases.push(accessor);}
 for(const key of ['extra',Symbol('extra')]){const extra=input();Object.defineProperty(extra,key,{get(){traps++;throw Error('extra getter');}});cases.push(extra);}
 for(const value of cases){const f=fixture();assert.deepEqual(await f.submit(ID,value),{kind:'invalid',code:'invalid_input'});assert.equal(f.reads.length,1);noCreate(f);noTargets(f);}
 assert.equal(traps,0);
});
test('validation bounds, text and ID guards retain deterministic first-error order without target reads',async()=>{
 const cases:Array<[Data,string]>=[
  [{title:null},'invalid_input'],[{title:'x\0y'},'invalid_input'],[{title:'\ud800'},'invalid_input'],[{details:'\udc00'},'invalid_input'],[{details:'x\0y'},'invalid_input'],
  [{assignedToId:123},'invalid_input'],[{departmentId:'bad id'},'invalid_input'],[{assignedToId:'x'.repeat(101)},'invalid_input'],
  [{title:'  '},'title_required'],[{title:' x '.repeat(100)},'title_too_long'],[{title:'x'.repeat(201),details:'x'.repeat(2001)},'title_too_long'],
  [{details:'x'.repeat(2001),assignedToId:'bad id'},'details_too_long'],
  [{target:null},'target_required'],[{target:'todos'},'target_required'],[{target:' person '},'target_required'],
  [{target:null,assignedToId:PERSON,departmentId:DEPT},'target_conflict'],
  [{target:'everyone',assignedToId:PERSON},'target_conflict'],[{target:'person',departmentId:DEPT},'target_conflict'],
  [{target:'department',assignedToId:PERSON},'target_conflict'],[{target:'person'},'target_required'],[{target:'department'},'target_required'],
 ];
 for(const [changes,code] of cases){const f=fixture();const result=await f.submit(ID,input(changes));assert.deepEqual(result,{kind:'invalid',code});assert.equal(Object.isFrozen(result),true);noTargets(f);noCreate(f);}
});
test('all three explicit targets create exact canonical fields with native audiences only after saved association',async()=>{
 for(const [target,assignedToId,departmentId,ids,name] of [
  ['everyone','  ',' ', 'all',null],
  ['person',' '+PERSON+' ','  ',[PERSON],'Persona <raw>'],
  ['department',' ', ' '+DEPT+' ',[PERSON,'person-b'],'Department <raw>'],
 ] as const){
  const original=review(),before=structuredClone(original),f=fixture({source:async()=>original});
  const result=receipt(await f.submit(ID,input({target,assignedToId,departmentId})));
  const canonical={title:'Edited <title> & español 😀',details:'Edited details\nnot original',assignedToId:target==='person'?PERSON:null,departmentId:target==='department'?DEPT:null,assignedById:ACTOR,aiChatRequestId:ID};
  assert.deepEqual(f.creates,[{data:canonical,select:SELECT}]);assert.equal(result.title,canonical.title);assert.equal(result.createdAt,CREATED);assert.equal(result.status,'OPEN');assert.equal(result.completedAt,null);
  assert.deepEqual(f.pushes,[{ids,messages:{EN:{title:name?'New task for '+name:'New task for everyone',body:canonical.title,url:'/tasks'},ES:{title:name?'Nueva tarea para '+name:'Nueva tarea para todos',body:canonical.title,url:'/tasks'}}}]);
  if(target==='person')assert.deepEqual(f.personReads,[{where:{id:PERSON},select:{id:true,name:true,active:true}}]);
  if(target==='department'){assert.deepEqual(f.departmentReads,[{where:{id:DEPT},select:{id:true,name:true}}]);assert.deepEqual(f.memberReads,[{where:{departmentId:DEPT,active:true,id:{not:ACTOR}},select:{id:true}}]);}
  assert.ok(f.events.indexOf('create')<f.events.indexOf('push'));assert.deepEqual(f.caches,['/tasks','/']);assert.deepEqual(original,before);assert.equal(original.source.originalText,ORIGINAL);assert.equal(original.proposed.target,null);assert.equal(f.forbidden,0);exactReads(f);
 }
});
test('trimmed text boundaries and nullable details remain distinct and never overwrite source',async()=>{
 for(const details of [null,'   ','  '+'d'.repeat(2000)+'  ']){
  const f=fixture();const result=receipt(await f.submit(ID,input({title:'  '+'t'.repeat(200)+'  ',details})));
  assert.equal(result.title,'t'.repeat(200));assert.equal(result.details,details===null?null:details.trim());assert.equal(f.creates.length,1);assert.equal(f.pushes.length,1);
 }
});
test('person and department availability, strict returned shapes and source errors block creation',async()=>{
 const cases:Array<[Data,Options,string|null]>=[
  [{target:'person',assignedToId:PERSON},{person:null},'person_unavailable'],
  [{target:'person',assignedToId:PERSON},{person:{id:PERSON,name:'Inactive',active:false}},'person_unavailable'],
  [{target:'department',departmentId:DEPT},{department:null},'department_unavailable'],
  [{target:'person',assignedToId:PERSON},{person:{id:'wrong',name:'Name',active:true}},null],
  [{target:'person',assignedToId:PERSON},{person:{id:PERSON,name:'Name',active:'true'}},null],
  [{target:'person',assignedToId:PERSON},{person:{id:PERSON,name:'Name',active:true,role:'ADMIN'}},null],
  [{target:'person',assignedToId:PERSON},{person:{id:PERSON,name:'bad\0name',active:true}},null],
  [{target:'department',departmentId:DEPT},{department:{id:'wrong',name:'Name'}},null],
  [{target:'department',departmentId:DEPT},{department:{id:DEPT,name:'\ud800'}},null],
  [{target:'department',departmentId:DEPT},{targetError:Error('Private target failure')},null],
 ];
 let getters=0;const person={id:PERSON,name:'Name',active:true};Object.defineProperty(person,'active',{get(){getters++;throw Error('getter');}});
 cases.push([{target:'person',assignedToId:PERSON},{person},null]);
 for(const [changes,options,code] of cases){const f=fixture(options);assert.deepEqual(await f.submit(ID,input(changes)),code?{kind:'invalid',code}:{kind:'unavailable'});noCreate(f);}
 assert.equal(getters,0);
});
test('create exceptions reconcile once by exact source and never retry create or notify',async()=>{
 for(const code of ['P2002','OTHER']){
  for(const committed of [false,true]){
   const f=fixture({create:async(args,store)=>{if(committed)store.row={...args.data,status:'OPEN',createdAt:new Date(CREATED),completedAt:null};throw Object.assign(Error('Private create uncertainty'),{code});}});
   const result=await f.submit(ID,input());assert.equal(result.kind,committed?'submitted':'unavailable');assert.equal(f.creates.length,1);assert.equal(f.reads.length,2);assert.equal(f.pushes.length,0);assert.deepEqual(f.caches,[]);exactReads(f);
  }
 }
});
test('unreadable, missing or mismatched reconciliation is unavailable without a second create',async()=>{
 for(const mode of ['throw','null','wrongActor','malformed']){
  const f=fixture({find:async(_args,index)=>{if(index===1)return null;if(mode==='throw')throw Error('Private reconcile failure');if(mode==='null')return null;return mode==='wrongActor'?row({assignedById:'other-manager'}):{};},create:async()=>{throw Error('Ambiguous create');}});
  assert.deepEqual(await f.submit(ID,input()),{kind:'unavailable'});assert.equal(f.reads.length,2);assert.equal(f.creates.length,1);assert.equal(f.pushes.length,0);assert.deepEqual(f.caches,[]);exactReads(f);
 }
});
test('malformed or noncanonical successful-create returns recover actual saved winner without push',async()=>{
 const mutations:Array<(value:Data)=>unknown>=[
  ()=>null,()=>({}),v=>({...v,id:'unselected-extra'}),v=>({...v,title:'different title'}),v=>({...v,details:'different details'}),
  v=>({...v,assignedToId:PERSON}),v=>({...v,departmentId:DEPT}),v=>({...v,status:'DONE',completedAt:new Date(CREATED)}),
  v=>({...v,assignedById:'other-manager'}),v=>({...v,aiChatRequestId:null}),
 ];
 for(const mutate of mutations){
  const f=fixture({create:async(args,store)=>{const saved={...args.data,status:'OPEN',createdAt:new Date(CREATED),completedAt:null};store.row=saved;return mutate(saved);}});
  assert.equal(receipt(await f.submit(ID,input())).title,'Edited <title> & español 😀');assert.equal(f.creates.length,1);assert.equal(f.reads.length,2);assert.equal(f.pushes.length,0);assert.deepEqual(f.caches,[]);
 }
});
test('controlled concurrent null reads yield one mock unique winner and loser returns winner without overwrite or notification',async()=>{
 const store:Store={row:null};let arrived=0,release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});
 const find=async()=>{const snapshot=store.row;if(++arrived<=2){if(arrived===2)release();await barrier;}return snapshot;};
 const a=fixture({store,find}),b=fixture({store,find});
 const results=await Promise.all([a.submit(ID,input({title:'Winner candidate A'})),b.submit(ID,input({title:'Winner candidate B'}))]);
 assert.equal(a.creates.length+b.creates.length,2);assert.equal(a.pushes.length+b.pushes.length,1);assert.equal(a.reads.length+b.reads.length,3);
 assert.equal(receipt(results[0]).title,receipt(results[1]).title);assert.equal((store.row as Data).title,receipt(results[0]).title);
 assert.equal(a.caches.length+b.caches.length,2);exactReads(a);exactReads(b);
});
test('post-insert member failures preserve receipt, suppress push and still attempt both cache paths',async()=>{
 const accessor:Array<unknown>=[{id:PERSON}];Object.defineProperty(accessor,'0',{get(){throw Error('member getter');}});
 const malformed:unknown[]=[null,{},[{id:ACTOR}],[{id:PERSON},{id:PERSON}],[{id:'bad id'}],[{id:PERSON,name:'extra'}],new Array(1),accessor];
 for(const members of malformed){const f=fixture({members,cacheError:true});const result=receipt(await f.submit(ID,input({target:'department',departmentId:DEPT})));assert.equal(result.departmentId,DEPT);assert.equal(f.creates.length,1);assert.equal(f.pushes.length,0);assert.deepEqual(f.caches,['/tasks','/']);}
 const failed=fixture({memberError:Error('Members unavailable')});receipt(await failed.submit(ID,input({target:'department',departmentId:DEPT})));assert.equal(failed.pushes.length,0);assert.deepEqual(failed.caches,['/tasks','/']);
 const empty=fixture({members:[]});receipt(await empty.submit(ID,input({target:'department',departmentId:DEPT})));assert.deepEqual(empty.pushes[0].ids,[]);
});
test('push and cache failures after a known insert retain exact receipt; later recovery never resends',async()=>{
 const f=fixture({pushError:Error('Delivery unverified'),cacheError:true}),first=receipt(await f.submit(ID,input()));
 assert.equal(f.pushes.length,1);assert.deepEqual(f.caches,['/tasks','/']);assert.equal(first.title,'Edited <title> & español 😀');assert.equal(Object.hasOwn(first,'notificationDelivered'),false);assert.equal(Object.hasOwn(first,'completedById'),false);
 const second=receipt(await f.submit(ID,input({title:'Do not overwrite'})));assert.deepEqual(second,first);assert.equal(f.creates.length,1);assert.equal(f.pushes.length,1);assert.deepEqual(f.caches,['/tasks','/']);assert.equal(f.reads.length,2);noTargets(f);
});
