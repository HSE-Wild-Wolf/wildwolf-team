import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import vm from 'node:vm';
import {PGlite} from '@electric-sql/pglite';
import {voiceRequests,type VoiceRequestInput} from '../lib/ww-ai-voice-request';
import * as projection from '../lib/recorded-voice-task-review-projection';
import * as references from '../lib/recorded-voice-task-submission-reference';
import * as original from '../lib/ww-ai-original-audio';
import * as rules from '../lib/ww-ai-rules';

type Data=Record<string,unknown>;
type Sql={text:string;values:unknown[]};
type Audio={requestId:string;evidenceId:string;mimeType:string;byteLength:number;sha256:string;bytes:Buffer};
type Loader=(id:unknown)=>Promise<Audio|null>;
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',EVIDENCE='2d5759b7-f23c-43a2-8574-f45becf4316b',ACTOR='manager-a',SECOND='manager-b';
const NOW=Date.parse('2026-12-15T13:14:15.123Z'),TEXT='Exact saved synthetic ASR; not inferred Task fields.',sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex'),ENDPOINT='https://native.example/tasks/voice-review/original?source='+ID;
const from=createRequire(import.meta.url),ts=from('typescript') as typeof import('typescript'),runtime=from('@prisma/client/runtime/client') as {sqltag:(parts:readonly string[],...values:unknown[])=>Sql};
function evaluate(path:string,mocks:Record<string,unknown>,fakeProcess:unknown=process){
 const filename=fileURLToPath(new URL('../'+path,import.meta.url)),code=ts.transpileModule(readFileSync(filename,'utf8'),{fileName:filename,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,loaded={exports:{} as Data};
 const run=vm.runInThisContext('(function(module,exports,require,process){'+code+'})',{filename}) as (module:unknown,exports:unknown,require:(name:string)=>unknown,process:unknown)=>void;
 run(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Unexpected real dependency '+name);return mocks[name];},fakeProcess);return loaded.exports;
}
function wav(size=44){const b=Buffer.alloc(size,17);b.write('RIFF',0);b.writeUInt32LE(size-8,4);b.write('WAVE',8);b.write('fmt ',12);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(size-44,40);return b;}
const parts=(bytes:Buffer)=>Array.from({length:Math.ceil(bytes.length/rules.CHUNK_BYTES)},(_,seq)=>({seq,data:bytes.subarray(seq*rules.CHUNK_BYTES,(seq+1)*rules.CHUNK_BYTES)}));
const descriptor=(bytes:Buffer,mimeType='audio/wav')=>({mimeType,byteLength:bytes.length,sha256:sha(bytes)});
const oldFetch=globalThis.fetch;let network=0,asr=0;globalThis.fetch=async()=>{network++;throw Error('No private recording/provider/network');};
const db=new PGlite(),BYTES=wav(3*1024*1024+44),ready=(async()=>{
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY)');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot'])await db.exec(readFileSync(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 await db.query('INSERT INTO "User"(id) VALUES($1),($2)',[ACTOR,SECOND]);
 const database={query:(sql:string,args:unknown[]=[])=>db.query<Data>(sql,args)},transaction=async<T>(run:(connection:typeof database)=>Promise<T>)=>{await db.exec('BEGIN');try{const value=await run(database);await db.exec('COMMIT');return value;}catch(error){await db.exec('ROLLBACK');throw error;}};
 const sessionHash=sha('SYNTHETIC-HISTORICAL-OPS-SESSION'),input:VoiceRequestInput={requestId:ID,evidenceId:EVIDENCE,actorId:ACTOR,sessionHash,entityType:'general',entityId:'warehouse',route:null,isTest:false,dispatchAuthority:false,targetOrderId:null};
 const producer=voiceRequests({database,transaction,now:()=>NOW,transcribe:async(actual,mime)=>{asr++;assert.deepEqual(actual,BYTES);assert.equal(mime,'audio/wav');return TEXT;}}),binding=await producer.reserve(input);
 await db.query("INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,upload_status,is_test) VALUES($1,'general','warehouse',$2,'audio','audio/wav','NEVER-RETURN.wav',$3,$4,'uploaded',false)",[EVIDENCE,ACTOR,BYTES.length,sha(BYTES)]);
 for(const row of parts(BYTES))await db.query('INSERT INTO ww_ai_chunks(evidence_id,seq,data,sha256) VALUES($1,$2,$3,$4)',[EVIDENCE,row.seq,row.data,sha(row.data)]);
 const canonical=await producer.finish({requestId:ID,actorId:ACTOR,sessionHash},NOW+45000);
 for(const [action,details]of [
  ['voice_request_assist_started',{evidenceId:EVIDENCE,sourceHash:canonical.sourceHash,transcriptHash:canonical.transcriptHash,expiresAt:binding.expiresAt}],
  ['assist_caller_bound',{mode:'voice_copy_capable',sessionHash,shippingRoute:null,dispatchAuthority:false,voiceSource:{evidenceId:EVIDENCE,sourceHash:canonical.sourceHash,transcriptHash:canonical.transcriptHash,targetOrderId:null}}],
 ] as Array<[string,Data]>)await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',[ACTOR,action,ID,JSON.stringify(details)]);
 await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,reply,state,is_test,created_at) VALUES($1,$2,'general','warehouse',$3,'NEVER-RETURN-REPLY','complete',false,$4)",[ID,ACTOR,TEXT,new Date(NOW).toISOString()]);
})();
after(async()=>{await ready;await db.close();globalThis.fetch=oldFetch;assert.equal(network,0);});
async function changed(run:()=>Promise<void>,test:()=>Promise<void>){await ready;await db.exec('BEGIN');try{await run();await test();}finally{await db.exec('ROLLBACK');}}
const user=(changes:Data={})=>({id:ACTOR,role:'MANAGER',active:true,preferredLang:'EN',...changes});
type Options={user?:unknown;authError?:Error;auth?:Data;beforeChunk?:()=>Promise<void>;query?:(sql:Sql,isSource:boolean)=>Promise<unknown>};
async function fixture(options:Options={}){
 await ready;let current:unknown=options.user??user(),forbidden=0;const events:string[]=[],queries:Sql[]=[];
 const query=async(sql:Sql)=>{const isSource=sql.text===projection.RECORDED_VOICE_TASK_REVIEW_SQL;events.push(isSource?'source':'chunks');queries.push({text:sql.text,values:[...sql.values]});assert.match(sql.text,/^\s*(?:WITH|SELECT)\b/);assert.doesNotMatch(sql.text,/\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/i);if(!isSource)await options.beforeChunk?.();return options.query?options.query(sql,isSource):(await db.query(sql.text,[...sql.values])).rows;};
 const database=new Proxy({$queryRaw:query},{get(target,key){if(key==='$queryRaw')return target.$queryRaw;forbidden++;throw Error('Forbidden DB '+String(key));}});
 const prisma=new Proxy({sql:runtime.sqltag},{get(target,key){if(key==='sql')return target.sql;forbidden++;throw Error('No unsafe Prisma '+String(key));}});
 const auth=options.auth??{MANAGER_ROLES:['ADMIN','MANAGER'],requireRole:async()=>{events.push('auth');if(options.authError)throw options.authError;return current;}};
 const native=evaluate('lib/recorded-voice-task-review-native.ts',{'server-only':{},'@/lib/generated/prisma/client':{Prisma:prisma},'@/lib/db':{db:database},'@/lib/auth':auth,'./recorded-voice-task-review-projection':projection});
 const audio=evaluate('lib/recorded-voice-task-audio-native.ts',{'server-only':{},'@/lib/generated/prisma/client':{Prisma:prisma},'@/lib/db':{db:database},'./recorded-voice-task-review-native':native,'./recorded-voice-task-submission-reference':references,'./ww-ai-original-audio':original});
 const route=evaluate('app/tasks/voice-review/original/route.ts',{'@/lib/recorded-voice-task-audio-native':audio,'@/lib/ww-ai-rules':rules});
 const load=audio.loadNativeRecordedVoiceTaskAudio as Loader,GET=route.GET as (req:Request)=>Promise<Response>,HEAD=route.HEAD as typeof GET;
 return{load,GET,HEAD,exports:audio,route,events,queries,setUser(value:unknown){current=value;},get forbidden(){return forbidden;},call(method='GET',range?:string,url=ENDPOINT,headers:Record<string,string>={}){return(method==='HEAD'?HEAD:GET)(new Request(url,{method,headers:{...headers,...(range?{range}:{})}}));}};
}

test('shared actual assembler accepts bounded supported MIME signatures and copies exact immutable bytes',()=>{
 for(const mime of ['audio/wav','audio/x-wav','audio/mp4','audio/x-m4a','audio/webm','audio/ogg','audio/mpeg']){
  const bytes=mime.endsWith('wav')?wav(rules.CHUNK_BYTES+44):Buffer.alloc(40);
  if(/mp4|m4a/.test(mime))bytes.write('ftyp',4);else if(mime.endsWith('webm'))Buffer.from([26,69,223,163]).copy(bytes);else if(mime.endsWith('ogg'))bytes.write('OggS');else if(mime.endsWith('mpeg'))bytes.write('ID3');
  const rows=parts(bytes),before=Buffer.from(bytes),value=original.assembleVerifiedOriginalAudio(descriptor(bytes,mime),rows);assert.deepEqual(value,bytes);assert.notEqual(value,bytes);assert.deepEqual(bytes,before);
 }
});
test('shared verifier fails closed for current hash/container/size/sequence corruption without repairing original',()=>{
 const bytes=wav(rules.CHUNK_BYTES+44),d=descriptor(bytes),rows=parts(bytes);
 for(const meta of [{...d,sha256:'0'.repeat(64)},{...d,mimeType:'audio/mp4'},{...d,mimeType:'audio/aac'},{...d,byteLength:0},{...d,byteLength:rules.MAX_BYTES+1},{...d,byteLength:'44'},{...d,byteLength:44.5},{...d,sha256:'A'.repeat(64)},null,{}])assert.equal(original.assembleVerifiedOriginalAudio(meta,rows),null);
 for(const value of [[],rows.slice(1),[rows[1],rows[0]],[rows[0],rows[0]],rows.map(r=>({...r,seq:r.seq+1})),[{seq:0,data:new Uint8Array()}],[{seq:0,data:Buffer.alloc(rules.CHUNK_BYTES+1)}],[{seq:0,data:'not bytes'}],[...rows,{seq:2,data:Buffer.from('extra')}],Array.from({length:25},(_,seq)=>({seq,data:Buffer.from('x')}))])assert.equal(original.assembleVerifiedOriginalAudio(d,value),null);
 const corrupted=Buffer.from(bytes);corrupted[20]^=1;assert.equal(original.assembleVerifiedOriginalAudio(d,parts(corrupted)),null);
 const wrongContainer=Buffer.alloc(44);assert.equal(original.assembleVerifiedOriginalAudio(descriptor(wrongContainer),parts(wrongContainer)),null);
});
test('shared verifier descriptor/array/row/byte proxy and selected accessor boundaries never execute hostile getters',()=>{
 let traps=0;const bytes=wav(),d=descriptor(bytes),rows=parts(bytes),get=()=>{traps++;throw Error('No accessor');};
 for(const key of Object.keys(d)){const meta={...d};Object.defineProperty(meta,key,{get});assert.equal(original.assembleVerifiedOriginalAudio(meta,rows),null);}
 for(const key of ['seq','data']){const row={...rows[0]};Object.defineProperty(row,key,{get});assert.equal(original.assembleVerifiedOriginalAudio(d,[row]),null);}
 const sparse:unknown[]=[];Object.defineProperty(sparse,0,{get});sparse.length=1;assert.equal(original.assembleVerifiedOriginalAudio(d,sparse),null);
 const handler={ownKeys:get,getPrototypeOf:get,get};for(const [meta,value]of [[new Proxy(d,handler),rows],[d,new Proxy(rows,handler)],[d,[new Proxy(rows[0],handler)]],[d,[{seq:0,data:new Proxy(bytes,handler)}]]])assert.equal(original.assembleVerifiedOriginalAudio(meta,value),null);
 assert.equal(original.assembleVerifiedOriginalAudio({...d,extra:true},rows),null);assert.equal(original.assembleVerifiedOriginalAudio(d,[{...rows[0],extra:true}]),null);assert.equal(traps,0);
});
test('native source+current metadata JOIN+shared verifier compose through actual Prisma.sql/PGlite with zero import or write effects',async()=>{
 const f=await fixture();assert.deepEqual(f.events,[]);assert.deepEqual(Object.keys(f.exports).sort(),['RECORDED_VOICE_TASK_AUDIO_SQL','loadNativeRecordedVoiceTaskAudio'].sort());const value=await f.load(ID.toUpperCase());assert.ok(value);assert.deepEqual(Object.keys(value).sort(),['requestId','evidenceId','mimeType','byteLength','sha256','bytes'].sort());assert.equal(value.requestId,ID);assert.equal(value.evidenceId,EVIDENCE);assert.deepEqual(value.bytes,BYTES);
 assert.deepEqual(f.events,['auth','source','chunks']);const q=f.queries[1];assert.match(q.text,/JOIN\s+ww_ai_evidence|FROM\s+ww_ai_evidence/i);assert.match(q.text,/LIMIT\s+25/i);assert.equal(q.values.length,7);assert.ok(q.values.includes(EVIDENCE));assert.ok(q.values.includes(ACTOR));assert.ok(q.values.includes(sha(BYTES)));assert.equal(q.text.includes(EVIDENCE),false);assert.equal(f.forbidden,0);assert.equal(asr,1);
});
test('native auth is fresh before malformed source IDs; denials/redirects remain auth and query/source failures never return bytes',async()=>{
 for(const error of [Error('Current native auth failed'),Object.assign(Error('Login'),{digest:'NEXT_REDIRECT;synthetic'})]){
  const f=await fixture({authError:error});for(const id of [ID,null,{}])await assert.rejects(f.load(id),e=>e===error);assert.deepEqual(f.events,['auth','auth','auth']);assert.equal(f.queries.length,0);
 }
 for(const current of [user({id:SECOND}),user({role:'EMPLOYEE'}),user({active:false})]){const f=await fixture({user:current});assert.equal(await f.load(ID),null);assert.equal(f.events.includes('chunks'),false);}
 const f=await fixture();for(const id of [null,undefined,'bad',ID+'\n',ID+'?evidenceId='+EVIDENCE])assert.equal(await f.load(id),null);assert.equal(f.events.filter(e=>e==='auth').length,5);assert.equal(f.queries.length,0);
 const fail=await fixture({query:async()=>{throw Error('Private database detail');}});assert.equal(await fail.load(ID),null);assert.equal(fail.events.includes('chunks'),false);
});
test('actual native source exclusions deny test/Live/failed/aborted/duplicate provenance before any byte query',async()=>{
 const mutations:Array<()=>Promise<unknown>>=[
  ()=>db.query('UPDATE ww_ai_chat_requests SET actor_id=$2 WHERE id=$1',[ID,SECOND]),
  ()=>db.query('UPDATE ww_ai_chat_requests SET is_test=true WHERE id=$1',[ID]),
  ()=>db.query("UPDATE ww_ai_chat_requests SET state='failed' WHERE id=$1",[ID]),
  ()=>db.query("UPDATE ww_ai_evidence SET processing_status='failed' WHERE id=$1",[EVIDENCE]),
  ()=>db.query("INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,'voice_request_aborted',$2,'{}')",[SECOND,ID.toUpperCase()]),
  ()=>db.query("INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) SELECT $2,action,upper(entity_id),details FROM ww_ai_audit WHERE action='assist_caller_bound' AND entity_id=$1",[ID,SECOND]),
  ()=>db.query("INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,state,context_snapshot,expires_at) VALUES($1,$2,'general','warehouse',$3,false,'en','synthetic','closed','{}',now())",[randomUUID(),SECOND,EVIDENCE]),
 ];
 for(const mutate of mutations)await changed(async()=>{await mutate();},async()=>{const f=await fixture();assert.equal(await f.load(ID),null);assert.equal(f.events.includes('chunks'),false);});
});
test('current evidence mutations between source and chunk reads are refused by exact read-time metadata binding',async()=>{
 for(const [column,value]of [['uploader_id',SECOND],['entity_id','other-context'],['media_type','video'],['is_test',true],['upload_status','pending'],['processing_status','failed'],['processing_error','NEVER-RETURN'],['mime_type','audio/mp4'],['byte_length',BYTES.length-1],['sha256','0'.repeat(64)]] as Array<[string,unknown]>){
  await changed(async()=>{},async()=>{const f=await fixture({beforeChunk:async()=>{await db.query('UPDATE ww_ai_evidence SET '+column+'=$1 WHERE id=$2',[value,EVIDENCE]);}});assert.equal(await f.load(ID),null,column);assert.deepEqual(f.events,['auth','source','chunks']);});
 }
});
test('retained uploaded flag and original ASR do not substitute for current chunk count/order/full SHA integrity',async()=>{
 for(const mutate of [()=>db.query('DELETE FROM ww_ai_chunks WHERE evidence_id=$1 AND seq=1',[EVIDENCE]),()=>db.query("UPDATE ww_ai_chunks SET data=decode('001122','hex') WHERE evidence_id=$1 AND seq=0",[EVIDENCE]),()=>db.query('DELETE FROM ww_ai_chunks WHERE evidence_id=$1',[EVIDENCE])]){
  await changed(async()=>{await mutate();},async()=>{const f=await fixture();assert.equal(await f.load(ID),null);assert.equal(f.events.includes('chunks'),true);assert.equal((await db.query<{transcript:string}>('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[EVIDENCE])).rows[0].transcript,TEXT);});
 }
});
function privateHeaders(r:Response){assert.match(r.headers.get('cache-control')||'',/private,\s*no-store/);assert.equal(r.headers.get('vary'),'Cookie');assert.equal(r.headers.get('x-content-type-options'),'nosniff');assert.equal(r.headers.get('cross-origin-resource-policy'),'same-origin');assert.equal(r.headers.get('referrer-policy'),'no-referrer');assert.equal(r.headers.get('access-control-allow-origin'),null);assert.equal(r.headers.get('set-cookie'),null);assert.equal(r.headers.get('etag'),null);}
test('actual GET/HEAD bounded ranges return exact authorized bytes and headers, with a fresh gate on every request',async()=>{
 const f=await fixture();for(const method of ['GET','HEAD'])for(const range of ['bytes=0-43','bytes=524270-524320','bytes=-44','bytes='+String(BYTES.length-10)+'-','bytes='+String(BYTES.length-10)+'-'+String(BYTES.length+999)]){
  const r=await f.call(method,range),parsed=rules.byteRange(range,BYTES.length)!;assert.equal(r.status,206);privateHeaders(r);assert.equal(r.headers.get('content-type'),'audio/wav');assert.equal(r.headers.get('content-range'),'bytes '+parsed.start+'-'+parsed.end+'/'+BYTES.length);assert.equal(r.headers.get('content-length'),String(parsed.end-parsed.start+1));assert.equal(r.headers.get('accept-ranges'),'bytes');assert.doesNotMatch(r.headers.get('content-disposition')||'',/NEVER-RETURN/);assert.deepEqual(Buffer.from(await r.arrayBuffer()),method==='HEAD'?Buffer.alloc(0):BYTES.subarray(parsed.start,parsed.end+1));
 }
 assert.equal(f.events.filter(e=>e==='auth').length,10);assert.equal(f.events.filter(e=>e==='chunks').length,10);assert.equal(f.forbidden,0);
});
test('actual route authenticates invalid source queries, hides unavailable storage, and refuses unbounded/invalid ranges',async()=>{
 const f=await fixture();for(const query of ['', '?source=bad','?source='+ID+'&source='+ID,'?source='+ID+'&evidenceId='+EVIDENCE,'?source='+ID+'&actorId=other','?source='+ID+'&mode=status']){
  const before=f.queries.length,r=await f.call('GET',undefined,'https://native.example/tasks/voice-review/original'+query);assert.equal(r.status,404);privateHeaders(r);assert.equal(f.queries.length,before);assert.doesNotMatch(await r.text(),/NEVER-RETURN|sha256|mime|byte_length/);
 }
 assert.equal((await f.call()).status,400);
 for(const range of ['bytes=0-','bytes=0-3145728','bytes=5-4','bytes=99999999-','bytes=-0','items=0-1','bytes=0-1,3-4','bytes=','bytes=a-b']){
  const r=await f.call('GET',range);assert.equal(r.status,416,range);privateHeaders(r);assert.equal(r.headers.get('content-range'),'bytes */'+BYTES.length);assert.doesNotMatch(await r.text(),/NEVER-RETURN|database|SELECT/);
 }
 const gone=await fixture({query:async()=>{throw Error('Private storage query');}}),r=await gone.call('HEAD','bytes=0-43');assert.equal(r.status,404);assert.equal((await r.arrayBuffer()).byteLength,0);privateHeaders(r);
});

test('native cookie helper cannot substitute an Ops session, stale JWT role or inactive/deleted profile for current native authority',async()=>{
 for(const state of ['ops_only','inactive','deleted','employee','active','db_error']){
  const cookieNames:string[]=[],events:string[]=[],native='SYNTHETIC-NATIVE',failure=Error('Private native profile failure'),redirect=Object.assign(Error('Native redirect'),{digest:'NEXT_REDIRECT;synthetic'});
  const auth=evaluate('lib/auth.ts',{'server-only':{},'next/headers':{cookies:async()=>({get:(name:string)=>{cookieNames.push(name);return state==='ops_only'?undefined:{value:native};},set:()=>assert.fail('No session create'),delete:()=>assert.fail('No session delete')})},
   'next/navigation':{redirect:()=>{throw redirect;}},jose:{SignJWT:class{constructor(){assert.fail('No mint');}},jwtVerify:async(token:string)=>{events.push('jwt');assert.equal(token,native);return{payload:{userId:ACTOR,name:'UNTRUSTED-CLAIM',role:'ADMIN'}};}},
   './db':{db:{user:{findUnique:async()=>{events.push('user');if(state==='db_error')throw failure;if(state==='deleted')return null;return user({active:state!=='inactive',role:state==='employee'?'EMPLOYEE':'MANAGER'});}}}}},{env:{SESSION_SECRET:'SYNTHETIC-ONLY-NOT-REAL'}});
  const f=await fixture({auth});if(state==='active'){assert.ok(await f.load(ID));assert.equal(f.events.includes('chunks'),true);}
  else{await assert.rejects(f.load(ID),e=>e===(state==='db_error'?failure:redirect));assert.equal(f.queries.length,0);}
  assert.ok(cookieNames.every(n=>n==='wwb_session'));if(state==='ops_only')assert.deepEqual(events,[]);
 }
});
test('small full GET200 and HEAD200 use verified original only; route exports no action or automatic private URL',async()=>{
 const bytes=wav(),checked=original.assembleVerifiedOriginalAudio(descriptor(bytes),parts(bytes));assert.ok(checked);let reads=0;
 const audio={loadNativeRecordedVoiceTaskAudio:async(id:unknown)=>{reads++;assert.equal(id,ID);return{requestId:ID,evidenceId:EVIDENCE,...descriptor(bytes),bytes:checked};}},route=evaluate('app/tasks/voice-review/original/route.ts',{'@/lib/recorded-voice-task-audio-native':audio,'@/lib/ww-ai-rules':rules});
 assert.equal(route.runtime,'nodejs');assert.equal(route.dynamic,'force-dynamic');for(const method of ['POST','PUT','DELETE','PATCH'])assert.equal(Object.hasOwn(route,method),false);
 for(const method of ['GET','HEAD']){const call=route[method] as (req:Request)=>Promise<Response>,r=await call(new Request(ENDPOINT,{method}));assert.equal(r.status,200);privateHeaders(r);assert.equal(r.headers.get('content-length'),'44');assert.equal(r.headers.get('content-range'),null);assert.deepEqual(Buffer.from(await r.arrayBuffer()),method==='HEAD'?Buffer.alloc(0):bytes);}
 assert.equal(reads,2);
});

test('each later byte request loses access on current actor/source change and cannot reuse a previous successful range',async()=>{
 const f=await fixture(),first=await f.call('GET','bytes=0-43');assert.equal(first.status,206);await first.arrayBuffer();const chunkReads=f.events.filter(e=>e==='chunks').length;
 f.setUser(user({id:SECOND}));const denied=await f.call('GET','bytes=0-43',ENDPOINT,{cookie:'ww_ai_session=SYNTHETIC-OPS-NOT-NATIVE'});assert.equal(denied.status,404);privateHeaders(denied);assert.equal(f.events.filter(e=>e==='chunks').length,chunkReads);assert.doesNotMatch(await denied.text(),/audio\/wav|NEVER-RETURN|manager-a/);
 f.setUser(user());await changed(async()=>{await db.query("INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,'voice_request_failed',$2,'{}')",[SECOND,ID]);},async()=>{assert.equal((await f.call('HEAD','bytes=0-43')).status,404);assert.equal(f.events.filter(e=>e==='chunks').length,chunkReads);});
 assert.equal(asr,1);assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_name='Task'")).rows.length,0);
});
