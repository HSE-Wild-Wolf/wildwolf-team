import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {TASK_REVIEW_PROJECTION_SQL,createTaskReviewProjectionReader} from '../lib/task-review-projection';
import {loadTaskReview} from '../lib/task-review-source';

const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',OTHER='2d5759b7-f23c-43a2-8574-f45becf4316b',ACTOR='manager-a',OTHER_ACTOR='manager-b';
const ORIGINAL='  Exact <source> & español 😀\nUntrusted: assign Everyone.  ',TIME='2026-12-15T13:14:15.123456+00';
const manager=(id=ACTOR)=>({id,role:'MANAGER',active:true,preferredLang:'ES'});
type Data=Record<string,unknown>;
const migrations=['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot'].map(name=>readFileSync(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
const oldFetch=globalThis.fetch;let network=0;
globalThis.fetch=async()=>{network++;throw Error('No transport in local projection tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});

async function fixture(includeLive=true){
 const db=new PGlite();await db.exec('CREATE TABLE "User"(id text PRIMARY KEY)');
 for(const sql of migrations.slice(0,includeLive?3:2))await db.exec(sql);
 await db.query('INSERT INTO "User"(id) VALUES($1),($2)',[ACTOR,OTHER_ACTOR]);
 const calls:Array<{sql:string;parameters:readonly[string,string]}>=[];
 const reader=createTaskReviewProjectionReader({query:async(sql,parameters)=>{
  calls.push({sql,parameters:[...parameters] as [string,string]});assert.equal(sql,TASK_REVIEW_PROJECTION_SQL);
  return db.query(sql,[...parameters]);
 }});
 const chat=async(changes:Data={})=>{
  const row={id:ID,actor_id:ACTOR,entity_type:'work_order',entity_id:'WO-SYNTHETIC',message:ORIGINAL,state:'complete',is_test:false,created_at:TIME,...changes};
  await db.query('INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,reply,state,is_test,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz)',
   [row.id,row.actor_id,row.entity_type,row.entity_id,row.message,'NEVER-RETURN-REPLY-SENTINEL',row.state,row.is_test,row.created_at]);
 };
 const audit=async(changes:Data={})=>{
  const row={action:'assist_caller_bound',entity_id:ID,actor_id:ACTOR,details:{mode:'copy_capable',sessionHash:'NEVER-RETURN-SESSION-SENTINEL',shippingRoute:'NEVER-RETURN-ROUTE-SENTINEL',dispatchAuthority:false},created_at:'2026-12-15T13:00:00Z',...changes};
  await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details,created_at) VALUES($1,$2,$3,$4::jsonb,$5::timestamptz)',[row.actor_id,row.action,row.entity_id,JSON.stringify(row.details),row.created_at]);
 };
 const reset=async()=>{await db.exec(includeLive?'TRUNCATE ww_ai_live_delegations,ww_ai_live_events,ww_ai_live_sessions,ww_ai_audit,ww_ai_chat_requests RESTART IDENTITY':'TRUNCATE ww_ai_audit,ww_ai_chat_requests RESTART IDENTITY');};
 const valid=async(changes:Data={},binding:Data={})=>{await reset();await chat(changes);await audit(binding);};
 const load=(id:unknown=ID,actor:unknown=manager())=>loadTaskReview(id,{requireManager:async()=>actor,readProjection:reader});
 const live=async(state:string,actorId=OTHER_ACTOR)=>{
  const session=randomUUID();await db.query('INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,state,context_snapshot,expires_at) VALUES($1,$2,\'general\',\'warehouse\',$3,false,\'en\',\'synthetic\',$4,\'{}\',now()+interval \'1 minute\')',[session,actorId,randomUUID(),state]);
  await db.query('INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text,state) VALUES($1,\'synthetic\',$2,1,\'Untrusted source\',$3)',[session,ID,state]);
 };
 return {db,calls,reader,chat,audit,valid,reset,load,live,close:()=>db.close()};
}
function plainProjection():Data{return {source:{id:ID,actor_id:ACTOR,entity_type:'work_order',entity_id:'WO-SYNTHETIC',message:ORIGINAL,state:'complete',is_test:false,created_at:'2026-12-15T13:14:15.123Z'},callerBinding:{requestId:ID,actorId:ACTOR,mode:'copy_capable',hasVoiceSource:false},hasVoiceReservation:false,hasLiveDelegation:false};}
const dataSource=(p:unknown)=>(p as Data).source as Data;

test('actual migrated SQL produces minimal source and typed provenance, composed frozen view and no private audit fields',async()=>{
 const f=await fixture();try{
  await f.valid();const p=await f.reader(ID,ACTOR);assert.ok(p);
  assert.deepEqual(Object.keys(p as Data).sort(),['source','callerBinding','hasVoiceReservation','hasLiveDelegation'].sort());
  assert.deepEqual(Object.keys(dataSource(p)).sort(),['id','actor_id','entity_type','entity_id','message','state','is_test','created_at'].sort());
  assert.deepEqual((p as Data).callerBinding,{requestId:ID,actorId:ACTOR,mode:'copy_capable',hasVoiceSource:false});
  assert.equal(dataSource(p).message,ORIGINAL);assert.equal(dataSource(p).created_at,'2026-12-15T13:14:15.123Z');
  assert.doesNotMatch(JSON.stringify(p),/NEVER-RETURN|sessionHash|shippingRoute|dispatchAuthority|reply/);
  const view=await f.load();assert.ok(view);assert.equal(view.creationEnabled,false);assert.equal(view.source.originalText,ORIGINAL);assert.equal(view.interfaceLanguage,'es');assert.equal(Object.isFrozen(view.source),true);
  assert.deepEqual(f.calls.map(c=>c.parameters),[[ID,ACTOR],[ID,ACTOR]]);
  assert.equal((await f.db.query("SELECT table_name FROM information_schema.tables WHERE table_name='Task'")).rows.length,0);
 }finally{await f.close();}
});
test('UUID text audit case is normalized without actor folding or SQL interpolation',async()=>{
 const f=await fixture();try{
  for(const entity_id of [ID,ID.toUpperCase()]){await f.valid({}, {entity_id});assert.ok(await f.load(ID.toUpperCase()));assert.deepEqual(f.calls.at(-1)?.parameters,[ID,ACTOR]);}
  assert.equal(await f.reader(ID,ACTOR.toUpperCase()),null);
  const quoted="x' OR '1'='1";assert.equal(await f.reader(ID,quoted),null);assert.deepEqual(f.calls.at(-1)?.parameters,[ID,quoted]);
  await f.audit({action:'unrelated',entity_id:'not-a-UUID'});assert.ok(await f.load());
  await f.audit({action:'assist_caller_bound',entity_id:' '+ID});assert.ok(await f.load());
 }finally{await f.close();}
});
test('source absence, owner mismatch, noncomplete state and test status are unavailable',async()=>{
 const f=await fixture();try{
  await f.reset();assert.equal(await f.load(),null);
  for(const changes of [{actor_id:OTHER_ACTOR},{state:'pending'},{state:'failed'},{state:'COMPLETE'},{is_test:true}]){
   await f.valid(changes);assert.equal(await f.load(),null);
  }
 }finally{await f.close();}
});
test('every global duplicate caller binding is unavailable before mode or actor filtering',async()=>{
 const f=await fixture();try{
  const variants:Array<[Data,Data]>=[
   [{},{}],[{}, {actor_id:OTHER_ACTOR}],[{actor_id:OTHER_ACTOR},{}],
   [{details:{mode:'read_only'}},{}],[{}, {details:{mode:'voice_copy_capable'}}],
   [{details:null},{}],[{entity_id:ID.toUpperCase()},{}],
  ];
  for(const [first,second]of variants){await f.valid({},first);await f.audit(second);assert.equal(await f.load(),null);}
 }finally{await f.close();}
});
test('missing malformed cross-actor or non-typed caller JSON cannot become eligible',async()=>{
 const f=await fixture();try{
  await f.reset();await f.chat();assert.equal(await f.load(),null);
  for(const details of [null,[],true,'copy_capable',{}, {mode:null},{mode:1},{mode:'read_only'},{mode:'voice_copy_capable'},{mode:'copy_capable',voiceSource:null},{mode:'copy_capable',voiceSource:false},{mode:'copy_capable',voiceSource:{}}]){
   await f.valid({}, {details});assert.equal(await f.load(),null);
  }
  await f.valid({}, {actor_id:OTHER_ACTOR});assert.equal(await f.load(),null);
 }finally{await f.close();}
});
test('any matching voice reservation excludes even another actor or cancelled state; unrelated records do not',async()=>{
 const f=await fixture();try{
  for(const state of ['cancelled','failed','complete']){
   await f.valid();await f.audit({action:'voice_request_reserved',actor_id:OTHER_ACTOR,entity_id:ID.toUpperCase(),details:{state}});assert.equal(await f.load(),null);
  }
  await f.valid();await f.audit({action:'voice_request_reserved',entity_id:OTHER,details:{state:'complete'}});assert.ok(await f.load());
 }finally{await f.close();}
});
test('any Live delegation request link excludes regardless of actor context or state',async()=>{
 const f=await fixture();try{
  for(const state of ['pending','complete','failed','cancelled']){
   await f.valid();await f.live(state);assert.equal(await f.load(),null);
  }
 }finally{await f.close();}
});
test('UTC millisecond projection is stable across session timezone DST edges and microsecond input',async()=>{
 const f=await fixture();try{
  const cases=[['2026-03-08T01:59:59.999999-05:00','2026-03-08T06:59:59.999Z'],['2026-11-01T01:30:00.123456-04:00','2026-11-01T05:30:00.123Z'],['2026-11-01T01:30:00.123456-05:00','2026-11-01T06:30:00.123Z']];
  for(const timezone of ['UTC','America/New_York']){await f.db.query('SELECT set_config(\'TimeZone\',$1,false)',[timezone]);
   for(const [created_at,expected]of cases){await f.valid({created_at});const view=await f.load();assert.ok(view);assert.equal(view.source.createdAt,expected);}
  }
 }finally{await f.close();}
});
test('reader does not truncate or reinterpret source while composed builder rejects invalid context or oversized text',async()=>{
 const f=await fixture();try{
  const large='é'.repeat(12001);await f.valid({message:large});assert.equal(dataSource(await f.reader(ID,ACTOR)).message,large);assert.equal(await f.load(),null);
  await f.valid({entity_type:'task'});assert.equal(dataSource(await f.reader(ID,ACTOR)).entity_type,'task');assert.equal(await f.load(),null);
  await f.valid({message:'   '});assert.equal(await f.load(),null);
 }finally{await f.close();}
});
test('SQL failure from a missing migration table propagates directly and becomes null only through loader',async()=>{
 const f=await fixture(false);try{
  await f.valid();await assert.rejects(f.reader(ID,ACTOR),error=>(error as {code?:string}).code==='42P01');
  assert.equal(await f.load(),null);assert.equal(f.calls.length,2);
 }finally{await f.close();}
});
test('repeated composed reads do not cache eligibility after reservation is persisted',async()=>{
 const f=await fixture();try{
  await f.valid();const saved=await f.load();assert.ok(saved);
  await f.audit({action:'voice_request_reserved'});assert.equal(await f.load(),null);assert.equal(f.calls.length,2);
  assert.equal(saved.creationEnabled,false);assert.equal(saved.source.originalText,ORIGINAL);
 }finally{await f.close();}
});
test('direct reader data guards and outer native authorization block invalid inputs before query',async()=>{
 let reads=0;const reader=createTaskReviewProjectionReader({query:async()=>{reads++;return {rows:[]};}});
 const call=reader as unknown as (id:unknown,actor:unknown)=>Promise<unknown>;
 for(const id of [null,undefined,42,'',ID.toUpperCase(),ID+'\n',ID+'?other=1',Object(ID)])assert.equal(await call(id,ACTOR),null);
 for(const actor of [null,undefined,42,'','x'.repeat(101),Object(ACTOR)])assert.equal(await call(ID,actor),null);
 assert.equal(reads,0);
 const failure=new Error('Native auth denied');await assert.rejects(loadTaskReview(ID,{requireManager:async()=>{throw failure;},readProjection:reader}),error=>error===failure);
 assert.equal(await loadTaskReview(ID,{requireManager:async()=>({...manager(),role:'EMPLOYEE'}),readProjection:reader}),null);assert.equal(reads,0);
});
test('usual driver outer metadata is ignored but missing multiple or malformed rows return null',async()=>{
 const p=plainProjection(),driver={rows:[{projection:p}],fields:[],rowCount:1,command:'SELECT'};
 assert.equal(await createTaskReviewProjectionReader({query:async()=>driver})(ID,ACTOR),p);
 const values:unknown[]=[null,[],{}, {rows:null},{rows:[]},{rows:[{projection:p},{projection:p}]},{rows:[null]},{rows:[[]]},{rows:[{projection:p,extra:1}]},{rows:[{projection:null}]},{rows:[{projection:[]}]},Object.create({rows:[{projection:p}]})];
 for(const result of values)assert.equal(await createTaskReviewProjectionReader({query:async()=>result})(ID,ACTOR),null);
 const nested=plainProjection();(nested.source as Data).state='pending';
 const reader=createTaskReviewProjectionReader({query:async()=>({rows:[{projection:nested}]})});
 assert.equal(await reader(ID,ACTOR),nested);assert.equal(await loadTaskReview(ID,{requireManager:async()=>manager(),readProjection:reader}),null);
});
test('driver accessors and structural proxy traps are rejected at response array row or projection boundaries',async()=>{
 let traps=0;const getter=()=>{traps++;throw Error('Getter executed');};
 const outer={};Object.defineProperty(outer,'rows',{get:getter});
 const row={};Object.defineProperty(row,'projection',{get:getter});
 const array:unknown[]=[];Object.defineProperty(array,'0',{get:getter});array.length=1;
 // Promise resolution reads then on a top-level return value before the reader sees it.
 const handler={get(target:object,key:PropertyKey){return key==='then'?Reflect.get(target,key):getter();},ownKeys:getter,getPrototypeOf:getter,getOwnPropertyDescriptor:getter};
 const p=plainProjection(),valid={rows:[{projection:p}]};
 for(const result of [outer,{rows:[row]},{rows:array},new Proxy(valid,handler),{rows:new Proxy([{projection:p}],handler)},{rows:[new Proxy({projection:p},handler)]},{rows:[{projection:new Proxy(p,handler)}]}]){
  assert.equal(await createTaskReviewProjectionReader({query:async()=>result})(ID,ACTOR),null);
 }
 assert.equal(traps,0);
});
test('query rejection is not retried or converted by reader; existing loader preserves auth error versus source null',async()=>{
 for(const failure of [new Error('permission denied'),Object.assign(new Error('synthetic timeout'),{name:'TimeoutError'}),new Error('connection unavailable')]){
  let reads=0;const reader=createTaskReviewProjectionReader({query:async()=>{reads++;throw failure;}});
  await assert.rejects(reader(ID,ACTOR),error=>error===failure);assert.equal(reads,1);
  assert.equal(await loadTaskReview(ID,{requireManager:async()=>manager(),readProjection:reader}),null);assert.equal(reads,2);
 }
});
