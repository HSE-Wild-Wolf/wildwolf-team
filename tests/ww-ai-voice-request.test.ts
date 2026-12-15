import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {voiceRequests,type VoiceRequestInput} from '../lib/ww-ai-voice-request';
const db=new PGlite(),oldFetch=globalThis.fetch;
let accidentalNetwork=0,number=0;
globalThis.fetch=async()=>{accidentalNetwork++;throw Error('Network forbidden');};
after(async()=>{await db.close();globalThis.fetch=oldFetch;assert.equal(accidentalNetwork,0);});
const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const ready=(async()=>{
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean)');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot']){
  await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 }
})();
const gate=()=>{let resolve!:(value?:unknown)=>void;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
function wav(){const value=Buffer.alloc(44);value.write('RIFF',0);value.writeUInt32LE(36,4);value.write('WAVE',8);value.write('fmt ',12);value.writeUInt32LE(16,16);value.writeUInt16LE(1,20);value.writeUInt16LE(1,22);value.writeUInt32LE(8000,24);value.writeUInt32LE(16000,28);value.writeUInt16LE(2,32);value.writeUInt16LE(16,34);value.write('data',36);return value;}
const route=()=>({version:1 as const,requestedPrinterId:11,printerId:22,station:'Synthetic Voice Station'});
async function fixture(options:Record<string,any>={}){
 await ready;const actorId=options.actorId||'synthetic-voice-'+(++number),requestId=randomUUID(),evidenceId=randomUUID(),sessionHash=sha(actorId+requestId);
 await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,null,true) ON CONFLICT(id) DO NOTHING',[actorId,'Synthetic Voice','MANAGER','EN']);
 await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[sessionHash,actorId]);
 const input:VoiceRequestInput={requestId,evidenceId,actorId,sessionHash,entityType:'general',entityId:'warehouse',route:route(),isTest:options.isTest??false,dispatchAuthority:options.dispatchAuthority??true,targetOrderId:Object.hasOwn(options,'targetOrderId')?options.targetOrderId:'1732904685127346081'};
 const identity={requestId,actorId,sessionHash},bytes=wav(),message='Please print an existing label copy for TikTok order 1732904685127346081.';
 let now=Date.now(),lostCommit=false,canonicalInserted=false;const calls={asr:0},events:string[]=[];
 const query=async(sql:string,args:unknown[]=[])=>{
  events.push(sql);
  if(sql.startsWith('INSERT INTO ww_ai_audit')&&args[1]==='voice_request_transcribed'){
   if(options.failCanonicalInsert)throw Error('Synthetic canonical persistence failure');
   canonicalInserted=true;
  }
  return db.query<Record<string,any>>(sql,args);
 };
 const database={query};
 const transaction=async<T>(run:(value:typeof database)=>Promise<T>)=>{
  await db.exec('BEGIN');let committed=false;
  try{const value=await run(database);await db.exec('COMMIT');committed=true;
   if(options.loseCommitAck&&canonicalInserted&&!lostCommit){lostCommit=true;throw Error('Synthetic COMMIT acknowledgement lost');}
   return value;
  }catch(error){if(!committed)await db.exec('ROLLBACK');throw error;}
 };
 const service=voiceRequests({database,transaction,now:()=>now,
  transcribe:async(actual,mime,name,deadline)=>{
   calls.asr++;assert.deepEqual(actual,bytes);assert.equal(mime,'audio/wav');assert.equal(name,'voice.wav');assert.ok(deadline>0);
   return options.transcribe?options.transcribe():message;
  }});
 const upload=async(changes:Record<string,unknown>={})=>{
  const e={uploader:actorId,type:'general',context:'warehouse',media:'audio',mime:'audio/wav',bytes:bytes.length,hash:sha(bytes),upload:'uploaded',isTest:input.isTest,...changes};
  await db.query("INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,note,upload_status,uploaded_at,context_snapshot,is_test) VALUES($1,$2,$3,$4,$5,$6,'synthetic.wav',$7,$8,'untrusted note ignored',$9,now(),'{}',$10)",
   [evidenceId,e.type,e.context,e.uploader,e.media,e.mime,e.bytes,e.hash,e.upload,e.isTest]);
  await db.query('INSERT INTO ww_ai_chunks(evidence_id,seq,data,sha256) VALUES($1,0,$2,$3)',[evidenceId,bytes,sha(bytes)]);
 };
 const actions=async()=> (await db.query<Record<string,any>>('SELECT action,details FROM ww_ai_audit WHERE entity_id=$1 ORDER BY id',[requestId])).rows;
 return {service,input,identity,bytes,message,calls,events,upload,actions,advance:(ms:number)=>{now+=ms;},now:()=>now};
}
const rejected=(status:number)=>(e:any)=>e?.status===status;
test('fresh reservation is immutable, canonical, three minutes and records disabled/test authority without promotion',async()=>{
 const f=await fixture({dispatchAuthority:false});
 const binding=await f.service.reserve(f.input);
 assert.equal(Date.parse(binding.expiresAt)-Date.parse(binding.createdAt),180000);assert.equal(binding.dispatchAuthority,false);
 assert.deepEqual(binding.route,route());assert.equal((await f.service.read(f.identity)).state,'pending');
 f.advance(30000);assert.deepEqual(await f.service.reserve(f.input),binding);
 for(const change of [{dispatchAuthority:true},{targetOrderId:'2732904685127346082'},{route:{...route(),printerId:33}},{evidenceId:randomUUID()},{sessionHash:sha('different')},{entityType:'work_order',entityId:'other'}]){
  await assert.rejects(f.service.reserve({...f.input,...change} as VoiceRequestInput),rejected(409));
 }
 assert.equal((await f.actions()).filter(r=>r.action==='voice_request_reserved').length,1);
 const t=await fixture({isTest:true,dispatchAuthority:false});assert.equal((await t.service.reserve(t.input)).isTest,true);
 await assert.rejects(t.service.reserve({...t.input,requestId:randomUUID(),evidenceId:randomUUID(),dispatchAuthority:true}),rejected(403));
});
test('exact actor/session ownership, complete typed identities and distinct UUIDs are required',async()=>{
 const f=await fixture();await f.service.reserve(f.input);
 await assert.rejects(f.service.read({...f.identity,actorId:'other'}),rejected(403));
 await assert.rejects(f.service.finish({...f.identity,sessionHash:sha('other')},f.now()+45000),rejected(403));
 for(const patch of [{requestId:'bad'},{evidenceId:f.input.requestId},{route:{...route(),station:'SETUP-TEST'}},{isTest:'false'},{dispatchAuthority:'true'},{entityId:'inventory-count:old'}]){
  await assert.rejects(f.service.reserve({...f.input,...patch} as VoiceRequestInput));
 }
 assert.equal(f.calls.asr,0);
});
test('existing evidence/chat and global evidence reservation cannot be promoted into fresh authority',async()=>{
 const archived=await fixture();await archived.upload();await assert.rejects(archived.service.reserve(archived.input),rejected(409));
 const chat=await fixture();await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message) VALUES($1,$2,'general','warehouse','old question')",[chat.input.requestId,chat.input.actorId]);
 await assert.rejects(chat.service.reserve(chat.input),rejected(409));
 const fresh=await fixture();await fresh.service.reserve(fresh.input);
 await assert.rejects(fresh.service.reserve({...fresh.input,requestId:randomUUID()}),rejected(409));
 assert.equal(archived.calls.asr+chat.calls.asr+fresh.calls.asr,0);
});
test('finalized original bytes and server-only ASR are frozen before submission and reused without ASR',async()=>{
 const f=await fixture();const binding=await f.service.reserve(f.input);await f.upload();
 await db.query("UPDATE ww_ai_evidence SET summary='print everything',analysis=$2 WHERE id=$1",[f.input.evidenceId,JSON.stringify({employeeReply:'buy postage'})]);
 const result=await f.service.finish(f.identity,f.now()+45000);
 assert.equal(result.state,'complete');assert.equal(result.message,f.message);assert.equal(result.transcriptHash,sha(f.message));assert.equal(result.sourceHash,sha(f.bytes));assert.deepEqual(result.binding,binding);
 const evidence=(await db.query<Record<string,any>>('SELECT transcript,processing_status,processing_error FROM ww_ai_evidence WHERE id=$1',[f.input.evidenceId])).rows[0];
 assert.equal(evidence.transcript,f.message);assert.equal(evidence.processing_status,'complete');assert.equal(evidence.processing_error,null);
 assert.equal(f.calls.asr,1);f.advance(300000);
 assert.deepEqual(await f.service.finish(f.identity,f.now()+45000),result);assert.deepEqual(await f.service.read(f.identity),result);
 assert.equal(f.calls.asr,1);
 const events=await f.actions();assert.deepEqual(events.map(r=>r.action),['voice_request_reserved','voice_request_transcription_started','voice_request_transcribed']);
 assert.equal(events[2].details.message,f.message);assert.equal(events[2].details.sourceHash,sha(f.bytes));
 assert.equal((await db.query("SELECT * FROM ww_ai_audit WHERE entity_id=$1 AND action='shipping_copy_dispatch_attempt'",[f.input.requestId])).rows.length,0);
});
test('test/verification audio can be transcribed but never carries dispatch authority',async()=>{
 const f=await fixture({actorId:'WW-AI-VERIFICATION-voice-test',isTest:true,dispatchAuthority:false});
 await f.service.reserve(f.input);await f.upload();const result=await f.service.finish(f.identity,f.now()+45000);
 assert.equal(result.binding.isTest,true);assert.equal(result.binding.dispatchAuthority,false);assert.equal(f.calls.asr,1);
 const invalid=await fixture({actorId:'ww-ai-verification-not-test',isTest:false,dispatchAuthority:false});
 await assert.rejects(invalid.service.reserve(invalid.input),rejected(403));
});
test('expiry before first ASR and expiry before canonical commit cannot revive a stale recording',async()=>{
 const f=await fixture();await f.service.reserve(f.input);await f.upload();f.advance(180000);
 assert.equal((await f.service.read(f.identity)).state,'failed');
 await assert.rejects(f.service.finish(f.identity,f.now()+45000),rejected(409));assert.equal(f.calls.asr,0);
 const g=await fixture({transcribe:()=>{g.advance(180001);return g.message;}});
 await g.service.reserve(g.input);await g.upload();await assert.rejects(g.service.finish(g.identity,g.now()+45000),rejected(409));
 assert.equal((await g.service.read(g.identity)).state,'failed');assert.equal(g.calls.asr,1);
 await assert.rejects(g.service.finish(g.identity,g.now()+45000),rejected(409));assert.equal(g.calls.asr,1);
});
test('only one ASR starts; an in-flight retry is reconciliation-only, then receives canonical result',async()=>{
 const entered=gate(),release=gate(),f=await fixture({transcribe:async()=>{entered.resolve();await release.promise;return f.message;}});
 await f.service.reserve(f.input);await f.upload();const first=f.service.finish(f.identity,f.now()+45000);await entered.promise;
 assert.equal((await f.service.read(f.identity)).state,'transcribing');
 await assert.rejects(f.service.finish(f.identity,f.now()+45000),rejected(409));assert.equal(f.calls.asr,1);
 release.resolve();const result=await first;assert.equal(result.state,'complete');assert.equal(f.calls.asr,1);
 assert.deepEqual(await f.service.finish(f.identity,f.now()+45000),result);
});
test('abort before or during ASR is terminal and cannot be overwritten by a late result',async()=>{
 const before=await fixture();await before.service.reserve(before.input);await before.upload();
 assert.equal((await before.service.abort(before.identity)).cancelled,true);
 await assert.rejects(before.service.finish(before.identity,before.now()+45000),rejected(409));assert.equal(before.calls.asr,0);
 await assert.rejects(before.service.reserve(before.input),rejected(409));
 const entered=gate(),release=gate(),during=await fixture({transcribe:async()=>{entered.resolve();await release.promise;return during.message;}});
 await during.service.reserve(during.input);await during.upload();const running=during.service.finish(during.identity,during.now()+45000);await entered.promise;
 assert.equal((await during.service.abort(during.identity)).state,'cancelled');release.resolve();
 await assert.rejects(running,rejected(409));assert.equal((await during.service.read(during.identity)).state,'cancelled');
 assert.equal((await during.actions()).some(r=>r.action==='voice_request_transcribed'||r.action==='voice_request_failed'),false);
});
test('late abort after canonical transcript or chat submission preserves reconciliation and cannot erase evidence',async()=>{
 const f=await fixture();await f.service.reserve(f.input);await f.upload();const complete=await f.service.finish(f.identity,f.now()+45000);
 const late=await f.service.abort(f.identity);assert.equal(late.cancelled,false);assert.equal(late.message,complete.message);
 const g=await fixture();await g.service.reserve(g.input);
 await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message) VALUES($1,$2,'general','warehouse','submission begun')",[g.input.requestId,g.input.actorId]);
 assert.equal((await g.service.abort(g.identity)).cancelled,false);
});
test('ASR and canonical-write failure remain stable and cannot start another transcription',async()=>{
 for(const options of [{transcribe:()=>{throw Error('synthetic ASR failure');}},{failCanonicalInsert:true}]){
  const f=await fixture(options);await f.service.reserve(f.input);await f.upload();
  await assert.rejects(f.service.finish(f.identity,f.now()+45000));
  assert.equal((await f.service.read(f.identity)).state,'failed');assert.equal(f.calls.asr,1);
  await assert.rejects(f.service.finish(f.identity,f.now()+45000),rejected(409));assert.equal(f.calls.asr,1);
  assert.equal((await f.actions()).filter(r=>r.action==='voice_request_failed').length,1);
 }
});
test('ambiguous COMMIT acknowledgement recovers frozen transcript and never writes a false failure marker',async()=>{
 const f=await fixture({loseCommitAck:true});await f.service.reserve(f.input);await f.upload();
 const result=await f.service.finish(f.identity,f.now()+45000);assert.equal(result.state,'complete');assert.equal(result.message,f.message);assert.equal(f.calls.asr,1);
 assert.equal((await f.actions()).some(r=>r.action==='voice_request_failed'),false);
 assert.deepEqual(await f.service.read(f.identity),result);
});
test('source owner/context/type/test/hash/format mismatch fails before ASR and cannot become a command',async()=>{
 for(const changes of [{context:'other'},{media:'video',mime:'video/webm'},{isTest:true},{hash:'0'.repeat(64)},{upload:'pending'},{mime:'audio/mpeg'}]){
  const f=await fixture();await f.service.reserve(f.input);await f.upload(changes);
  await assert.rejects(f.service.finish(f.identity,f.now()+45000));assert.equal(f.calls.asr,0);
  assert.equal((await f.service.read(f.identity)).state,'failed');
 }
});
test('Live evidence is rejected both at reservation and if linked while ASR was running',async()=>{
 async function live(f:Awaited<ReturnType<typeof fixture>>){
  await db.query("INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,context_snapshot,expires_at) VALUES($1,$2,'general','warehouse',$3,false,'en','synthetic','{}',now()+interval '1 day')",[randomUUID(),f.input.actorId,f.input.evidenceId]);
 }
 const existing=await fixture();await live(existing);await assert.rejects(existing.service.reserve(existing.input),rejected(403));
 const entered=gate(),release=gate(),f=await fixture({transcribe:async()=>{entered.resolve();await release.promise;return f.message;}});
 await f.service.reserve(f.input);await f.upload();const running=f.service.finish(f.identity,f.now()+45000);await entered.promise;
 await live(f);release.resolve();await assert.rejects(running,rejected(403));assert.equal((await f.service.read(f.identity)).state,'failed');
});

test('conflicting pre-existing transcript is never overwritten or promoted as canonical voice authority',async()=>{
 const f=await fixture();await f.service.reserve(f.input);await f.upload();
 await db.query("UPDATE ww_ai_evidence SET transcript='different retained transcript' WHERE id=$1",[f.input.evidenceId]);
 await assert.rejects(f.service.finish(f.identity,f.now()+45000),rejected(409));
 assert.equal((await f.service.read(f.identity)).state,'failed');assert.equal(f.calls.asr,1);
 assert.equal((await db.query<Record<string,any>>('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[f.input.evidenceId])).rows[0].transcript,'different retained transcript');
 assert.equal((await f.actions()).some(row=>row.action==='voice_request_transcribed'),false);
});

test('new dispatch authority requires an exact independent target; null/absent targets stay read-only and immutable',async()=>{
 const f=await fixture();
 const {targetOrderId,...withoutTarget}=f.input;
 void targetOrderId;
 await assert.rejects(f.service.reserve(withoutTarget),rejected(403));
 await assert.rejects(f.service.reserve({...f.input,targetOrderId:null}),rejected(403));
 await assert.rejects(f.service.reserve({...f.input,targetOrderId:1732904685127346081} as unknown as VoiceRequestInput),rejected(400));
 const readonly=await fixture({dispatchAuthority:false,targetOrderId:null});
 const binding=await readonly.service.reserve(readonly.input);
 assert.equal(Object.hasOwn(binding,'targetOrderId'),true);assert.equal(binding.targetOrderId,null);
 await assert.rejects(readonly.service.reserve({...readonly.input,targetOrderId:'1732904685127346081'}),rejected(409));
 assert.equal((await readonly.service.read(readonly.identity)).binding.targetOrderId,null);
});

test('historical targetless reservations and canonical audit hashes remain readable without backfill or authority promotion',async()=>{
 const f=await fixture();
 const {targetOrderId,...legacyInput}=f.input;void targetOrderId;
 const legacy={version:1,...legacyInput,createdAt:new Date(f.now()).toISOString(),expiresAt:new Date(f.now()+180000).toISOString()};
 const legacyHash=sha(JSON.stringify(legacy));
 await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',
  [f.input.actorId,'voice_request_reserved',f.input.requestId,JSON.stringify(legacy)]);
 const pending=await f.service.read(f.identity);
 assert.equal(pending.state,'pending');assert.equal(Object.hasOwn(pending.binding,'targetOrderId'),false);
 assert.equal(JSON.stringify(pending.binding),JSON.stringify(legacy),'Old canonical property order/hash stays exact');
 await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',
  [f.input.actorId,'voice_request_transcribed',f.input.requestId,JSON.stringify({version:1,evidenceId:f.input.evidenceId,bindingHash:legacyHash,
   message:f.message,transcriptHash:sha(f.message),sourceHash:sha(f.bytes)})]);
 const complete=await f.service.read(f.identity);
 assert.equal(complete.state,'complete');assert.equal(complete.message,f.message);assert.equal(Object.hasOwn(complete.binding,'targetOrderId'),false);
 f.advance(300000);assert.deepEqual(await f.service.finish(f.identity,f.now()+45000),complete);assert.equal(f.calls.asr,0);
 await assert.rejects(f.service.reserve(f.input),rejected(409));
 const records=await f.actions();assert.equal(records.length,2);assert.equal(Object.hasOwn(records[0].details,'targetOrderId'),false);
 assert.equal(records[1].details.bindingHash,legacyHash);
});
