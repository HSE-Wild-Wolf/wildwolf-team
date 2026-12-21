import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import * as aiService from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';
import {verifyShippingCopyTicket,issueShippingCopyTicket,normalizeShippingCopyBinding} from '../lib/ww-ai-shipping-copy';

const ORDER='1732904685127346081',TRACK='1Z1234567890123456',secret='synthetic-copy-assist-secret-only';
const route={version:1,requestedPrinterId:11,printerId:22,station:'Synthetic Pack Station'};
const EN='Print the existing TikTok label copy for '+ORDER+'.';
const ES='Imprime una copia de la lista de empaque de TikTok del pedido '+ORDER+'.';
const users={
  a:{id:'employee-a',token:'a'.repeat(64)},b:{id:'employee-b',token:'b'.repeat(64)},
  verification:{id:'ww-ai-verification-synthetic-copy',token:'c'.repeat(64)},
  aOtherSession:{id:'employee-a',token:'d'.repeat(64)}
};
const queued=(id:string)=>({id,phase:'complete',ok:true,status:200,printStatus:'queued',jobId:876,physicalPrintVerified:false,postagePurchased:false});
function preflight(){
  return {version:1,status:'found',errorCode:null,channel:'TikTok',orderId:ORDER,checkedAt:new Date().toISOString(),
    source:'synced_tiktok_order',liveMarketplaceCompleteness:'unknown',orderStatus:'AWAITING_SHIPMENT',orderStage:'open',
    tracking:{state:'selected',selected:TRACK,candidates:[{tracking:TRACK,kind:'primary',provenance:['synced_order']}]},
    document:{state:'primary_cache_candidate_unverified',kind:'primary'},
    printer:{state:'ready',requestedId:11,id:22,name:'Synthetic Zebra',computer:route.station,driverState:'online',computerState:'connected',aliasResolved:true},
    scope:{resend:'unverified',combinedOrders:'unverified',documentBarcode:'unverified'},
    readOnly:true,postagePurchased:false,printQueued:false,physicalPrintVerified:false};
}
async function fixture(options:{referenceMode?:'outage'|'source-change'|'invalid';lostAck?:boolean;failFinalReply?:boolean;voiceReadOnlyTool?:boolean;scheduler?:'queue'|'throw'|'register_throw'|'write_fail'}={}){
  Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:secret,OPENAI_API_KEY:'synthetic-never-live',WW_AI_OPS_READ_KEY:'synthetic-read-only',WW_AI_PROXY_SECRET:'synthetic-proxy-only'});
  const db=new PGlite(),events:string[]=[],callbacks:(()=>Promise<void>)[]=[];
  const scheduler=(aiService as unknown as {installAiStatusTestScheduler?:(value:((callback:()=>Promise<void>)=>void)|undefined)=>void}).installAiStatusTestScheduler;
  scheduler?.(options.scheduler?(callback=>{if(options.scheduler==='throw')throw Error('Synthetic admission failure');callbacks.push(callback);if(options.scheduler==='register_throw')throw Error('Synthetic uncertain admission');}):undefined);
  await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean);CREATE FUNCTION pg_advisory_xact_lock(integer) RETURNS void LANGUAGE SQL AS $$SELECT$$;');
  for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot','20261215130000_shipping_copy_authorization']){
    await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
  }
  for(const user of Object.values(users)){
    await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,null,true) ON CONFLICT(id) DO NOTHING',[user.id,'Synthetic Profile','ADMIN','EN']);
    await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[digest(user.token),user.id]);
  }
  let inTransaction=false,failFinal=options.failFinalReply===true,failOps=false;
  const query=async(sql:string,args:unknown[]=[])=>{
    if(sql==='BEGIN')inTransaction=true;
    if(options.scheduler==='write_fail'&&sql.startsWith('INSERT INTO ww_ai_audit')&&args[1]==='recorded_status_worker_scheduled')throw Error('Synthetic admission ledger failure');
    if(failFinal&&sql.startsWith('UPDATE ww_ai_chat_requests SET reply=')&&calls.posts>0){failFinal=false;throw Error('Synthetic final reply write failure');}
    const result=await db.query<Record<string,any>>(sql,args);
    if(sql==='COMMIT'||sql==='ROLLBACK')inTransaction=false;
    events.push(sql);
    return {rows:result.rows,rowCount:result.affectedRows||result.rows.length};
  };
  installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
  let asrText=EN,asrCalls=0;
  let referenceCalls=0;
  const originalFetch=globalThis.fetch,calls={semantic:0,genericModel:0,printers:0,preflight:0,posts:0,gets:0,ops:0,unmocked:0};
  const claimsSeen:ReturnType<typeof verifyShippingCopyTicket>[]=[];
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));
    if(url.origin==='https://api.openai.com'&&url.pathname==='/v1/audio/transcriptions'){
      asrCalls++;assert.equal(init?.method,'POST');assert.ok(init.body instanceof FormData);
      return Response.json({text:asrText});
    }
    if(url.origin==='https://api.openai.com'&&url.pathname==='/v1/responses'){
      assert.equal(init?.method,'POST');const body=JSON.parse(String(init.body));
      if(body.text?.format?.name==='wild_wolf_saved_copy_reference'){
        referenceCalls++;assert.equal(body.store,false);assert.equal(body.tools,undefined);
        const supplied=JSON.parse(body.input[0].content[0].text);
        assert.deepEqual(Object.keys(supplied),['currentQuestion','savedList']);assert.equal(supplied.savedList.entries.length,2);
        assert.equal(supplied.savedList.providerQueried,false);assert.equal(JSON.stringify(supplied).includes('sessionHash'),false);
        assert.equal(JSON.stringify(supplied).includes('shippingRoute'),false);assert.equal(JSON.stringify(supplied).includes('requestId'),false);
        if(options.referenceMode==='outage')return Response.json({error:{code:'synthetic_outage'}},{status:503});
        if(options.referenceMode==='source-change'){
          const row=(await db.query<{entity_id:string}>("SELECT entity_id FROM ww_ai_audit WHERE actor_id=$1 AND details->>'answerMode'='saved_copy_work_resume' ORDER BY created_at DESC,id DESC LIMIT 1",[users.a.id])).rows[0];
          await db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{workResume,checkedAt}',to_jsonb($1::text)) WHERE action='employee_assisted' AND entity_id=$2",['2099-01-01T00:00:00.000Z',row.entity_id]);
        }
        const entries=supplied.savedList.entries,ordinal=Date.parse(entries[0].requestRecordedAt)<Date.parse(entries[1].requestRecordedAt)?1:2;
        return Response.json({status:'completed',usage:{input_tokens:23,output_tokens:7},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({
          decision:'older',ordinal:options.referenceMode==='invalid'?99:ordinal,supportingText:supplied.currentQuestion.trim()})}]}]});
      }
      if(body.text?.format?.name==='wild_wolf_current_copy_intent'){
        calls.semantic++;events.push('SEMANTIC');
        assert.equal(body.store,false);assert.equal(body.tools,undefined);
        const supplied=JSON.parse(body.input[0].content[0].text),message=supplied.currentMessage;
        assert.deepEqual(Object.keys(supplied),supplied.spokenOrderReferences?['currentMessage','spokenOrderReferences']:['currentMessage']);
        const document=/lista de empaque|packing slip/i.test(message)?'slip':'label';
        const proposedOrder=supplied.spokenOrderReferences?.[0]?.orderId||message.match(/\d{15,20}/)?.[0]||ORDER;
        return Response.json({status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify({decision:'execute',document,orderId:proposedOrder,tracking:null,authorizationText:message,reason:'explicit_copy'})}]}]});
      }
      calls.genericModel++;events.push('GENERIC_MODEL');
      if(options.voiceReadOnlyTool)return Response.json({status:'completed',output:[{type:'function_call',status:'completed',name:'get_existing_label_preflight',call_id:'synthetic-history-tool',arguments:JSON.stringify({channel:'TikTok',orderId:ORDER,tracking:null,printerId:null})}]});
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Read-only response. No print was sent.'}]}]});
    }
    if(url.origin==='https://ww-pack-check.vercel.app'&&url.pathname==='/api/extrabox'){
      calls.printers++;events.push('PRINTERS');assert.equal(init?.method,'GET');assert.equal(init?.cache,'no-store');
      return Response.json({bridge:true,allPrinters:[{id:22,name:'Synthetic Zebra',computer:route.station,state:'online',computerState:'connected',formerIds:[11]}]});
    }
    if(url.origin==='https://ww-pack-check.vercel.app'&&url.pathname==='/api/shipping-preflight'){
      calls.preflight++;events.push('PREFLIGHT');assert.equal(init?.method,'GET');
      assert.deepEqual(Object.fromEntries(url.searchParams),{channel:'TikTok',orderId:ORDER,printerId:'11'});
      return Response.json(preflight());
    }
    if(url.origin==='https://ww-pack-check.vercel.app'&&url.pathname==='/api/assistant-copy'){
      assert.equal(init?.body,undefined);assert.equal(init?.redirect,'error');assert.equal(init?.cache,'no-store');
      const bearer=new Headers(init?.headers).get('authorization')||'';
      assert.match(bearer,/^Bearer /);const claims=verifyShippingCopyTicket(bearer.slice(7),secret);claimsSeen.push(claims);
      if(init?.method==='POST'){
        calls.posts++;events.push('BRIDGE_POST');assert.equal(claims.mode,'execute');assert.equal(inTransaction,false);
        const grant=(await db.query<Record<string,any>>('SELECT * FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[claims.binding.requestId])).rows;
        const attempts=(await db.query<Record<string,any>>("SELECT * FROM ww_ai_audit WHERE action='shipping_copy_dispatch_attempt' AND entity_id=$1",[claims.binding.requestId])).rows;
        assert.equal(grant.length,1);assert.equal(attempts.length,1);assert.deepEqual(grant[0].binding,claims.binding);
        assert.equal(grant[0].session_hash,digest(users.a.token));
        assert.deepEqual(attempts[0].details.binding,claims.binding);assert.equal(attempts[0].details.source.readOnly,true);
        assert.equal(events.at(-2),'COMMIT','grant and dispatch-attempt transactions must commit before POST');
        if(options.lostAck)throw Error('Synthetic lost acknowledgement');
      }else{calls.gets++;events.push('BRIDGE_GET');assert.equal(init?.method,'GET');assert.equal(claims.mode,'status');}
      return Response.json(queued(claims.binding.requestId));
    }
    if(url.origin==='https://plapngxupmczstrqlhmg.supabase.co'){
      calls.ops++;events.push('OPS');assert.equal(init?.method,'GET');
      if(failOps)throw Error('Synthetic Ops outage');
      const table=url.pathname.split('/').at(-1),id=url.searchParams.get('id')?.slice(3);
      if(table==='work_orders'&&id)return Response.json([{id,wo_id:'SYNTHETIC-WO',type:'production',sku_id:'synthetic-sku',qty:1,qty_done:0,status:'active'}]);
      if(table==='skus')return Response.json([{id:'synthetic-sku',name:'Synthetic Product',code:'SYNTHETIC',container:'Bag'}]);
      return Response.json([]);
    }
    calls.unmocked++;throw Error('Unmocked network forbidden: '+url.origin+url.pathname);
  };
  const call=async(body:Record<string,unknown>,user:keyof typeof users='a',op='assist')=>{
    const profile=users[user],requestBody={actorId:profile.id,...body};
    const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op='+encodeURIComponent(op)+'&actorId='+encodeURIComponent(profile.id),{
      method:'POST',headers:{origin:'http://localhost:3000',cookie:'ww_ai_session='+profile.token,'content-type':'application/json'},body:JSON.stringify(requestBody)}));
    return {response,body:await response.json()};
  };
  const request=(changes:Record<string,unknown>={})=>({id:randomUUID(),entityType:'general',entityId:'warehouse',message:EN,language:'en',isTest:false,shippingRoute:{...route},...changes});
  const count=async(table:string,id:string)=>(await db.query<{n:number}>('SELECT count(*)::int AS n FROM '+table+' WHERE '+(table==='ww_ai_audit'?'entity_id':'request_id')+'=$1',[id])).rows[0].n;
  return {db,calls,events,claimsSeen,call,request,count,callbacks,getReferenceCalls:()=>referenceCalls,getAsrCalls:()=>asrCalls,setAsr:(v:string)=>{asrText=v;},setOpsOutage:()=>{failOps=true;},close:async()=>{scheduler?.(undefined);globalThis.fetch=originalFetch;await db.close();assert.equal(calls.unmocked,0);}};
}

const wav=Buffer.concat([Buffer.from('RIFF'),Buffer.from([40,0,0,0]),Buffer.from('WAVEfmt '),Buffer.alloc(32)]);
const voiceBody=(f:any,changes:Record<string,unknown>={})=>({...f.request(),evidenceId:randomUUID(),shippingOrderId:ORDER,...changes});
async function uploadVoice(f:any,b:Record<string,unknown>){
 const r=await f.call({id:b.evidenceId,entityType:b.entityType,entityId:b.entityId,mediaType:'audio',mime:'audio/wav',bytes:wav.length,sha256:digest(wav),name:'synthetic-voice.wav',note:'',isTest:b.isTest},'a','manifest');
 assert.equal(r.response.status,200,JSON.stringify(r.body));
 assert.equal((await f.call({id:b.evidenceId,seq:0,data:wav.toString('base64')},'a','chunk')).response.status,200);
 assert.equal((await f.call({id:b.evidenceId},'a','finalize')).response.status,200);
}

async function recordedStatusQuestion(f:Awaited<ReturnType<typeof fixture>>,message:string,language='en',changes:Record<string,unknown>={}){
 const b=voiceBody(f,{shippingOrderId:null,language,...changes});
 assert.equal((await f.call(b,'a','voice-reserve')).response.status,201);
 await uploadVoice(f,b);f.setAsr(message);
 const result=await f.call({...b,message:'Client text is not the recorded question.'},'a','voice-assist');
 assert.equal(result.response.status,200,JSON.stringify(result.body));
 return {b,...result};
}

test('recorded status follow-up reads a voice original and retains its separate new ASR with status-only recovery',async()=>{
 for(const [question,language] of [['  Did that print? \n','en'],['¿Ya se imprimió esa etiqueta?','es']]){
  const f=await fixture();
  try{
   const original=voiceBody(f);await f.call(original,'a','voice-reserve');await uploadVoice(f,original);f.setAsr(EN);
   const first=await f.call(original,'a','voice-assist');assert.equal(first.body.shippingCopy.status,'queued');
   const before={...f.calls},asr=f.getAsrCalls(),r=await recordedStatusQuestion(f,question,language);
   assert.equal(r.body.id,r.b.id);assert.equal(r.body.transcript,question);assert.equal(r.body.shippingCopy,undefined);
   assert.equal(r.body.originalCopyStatus.originalRequestId,original.id);assert.equal(r.body.originalCopyStatus.sourceKind,'recorded_voice');
   assert.equal(r.body.originalCopyStatus.status,'queued');assert.equal(r.body.originalCopyStatus.physicalPrintVerified,false);
   assert.equal(f.calls.gets,before.gets+1);assert.equal(f.getAsrCalls(),asr+1);
   for(const key of ['semantic','genericModel','posts','preflight','printers','ops'] as const)assert.equal(f.calls[key],before[key],key);
   const rows=(await f.db.query<Record<string,unknown>>('SELECT id,message,state FROM ww_ai_chat_requests WHERE id IN ($1,$2) ORDER BY id',[original.id,r.b.id])).rows;
   assert.equal(rows.find(row=>row.id===original.id)?.message,EN);assert.equal(rows.find(row=>row.id===r.b.id)?.message,question);
   assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
   assert.equal((await f.db.query<Record<string,unknown>>('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[r.b.evidenceId])).rows[0].transcript,question);
   const calls={...f.calls},status=await f.call(r.b,'a','voice-status');
   assert.equal(status.body.transcript,question);assert.deepEqual(status.body.originalCopyStatus,r.body.originalCopyStatus);
   assert.deepEqual(f.calls,calls);assert.equal(f.getAsrCalls(),asr+1);
  }finally{await f.close();}
 }
});

test('recorded status follow-up routes a typed original through its existing native status source',async()=>{
 const f=await fixture();
 try{
  const original=f.request();await f.call(original);const before={...f.calls};
  const r=await recordedStatusQuestion(f,'What happened to that label request?');
  assert.equal(r.body.originalCopyStatus.originalRequestId,original.id);assert.equal(r.body.originalCopyStatus.sourceKind,'typed');
  assert.equal(r.body.originalCopyStatus.status,'queued');assert.equal(r.body.shippingCopy,undefined);
  assert.equal(f.calls.gets,before.gets+1);assert.equal(f.calls.posts,before.posts);assert.equal(f.calls.semantic,before.semantic);assert.equal(f.calls.genericModel,before.genericModel);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
 }finally{await f.close();}
});

test('recorded status follow-up clarifies none multiple other-session or test sources without model or copy work',async()=>{
 for(const mode of ['none','multiple','other-session','test']){
  const f=await fixture();
  try{
   if(mode!=='none'){
    const original=f.request();await f.call(original);
    if(mode==='multiple')await f.call(f.request());
    if(mode==='other-session')await f.db.query('UPDATE ww_ai_shipping_copy_authorizations SET session_hash=$1 WHERE request_id=$2',[digest(users.aOtherSession.token),original.id]);
   }
   const before={...f.calls},r=await recordedStatusQuestion(f,'Did that print?','en',{isTest:mode==='test'});
   assert.equal(r.body.originalCopyStatus.status,'clarification',mode);assert.equal(r.body.originalCopyStatus.originalRequestId,undefined);
   for(const key of ['semantic','genericModel','posts','gets','preflight','printers','ops'] as const)assert.equal(f.calls[key],before[key],mode+':'+key);
   assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
  }finally{await f.close();}
 }
});

test('recorded status follow-up cannot replace an incompatible voice source with the typed loader or another submission',async()=>{
 const f=await fixture();
 try{
  const original=voiceBody(f);await f.call(original,'a','voice-reserve');await uploadVoice(f,original);f.setAsr(EN);await f.call(original,'a','voice-assist');
  await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{voiceSource,evidenceId}',to_jsonb($1::text)) WHERE action='assist_caller_bound' AND entity_id=$2",[randomUUID(),original.id]);
  const before={...f.calls},r=await recordedStatusQuestion(f,'Did that print?');
  assert.equal(r.body.originalCopyStatus.status,'unavailable');assert.equal(r.body.originalCopyStatus.originalRequestId,original.id);
  for(const key of ['semantic','genericModel','posts','gets','preflight','printers','ops'] as const)assert.equal(f.calls[key],before[key],key);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
 }finally{await f.close();}
});

test('recorded status follow-up excludes a copy begun during ASR processing or at an equal reservation time',async()=>{
 for(const ordering of ['later','equal']){
  const f=await fixture();
  try{
   const b=voiceBody(f,{shippingOrderId:null});assert.equal((await f.call(b,'a','voice-reserve')).response.status,201);
   const original=f.request();await f.call(original);
   if(ordering==='equal')await f.db.query("UPDATE ww_ai_chat_requests SET created_at=(SELECT created_at FROM ww_ai_audit WHERE action='voice_request_reserved' AND entity_id=$1 ORDER BY id ASC LIMIT 1) WHERE id=$2",[b.id,original.id]);
   const before={...f.calls};await uploadVoice(f,b);f.setAsr('Did that print?');
   const result=await f.call(b,'a','voice-assist');assert.equal(result.response.status,200,JSON.stringify(result.body));
   assert.equal(result.body.originalCopyStatus.status,'clarification',ordering);assert.equal(result.body.originalCopyStatus.originalRequestId,undefined);
   for(const key of ['semantic','genericModel','posts','gets','preflight','printers','ops'] as const)assert.equal(f.calls[key],before[key],ordering+':'+key);
   assert.equal(await f.count('ww_ai_shipping_copy_authorizations',b.id),0);
  }finally{await f.close();}
 }
});

test('work resume recorded question retains new ASR and recorded voice source without provider polling or replay',async()=>{
 const f=await fixture();
 try{
  const original=voiceBody(f);await f.call(original,'a','voice-reserve');await uploadVoice(f,original);f.setAsr(EN);await f.call(original,'a','voice-assist');
  const before={...f.calls},asr=f.getAsrCalls(),raw='  ¿Dónde nos quedamos? \n';
  const r=await recordedStatusQuestion(f,raw,'es');
  assert.equal(r.body.transcript,raw);assert.equal(r.body.workResume.status,'available');assert.equal(r.body.shippingCopy,undefined);
  assert.equal(r.body.workResume.entries[0].requestId,original.id);assert.equal(r.body.workResume.entries[0].sourceKind,'recorded_voice');
  assert.equal(r.body.workResume.entries[0].receiptStatus,'queued');assert.match(r.body.reply,/Recibo guardado/);
  assert.deepEqual(f.calls,before);assert.equal(f.getAsrCalls(),asr+1);
  assert.equal((await f.db.query<Record<string,unknown>>('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[r.b.evidenceId])).rows[0].transcript,raw);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
  const status=await f.call(r.b,'a','voice-status');assert.deepEqual(status.body.workResume,r.body.workResume);
  assert.equal(status.body.transcript,raw);assert.deepEqual(f.calls,before);assert.equal(f.getAsrCalls(),asr+1);
 }finally{await f.close();}
});

test('work resume recorded question excludes requests begun during its pending ASR and equal ordering',async()=>{
 for(const ordering of ['later','equal']){
  const f=await fixture();
  try{
   const b=voiceBody(f,{shippingOrderId:null});await f.call(b,'a','voice-reserve');
   const original=f.request();await f.call(original);
   if(ordering==='equal')await f.db.query("UPDATE ww_ai_chat_requests SET created_at=(SELECT created_at FROM ww_ai_audit WHERE action='voice_request_reserved' AND entity_id=$1 ORDER BY id ASC LIMIT 1) WHERE id=$2",[b.id,original.id]);
   const before={...f.calls};await uploadVoice(f,b);f.setAsr('Where did we leave off?');const r=await f.call(b,'a','voice-assist');
   assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.workResume.status,'empty',ordering);
   assert.equal(r.body.workResume.entries.length,0);assert.deepEqual(f.calls,before);
  }finally{await f.close();}
 }
});
test('resume selection recorded Spanish chooses the second mixed-source original and recovers its own ASR without repeating status',async()=>{
 const f=await fixture();
 try{
  const voice=voiceBody(f);await f.call(voice,'a','voice-reserve');await uploadVoice(f,voice);f.setAsr(EN);await f.call(voice,'a','voice-assist');
  await f.call(f.request());const resume=await recordedStatusQuestion(f,'¿Dónde nos quedamos?','es');
  assert.equal(resume.body.workResume.entries.length,2);assert.equal(resume.body.workResume.entries[1].requestId,voice.id);
  const before={...f.calls},asr=f.getAsrCalls(),raw='  Revisa la segunda solicitud. \n';
  const r=await recordedStatusQuestion(f,raw,'es');assert.equal(r.body.originalCopyStatus.status,'queued');
  assert.equal(r.body.originalCopyStatus.originalRequestId,voice.id);assert.equal(r.body.originalCopyStatus.sourceKind,'recorded_voice');
  assert.equal(r.body.originalCopyStatus.resumeRequestId,resume.b.id);assert.equal(r.body.originalCopyStatus.selection,2);
  assert.equal(r.body.transcript,raw);assert.equal(r.body.shippingCopy,undefined);assert.equal(f.calls.gets,before.gets+1);assert.equal(f.getAsrCalls(),asr+1);
  for(const key of ['semantic','genericModel','posts','preflight','printers','ops'] as const)assert.equal(f.calls[key],before[key],key);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
  assert.equal((await f.db.query<Record<string,unknown>>('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[r.b.evidenceId])).rows[0].transcript,raw);
  const calls={...f.calls},status=await f.call(r.b,'a','voice-status');assert.deepEqual(status.body.originalCopyStatus,r.body.originalCopyStatus);
  assert.equal(status.body.transcript,raw);assert.deepEqual(f.calls,calls);assert.equal(f.getAsrCalls(),asr+1);
 }finally{await f.close();}
});

test('resume selection recorded pending intervening turns and a list completed at the new reservation cutoff clarify without polling',async()=>{
 for(const mode of ['pending','equal']){
  const f=await fixture();
  try{
   await f.call(f.request());const resume=f.request({message:'Where did we leave off?'});await f.call(resume);
   if(mode==='pending')await f.call(voiceBody(f,{shippingOrderId:null}),'a','voice-reserve');
   const b=voiceBody(f,{shippingOrderId:null});await f.call(b,'a','voice-reserve');
   if(mode==='equal')await f.db.query("UPDATE ww_ai_audit SET created_at=(SELECT created_at FROM ww_ai_audit WHERE action='voice_request_reserved' AND entity_id=$1 ORDER BY id ASC LIMIT 1) WHERE action='employee_assisted' AND entity_id=$2",[b.id,resume.id]);
   const before={...f.calls};await uploadVoice(f,b);f.setAsr('Check the first request');const r=await f.call(b,'a','voice-assist');
   assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.originalCopyStatus.status,'clarification',mode);
   assert.equal(r.body.originalCopyStatus.originalRequestId,undefined);assert.deepEqual(f.calls,before,mode);
  }finally{await f.close();}
 }
});

test('natural saved status recorded Spanish reads its older voice original and retains distinct ASR through cached recovery',async()=>{
 const f=await fixture();
 try{
  const original=voiceBody(f);await f.call(original,'a','voice-reserve');await uploadVoice(f,original);f.setAsr(EN);await f.call(original,'a','voice-assist');
  await f.call(f.request());const resume=await recordedStatusQuestion(f,'¿Dónde nos quedamos?','es');assert.equal(resume.body.workResume.entries.length,2);
  const before={...f.calls},asr=f.getAsrCalls(),raw='  ¿Puedes revisar la etiqueta anterior de esa lista? \n';
  const r=await recordedStatusQuestion(f,raw,'es');assert.equal(r.body.originalCopyStatus.status,'queued');assert.equal(r.body.originalCopyStatus.originalRequestId,original.id);
  assert.equal(r.body.originalCopyStatus.sourceKind,'recorded_voice');assert.equal(r.body.originalCopyStatus.resumeRequestId,resume.b.id);
  assert.equal(r.body.transcript,raw);assert.equal(r.body.shippingCopy,undefined);assert.equal(f.calls.gets,before.gets+1);assert.equal(f.getReferenceCalls(),1);assert.equal(f.getAsrCalls(),asr+1);
  for(const key of ['semantic','genericModel','posts','preflight','printers','ops'] as const)assert.equal(f.calls[key],before[key],key);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
  const stored=(await f.db.query<Record<string,unknown>>('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[r.b.evidenceId])).rows[0];assert.equal(stored.transcript,raw);
  const calls={...f.calls},status=await f.call(r.b,'a','voice-status');assert.deepEqual(status.body.originalCopyStatus,r.body.originalCopyStatus);
  assert.equal(status.body.transcript,raw);assert.deepEqual(f.calls,calls);assert.equal(f.getReferenceCalls(),1);assert.equal(f.getAsrCalls(),asr+1);
 }finally{await f.close();}
});

test('followup resume recorded Spanish recovers the prior question and original receipt with separate ASR and cached dated recovery',async()=>{
 const f=await fixture();
 try{
  const original=voiceBody(f);await f.call(original,'a','voice-reserve');await uploadVoice(f,original);f.setAsr(EN);await f.call(original,'a','voice-assist');
  await f.call(f.request());await recordedStatusQuestion(f,'¿Dónde nos quedamos?','es');
  const question=await recordedStatusQuestion(f,'¿Puedes revisar la etiqueta anterior de esa lista?','es');assert.equal(question.body.originalCopyStatus.status,'queued');
  const prior=(await f.db.query('SELECT * FROM ww_ai_evidence WHERE id=$1',[question.b.evidenceId])).rows[0];
  const before={...f.calls},refs=f.getReferenceCalls(),asr=f.getAsrCalls(),raw='  ¿Dónde nos quedamos? \n';
  const r=await recordedStatusQuestion(f,raw,'es'),saved=r.body.workResume.statusFollowups;assert.equal(saved.status,'available');
  assert.equal(saved.entries.length,1);assert.equal(saved.entries[0].questionRequestId,question.b.id);assert.equal(saved.entries[0].sourceKind,'recorded_voice');
  assert.equal(saved.entries[0].originalRequestId,original.id);assert.equal(saved.entries[0].originalSourceKind,'recorded_voice');assert.equal(saved.entries[0].answerStatus,'queued');
  assert.equal(saved.entries[0].originalCheckedAt,question.body.originalCopyStatus.checkedAt);assert.equal(saved.workerLivenessVerified,false);assert.equal(saved.providerQueried,false);
  assert.equal(r.body.transcript,raw);assert.deepEqual(f.calls,before);assert.equal(f.getReferenceCalls(),refs);assert.equal(f.getAsrCalls(),asr+1);
  assert.deepEqual((await f.db.query('SELECT * FROM ww_ai_evidence WHERE id=$1',[question.b.evidenceId])).rows[0],prior);
  assert.equal(r.body.workResume.entries.some((e:{requestId:string})=>e.requestId===question.b.id),false);assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
  const status=await f.call(r.b,'a','voice-status');assert.deepEqual(status.body.workResume.statusFollowups,saved);assert.equal(status.body.transcript,raw);
  assert.deepEqual(f.calls,before);assert.equal(f.getReferenceCalls(),refs);assert.equal(f.getAsrCalls(),asr+1);
 }finally{await f.close();}
});

test('voice test transport retains final server ASR, ignores supplied text, and status/archive paths never execute',async()=>{
 const f=await fixture();
 try{
  const b=voiceBody(f,{isTest:true,message:'Client must not choose this message'});
  assert.equal((await f.call(b,'a','voice-reserve')).response.status,201);
  const raw='  '+ES+' \n';await uploadVoice(f,b);f.setAsr(raw);
  const r=await f.call({...b,transcript:EN,message:EN},'a','voice-assist');
  assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.transcript,raw);
  assert.equal(r.body.shippingCopy,undefined);assert.equal(f.getAsrCalls(),1);assert.equal(f.calls.posts,0);
  assert.equal(f.calls.semantic,1);assert.equal(f.calls.genericModel,0);assert.equal(r.body.voiceCopyPreview.executionEnabled,false);
  const source=(await f.db.query<Record<string,any>>('SELECT message,is_test FROM ww_ai_chat_requests WHERE id=$1',[b.id])).rows[0];
  assert.deepEqual(source,{message:raw,is_test:true});
  const e=(await f.db.query<Record<string,any>>('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[b.evidenceId])).rows[0];assert.equal(e.transcript,raw);
  const before={...f.calls},status=await f.call(b,'a','voice-status');assert.equal(status.body.status,'complete');assert.equal(status.body.transcript,raw);
  assert.deepEqual(f.calls,before);assert.equal(f.getAsrCalls(),1);assert.equal(JSON.stringify(status.body).includes('sessionHash'),false);
  const p=await f.call({id:b.evidenceId},'a','process');assert.equal(p.response.status,200);assert.equal(p.body.transcript,raw);assert.deepEqual(f.calls,before);
  const typed=await f.call({...b,message:ES});assert.equal(typed.response.status,409);assert.equal(typed.body.code,'voice_source');
 }finally{await f.close();}
});
test('voice source, actor, session, route, cancellation and archived audio guards deny before ASR or print',async()=>{
 const f=await fixture();
 try{
  const b=voiceBody(f);assert.equal((await f.call(b,'a','voice-reserve')).response.status,201);
  for(const [changed,user] of [[b,'b'],[b,'aOtherSession'],[{...b,evidenceId:randomUUID()},'a'],[{...b,shippingRoute:{...route,printerId:99}},'a'],[{...b,isTest:true},'a'],[{...b,shippingOrderId:'1732904685127346082'},'a']] as const){
   const r=await f.call(changed,user as keyof typeof users,'voice-assist');assert.ok([403,409].includes(r.response.status),JSON.stringify(r.body));
  }
  const cancelled=await f.call(b,'a','voice-cancel');assert.equal(cancelled.body.cancelled,true);
  await uploadVoice(f,b);assert.equal((await f.call(b,'a','voice-assist')).response.status,409);
  assert.equal((await f.call(b,'a','voice-status')).body.status,'cancelled');
  const reuse=voiceBody(f,{evidenceId:b.evidenceId});assert.equal((await f.call(reuse,'a','voice-reserve')).response.status,409);
  const ordinary=voiceBody(f);await uploadVoice(f,ordinary);
  assert.equal((await f.call(ordinary,'a','voice-reserve')).response.status,409);
  assert.equal(f.getAsrCalls(),0);assert.equal(f.calls.posts,0);assert.equal(f.calls.semantic,0);
 }finally{await f.close();}
});
test('voice EN label and ES slip execute once with canonical source and status-only replay',async t=>{
 const health=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=health'));
 if(!(await health.json()).voiceExistingCopyEnabled){t.skip('Staged voice execution gate disabled; must run before enable release');return;}
 const f=await fixture();
 try{
  for(const [message,language,document] of [[EN,'en','label'],[ES,'es','slip'],['Print the existing TikTok label copy for order '+[...ORDER].map(n=>['zero','one','two','three','four','five','six','seven','eight','nine'][+n]).join(' ')+'.','en','label']] as const){
   const b=voiceBody(f,{language});const reserve=await f.call(b,'a','voice-reserve');
   assert.equal(reserve.response.status,201);assert.equal(reserve.body.executionEnabled,true,'voice release gate must be enabled for positive acceptance');
   await uploadVoice(f,b);f.setAsr(message);
   const r=await f.call(b,'a','voice-assist');assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.shippingCopy.status,'queued');
   assert.equal(r.body.transcript,message);assert.equal(f.claimsSeen.at(-1)?.binding.document,document);
   const source=(await f.db.query<Record<string,any>>("SELECT details FROM ww_ai_audit WHERE action='assist_caller_bound' AND entity_id=$1",[b.id])).rows[0].details;
   assert.equal(source.mode,'voice_copy_capable');assert.equal(source.voiceSource.evidenceId,b.evidenceId);assert.equal(source.voiceSource.sourceHash,digest(wav));
   assert.equal(source.voiceSource.transcriptHash,digest(message));assert.equal(source.dispatchAuthority,true);
   const before={...f.calls},asr=f.getAsrCalls();const retry=await f.call(b,'a','voice-status');
   assert.equal(retry.body.shippingCopy.status,'queued');assert.equal(retry.body.shippingCopy.reconciled,true);
   assert.equal(f.calls.gets,before.gets+1);for(const key of ['semantic','genericModel','printers','preflight','posts','ops'] as const)assert.equal(f.calls[key],before[key]);
   assert.equal(f.getAsrCalls(),asr);
   const replay=await f.call(b,'a','voice-assist');assert.equal(replay.body.shippingCopy.status,'queued');assert.equal(f.getAsrCalls(),asr);
  }
  assert.equal(f.calls.posts,3);assert.equal(f.calls.semantic,3);assert.equal(f.calls.genericModel,0);
 }finally{await f.close();}
});
test('voice lost acknowledgment and failed final response reconcile without new ASR, model, source or POST',async t=>{
 const health=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=health'));
 if(!(await health.json()).voiceExistingCopyEnabled){t.skip('Staged voice execution gate disabled; must run before enable release');return;}
 for(const options of [{lostAck:true},{failFinalReply:true}]){
  const f=await fixture(options);
  try{
   const b=voiceBody(f);await f.call(b,'a','voice-reserve');await uploadVoice(f,b);
   const first=await f.call(b,'a','voice-assist');assert.equal(f.calls.posts,1);
   if(options.lostAck)assert.equal(first.body.shippingCopy.status,'unknown');else assert.equal(first.response.status,503);
   const before={...f.calls},asr=f.getAsrCalls();f.setOpsOutage();f.setAsr('Never reread this');
   const r=await f.call(b,'a','voice-status');assert.equal(r.body.shippingCopy.status,'queued');assert.equal(r.body.shippingCopy.reconciled,true);
   for(const key of ['semantic','genericModel','printers','preflight','posts','ops'] as const)assert.equal(f.calls[key],before[key]);
   assert.equal(f.calls.gets,before.gets+1);assert.equal(f.getAsrCalls(),asr);
  }finally{await f.close();}
 }
});
test('voice stop prevents new authority and issued ticket redemption while existing status remains available',async t=>{
 const health=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=health'));
 if(!(await health.json()).voiceExistingCopyEnabled){t.skip('Staged voice execution gate disabled; must run before enable release');return;}
 const f=await fixture();
 try{
  const b=voiceBody(f);await f.call(b,'a','voice-reserve');await uploadVoice(f,b);
  assert.equal((await f.call(b,'a','voice-assist')).body.shippingCopy.status,'queued');
  const claims=f.claimsSeen[0],ticket=issueShippingCopyTicket(claims.binding,'execute',secret).ticket;
  process.env.WW_AI_VOICE_COPY_DISABLED='1';
  const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=shipping-copy-redeem',{headers:{authorization:'Bearer '+ticket}}));
  assert.equal((await response.json()).dispatchAllowed,false);
  assert.equal((await f.call(b,'a','voice-status')).body.shippingCopy.status,'queued');
  const disabled=voiceBody(f);assert.equal((await f.call(disabled,'a','voice-reserve')).body.executionEnabled,false);
  await uploadVoice(f,disabled);delete process.env.WW_AI_VOICE_COPY_DISABLED;
  const before={...f.calls};const r=await f.call(disabled,'a','voice-assist');assert.equal(r.response.status,200);assert.equal(r.body.shippingCopy,undefined);
  assert.equal(f.calls.posts,before.posts);assert.equal(f.calls.semantic,before.semantic+1);assert.equal(r.body.voiceCopyPreview.executionEnabled,false);
 }finally{delete process.env.WW_AI_VOICE_COPY_DISABLED;await f.close();}
});

test('voice cannot choose an unselected target or substitute a dropped digit, including four-to-three repeated digits',async t=>{
 const health=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=health'));
 if(!(await health.json()).voiceExistingCopyEnabled){t.skip('Staged execution disabled; run before enable release');return;}
 const f=await fixture();
 try{
  for(const shippingOrderId of [null,'1732904685127346082','1730000290468512734']){
   const b=voiceBody(f,{shippingOrderId});await f.call(b,'a','voice-reserve');await uploadVoice(f,b);
   f.setAsr(shippingOrderId==='1730000290468512734'?'Print the existing TikTok label copy for order 173000290468512734.':EN);
   const r=await f.call(b,'a','voice-assist');assert.equal(r.response.status,200,JSON.stringify(r.body));
   if(shippingOrderId===null){assert.equal(r.body.shippingCopy,undefined);assert.equal(r.body.voiceCopyPreview.executionEnabled,false);assert.match(r.body.reply,/Enter the exact TikTok order/);}
   else assert.equal(r.body.shippingCopy.status,'reference_required');
   assert.equal(f.calls.posts,0);assert.equal(f.calls.printers,0);assert.equal(f.calls.preflight,0);
   // The independent captured target cannot be rewritten to match a transcript.
   assert.equal((await f.call({...b,shippingOrderId:ORDER},'a','voice-assist')).response.status,409);
  }
 }finally{await f.close();}
});

test('unclear bound voice wording is clarified without a historical lookup, grant or generic answer',async()=>{
 const f=await fixture();
 try{
  const b=voiceBody(f,{isTest:true});await f.call(b,'a','voice-reserve');await uploadVoice(f,b);
  f.setAsr('Imprame la tiqueta de TikTok del pedido '+ORDER+'.');
  const r=await f.call(b,'a','voice-assist');assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.voiceCopyPreview.plan.decision,'clarify');
  assert.equal(f.calls.semantic,1);assert.equal(f.calls.genericModel,0);assert.equal(f.calls.preflight,0);assert.equal(f.calls.posts,0);
 }finally{await f.close();}
});
test('voice read-only tools cannot borrow an old order reference and return a useful clarification without dispatch',async()=>{
 const f=await fixture({voiceReadOnlyTool:true});
 try{
  await f.db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,reply,state,is_test) VALUES($1,$2,'general','warehouse',$3,'Old answer','complete',true)",[randomUUID(),users.a.id,'Look up TikTok order '+ORDER+'.']);
  const b=voiceBody(f,{isTest:true,shippingOrderId:null});await f.call(b,'a','voice-reserve');await uploadVoice(f,b);
  f.setAsr('What is the current status?');
  const r=await f.call(b,'a','voice-assist');assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.shippingCopy.status,'reference_required');assert.match(r.body.reply,/could not clearly identify/);
  assert.equal(f.calls.genericModel,1);assert.equal(f.calls.preflight,0);assert.equal(f.calls.posts,0);assert.equal(f.calls.semantic,0);
  const before={...f.calls};assert.equal((await f.call(b,'a','voice-status')).body.status,'complete');assert.deepEqual(f.calls,before);
 }finally{await f.close();}
});


const DESTINATION_EN='Choose the print destination beside the message, then record a new request without naming a destination in the recording. No print was sent.';
const DESTINATION_ES='Elige el destino de impresión junto al mensaje y graba una nueva solicitud sin indicar un destino en la grabación. No se envió ninguna impresión.';
async function noDestinationDispatch(f:Awaited<ReturnType<typeof fixture>>,id:string){
 assert.equal(await f.count('ww_ai_shipping_copy_authorizations',id),0);
 const attempts=await f.db.query<{n:number}>("SELECT count(*)::int AS n FROM ww_ai_audit WHERE entity_id=$1 AND action='shipping_copy_dispatch_attempt'",[id]);assert.equal(attempts.rows[0].n,0);
}
test('otherwise-valid recorded EN/ES destination requests clarify before grant/dispatch even for matching, unknown or multiple printer words',async()=>{
 const f=await fixture();
 try{
  const cases=[
   [EN+' On printer B.','en'],[ES+' En la impresora B.','es'],
   [EN+' On the Synthetic Zebra.','en'],[EN+' At the Synthetic Pack Station.','en'],
   [EN+' On printer A or printer B.','en'],[ES+' En una estación desconocida.','es'],
   [EN+' To an unknown destination.','en'],[ES+' En los destinos indicados.','es'],
   [EN+' On BigZebra.','en'],
  ] as const;
  for(const [message,language]of cases){
   const b=voiceBody(f,{language});assert.equal((await f.call(b,'a','voice-reserve')).response.status,201);await uploadVoice(f,b);f.setAsr(message);
   const before={...f.calls},r=await f.call(b,'a','voice-assist');assert.equal(r.response.status,200,JSON.stringify(r.body));
   assert.equal(r.body.reply,language==='es'?DESTINATION_ES:DESTINATION_EN);assert.equal(r.body.transcript,message);
   assert.equal(r.body.shippingCopy.status,'reference_required');assert.equal(r.body.shippingCopy.requestId,b.id);
   assert.equal(r.body.shippingCopy.postagePurchased,false);assert.equal(r.body.shippingCopy.physicalPrintVerified,false);
   assert.equal(f.calls.semantic,before.semantic+1);for(const key of ['genericModel','printers','preflight','posts','gets'] as const)assert.equal(f.calls[key],before[key],key);
   await noDestinationDispatch(f,b.id);
   const chat=(await f.db.query<{message:string}>('SELECT message FROM ww_ai_chat_requests WHERE id=$1',[b.id])).rows[0];
   const evidence=(await f.db.query<{transcript:string;sha256:string}>('SELECT transcript,sha256 FROM ww_ai_evidence WHERE id=$1',[b.evidenceId])).rows[0];
   const canonical=(await f.db.query<{details:{message:string;transcriptHash:string;sourceHash:string}}>("SELECT details FROM ww_ai_audit WHERE action='voice_request_transcribed' AND entity_id=$1",[b.id])).rows[0].details;
   assert.equal(chat.message,message);assert.equal(evidence.transcript,message);assert.equal(evidence.sha256,digest(wav));
   assert.equal(canonical.message,message);assert.equal(canonical.transcriptHash,digest(message));assert.equal(canonical.sourceHash,digest(wav));
   const after={...f.calls},asr=f.getAsrCalls(),status=await f.call(b,'a','voice-status');assert.equal(status.body.reply,r.body.reply);
   assert.deepEqual(f.calls,after);assert.equal(f.getAsrCalls(),asr);await noDestinationDispatch(f,b.id);
  }
  // Original no-destination positive EN/ES/spoken-order tests above remain
  // unchanged and prove once-only accepted-queue behavior separately.
 }finally{await f.close();}
});
test('independent captured order mismatch keeps precedence over the new spoken destination clarification',async()=>{
 const f=await fixture();
 try{
  const b=voiceBody(f,{shippingOrderId:'1732904685127346082'}),message=EN+' On printer B.';
  await f.call(b,'a','voice-reserve');await uploadVoice(f,b);f.setAsr(message);
  const r=await f.call(b,'a','voice-assist');assert.equal(r.response.status,200);assert.equal(r.body.shippingCopy.status,'reference_required');
  assert.match(r.body.reply,/spoken order does not match the order entered before recording/);assert.notEqual(r.body.reply,DESTINATION_EN);
  assert.equal(r.body.transcript,message);assert.equal(f.calls.semantic,1);assert.equal(f.calls.posts,0);assert.equal(f.calls.printers,0);await noDestinationDispatch(f,b.id);
 }finally{await f.close();}
});
test('historical already-issued voice request containing destination words recovers original route GET-only before saved reply or new guard',async()=>{
 const f=await fixture();
 try{
  const b=voiceBody(f),message=EN+' On printer B.';
  await f.call(b,'a','voice-reserve');await uploadVoice(f,b);f.setAsr(message);
  const guarded=await f.call(b,'a','voice-assist');assert.equal(guarded.body.reply,DESTINATION_EN);await noDestinationDispatch(f,b.id);
  // Synthetic historical fixture setup only: model a durable authorization/
  // attempt already issued by an earlier release for this exact frozen source.
  // No source/ASR/hash is rewritten and no executor/POST runs during setup.
  const binding=normalizeShippingCopyBinding({version:1,requestId:b.id,actorId:users.a.id,entityType:b.entityType,entityId:b.entityId,channel:'TikTok',orderId:ORDER,tracking:TRACK,requestedPrinterId:11,printerId:22,station:route.station,document:'label',isTest:false});
  const created=new Date(Date.now()-1000).toISOString(),expires=new Date(Date.now()+120000).toISOString();
  await f.db.query('INSERT INTO ww_ai_shipping_copy_authorizations(request_id,actor_id,session_hash,binding,binding_hash,created_at,dispatch_expires_at) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)',[b.id,users.a.id,digest(users.a.token),JSON.stringify(binding),digest(JSON.stringify(binding)),created,expires]);
  await f.db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',[users.a.id,'shipping_copy_dispatch_attempt',b.id,JSON.stringify({binding,postagePurchased:false})]);
  const before={...f.calls},asr=f.getAsrCalls();f.setOpsOutage();f.setAsr('Do not start another ASR');
  const tampered=await f.call({...b,shippingRoute:{...route,printerId:99}},'a','voice-status');assert.equal(tampered.response.status,409);assert.deepEqual(f.calls,before);
  for(const op of ['voice-status','voice-assist']){
   const r=await f.call(b,'a',op);assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.shippingCopy.status,'queued');assert.equal(r.body.shippingCopy.reconciled,true);
   assert.equal(f.claimsSeen.at(-1)?.mode,'status');assert.equal(f.claimsSeen.at(-1)?.binding.printerId,22);assert.equal(f.claimsSeen.at(-1)?.binding.station,route.station);
   assert.equal(r.body.transcript,message);
  }
  for(const key of ['semantic','genericModel','printers','preflight','posts','ops'] as const)assert.equal(f.calls[key],before[key]);
  assert.equal(f.calls.gets,before.gets+2);assert.equal(f.getAsrCalls(),asr);assert.equal(f.calls.posts,0);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',b.id),1);
  assert.equal((await f.db.query<{n:number}>("SELECT count(*)::int AS n FROM ww_ai_audit WHERE entity_id=$1 AND action='shipping_copy_dispatch_attempt'",[b.id])).rows[0].n,1);
  assert.equal((await f.db.query<{message:string}>('SELECT message FROM ww_ai_chat_requests WHERE id=$1',[b.id])).rows[0].message,message);
 }finally{await f.close();}
});

async function pendingBackground(f:Awaited<ReturnType<typeof fixture>>,message='Did that print?'){
 const b=voiceBody(f,{shippingOrderId:null,statusContinuation:'after_response_v1'});
 assert.equal((await f.call(b,'a','voice-reserve')).response.status,201);await uploadVoice(f,b);f.setAsr(message);
 const r=await f.call(b,'a','voice-assist');return {b,...r};
}
test('background native status persists same pending question, resumes before model, executes once and recovers saved dated result',async()=>{
 const f=await fixture({scheduler:'queue'});
 try{
  const original=f.request();await f.call(original);const before={...f.calls};
  const r=await pendingBackground(f);assert.equal(r.response.status,202,JSON.stringify(r.body));assert.equal(r.body.status,'pending');assert.equal(r.body.transcriptionStatus,'complete');
  assert.equal(r.body.reply,undefined);assert.equal(r.body.shippingCopy,undefined);assert.equal(f.callbacks.length,1);assert.deepEqual(f.calls,before);
  assert.equal((await f.db.query<{state:string}>('SELECT state FROM ww_ai_chat_requests WHERE id=$1',[r.b.id])).rows[0].state,'pending');
  const asr=f.getAsrCalls();
  for(const op of ['voice-assist','voice-status']){const saved=await f.call(r.b,'a',op);assert.equal(saved.body.status,'pending');assert.equal(saved.body.transcript,'Did that print?');}
  assert.equal(f.callbacks.length,1);assert.equal(f.getAsrCalls(),asr);assert.deepEqual(f.calls,before);
  const resumed=await f.call(f.request({message:'Where did we leave off?'}));
  const entry=resumed.body.workResume.statusFollowups.entries.find((e:{questionRequestId:string})=>e.questionRequestId===r.b.id);
  assert.ok(entry,JSON.stringify(resumed.body));assert.equal(entry.processingState,'pending');assert.equal(entry.modelState,'not_recorded');assert.equal(entry.answerStatus,'unverified');
  await f.callbacks[0]();await f.callbacks[0]();
  const saved=await f.call(r.b,'a','voice-status');assert.equal(saved.body.status,'complete',JSON.stringify(saved.body));
  assert.equal(saved.body.originalCopyStatus.originalRequestId,original.id);assert.equal(saved.body.originalCopyStatus.status,'queued');
  assert.equal(saved.body.shippingCopy,undefined);assert.equal(saved.body.workerLivenessVerified,false);assert.equal(f.calls.gets,before.gets+1);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
  const phases=(await f.db.query<{action:string}>("SELECT action FROM ww_ai_audit WHERE entity_id=$1 AND action LIKE 'recorded_status_worker_%'",[r.b.id])).rows;
  for(const phase of ['prepared','scheduled','started'])assert.equal(phases.filter(row=>row.action==='recorded_status_worker_'+phase).length,1);
  const calls={...f.calls};const again=await f.call(r.b,'a','voice-assist');assert.deepEqual(again.body.originalCopyStatus,saved.body.originalCopyStatus);
  assert.deepEqual(f.calls,calls);assert.equal(f.getAsrCalls(),asr);assert.equal(f.callbacks.length,1);
 }finally{await f.close();}
});
test('background native status admission failures and uncertain registration preserve failure without callback or submit replay',async()=>{
 for(const scheduler of ['throw','register_throw','write_fail'] as const){
  const f=await fixture({scheduler});
  try{
   await f.call(f.request());const before={...f.calls},r=await pendingBackground(f);assert.equal(r.body.status,'failed',JSON.stringify(r.body));
   for(const callback of f.callbacks)await callback();const asr=f.getAsrCalls();
   for(const op of ['voice-status','voice-assist'])assert.equal((await f.call(r.b,'a',op)).body.status,'failed');
   assert.deepEqual(f.calls,before);assert.equal(f.getAsrCalls(),asr);assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
   assert.equal((await f.db.query<{n:number}>("SELECT count(*)::int AS n FROM ww_ai_audit WHERE entity_id=$1 AND action='recorded_status_worker_started'",[r.b.id])).rows[0].n,0);
  }finally{await f.close();}
 }
});
test('background native status requalifies source and active session before work without retry',async()=>{
 for(const change of ['session','source']){
  const f=await fixture({scheduler:'queue'});
  try{
   await f.call(f.request());const r=await pendingBackground(f);assert.equal(r.body.status,'pending');const before={...f.calls};
   if(change==='session')await f.db.query('UPDATE "User" SET active=false WHERE id=$1',[users.a.id]);
   else await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{sourceHash}',to_jsonb($2::text)) WHERE entity_id=$1 AND action='voice_request_transcribed'",[r.b.id,'f'.repeat(64)]);
   await f.callbacks[0]();await f.callbacks[0]();assert.deepEqual(f.calls,before);
   assert.equal((await f.db.query<{state:string}>('SELECT state FROM ww_ai_chat_requests WHERE id=$1',[r.b.id])).rows[0].state,'failed');
   assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);
  }finally{await f.close();}
 }
});
test('background native status dropped callback expires honestly without liveness or recovery execution',async()=>{
 const f=await fixture({scheduler:'queue'}),now=Date.now;
 try{
  await f.call(f.request());const r=await pendingBackground(f);assert.equal(r.body.status,'pending');const before={...f.calls},asr=f.getAsrCalls();
  const t=now()+50000;Date.now=()=>t;
  const status=await f.call(r.b,'a','voice-status');assert.equal(status.body.status,'failed',JSON.stringify(status.body));
  assert.equal(status.body.questionPhase,'expired_unconfirmed');assert.equal(status.body.recordedQuestionState,'pending');assert.equal(status.body.workerLivenessVerified,false);
  assert.deepEqual(f.calls,before);assert.equal(f.getAsrCalls(),asr);assert.equal(f.callbacks.length,1);
  await f.callbacks[0]();assert.deepEqual(f.calls,before);
 }finally{Date.now=now;await f.close();}
});
test('background native selected and natural status use only existing status/model ports and retain same question',async()=>{
 for(const message of ['Check the first request','Can you check on the older label from that list?']){
  const f=await fixture({scheduler:'queue'});
  try{
   const older=f.request();await f.call(older);await f.call(f.request());
   await f.db.query("UPDATE ww_ai_chat_requests SET created_at=created_at-interval '1 minute' WHERE id=$1",[older.id]);
   await f.call(f.request({message:'Where did we leave off?'}));
   const before={...f.calls},r=await pendingBackground(f,message);assert.equal(r.response.status,202,JSON.stringify(r.body));assert.deepEqual(f.calls,before);
   await f.callbacks[0]();const status=await f.call(r.b,'a','voice-status');assert.equal(status.body.status,'complete',JSON.stringify(status.body));
   assert.equal(status.body.originalCopyStatus.status,'queued');assert.equal(status.body.shippingCopy,undefined);assert.equal(f.calls.gets,before.gets+1);
   assert.equal(await f.count('ww_ai_shipping_copy_authorizations',r.b.id),0);assert.equal(f.calls.posts,before.posts);assert.equal(f.calls.genericModel,before.genericModel);
   assert.equal(f.getReferenceCalls(),message.startsWith('Can')?1:0);
  }finally{await f.close();}
 }
});


test('background opt-in never defers copy-capable or general assistant branches',async()=>{
 const f=await fixture({scheduler:'queue'});
 try{
  for(const message of [EN,'How can I help with receiving?']){
   const b=voiceBody(f,{statusContinuation:'after_response_v1'});await f.call(b,'a','voice-reserve');await uploadVoice(f,b);f.setAsr(message);
   const r=await f.call(b,'a','voice-assist');assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.status,'complete');
   assert.equal(f.callbacks.length,0);assert.equal((await f.db.query<{n:number}>("SELECT count(*)::int AS n FROM ww_ai_audit WHERE entity_id=$1 AND action='recorded_status_worker_prepared'",[b.id])).rows[0].n,0);
  }
  assert.equal(f.calls.posts,1);assert.equal(f.calls.genericModel,1);
 }finally{await f.close();}
});
