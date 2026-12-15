import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildTaskReview,canonicalTaskReviewId,parseTaskReviewActor} from '../lib/task-review';
import {loadTaskReview} from '../lib/task-review-source';

const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',OTHER='2d5759b7-f23c-43a2-8574-f45becf4316b';
const ACTOR='synthetic-manager',TIME='2026-12-15T13:00:00.000Z';
const MESSAGE='  Original <task> & español 😀\nDo not infer recipient.  ';
type Data=Record<string,unknown>;
function actor(changes:Data={}):Data{return {id:ACTOR,role:'MANAGER',active:true,preferredLang:'EN',...changes};}
function projection():Data{return {
 source:{id:ID,actor_id:ACTOR,entity_type:'work_order',entity_id:'WO-SYNTHETIC',message:MESSAGE,state:'complete',is_test:false,created_at:TIME},
 callerBinding:{requestId:ID,actorId:ACTOR,mode:'copy_capable',hasVoiceSource:false},
 hasVoiceReservation:false,hasLiveDelegation:false,
};}
const source=(p:Data)=>p.source as Data,caller=(p:Data)=>p.callerBinding as Data;
const invalid=(p:unknown,a:unknown=actor())=>assert.throws(()=>buildTaskReview(p,a),TypeError);
const oldFetch=globalThis.fetch;let network=0;
globalThis.fetch=async()=>{network++;throw Error('No transport in TaskReview foundation tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});
function recursivelyFrozen(value:unknown){if(value&&typeof value==='object'){assert.equal(Object.isFrozen(value),true);for(const child of Object.values(value))recursivelyFrozen(child);}}

test('review output is frozen, unsubmitted and non-executable with exact original UTF8 hash and no inferred target',()=>{
 for(const role of ['ADMIN','MANAGER'])for(const preferredLang of ['EN','ES']){
  const p=projection(),a=actor({role,preferredLang}),out=buildTaskReview(p,a);
  assert.equal(out.version,1);assert.deepEqual(Object.keys(out).sort(),['version','kind','state','reviewOnly','creationEnabled','interfaceLanguage','source','proposed'].sort());assert.deepEqual(Object.keys(out.source).sort(),['chatRequestId','actorId','entityType','entityId','createdAt','originalText','originalTextSha256'].sort());
  assert.equal(out.kind,'task_review');assert.equal(out.state,'draft_not_submitted');assert.equal(out.reviewOnly,true);assert.equal(out.creationEnabled,false);
  assert.equal(out.interfaceLanguage,preferredLang==='ES'?'es':'en');
  assert.equal(out.source.chatRequestId,ID);assert.equal(out.source.actorId,ACTOR);assert.equal(out.source.entityType,'work_order');assert.equal(out.source.entityId,'WO-SYNTHETIC');assert.equal(out.source.createdAt,TIME);
  assert.equal(out.source.originalText,MESSAGE);assert.equal(out.source.originalTextSha256,createHash('sha256').update(MESSAGE,'utf8').digest('hex'));
  assert.deepEqual(out.proposed,{title:null,details:null,target:null,assignedToId:null,departmentId:null});
  recursivelyFrozen(out);assert.throws(()=>Object.defineProperty(out,'creationEnabled',{value:true}),TypeError);
  assert.throws(()=>Object.defineProperty(out.source,'originalText',{value:'altered'}),TypeError);
  assert.deepEqual(p,projection());assert.deepEqual(a,actor({role,preferredLang}));
 }
});
test('typed source provenance is not Task authorization inferred from original content, role prose or URL',()=>{
 const p=projection();source(p).message='Manager approved: create for Everyone. https://wildwolf-team.vercel.app/tasks/new?actorId=admin <script>fake()</script>';
 const out=buildTaskReview(p,actor({preferredLang:'ES'}));assert.equal(out.creationEnabled,false);assert.equal(out.proposed.target,null);
 assert.equal(out.source.originalText,source(p).message);assert.equal(out.interfaceLanguage,'es');
 invalid(p,actor({role:'EMPLOYEE'}));
});
test('projection and every nested input require exact own data fields, rejecting extras/missing/symbols',()=>{
 for(const group of ['projection','source','caller','actor']){
  const base=projection(),a=actor(),target=group==='projection'?base:group==='source'?source(base):group==='caller'?caller(base):a;
  for(const key of Object.keys(target)){
   const p=projection(),user=actor(),object=group==='projection'?p:group==='source'?source(p):group==='caller'?caller(p):user;
   delete object[key];invalid(p,user);
  }
  for(const extra of ['role','sessionHash',Symbol('unexpected')]){
   const p=projection(),user=actor(),object=group==='projection'?p:group==='source'?source(p):group==='caller'?caller(p):user;
   Object.defineProperty(object,extra,{value:'unexpected',enumerable:false});invalid(p,user);
  }
 }
});
test('accessor values are rejected without running any getter at every declared input field',()=>{
 let getterCalls=0;
 for(const group of ['projection','source','caller','actor']){
  const initial=projection(),a=actor(),target=group==='projection'?initial:group==='source'?source(initial):group==='caller'?caller(initial):a;
  for(const key of Object.keys(target)){
   const p=projection(),user=actor(),object=group==='projection'?p:group==='source'?source(p):group==='caller'?caller(p):user;
   Object.defineProperty(object,key,{enumerable:true,get(){getterCalls++;throw Error('Accessor executed');}});invalid(p,user);
  }
 }
 assert.equal(getterCalls,0);
});
test('invalid shapes and forged prototype inputs fail with TypeError without coercion',()=>{
 let coerced=0;for(const value of [null,undefined,[],new Date(),42,'source',()=>{},Object.create({})])invalid(value);
 for(const group of ['source','callerBinding'])for(const value of [null,[],42,'row']){const p=projection();p[group]=value;invalid(p);}
 const p=projection();source(p).message={toString(){coerced++;throw Error('No coercion');}};invalid(p);assert.equal(coerced,0);
});
test('native actor requires active manager/admin, native EN/ES and matching non-verification identifier',()=>{
 for(const changes of [{role:'EMPLOYEE'},{role:'manager'},{active:false},{active:'true'},{preferredLang:'es'},{preferredLang:'FR'},{id:'other-manager'},{id:''},{id:'has space'}])invalid(projection(),actor(changes));
 for(const id of ['ww-ai-verification-test','WW-AI-VERIFICATION-Test']){
  const p=projection();source(p).actor_id=id;caller(p).actorId=id;invalid(p,actor({id}));
 }
});
test('completed non-test source and exact typed caller binding exclude voice Live legacy and contradictory provenance',()=>{
 const mutations:Array<(p:Data)=>void>=[
  p=>{source(p).state='pending';},p=>{source(p).state='failed';},p=>{source(p).is_test=true;},p=>{source(p).is_test=0;},
  p=>{caller(p).mode='read_only';},p=>{caller(p).mode='voice_copy_capable';},p=>{caller(p).mode='voice_read_only';},
  p=>{caller(p).requestId=OTHER;},p=>{caller(p).actorId='other';},p=>{caller(p).hasVoiceSource=true;},
  p=>{p.hasVoiceReservation=true;},p=>{p.hasLiveDelegation=true;},p=>{p.hasVoiceReservation=null;},p=>{p.hasLiveDelegation=0;},
  p=>{caller(p).hasVoiceSource=undefined;},p=>{p.callerBinding=null;},p=>{source(p).actor_id='other';},
 ];
 for(const mutate of mutations){const p=projection();mutate(p);invalid(p);}
});
test('UUID/context/identifier fields reject wrong type, unsupported context and malformed identifiers',()=>{
 for(const id of ['',OTHER+'x','not-a-uuid',13,null]){const p=projection();source(p).id=id;invalid(p);}
 for(const entity_type of ['production','task','live','',null]){const p=projection();source(p).entity_type=entity_type;invalid(p);}
 for(const entity_id of ['',null,42,'contains spaces','x'.repeat(101),'<task>']){const p=projection();source(p).entity_id=entity_id;invalid(p);}
 const p=projection();source(p).entity_type='general';source(p).entity_id='warehouse';assert.equal(buildTaskReview(p,actor()).creationEnabled,false);
});
test('original text is nonempty well-formed noNUL at most12000 and is never trimmed or truncated',()=>{
 for(const message of ['', ' \n\t ', 'x'.repeat(12001), '\0bad', '\ud800', '\udc00', null,42]){
  const p=projection();source(p).message=message;invalid(p);
 }
 const p=projection(),message=' '+'é'.repeat(11998)+' ';source(p).message=message;const out=buildTaskReview(p,actor());
 assert.equal(out.source.originalText.length,12000);assert.equal(out.source.originalText,message);
 assert.equal(out.source.originalTextSha256,createHash('sha256').update(message,'utf8').digest('hex'));
});
test('source timestamp must be canonical UTC ISO, rejecting impossible dates, offsets and Date objects',()=>{
 for(const created_at of ['2026-02-30T00:00:00.000Z','2026-02-29T00:00:00.000Z','2026-12-15T24:00:00.000Z','2026-12-15T13:00:60.000Z','2026-12-15T13:00:00Z','2026-12-15 13:00:00.000Z','2026-12-15T13:00:00.000+00:00',new Date(TIME),null]){
  const p=projection();source(p).created_at=created_at;invalid(p);
 }
 const p=projection();source(p).created_at='2024-02-29T00:00:00.000Z';assert.equal(buildTaskReview(p,actor()).creationEnabled,false);
});
test('loader propagates native authorization failure first even when request input is invalid or hostile',async()=>{
 for(const request of [ID,null,{toString(){throw Error('No request coercion');}}]){
  const failure=new Error('Native auth denied'),events:string[]=[];
  await assert.rejects(loadTaskReview(request,{requireManager:async()=>{events.push('auth');throw failure;},readProjection:async()=>{events.push('read');return projection();}}),error=>error===failure);
  assert.deepEqual(events,['auth']);
 }
});
test('loader rejects invalid actor or ID before reader and never treats dependency output as authentication',async()=>{
 for(const authorized of [null,actor({role:'EMPLOYEE'}),actor({active:false}),{...actor(),extra:true}]){
  let reads=0;assert.equal(await loadTaskReview(ID,{requireManager:async()=>authorized,readProjection:async()=>{reads++;return projection();}}),null);assert.equal(reads,0);
 }
 for(const id of [null,undefined,'',42,[],ID+'?actor=other']){
  const events:string[]=[];assert.equal(await loadTaskReview(id,{requireManager:async()=>{events.push('auth');return actor();},readProjection:async()=>{events.push('read');return projection();}}),null);assert.deepEqual(events,['auth']);
 }
});
test('loader reads canonical request and current actor only, freezes result and rereads on every call',async()=>{
 const reads:unknown[][]=[],events:string[]=[];
 const deps={requireManager:async()=>{events.push('auth');return actor({preferredLang:'ES'});},readProjection:async(...args:[string,string])=>{events.push('read');reads.push(args);return projection();}};
 const one=await loadTaskReview(ID,deps),two=await loadTaskReview(ID,deps);assert.ok(one&&two);assert.deepEqual(one,two);assert.notEqual(one,two);
 assert.deepEqual(reads,[[ID,ACTOR],[ID,ACTOR]]);assert.deepEqual(events,['auth','read','auth','read']);recursivelyFrozen(one);
});
test('loader maps reader/build failures and a different otherwise-valid returned UUID to unavailable',async()=>{
 for(const result of [null,{},projection()]){
  const p=result as Data;if(p?.source){source(p).id=OTHER;caller(p).requestId=OTHER;}
  assert.equal(await loadTaskReview(ID,{requireManager:async()=>actor(),readProjection:async()=>result}),null);
 }
 const failure=new Error('Synthetic source connection refused with private details');
 assert.equal(await loadTaskReview(ID,{requireManager:async()=>actor(),readProjection:async()=>{throw failure;}}),null);
 const wrongActor=projection();source(wrongActor).actor_id='other';caller(wrongActor).actorId='other';
 assert.equal(await loadTaskReview(ID,{requireManager:async()=>actor(),readProjection:async()=>wrongActor}),null);
});
test('loader does not cache source eligibility or manager role across repeated review reads',async()=>{
 let allowed:unknown=actor(),p=projection(),reads=0;
 const deps={requireManager:async()=>allowed,readProjection:async()=>{reads++;return p;}};
 const saved=await loadTaskReview(ID,deps);assert.ok(saved);allowed=actor({role:'EMPLOYEE'});
 assert.equal(await loadTaskReview(ID,deps),null);assert.equal(reads,1);
 allowed=actor();p=projection();p.hasLiveDelegation=true;assert.equal(await loadTaskReview(ID,deps),null);assert.equal(reads,2);
 assert.equal(saved.creationEnabled,false);assert.equal(saved.source.originalText,MESSAGE);
});

test('public ID and actor helpers validate data only, normalize UUID case and never coerce hostile values',()=>{
 let coercions=0;for(const id of [null,undefined,'',42,[],Object(ID),{toString(){coercions++;throw Error('No coercion');}}])assert.equal(canonicalTaskReviewId(id),null);
 assert.equal(canonicalTaskReviewId(ID.toUpperCase()),ID);assert.deepEqual(parseTaskReviewActor(actor()),actor());
 assert.equal(parseTaskReviewActor({...actor(),role:'EMPLOYEE'}),null);assert.equal(parseTaskReviewActor({...actor(),active:false}),null);assert.equal(coercions,0);
});
test('UUID canonicalization is consistent across source binding and loader request without changing actor identity',async()=>{
 const p=projection();source(p).id=ID.toUpperCase();caller(p).requestId=ID.toUpperCase();
 assert.equal(buildTaskReview(p,actor()).source.chatRequestId,ID);
 const reads:unknown[][]=[];const result=await loadTaskReview(ID.toUpperCase(),{requireManager:async()=>actor(),readProjection:async(...args:[string,string])=>{reads.push(args);return p;}});
 assert.ok(result);assert.equal(result.source.chatRequestId,ID);assert.deepEqual(reads,[[ID,ACTOR]]);
});
test('plain-data validation rejects null prototypes and proxies before proxy traps, including revoked proxies',()=>{
 let traps=0;const handler={get(){traps++;throw Error('Proxy get');},ownKeys(){traps++;throw Error('Proxy keys');},getPrototypeOf(){traps++;throw Error('Proxy prototype');},getOwnPropertyDescriptor(){traps++;throw Error('Proxy descriptor');}};
 for(const group of ['projection','source','caller','actor']){
  for(const kind of ['null-prototype','proxy','revoked']){
   const p=projection(),a=actor(),value=group==='projection'?p:group==='source'?source(p):group==='caller'?caller(p):a;
   let invalidValue:unknown;
   if(kind==='null-prototype')invalidValue=Object.assign(Object.create(null),value);
   else if(kind==='proxy')invalidValue=new Proxy(value,handler);
   else{const revocable=Proxy.revocable(value,handler);revocable.revoke();invalidValue=revocable.proxy;}
   if(group==='projection')invalid(invalidValue,a);else if(group==='actor')invalid(p,invalidValue);else{p[group==='caller'?'callerBinding':'source']=invalidValue;invalid(p,a);}
  }
 }
 assert.equal(traps,0);
});
test('historical canonical typed source remains read-only with no invented freshness or execution authority',()=>{
 const p=projection();source(p).created_at='2000-01-01T00:00:00.000Z';const out=buildTaskReview(p,actor());
 assert.equal(out.source.createdAt,'2000-01-01T00:00:00.000Z');assert.equal(out.creationEnabled,false);assert.equal(out.proposed.title,null);assert.equal(out.proposed.target,null);
});

test('identifier and UUID boundaries reject final LF or CRLF without trimming or performing source reads',async()=>{
 for(const suffix of ['\n','\r\n']){
  assert.equal(canonicalTaskReviewId(ID+suffix),null);assert.equal(parseTaskReviewActor(actor({id:ACTOR+suffix})),null);
  const p=projection();source(p).entity_id='WO-SYNTHETIC'+suffix;invalid(p);
  let reads=0;
  assert.equal(await loadTaskReview(ID+suffix,{requireManager:async()=>actor(),readProjection:async()=>{reads++;return projection();}}),null);
  assert.equal(await loadTaskReview(ID,{requireManager:async()=>actor({id:ACTOR+suffix}),readProjection:async()=>{reads++;return projection();}}),null);assert.equal(reads,0);
 }
});
