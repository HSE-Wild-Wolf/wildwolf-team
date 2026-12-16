import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {voiceRequests,type VoiceRequestInput} from '../lib/ww-ai-voice-request';
import {buildRecordedVoiceTaskReview} from '../lib/recorded-voice-task-review';
import {RECORDED_VOICE_TASK_REVIEW_SQL,loadRecordedVoiceTaskReview} from '../lib/recorded-voice-task-review-projection';
import {createTaskReviewProjectionReader} from '../lib/task-review-projection';
import {loadTaskReview} from '../lib/task-review-source';

type Data=Record<string,unknown>;
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',EVIDENCE='2d5759b7-f23c-43a2-8574-f45becf4316b',OTHER='4f3e5172-096e-4ae6-a9db-a21774661abb',ACTOR='manager-a',OTHER_ACTOR='manager-b';
const NOW=Date.parse('2026-12-15T13:14:15.123Z'),TEXT='  Exact ASR <script>untrusted()</script> & español 😀\nReview only; no inferred task target.  ';
const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex'),SESSION=sha('SYNTHETIC-OLD-OPS-SESSION-NEVER-NATIVE-AUTH');
const REQUIRED=['voice_request_reserved','voice_request_transcription_started','voice_request_transcribed','voice_request_assist_started','assist_caller_bound'];
const manager=(changes:Data={})=>({id:ACTOR,role:'MANAGER',active:true,preferredLang:'ES',...changes});
function wav(){const b=Buffer.alloc(44);b.write('RIFF',0);b.writeUInt32LE(36,4);b.write('WAVE',8);b.write('fmt ',12);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);return b;}
const oldFetch=globalThis.fetch;let network=0;globalThis.fetch=async()=>{network++;throw Error('No provider or private audio transport in recorded review tests');};
const db=new PGlite(),ready=(async()=>{
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY)');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot'])await db.exec(readFileSync(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 await db.query('INSERT INTO "User"(id) VALUES($1),($2)',[ACTOR,OTHER_ACTOR]);
})();
after(async()=>{await ready;await db.close();globalThis.fetch=oldFetch;assert.equal(network,0);});
async function fixture(){
 await ready;const calls:Array<{sql:string;parameters:readonly[string,string]}>=[],events:string[]=[];let asr=0,now=NOW;
 const database={query:(sql:string,args:unknown[]=[])=>db.query<Data>(sql,args)};
 const transaction=async<T>(run:(connection:typeof database)=>Promise<T>)=>{await db.exec('BEGIN');try{const result=await run(database);await db.exec('COMMIT');return result;}catch(error){await db.exec('ROLLBACK');throw error;}};
 const input:VoiceRequestInput={requestId:ID,evidenceId:EVIDENCE,actorId:ACTOR,sessionHash:SESSION,entityType:'general',entityId:'warehouse',route:null,isTest:false,dispatchAuthority:false,targetOrderId:null};
 const bytes=wav(),producer=voiceRequests({database,transaction,now:()=>now,transcribe:async(actual,mime,name)=>{asr++;assert.deepEqual(actual,bytes);assert.equal(mime,'audio/wav');assert.equal(name,'voice.wav');return TEXT;}});
 const audit=async(action:string,details:unknown,changes:Data={})=>{await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details,created_at) VALUES($1,$2,$3,$4::jsonb,$5::timestamptz)',[changes.actor_id??ACTOR,action,changes.entity_id??ID,JSON.stringify(details),new Date(now).toISOString()]);};
 const valid=async()=>{
  await db.exec('TRUNCATE ww_ai_live_delegations,ww_ai_live_events,ww_ai_live_sessions,ww_ai_audit,ww_ai_chat_requests,ww_ai_evidence RESTART IDENTITY CASCADE');now=NOW;
  const binding=await producer.reserve(input);
  await db.query("INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,note,upload_status,uploaded_at,context_snapshot,is_test,created_at) VALUES($1,'general','warehouse',$2,'audio','audio/wav','NEVER-RETURN-FILENAME.wav',$3,$4,'NEVER-RETURN-NOTE','uploaded',$5,'{}',false,$5)",[EVIDENCE,ACTOR,bytes.length,sha(bytes),new Date(NOW).toISOString()]);
  await db.query('INSERT INTO ww_ai_chunks(evidence_id,seq,data,sha256) VALUES($1,0,$2,$3)',[EVIDENCE,bytes,sha(bytes)]);
  now+=1000;const canonical=await producer.finish({requestId:ID,actorId:ACTOR,sessionHash:SESSION},now+45000);
  await db.query('UPDATE ww_ai_audit SET created_at=$2::timestamptz WHERE action=$1',['voice_request_reserved',binding.createdAt]);
  await db.query("UPDATE ww_ai_audit SET created_at=$1::timestamptz WHERE action IN ('voice_request_transcription_started','voice_request_transcribed')",[new Date(now).toISOString()]);
  now+=500;
  await audit('voice_request_assist_started',{evidenceId:EVIDENCE,sourceHash:canonical.sourceHash,transcriptHash:canonical.transcriptHash,expiresAt:binding.expiresAt});
  await audit('assist_caller_bound',{mode:'voice_copy_capable',shippingRoute:null,sessionHash:SESSION,dispatchAuthority:false,voiceSource:{evidenceId:EVIDENCE,sourceHash:canonical.sourceHash,transcriptHash:canonical.transcriptHash,targetOrderId:null}});
  await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,reply,state,is_test,created_at) VALUES($1,$2,'general','warehouse',$3,'NEVER-RETURN-MODEL-REPLY','complete',false,$4::timestamptz)",[ID,ACTOR,TEXT,new Date(now).toISOString()]);
  await db.query("UPDATE ww_ai_evidence SET summary='NEVER-RETURN-SUMMARY',analysis=$2::jsonb WHERE id=$1",[EVIDENCE,JSON.stringify({translatedTranscript:'NEVER-RETURN-TRANSLATION',employeeReply:'NEVER-RETURN-ARCHIVE-REPLY'})]);
  calls.length=0;events.length=0;return {binding,canonical};
 };
 const query=async(sql:string,parameters:readonly[string,string])=>{events.push('query');calls.push({sql,parameters:[...parameters] as [string,string]});assert.equal(sql,RECORDED_VOICE_TASK_REVIEW_SQL);return db.query(sql,[...parameters]);};
 const load=(id:unknown=ID,actor:unknown=manager())=>loadRecordedVoiceTaskReview(id,{requireManager:async()=>{events.push('auth');return actor;},query});
 const projection=async()=>{const r=await db.query<{projection:unknown}>(RECORDED_VOICE_TASK_REVIEW_SQL,[ID,ACTOR]);return r.rows[0]?.projection??null;};
 const event=async(action:string)=>{const r=await db.query<{actor_id:string;details:unknown}>('SELECT actor_id,details FROM ww_ai_audit WHERE action=$1 AND lower(entity_id)=$2 ORDER BY id',[action,ID]);assert.equal(r.rows.length,1);return r.rows[0];};
 const replaceEvent=async(action:string,details:unknown)=>db.query('UPDATE ww_ai_audit SET details=$2::jsonb WHERE action=$1 AND lower(entity_id)=$3',[action,JSON.stringify(details),ID]);
 const patchEvent=async(action:string,changes:Data)=>{const original=await event(action);await replaceEvent(action,{...(original.details as Data),...changes});};
 const live=async(kind:'evidence'|'delegation',state:string)=>{
  const session=randomUUID();await db.query("INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,state,context_snapshot,expires_at) VALUES($1,$2,'general','warehouse',$3,false,'en','synthetic',$4,'{}',now()+interval '1 day')",[session,OTHER_ACTOR,kind==='evidence'?EVIDENCE:OTHER,state]);
  if(kind==='delegation')await db.query("INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text,state) VALUES($1,'synthetic',$2,1,'NEVER-RETURN-LIVE-TEXT',$3)",[session,ID,state]);
 };
 return {valid,load,projection,event,audit,patchEvent,replaceEvent,live,calls,events,query,input,bytes,get asr(){return asr;}};
}
function record(value:unknown):Data{assert.ok(value&&typeof value==='object');return value as Data;}


test('actual producer ordinary voice/no order yields exact minimal immutable review under the fixed migrated SQL',async()=>{
 const f=await fixture(),seed=await f.valid(),beforeAsr=f.asr;
 assert.equal(seed.binding.dispatchAuthority,false);assert.equal(seed.binding.targetOrderId,null);assert.equal(seed.binding.route,null);
 assert.doesNotMatch(RECORDED_VOICE_TASK_REVIEW_SQL,/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP)\b/i);
 assert.doesNotMatch(RECORDED_VOICE_TASK_REVIEW_SQL,/ww_ai_chunks|ww_ai_frames/i);
 const projection=await f.projection();assert.ok(projection);assert.doesNotMatch(JSON.stringify(projection),/NEVER-RETURN|sessionHash|shippingRoute|dispatchAuthority|targetOrderId/);assert.equal(JSON.stringify(projection).includes(SESSION),false);
 const result=await f.load(ID.toUpperCase());assert.ok(result);
 assert.deepEqual(f.events,['auth','query']);assert.deepEqual(f.calls.map(c=>c.parameters),[[ID,ACTOR]]);
 assert.deepEqual(result,{version:1,kind:'recorded_voice_task_review',reviewOnly:true,creationEnabled:false,interfaceLanguage:'es',
  source:{chatRequestId:ID,actorId:ACTOR,entityType:'general',entityId:'warehouse',createdAt:new Date(NOW+1500).toISOString(),
   transcript:{text:TEXT,sha256:sha(TEXT),retainedAt:new Date(NOW+1000).toISOString()},originalAudio:{evidenceId:EVIDENCE,sha256:sha(f.bytes),mimeType:'audio/wav',byteLength:44}},
  proposed:{title:null,details:null,target:null,assignedToId:null,departmentId:null}});
 for(const object of [result,result.source,result.source.transcript,result.source.originalAudio,result.proposed])assert.equal(Object.isFrozen(object),true);
 assert.doesNotMatch(JSON.stringify(result),/NEVER-RETURN|bindingHash|sessionHash|shippingRoute|dispatchAuthority|targetOrderId|https:|playback|completedBy/);
 const english=await f.load(ID,manager({role:'ADMIN',preferredLang:'EN'}));assert.ok(english);assert.equal(english.interfaceLanguage,'en');assert.equal(english.source.transcript.text,TEXT);
 assert.equal(f.asr,beforeAsr,'A metadata read must not restart the synthetic ASR producer');
 assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_name='Task'")).rows.length,0);
});
test('each mandatory audit is required and any global duplicate is rejected before actor/details filtering',async()=>{
 const f=await fixture();
 for(const action of REQUIRED){
  await f.valid();await db.query('DELETE FROM ww_ai_audit WHERE action=$1 AND lower(entity_id)=$2',[action,ID]);assert.equal(await f.load(),null,'missing '+action);
  for(const contradictory of [false,true]){
   await f.valid();const original=await f.event(action);await f.audit(action,contradictory?null:original.details,{entity_id:ID.toUpperCase(),actor_id:contradictory?OTHER_ACTOR:ACTOR});
   assert.equal(await f.load(),null,'duplicate '+action+' crossactor='+contradictory);
  }
 }
});
test('single mismatched audit actor and malformed JSON for every chain event cannot satisfy provenance',async()=>{
 const f=await fixture();
 for(const action of REQUIRED){
  await f.valid();await db.query('UPDATE ww_ai_audit SET actor_id=$2 WHERE action=$1 AND lower(entity_id)=$3',[action,OTHER_ACTOR,ID]);assert.equal(await f.load(),null,action+' other actor');
  for(const value of [null,[],true,'not a record']){await f.valid();await f.replaceEvent(action,value);assert.equal(await f.load(),null,action+' malformed '+JSON.stringify(value));}
 }
});
test('UUID audit text case normalizes safely; unrelated/non-UUID audit text is ignored and reused evidence is global',async()=>{
 const f=await fixture();await f.valid();
 await db.query('UPDATE ww_ai_audit SET entity_id=upper(entity_id)');assert.ok(await f.load(ID.toUpperCase()));
 await f.audit('voice_request_reserved',{evidenceId:OTHER},{entity_id:'not-a-UUID',actor_id:OTHER_ACTOR});assert.ok(await f.load());
 await f.audit('voice_request_failed',{}, {entity_id:' '+ID,actor_id:OTHER_ACTOR});assert.ok(await f.load());
 for(const evidenceId of [EVIDENCE,EVIDENCE.toUpperCase()]){
  await f.valid();await f.audit('voice_request_reserved',{requestId:OTHER,evidenceId},{entity_id:OTHER,actor_id:OTHER_ACTOR});assert.equal(await f.load(),null);
 }
});
test('cancelled/failed events and any Live association deny even another actor or final historical state',async()=>{
 const f=await fixture();
 for(const action of ['voice_request_failed','voice_request_aborted']){await f.valid();await f.audit(action,null,{entity_id:ID.toUpperCase(),actor_id:OTHER_ACTOR});assert.equal(await f.load(),null);}
 for(const kind of ['evidence','delegation'] as const)for(const state of ['closed','failed']){
  await f.valid();await f.live(kind,state);assert.equal(await f.load(),null,kind+' '+state);
 }
});
test('source/evidence owner/context/test/completion and retained transcript mismatches fail without fallback or repair',async()=>{
 const f=await fixture();
 for(const [column,value]of [['actor_id',OTHER_ACTOR],['entity_id','different-context'],['state','pending'],['state','failed'],['is_test',true],['message','different exact ASR']] as Array<[string,unknown]>){
  await f.valid();await db.query('UPDATE ww_ai_chat_requests SET '+column+'=$1 WHERE id=$2',[value,ID]);assert.equal(await f.load(),null,'chat '+column);
 }
 for(const [column,value]of [['uploader_id',OTHER_ACTOR],['entity_id','different-context'],['is_test',true],['media_type','video'],['mime_type','audio/aac'],['upload_status','pending'],['processing_status','failed'],['processing_error','Synthetic interrupted original'],['transcript','Different retained ASR']] as Array<[string,unknown]>){
  await f.valid();await db.query('UPDATE ww_ai_evidence SET '+column+'=$1 WHERE id=$2',[value,EVIDENCE]);assert.equal(await f.load(),null,'evidence '+column);
  const retained=await db.query<Data>('SELECT '+column+' FROM ww_ai_evidence WHERE id=$1',[EVIDENCE]);assert.equal(retained.rows[0][column],value);
 }
 await f.valid();await db.query("DELETE FROM ww_ai_audit WHERE action LIKE 'voice_request_%'");assert.equal(await f.load(),null,'uploaded archive plus transcript is not an explicit recorded request');
});
test('binding/source/transcript/session mismatches and non-voice callers cannot be repaired by reply or translation',async()=>{
 const f=await fixture(),bad='0'.repeat(64);
 const cases:Array<[string,Data]>=[
  ['voice_request_reserved',{actorId:OTHER_ACTOR}],['voice_request_reserved',{requestId:OTHER}],['voice_request_reserved',{evidenceId:OTHER}],['voice_request_reserved',{isTest:true}],
  ['voice_request_transcription_started',{sourceHash:bad}],['voice_request_transcribed',{bindingHash:bad}],['voice_request_transcribed',{transcriptHash:bad}],
  ['voice_request_assist_started',{sourceHash:bad}],['voice_request_assist_started',{transcriptHash:bad}],['voice_request_assist_started',{expiresAt:'2027-01-01T00:00:00.000Z'}],
  ['assist_caller_bound',{sessionHash:bad}],['assist_caller_bound',{mode:'copy_capable'}],['assist_caller_bound',{mode:'voice_read_only'}],
 ];
 for(const [action,changes]of cases){await f.valid();await f.patchEvent(action,changes);assert.equal(await f.load(),null,action+' '+Object.keys(changes).join());}
 for(const voiceSource of [null,false,[],{}, {evidenceId:EVIDENCE,sourceHash:sha(wav()),transcriptHash:sha(TEXT),extra:'untrusted'}]){
  await f.valid();await f.patchEvent('assist_caller_bound',{voiceSource});assert.equal(await f.load(),null);
 }
});
test('legacy three-field caller voiceSource is accepted but review remains distinct from the unchanged typed boundary',async()=>{
 const f=await fixture();await f.valid();const original=record((await f.event('assist_caller_bound')).details),voice=record(original.voiceSource);delete voice.targetOrderId;await f.replaceEvent('assist_caller_bound',original);
 const view=await f.load();assert.ok(view);assert.equal(view.creationEnabled,false);assert.equal(view.kind,'recorded_voice_task_review');
 const reader=createTaskReviewProjectionReader({query:(sql,parameters)=>db.query(sql,[...parameters])});assert.equal(await loadTaskReview(ID,{requireManager:async()=>manager(),readProjection:reader}),null);
 await f.patchEvent('assist_caller_bound',{mode:'copy_capable',voiceSource:null});assert.equal(await loadTaskReview(ID,{requireManager:async()=>manager(),readProjection:reader}),null,'reservation cannot be hidden by changing caller mode');
});
test('pure builder rejects malformed consistent text, bounded audio metadata, dates and provenance flags',async()=>{
 const f=await fixture();await f.valid();const base=record(await f.projection());
 const mutate=(group:string,key:string,value:unknown)=>{const p=structuredClone(base);record(p[group])[key]=value;assert.equal(buildRecordedVoiceTaskReview(p,manager()),null,group+'.'+key);};
 for(const key of Object.keys(record(base.counts)))for(const value of [0,2,'1',null])mutate('counts',key,value);
 for(const key of Object.keys(record(base.checks)))mutate('checks',key,key==='sessionMatches'?false:true);
 for(const [group,key,value]of [
  ['source','id',ID.toUpperCase()],['source','created_at','2026-02-30T00:00:00.000Z'],['source','actor_id',OTHER_ACTOR],['source','entity_type','archive'],
  ['reservation','createdAt','2026-12-15T13:14:15Z'],['reservation','expiresAt','2026-12-15T13:14:15.123Z'],['reservation','version',2],
  ['transcriptionStarted','version',2],['transcriptionStarted','bindingHash','not-a-hash'],['transcribed','transcribedAt','2026-12-15 13:14:16Z'],['transcribed','version',2],
  ['evidence','byte_length',0],['evidence','byte_length',12582913],['evidence','byte_length','44'],['evidence','byte_length',44.5],['evidence','mime_type','audio/aac'],['evidence','sha256','A'.repeat(64)],
  ['callerBinding','mode','read_only'],
 ] as Array<[string,string,unknown]>)mutate(group,key,value);
 for(const text of ['  ','x'.repeat(12001),'bad\0text','bad\ud800text']){
  const p=structuredClone(base),digest=sha(text);record(p.source).message=text;record(p.transcribed).message=text;record(p.evidence).transcript=text;record(p.transcribed).transcriptHash=digest;record(p.assistStarted).transcriptHash=digest;record(record(p.callerBinding).voiceSource).transcriptHash=digest;
  assert.equal(buildRecordedVoiceTaskReview(p,manager()),null);
 }
});
test('pure minimal own-data shape rejects every missing/extra/accessor boundary and proxies without getter execution',async()=>{
 const f=await fixture();await f.valid();const base=record(await f.projection());let traps=0;
 const pick=(p:Data,name:string):Data=>name==='root'?p:name==='voiceSource'?record(record(p.callerBinding).voiceSource):record(p[name]);
 for(const group of ['root',...Object.keys(base),'voiceSource']){
  for(const key of Object.keys(pick(base,group))){
   const missing=structuredClone(base);delete pick(missing,group)[key];assert.equal(buildRecordedVoiceTaskReview(missing,manager()),null);
   const accessor=structuredClone(base);Object.defineProperty(pick(accessor,group),key,{get(){traps++;throw Error('Selected getter');}});assert.equal(buildRecordedVoiceTaskReview(accessor,manager()),null);
  }
  for(const key of ['extra',Symbol('extra')]){const p=structuredClone(base);Object.defineProperty(pick(p,group),key,{get(){traps++;throw Error('Extra getter');}});assert.equal(buildRecordedVoiceTaskReview(p,manager()),null);}
  const p=structuredClone(base),handler={get(){traps++;throw Error('Proxy get');},getPrototypeOf(){traps++;throw Error('Proxy prototype');},ownKeys(){traps++;throw Error('Proxy keys');}},proxy=new Proxy(pick(p,group),handler);
  if(group==='root')assert.equal(buildRecordedVoiceTaskReview(proxy,manager()),null);else if(group==='voiceSource'){record(p.callerBinding).voiceSource=proxy;assert.equal(buildRecordedVoiceTaskReview(p,manager()),null);}else{p[group]=proxy;assert.equal(buildRecordedVoiceTaskReview(p,manager()),null);}
 }
 assert.equal(buildRecordedVoiceTaskReview(Object.create(null),manager()),null);assert.equal(traps,0);
});
test('auth is first even for invalid ID; auth exceptions propagate and malformed/native nonmanager actors query zero',async()=>{
 let queries=0,authCalls=0;const query=async()=>{queries++;return {rows:[]};},failure=new Error('Native requireRole redirect/denial');
 await assert.rejects(loadRecordedVoiceTaskReview(null,{requireManager:async()=>{authCalls++;throw failure;},query}),error=>error===failure);assert.equal(authCalls,1);assert.equal(queries,0);
 for(const id of [null,undefined,42,'',ID+'\n',Object(ID)]){
  assert.equal(await loadRecordedVoiceTaskReview(id,{requireManager:async()=>{authCalls++;return manager();},query}),null);
 }
 for(const actor of [null,{},manager({role:'EMPLOYEE'}),manager({active:false}),manager({id:'ww-ai-verification-a'}),manager({preferredLang:'es'}),{...manager(),private:'not projected'}]){
  assert.equal(await loadRecordedVoiceTaskReview(ID,{requireManager:async()=>{authCalls++;return actor;},query}),null);
 }
 assert.equal(queries,0);assert.equal(authCalls,14);
 let release!:(value:unknown)=>void,awaitedQueries=0;const auth=new Promise<unknown>(resolve=>{release=resolve;});
 const pending=loadRecordedVoiceTaskReview(ID,{requireManager:async()=>auth,query:async()=>{awaitedQueries++;return {rows:[]};}});
 assert.equal(awaitedQueries,0);release(manager());assert.equal(await pending,null);assert.equal(awaitedQueries,1);
});
test('loader validates driver boundaries and exact returned request without retry; received getters/proxies stay inert',async()=>{
 const f=await fixture();await f.valid();const p=record(await f.projection()),valid={rows:[{projection:p}],fields:[],rowCount:1};let queries=0,traps=0;
 const run=(value:unknown)=>loadRecordedVoiceTaskReview(ID,{requireManager:async()=>manager(),query:async()=>{queries++;return value;}});
 assert.ok(await run(valid));
 for(const value of [null,[],{}, {rows:[]},{rows:null},{rows:[{projection:p},{projection:p}]},{rows:[null]},{rows:[{projection:p,extra:true}]},{rows:[{projection:null}]}])assert.equal(await run(value),null);
 const wrong=structuredClone(p);record(wrong.source).id=OTHER;record(wrong.reservation).requestId=OTHER;assert.ok(buildRecordedVoiceTaskReview(wrong,manager()));assert.equal(await run({rows:[{projection:wrong}]}),null);
 const getter=()=>{traps++;throw Error('Driver getter');},outer={};Object.defineProperty(outer,'rows',{get:getter});const row={};Object.defineProperty(row,'projection',{get:getter});const array:unknown[]=[];Object.defineProperty(array,'0',{get:getter});array.length=1;
 const handler={get(target:object,key:PropertyKey){return key==='then'?Reflect.get(target,key):getter();},getPrototypeOf:getter,ownKeys:getter,getOwnPropertyDescriptor:getter};
 for(const value of [outer,{rows:[row]},{rows:array},new Proxy(valid,handler),{rows:new Proxy([{projection:p}],handler)},{rows:[new Proxy({projection:p},handler)]},{rows:[{projection:new Proxy(p,handler)}]}])assert.equal(await run(value),null);
 assert.equal(traps,0);assert.ok(queries>0);
});
test('query failures become null only after fresh authorization and are never retried or leaked',async()=>{
 for(const failure of [new Error('Private permission failure'),Object.assign(Error('Private timeout'),{name:'TimeoutError'}),Object.assign(Error('Missing migration'),{code:'42P01'})]){
  const events:string[]=[];assert.equal(await loadRecordedVoiceTaskReview(ID,{requireManager:async()=>{events.push('auth');return manager();},query:async()=>{events.push('query');throw failure;}}),null);assert.deepEqual(events,['auth','query']);
 }
});
test('fresh repeated reads do not cache eligibility or mutate prior snapshots; historical completion does not restart voice',async()=>{
 const f=await fixture();await f.valid();const beforeAsr=f.asr,first=await f.load();assert.ok(first);
 await f.audit('voice_request_aborted',{}, {actor_id:OTHER_ACTOR});assert.equal(await f.load(),null);assert.equal(first.source.transcript.text,TEXT);assert.equal(first.creationEnabled,false);assert.equal(f.asr,beforeAsr);
 assert.equal(f.calls.length,2);
});
