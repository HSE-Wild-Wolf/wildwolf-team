import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {PGlite} from '@electric-sql/pglite';
import {voiceRequests,type VoiceRequestInput} from '../lib/ww-ai-voice-request';
import * as sourceModule from '../lib/recorded-voice-task-review-projection';
import type {RecordedVoiceTaskReview} from '../lib/recorded-voice-task-review';

type Data=Record<string,unknown>;
type Sql={text:string;values:unknown[];strings:readonly string[]};
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',EVIDENCE='2d5759b7-f23c-43a2-8574-f45becf4316b',TYPED='4f3e5172-096e-4ae6-a9db-a21774661abb',ACTOR='manager-a',OTHER='manager-b';
const TEXT='  Exact ASR <script>source()</script> & español 😀\nNo inferred Task fields.  ',NOW=Date.parse('2026-12-15T13:14:15.123Z');
const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const file=fileURLToPath(new URL('../lib/recorded-voice-task-review-native.ts',import.meta.url)),from=createRequire(file),ts=from('typescript') as typeof import('typescript');
const code=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const runtime=from('@prisma/client/runtime/client') as {sqltag:(parts:readonly string[],...values:unknown[])=>Sql};
const oldFetch=globalThis.fetch;let network=0,syntheticAsr=0;globalThis.fetch=async()=>{network++;throw Error('No native wrapper transport or private audio fetch');};
function wav(){const b=Buffer.alloc(44);b.write('RIFF',0);b.writeUInt32LE(36,4);b.write('WAVE',8);b.write('fmt ',12);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);return b;}
const db=new PGlite(),ready=(async()=>{
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY)');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot'])await db.exec(readFileSync(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 await db.query('INSERT INTO "User"(id) VALUES($1),($2)',[ACTOR,OTHER]);
 const database={query:(sql:string,args:unknown[]=[])=>db.query<Data>(sql,args)},transaction=async<T>(run:(connection:typeof database)=>Promise<T>)=>{await db.exec('BEGIN');try{const value=await run(database);await db.exec('COMMIT');return value;}catch(error){await db.exec('ROLLBACK');throw error;}};
 const bytes=wav(),sessionHash=sha('SYNTHETIC-OLD-OPS-SESSION'),input:VoiceRequestInput={requestId:ID,evidenceId:EVIDENCE,actorId:ACTOR,sessionHash,entityType:'general',entityId:'warehouse',route:null,isTest:false,dispatchAuthority:false,targetOrderId:null};
 const producer=voiceRequests({database,transaction,now:()=>NOW,transcribe:async(actual,mime)=>{syntheticAsr++;assert.deepEqual(actual,bytes);assert.equal(mime,'audio/wav');return TEXT;}}),binding=await producer.reserve(input);
 await db.query("INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,upload_status,is_test) VALUES($1,'general','warehouse',$2,'audio','audio/wav','NEVER-RETURN-AUDIO-NAME.wav',$3,$4,'uploaded',false)",[EVIDENCE,ACTOR,bytes.length,sha(bytes)]);
 await db.query('INSERT INTO ww_ai_chunks(evidence_id,seq,data,sha256) VALUES($1,0,$2,$3)',[EVIDENCE,bytes,sha(bytes)]);
 const canonical=await producer.finish({requestId:ID,actorId:ACTOR,sessionHash},NOW+45000);
 for(const [action,details]of [
  ['voice_request_assist_started',{evidenceId:EVIDENCE,sourceHash:canonical.sourceHash,transcriptHash:canonical.transcriptHash,expiresAt:binding.expiresAt}],
  ['assist_caller_bound',{mode:'voice_copy_capable',sessionHash,shippingRoute:null,dispatchAuthority:false,voiceSource:{evidenceId:EVIDENCE,sourceHash:canonical.sourceHash,transcriptHash:canonical.transcriptHash,targetOrderId:null}}],
 ] as Array<[string,Data]>)await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',[ACTOR,action,ID,JSON.stringify(details)]);
 await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,reply,state,is_test,created_at) VALUES($1,$2,'general','warehouse',$3,'NEVER-RETURN-REPLY','complete',false,$4::timestamptz)",[ID,ACTOR,TEXT,new Date(NOW).toISOString()]);
 await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test) VALUES($1,$2,'general','warehouse','Typed request','complete',false)",[TYPED,ACTOR]);
 await db.query("INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,'assist_caller_bound',$2,'{\"mode\":\"copy_capable\"}')",[ACTOR,TYPED]);
 const selected=await db.query<{projection:Data}>(sourceModule.RECORDED_VOICE_TASK_REVIEW_SQL,[ID,ACTOR]);assert.equal(selected.rows.length,1);return selected.rows[0].projection;
})();
after(async()=>{await ready;await db.close();globalThis.fetch=oldFetch;assert.equal(network,0);});
function user(changes:Data={}):Data{return{id:ACTOR,name:'NEVER-RETURN-NAME',role:'MANAGER',active:true,preferredLang:'EN',email:'NEVER-RETURN-EMAIL',departmentId:'NEVER-RETURN-DEPARTMENT',...changes};}
type Options={user?:Data;authError?:Error;authGate?:Promise<Data>;query?:(sql:Sql)=>Promise<unknown>;constant?:string;sentSQL?:string;driveBinder?:boolean};
async function fixture(options:Options={}){
 const projection=await ready;let current=options.user??user(),forbidden=0;
 const events:string[]=[],roles:string[][]=[],queries:Array<{text:string;values:unknown[];strings:readonly string[]}>=[];
 const query=async(sql:Sql)=>{events.push('query');queries.push({text:sql.text,values:[...sql.values],strings:[...sql.strings]});return options.query?options.query(sql):[{projection}];};
 const appDb=new Proxy({$queryRaw:query},{get(target,key){if(key==='$queryRaw')return target.$queryRaw;forbidden++;throw Error('Forbidden app DB '+String(key));}});
 const prisma=new Proxy({sql:runtime.sqltag},{get(target,key){if(key==='sql')return target.sql;forbidden++;throw Error('Forbidden Prisma '+String(key));}});
 const constant=options.constant??sourceModule.RECORDED_VOICE_TASK_REVIEW_SQL;
 const projectionModule={RECORDED_VOICE_TASK_REVIEW_SQL:constant,
  loadRecordedVoiceTaskReview:(id:unknown,deps:sourceModule.RecordedVoiceTaskReviewDependencies)=>sourceModule.loadRecordedVoiceTaskReview(id,options.driveBinder?{
   requireManager:deps.requireManager,
   // Only malformed-binder cases alter a trusted dependency statement. Normal
   // cases call the actual source loader/query unchanged with real Prisma.sql.
   query:(_sql:string,parameters:readonly[string,string])=>deps.query(options.sentSQL??constant,parameters),
  }:deps)};
 const mocks:Record<string,unknown>={'server-only':{},'@/lib/generated/prisma/client':{Prisma:prisma},'@/lib/db':{db:appDb},
  '@/lib/auth':{MANAGER_ROLES:['ADMIN','MANAGER'],requireRole:async(allowed:string[])=>{events.push('auth');roles.push([...allowed]);if(options.authError)throw options.authError;return options.authGate??current;}},
  './recorded-voice-task-review-projection':projectionModule};
 const loaded={exports:{} as Record<string,unknown>},evaluate=vm.runInThisContext('(function(module,exports,require){'+code+'})',{filename:file}) as (loaded:unknown,exports:unknown,require:(name:string)=>unknown)=>void;
 evaluate(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Unexpected real import '+name);return mocks[name];});
 return{load:loaded.exports.loadNativeRecordedVoiceTaskReview as (id:unknown)=>Promise<RecordedVoiceTaskReview|null>,exports:loaded.exports,events,roles,queries,setUser(value:Data){current=value;},get forbidden(){return forbidden;}};
}
test('actual wrapper import has no native auth/app DB effects and exposes only its async read',async()=>{
 const f=await fixture();assert.deepEqual(f.events,[]);assert.equal(f.queries.length,0);assert.equal(f.forbidden,0);assert.deepEqual(Object.keys(f.exports),['loadNativeRecordedVoiceTaskReview']);assert.equal(f.load.constructor.name,'AsyncFunction');
});
test('actual wrapper uses real Prisma.sql/fixed text with two bound values and projects only four native fields',async()=>{
 for(const role of ['ADMIN','MANAGER'])for(const preferredLang of ['EN','ES']){
  let privateReads=0;const full=user({role,preferredLang});for(const key of ['name','email','departmentId','pinHash','privateRelation'])Object.defineProperty(full,key,{get(){privateReads++;throw Error('Private User field');}});
  const f=await fixture({user:full}),view=await f.load(ID.toUpperCase());assert.ok(view);assert.equal(view.kind,'recorded_voice_task_review');assert.equal(view.creationEnabled,false);assert.equal(view.source.transcript.text,TEXT);assert.equal(view.interfaceLanguage,preferredLang==='ES'?'es':'en');
  assert.equal(privateReads,0);assert.doesNotMatch(JSON.stringify(view),/NEVER-RETURN|sessionHash|shippingRoute|dispatchAuthority|targetOrderId/);assert.deepEqual(f.events,['auth','query']);assert.deepEqual(f.roles,[['ADMIN','MANAGER']]);
  assert.equal(f.queries[0].text,sourceModule.RECORDED_VOICE_TASK_REVIEW_SQL);assert.deepEqual(f.queries[0].values,[ID,ACTOR]);assert.equal(f.queries[0].strings.length,3);assert.equal(f.queries[0].text.includes(ID),false);assert.equal(f.queries[0].text.includes(ACTOR),false);assert.equal(f.forbidden,0);
 }
});
test('actual wrapper and Prisma-array normalization compose with one real migrated local voice source',async()=>{
 const f=await fixture({query:async sql=>(await db.query(sql.text,[...sql.values])).rows}),asrBefore=syntheticAsr;
 const first=await f.load(ID);assert.ok(first);assert.equal(first.source.originalAudio.evidenceId,EVIDENCE);assert.equal(first.source.transcript.sha256,sha(TEXT));assert.equal(first.creationEnabled,false);
 f.setUser(user({preferredLang:'ES'}));const es=await f.load(ID);assert.ok(es);assert.equal(es.interfaceLanguage,'es');assert.equal(es.source.transcript.text,TEXT);
 f.setUser(user({id:OTHER}));assert.equal(await f.load(ID),null);assert.deepEqual(f.queries.at(-1)?.values,[ID,OTHER]);f.setUser(user());
 assert.equal(await f.load(TYPED),null,'a typed source cannot fall back through voice wrapper');
 await db.query("INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,'voice_request_aborted',$2,'{}')",[OTHER,ID.toUpperCase()]);
 assert.equal(await f.load(ID),null);assert.equal(first.source.transcript.text,TEXT);assert.equal(syntheticAsr,asrBefore);assert.equal(asrBefore,1);assert.equal(f.forbidden,0);
 assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_name='Task'")).rows.length,0);
});
test('native auth and redirect errors propagate before even invalid ID handling or app query',async()=>{
 let coerced=0;
 for(const failure of [Error('Native role denied'),Object.assign(Error('Native login'),{digest:'NEXT_REDIRECT;synthetic'})])for(const id of [ID,null,{toString(){coerced++;throw Error('No coercion');}}]){
  const f=await fixture({authError:failure});await assert.rejects(f.load(id),error=>error===failure);assert.deepEqual(f.events,['auth']);assert.equal(f.queries.length,0);assert.equal(f.forbidden,0);
 }
 assert.equal(coerced,0);
});
test('native role resolver is awaited and invalid current actor fields cannot become default authority',async()=>{
 let release!:(value:Data)=>void;const gate=new Promise<Data>(resolve=>{release=resolve;}),f=await fixture({authGate:gate}),pending=f.load(ID);
 assert.deepEqual(f.events,['auth']);assert.equal(f.queries.length,0);release(user());assert.ok(await pending);assert.deepEqual(f.events,['auth','query']);
 for(const changes of [{role:'EMPLOYEE'},{role:'manager'},{active:false},{active:undefined},{preferredLang:'FR'},{preferredLang:undefined},{id:undefined},{id:"x' OR 1=1 --"},{id:'ww-ai-verification-native'}]){
  const denied=await fixture({user:user(changes)});assert.equal(await denied.load(ID),null);assert.deepEqual(denied.events,['auth']);assert.equal(denied.queries.length,0);assert.equal(denied.forbidden,0);
 }
});
test('invalid IDs still authorize first and uppercase is canonicalized only by actual outer loader',async()=>{
 const f=await fixture();for(const id of [null,undefined,42,'',[],ID+'\n',ID+'?actor=other',Object(ID)])assert.equal(await f.load(id),null);
 assert.equal(f.queries.length,0);assert.equal(f.roles.length,8);assert.ok(await f.load(ID.toUpperCase()));assert.deepEqual(f.queries[0].values,[ID,ACTOR]);
});
test('each call rereads current native identity and source; no wrapper eligibility cache',async()=>{
 const projection=await ready;let rows:unknown=[{projection}];const f=await fixture({query:async()=>rows}),first=await f.load(ID);assert.ok(first);
 f.setUser(user({role:'EMPLOYEE'}));assert.equal(await f.load(ID),null);assert.equal(f.queries.length,1);f.setUser(user());rows=[];assert.equal(await f.load(ID),null);assert.equal(f.roles.length,3);assert.equal(f.queries.length,2);assert.equal(first.source.transcript.text,TEXT);
});
test('raw array envelope and one minimal row are required; driver/source mismatch never falls back',async()=>{
 const projection=await ready,wrong=structuredClone(projection);(wrong.source as Data).actor_id=OTHER;
 for(const value of [null,{}, {rows:[{projection}]},[],[{projection},{projection}],[{projection:null}],[{projection,extra:true}],[{projection:wrong}]]){
  const f=await fixture({query:async()=>value});assert.equal(await f.load(ID),null);assert.equal(f.queries.length,1);assert.equal(f.forbidden,0);
 }
});
test('database failure is source-null without retry while native authorization errors remain separate',async()=>{
 for(const failure of [Error('Private permission details'),Object.assign(Error('Private timeout'),{name:'TimeoutError'}),Error('Connection unavailable')]){
  const f=await fixture({query:async()=>{throw failure;}});assert.equal(await f.load(ID),null);assert.deepEqual(f.events,['auth','query']);assert.equal(f.queries.length,1);assert.equal(f.forbidden,0);
 }
});
test('trusted binder seam rejects different statements and malformed numeric marker layouts before app DB',async()=>{
 const original=sourceModule.RECORDED_VOICE_TASK_REVIEW_SQL,identity=await fixture({driveBinder:true,sentSQL:original+' '});
 assert.equal(await identity.load(ID),null);assert.deepEqual(identity.events,['auth']);assert.equal(identity.queries.length,0);
 for(const constant of ['SELECT $2::text,$1::uuid',original.replace('$2','$1'),original.replace('$1','$0'),original.replace('$2','$3'),original.replace('$1','$10'),original.replace('$2','$20'),original.replace('$2','actor'),original+' /* $1 */']){
  const f=await fixture({driveBinder:true,constant});assert.equal(await f.load(ID),null);assert.deepEqual(f.events,['auth']);assert.equal(f.queries.length,0);assert.equal(f.forbidden,0);
 }
});
