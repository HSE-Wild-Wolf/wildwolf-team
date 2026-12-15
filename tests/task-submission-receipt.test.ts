import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {PGlite} from '@electric-sql/pglite';
import {buildTaskReview,type TaskReview} from '../lib/task-review';
import * as reviewSource from '../lib/task-review-source';
import * as reviewProjection from '../lib/task-review-projection';
import * as receiptModule from '../lib/task-submission-receipt';
import {buildTaskSubmissionReceipt,parseTaskSubmissionReference,TASK_SUBMISSION_SELECT,TASK_SUBMISSION_UNAVAILABLE,TASK_SUBMISSION_UNSUBMITTED,type TaskSubmissionQuery,type TaskSubmissionResult} from '../lib/task-submission-receipt';

type Data=Record<string,unknown>;
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',OTHER='2d5759b7-f23c-43a2-8574-f45becf4316b',ACTOR='manager-a',OTHER_ACTOR='manager-b',ASSIGNEE='assignee-a';
const ORIGINAL='  Original <source> & español 😀  ',SAVED='  Manager <edited> title & exact  ';
const CREATED='2026-12-15T13:00:00.000Z',COMPLETED='2026-12-16T14:01:02.003Z';
const expectedSelect={title:true,details:true,assignedToId:true,departmentId:true,status:true,createdAt:true,completedAt:true,assignedById:true,aiChatRequestId:true};
function review(language:'EN'|'ES'='EN'):TaskReview{return buildTaskReview({
 source:{id:ID,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message:ORIGINAL,state:'complete',is_test:false,created_at:CREATED},
 callerBinding:{requestId:ID,actorId:ACTOR,mode:'copy_capable',hasVoiceSource:false},hasVoiceReservation:false,hasLiveDelegation:false,
},{id:ACTOR,role:'MANAGER',active:true,preferredLang:language});}
function row(changes:Data={}):Data{return {title:SAVED,details:'Saved <details>\nNo traducción',assignedToId:null,departmentId:null,status:'OPEN',createdAt:new Date(CREATED),completedAt:null,assignedById:ACTOR,aiChatRequestId:ID,...changes};}
const build=(source:unknown,saved:unknown)=>buildTaskSubmissionReceipt(source as TaskReview,saved);
function saved(result:TaskSubmissionResult){assert.ok(result.kind==='submitted');return result.receipt;}
const mutable=()=>structuredClone(review()) as unknown as Data;
const sourceOf=(value:Data)=>value.source as Data,proposedOf=(value:Data)=>value.proposed as Data;
const oldFetch=globalThis.fetch;let network=0;globalThis.fetch=async()=>{network++;throw Error('No transport in Task receipt tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});
const nativeFile=fileURLToPath(new URL('../lib/task-submission-receipt-native.ts',import.meta.url)),from=createRequire(nativeFile);
const ts=from('typescript') as typeof import('typescript');
function evaluate(file:string,mocks:Record<string,unknown>){
 const compiled=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const loaded={exports:{} as Record<string,unknown>};
 const run=vm.runInThisContext('(function(module,exports,require){'+compiled+'})',{filename:file}) as (loaded:unknown,exports:unknown,require:(name:string)=>unknown)=>void;
 run(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Unexpected real dependency '+name);return mocks[name];});return loaded.exports;
}
function nativeFixture(options:{source?:(id:unknown)=>Promise<unknown>;find?:(args:TaskSubmissionQuery)=>Promise<unknown>}={}){
 const events:string[]=[],queries:TaskSubmissionQuery[]=[];let sourceValue:unknown=review(),savedValue:unknown=row(),forbidden=0;
 const finder=async(args:TaskSubmissionQuery)=>{events.push('task');queries.push(structuredClone(args));return options.find?options.find(args):savedValue;};
 const task=new Proxy({findUnique:finder},{get(target,key){if(key==='findUnique')return target.findUnique;forbidden++;throw Error('Forbidden Task capability '+String(key));}});
 const db=new Proxy({task},{get(target,key){if(key==='task')return target.task;forbidden++;throw Error('Forbidden DB capability '+String(key));}});
 const exports=evaluate(nativeFile,{'server-only':{},'@/lib/db':{db},'./task-review-native':{loadNativeTaskReview:async(id:unknown)=>{events.push('source');return options.source?options.source(id):sourceValue;}},'./task-submission-receipt':receiptModule});
 return {load:exports.loadNativeTaskSubmissionReceipt as (id:unknown)=>Promise<TaskSubmissionResult>,events,queries,setSource(value:unknown){sourceValue=value;},setRow(value:unknown){savedValue=value;},get forbidden(){return forbidden;}};
}

test('query selection and failure constants are frozen and contain only the exact nine/one fields',()=>{
 assert.deepEqual(TASK_SUBMISSION_SELECT,expectedSelect);assert.equal(Object.keys(TASK_SUBMISSION_SELECT).length,9);
 for(const value of [TASK_SUBMISSION_SELECT,TASK_SUBMISSION_UNAVAILABLE,TASK_SUBMISSION_UNSUBMITTED])assert.equal(Object.isFrozen(value),true);
 assert.deepEqual(TASK_SUBMISSION_UNAVAILABLE,{kind:'unavailable'});assert.deepEqual(TASK_SUBMISSION_UNSUBMITTED,{kind:'unsubmitted'});
});
test('reference parser accepts canonical full source as data and returns only frozen IDs without mutating it',()=>{
 for(const lang of ['EN','ES'] as const){
  const input=review(lang),before=structuredClone(input),reference=parseTaskSubmissionReference(input);
  assert.deepEqual(reference,{chatRequestId:ID,actorId:ACTOR});assert.equal(Object.isFrozen(reference),true);assert.deepEqual(input,before);
  assert.deepEqual(parseTaskSubmissionReference(structuredClone(input)),reference);
 }
});
test('full review invariant and hash corruption is unavailable even when a Task row is null',()=>{
 const mutations:Array<(value:Data)=>void>=[
  v=>{v.version=2;},v=>{v.kind='supply_draft';},v=>{v.state='submitted';},v=>{v.reviewOnly=false;},v=>{v.creationEnabled=true;},v=>{v.interfaceLanguage='fr';},
  v=>{sourceOf(v).chatRequestId=ID.toUpperCase();},v=>{sourceOf(v).chatRequestId=ID+'\n';},v=>{sourceOf(v).actorId='ww-ai-verification-user';},v=>{sourceOf(v).actorId='bad actor';},
  v=>{sourceOf(v).entityType='task';},v=>{sourceOf(v).entityId='bad context';},v=>{sourceOf(v).createdAt='2026-02-30T00:00:00.000Z';},
  v=>{sourceOf(v).originalText='changed';},v=>{sourceOf(v).originalTextSha256='0'.repeat(64);},v=>{sourceOf(v).originalTextSha256=String(sourceOf(v).originalTextSha256).toUpperCase();},
  v=>{proposedOf(v).title='inferred';},v=>{proposedOf(v).target='everyone';},
 ];
 for(const mutate of mutations){const value=mutable();mutate(value);assert.equal(parseTaskSubmissionReference(value),null);assert.deepEqual(build(value,null),TASK_SUBMISSION_UNAVAILABLE);}
 const value=mutable();sourceOf(value).originalText='x'.repeat(12001);sourceOf(value).originalTextSha256=createHash('sha256').update(String(sourceOf(value).originalText)).digest('hex');assert.equal(parseTaskSubmissionReference(value),null);
});
test('review exact-own descriptors, missing/extra/symbol fields and proxy boundaries reject without getter traps',()=>{
 let calls=0;const handler={get(){calls++;throw Error('Proxy get');},getPrototypeOf(){calls++;throw Error('Proxy prototype');},ownKeys(){calls++;throw Error('Proxy keys');},getOwnPropertyDescriptor(){calls++;throw Error('Proxy descriptor');}};
 for(const group of ['review','source','proposed']){
  const original=mutable(),target=group==='review'?original:group==='source'?sourceOf(original):proposedOf(original);
  for(const key of Object.keys(target)){
   const value=mutable(),part=group==='review'?value:group==='source'?sourceOf(value):proposedOf(value);delete part[key];assert.equal(parseTaskSubmissionReference(value),null);
   const other=mutable(),part2=group==='review'?other:group==='source'?sourceOf(other):proposedOf(other);Object.defineProperty(part2,key,{get(){calls++;throw Error('Getter');}});assert.equal(parseTaskSubmissionReference(other),null);
  }
  for(const key of ['extra',Symbol('private')]){const value=mutable(),part=group==='review'?value:group==='source'?sourceOf(value):proposedOf(value);Object.defineProperty(part,key,{get(){calls++;throw Error('Extra getter');}});assert.equal(parseTaskSubmissionReference(value),null);}
  const value=mutable(),part=group==='review'?value:group==='source'?sourceOf(value):proposedOf(value),proxy=new Proxy(part,handler);
  if(group==='review')assert.equal(parseTaskSubmissionReference(proxy),null);else{value[group]=proxy;assert.equal(parseTaskSubmissionReference(value),null);}
 }
 assert.equal(parseTaskSubmissionReference(Object.create(null)),null);assert.equal(calls,0);
});
test('saved edited fields remain exact and separate from original for every valid target/status/language',()=>{
 for(const lang of ['EN','ES'] as const)for(const target of [{assignedToId:null,departmentId:null},{assignedToId:ASSIGNEE,departmentId:null},{assignedToId:null,departmentId:'department-a'}])for(const status of ['OPEN','DONE']){
  const input=review(lang),record=row({...target,status,completedAt:status==='DONE'?new Date(COMPLETED):null}),before=structuredClone(record),result=buildTaskSubmissionReceipt(input,record),receipt=saved(result);
  assert.deepEqual(receipt,{title:SAVED,details:record.details,...target,status,createdAt:CREATED,completedAt:status==='DONE'?COMPLETED:null});
  assert.deepEqual(Object.keys(receipt).sort(),['title','details','assignedToId','departmentId','status','createdAt','completedAt'].sort());
  assert.equal(input.source.originalText,ORIGINAL);assert.notEqual(receipt.title,input.source.originalText);assert.equal(input.proposed.title,null);assert.equal(input.state,'draft_not_submitted');
  assert.deepEqual(record,before);assert.equal(Object.isFrozen(result),true);assert.equal(Object.isFrozen(receipt),true);
 }
});
test('only actual null row means currently unsubmitted; other absent/mismatched data stays unavailable',()=>{
 assert.deepEqual(build(review(),null),TASK_SUBMISSION_UNSUBMITTED);
 for(const value of [undefined,false,0,'',{},[],[row()],row({aiChatRequestId:null}),row({aiChatRequestId:OTHER}),row({aiChatRequestId:ID.toUpperCase()}),row({assignedById:OTHER_ACTOR})])assert.deepEqual(build(review(),value),TASK_SUBMISSION_UNAVAILABLE);
});
test('strict nine selected row fields reject missing extra getters symbols and proxies before data access',()=>{
 let calls=0;
 for(const key of Object.keys(row())){
  const value=row();delete value[key];assert.deepEqual(build(review(),value),TASK_SUBMISSION_UNAVAILABLE);
  const accessor=row();Object.defineProperty(accessor,key,{get(){calls++;throw Error('Selected getter');}});assert.deepEqual(build(review(),accessor),TASK_SUBMISSION_UNAVAILABLE);
 }
 for(const key of ['id','assignedTo',Symbol('extra')]){const value=row();Object.defineProperty(value,key,{get(){calls++;throw Error('Extra getter');}});assert.deepEqual(build(review(),value),TASK_SUBMISSION_UNAVAILABLE);}
 const handler={get(){calls++;throw Error('Proxy get');},getPrototypeOf(){calls++;throw Error('Proxy proto');},ownKeys(){calls++;throw Error('Proxy keys');}};
 assert.deepEqual(build(review(),new Proxy(row(),handler)),TASK_SUBMISSION_UNAVAILABLE);assert.deepEqual(build(review(),Object.assign(Object.create(null),row())),TASK_SUBMISSION_UNAVAILABLE);assert.equal(calls,0);
});
test('saved text bounds and identifiers are validated without trimming, translation or recipient/status guessing',()=>{
 for(const changes of [{title:''},{title:'  '},{title:'x'.repeat(201)},{title:'\ud800'},{title:'x\0y'},{details:'x'.repeat(2001)},{details:'\udc00'},{details:'x\0y'},{assignedToId:''},{assignedToId:'bad person'},{departmentId:'x'.repeat(101)},{departmentId:'bad\n'},{assignedToId:ASSIGNEE,departmentId:'department-a'},{status:'done'},{status:'IN_PROGRESS'}])assert.deepEqual(build(review(),row(changes)),TASK_SUBMISSION_UNAVAILABLE);
 for(const details of [null,'','  ','é'.repeat(2000)])assert.equal(saved(build(review(),row({title:'t'.repeat(200),details}))).details,details);
 const receipt=saved(build(review(),row({status:'DONE',completedAt:null})));assert.equal(receipt.completedAt,null);assert.equal(receipt.assignedToId,null);assert.equal(receipt.departmentId,null);assert.equal(Object.hasOwn(receipt,'target'),false);
});
test('Date intrinsics preserve recorded values and nulls without virtual methods, chronology or now defaults',()=>{
 class RecordedDate extends Date{override getTime():number{throw Error('Override getTime');}override toISOString():string{throw Error('Override ISO');}override toJSON():string{throw Error('Override JSON');}}
 const receipt=saved(build(review(),row({createdAt:new RecordedDate(CREATED),status:'DONE',completedAt:new RecordedDate('2000-01-01T00:00:00.000Z')})));
 assert.equal(receipt.createdAt,CREATED);assert.equal(receipt.completedAt,'2000-01-01T00:00:00.000Z');
 for(const value of [null,undefined,CREATED,0,new Date(NaN),Object.create(Date.prototype),new Proxy(new Date(CREATED),{})])assert.deepEqual(build(review(),row({createdAt:value})),TASK_SUBMISSION_UNAVAILABLE);
 for(const value of [COMPLETED,0,new Date(NaN),Object.create(Date.prototype),new Proxy(new Date(COMPLETED),{})])assert.deepEqual(build(review(),row({status:'DONE',completedAt:value})),TASK_SUBMISSION_UNAVAILABLE);
 assert.deepEqual(build(review(),row({status:'OPEN',completedAt:new Date(COMPLETED)})),TASK_SUBMISSION_UNAVAILABLE);
});
test('receipt copies are frozen snapshots and do not overwrite mutable input or previous results',()=>{
 const input=structuredClone(review()) as TaskReview,record=row(),result=buildTaskSubmissionReceipt(input,record),receipt=saved(result);
 (record.createdAt as Date).setUTCFullYear(2030);record.title='Later edit';record.status='DONE';
 assert.equal(receipt.createdAt,CREATED);assert.equal(receipt.title,SAVED);assert.equal(receipt.status,'OPEN');assert.equal(input.source.originalText,ORIGINAL);
 assert.throws(()=>Object.defineProperty(receipt,'title',{value:'tampered'}),TypeError);
});
test('native source await/auth boundary precedes Task read and auth/redirect errors propagate exactly',async()=>{
 for(const failure of [new Error('Native auth denied'),Object.assign(new Error('Native redirect'),{digest:'NEXT_REDIRECT;synthetic'})]){
  const f=nativeFixture({source:async()=>{throw failure;}});await assert.rejects(f.load(null),error=>error===failure);assert.deepEqual(f.events,['source']);assert.equal(f.queries.length,0);assert.equal(f.forbidden,0);
 }
 let release!:(value:unknown)=>void;const promise=new Promise<unknown>(resolve=>{release=resolve;}),f=nativeFixture({source:async()=>promise});
 const pending=f.load(ID);assert.deepEqual(f.events,['source']);assert.equal(f.queries.length,0);release(review());assert.equal((await pending).kind,'submitted');assert.deepEqual(f.events,['source','task']);
});
test('native invalid/unavailable source blocks Task lookup; exact Task null and query errors remain distinct',async()=>{
 for(const input of [null,{}, {...review(),creationEnabled:true}]){const f=nativeFixture({source:async()=>input});assert.deepEqual(await f.load(ID),TASK_SUBMISSION_UNAVAILABLE);assert.equal(f.queries.length,0);}
 const absent=nativeFixture({find:async()=>null});assert.deepEqual(await absent.load(ID),TASK_SUBMISSION_UNSUBMITTED);
 const failed=nativeFixture({find:async()=>{throw Error('Synthetic private query failure');}});assert.deepEqual(await failed.load(ID),TASK_SUBMISSION_UNAVAILABLE);assert.equal(failed.queries.length,1);
});
test('native exact unique source and select have no assigner filter; mismatched saved winner is unavailable',async()=>{
 const f=nativeFixture();assert.equal((await f.load(ID)).kind,'submitted');assert.deepEqual(f.queries,[{where:{aiChatRequestId:ID},select:expectedSelect}]);assert.equal(f.forbidden,0);
 f.setRow(row({assignedById:OTHER_ACTOR,title:'Do not expose wrong assigner title'}));assert.deepEqual(await f.load(ID),TASK_SUBMISSION_UNAVAILABLE);assert.equal(Object.hasOwn(f.queries[1].where,'assignedById'),false);
});
test('native loader rereads source and status each time without retry or stale edited data',async()=>{
 const f=nativeFixture(),first=saved(await f.load(ID));f.setRow(row({status:'DONE',completedAt:null,title:'Actual later edit'}));const second=saved(await f.load(ID));
 assert.equal(first.title,SAVED);assert.equal(first.status,'OPEN');assert.equal(second.title,'Actual later edit');assert.equal(second.status,'DONE');assert.equal(second.completedAt,null);assert.equal(f.queries.length,2);
 f.setSource(null);assert.deepEqual(await f.load(ID),TASK_SUBMISSION_UNAVAILABLE);assert.equal(f.queries.length,2);assert.equal(f.events.filter(x=>x==='source').length,3);assert.equal(f.forbidden,0);
});

test('actual source-native/receipt composition uses local migrated data; Task ORM query remains explicitly mocked',async()=>{
 const db=new PGlite();await db.exec('CREATE TABLE "User"(id text PRIMARY KEY);CREATE TABLE "DailyBrief"(id text PRIMARY KEY)');
 try{
  for(const name of ['20260813122949_tasks_announcements_push','20260814010000_departments_reactions_mentions_edit','20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot','20261215190000_task_chat_review_link'])await db.exec(readFileSync(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
  await db.query('INSERT INTO "User"(id) VALUES($1),($2),($3)',[ACTOR,OTHER_ACTOR,ASSIGNEE]);
  await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test,created_at) VALUES($1,$2,'general','warehouse',$3,'complete',false,$4)",[ID,ACTOR,ORIGINAL,CREATED]);
  await db.query("INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,'assist_caller_bound',$2,'{\"mode\":\"copy_capable\"}')",[ACTOR,ID]);
  await db.query('INSERT INTO "Task"(id,title,details,"assignedToId","assignedById",status,"createdAt","aiChatRequestId") VALUES(\'receipt-task\',$1,$2,$3,$4,\'OPEN\',\'2026-12-15 13:00:00\',$5)',[SAVED,'Saved edited <details>',ASSIGNEE,ACTOR,ID]);
  const runtime=from('@prisma/client/runtime/client') as {sqltag:unknown};
  let user:Data={id:ACTOR,name:'Unselected synthetic user',role:'MANAGER',active:true,preferredLang:'ES'};
  const trace:string[]=[];
  const nativeSourceFile=fileURLToPath(new URL('../lib/task-review-native.ts',import.meta.url));
  const sourceExports=evaluate(nativeSourceFile,{'server-only':{},'@/lib/generated/prisma/client':{Prisma:{sql:runtime.sqltag}},'@/lib/db':{db:{$queryRaw:async(query:{text:string;values:unknown[]})=>{trace.push('raw-source');return(await db.query(query.text,[...query.values])).rows;}}},
   '@/lib/auth':{MANAGER_ROLES:['ADMIN','MANAGER'],requireRole:async()=>{trace.push('auth');return user;}},'./task-review-source':reviewSource,'./task-review-projection':reviewProjection});
  const sourceLoad=sourceExports.loadNativeTaskReview as (id:unknown)=>Promise<TaskReview|null>;
  const f=nativeFixture({source:sourceLoad,find:async args=>{
   trace.push('task-read');assert.deepEqual(args,{where:{aiChatRequestId:ID},select:expectedSelect});
   // This fixed equivalent SELECT tests fixture types/association, NOT Prisma SQL generation.
   return(await db.query('SELECT title,details,"assignedToId","departmentId",status,"createdAt","completedAt","assignedById","aiChatRequestId" FROM "Task" WHERE "aiChatRequestId"=$1::uuid',[args.where.aiChatRequestId])).rows[0]??null;
  }});
  const first=saved(await f.load(ID.toUpperCase()));assert.equal(first.title,SAVED);assert.equal(first.status,'OPEN');assert.equal(first.assignedToId,ASSIGNEE);assert.deepEqual(trace,['auth','raw-source','task-read']);
  await db.query('UPDATE "Task" SET status=\'DONE\',"completedAt"=NULL WHERE id=\'receipt-task\'');
  await db.query('DELETE FROM "User" WHERE id=$1',[ASSIGNEE]);const done=saved(await f.load(ID));assert.equal(done.status,'DONE');assert.equal(done.completedAt,null);assert.equal(done.assignedToId,null);assert.equal(done.departmentId,null);assert.equal(Object.hasOwn(done,'target'),false);
  await db.query('UPDATE ww_ai_chat_requests SET is_test=true WHERE id=$1',[ID]);assert.deepEqual(await f.load(ID),TASK_SUBMISSION_UNAVAILABLE);assert.equal(f.queries.length,2);
  await db.query('UPDATE ww_ai_chat_requests SET is_test=false WHERE id=$1',[ID]);await db.query('UPDATE "Task" SET "assignedById"=$2 WHERE id=$1',['receipt-task',OTHER_ACTOR]);
  assert.deepEqual(await f.load(ID),TASK_SUBMISSION_UNAVAILABLE);assert.equal(f.queries.length,3);
  user={...user,id:OTHER_ACTOR};assert.deepEqual(await f.load(ID),TASK_SUBMISSION_UNAVAILABLE);assert.equal(f.queries.length,3);assert.equal(f.forbidden,0);
  assert.equal(first.status,'OPEN');assert.equal((await db.query<{message:string}>('SELECT message FROM ww_ai_chat_requests WHERE id=$1',[ID])).rows[0].message,ORIGINAL);
 }finally{await db.close();}
});
