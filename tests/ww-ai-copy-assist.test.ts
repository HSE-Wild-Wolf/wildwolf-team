import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';
import {verifyShippingCopyTicket,issueShippingCopyTicket} from '../lib/ww-ai-shipping-copy';

const ORDER='1730000000000000001',TRACK='1Z1234567890123456',secret='synthetic-copy-assist-secret-only';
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
async function fixture(options:{referenceMode?:'outage'|'source-change'|'invalid';holdReference?:boolean;lostAck?:boolean;failFinalReply?:boolean}={}){
  Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:secret,OPENAI_API_KEY:'synthetic-never-live',WW_AI_OPS_READ_KEY:'synthetic-read-only',WW_AI_PROXY_SECRET:'synthetic-proxy-only'});
  const db=new PGlite(),events:string[]=[];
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
    if(failFinal&&sql.startsWith('UPDATE ww_ai_chat_requests SET reply=')&&calls.posts>0){failFinal=false;throw Error('Synthetic final reply write failure');}
    const result=await db.query<Record<string,any>>(sql,args);
    if(sql==='COMMIT'||sql==='ROLLBACK')inTransaction=false;
    events.push(sql);
    return {rows:result.rows,rowCount:result.affectedRows||result.rows.length};
  };
  installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
  let referenceCalls=0;
  let releaseReference=()=>{},markReference=()=>{};
  const referenceGate=new Promise<void>(resolve=>{releaseReference=resolve;}),referenceReady=new Promise<void>(resolve=>{markReference=resolve;});
  const originalFetch=globalThis.fetch,calls={semantic:0,genericModel:0,printers:0,preflight:0,posts:0,gets:0,ops:0,unmocked:0};
  const claimsSeen:ReturnType<typeof verifyShippingCopyTicket>[]=[];
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));
    if(url.origin==='https://api.openai.com'&&url.pathname==='/v1/responses'){
      assert.equal(init?.method,'POST');const body=JSON.parse(String(init.body));
      if(body.text?.format?.name==='wild_wolf_saved_copy_reference'){
        referenceCalls++;markReference();if(options.holdReference)await referenceGate;assert.equal(body.store,false);assert.equal(body.tools,undefined);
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
        assert.deepEqual(Object.keys(supplied),['currentMessage']);
        const document=/lista de empaque|packing slip/i.test(message)?'slip':'label';
        return Response.json({status:'completed',output:[{type:'message',status:'completed',content:[{type:'output_text',text:JSON.stringify({decision:'execute',document,orderId:ORDER,tracking:null,authorizationText:message,reason:'explicit_copy'})}]}]});
      }
      calls.genericModel++;events.push('GENERIC_MODEL');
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
  return {db,calls,events,claimsSeen,call,request,count,getReferenceCalls:()=>referenceCalls,waitReference:()=>referenceReady,releaseReference:()=>releaseReference(),setOpsOutage:()=>{failOps=true;},close:async()=>{globalThis.fetch=originalFetch;await db.close();assert.equal(calls.unmocked,0);}};
}
test('typed English label and Spanish slip copies use deterministic receipts with committed grants and no final model',async()=>{
  const f=await fixture();
  try{
    for(const [message,language,document] of [[EN,'en','label'],[ES,'es','slip']] as const){
      const request=f.request({message,language}),result=await f.call(request);
      assert.equal(result.response.status,200);assert.equal(result.body.shippingCopy.status,'queued');
      assert.equal(result.body.shippingCopy.requestId,request.id);assert.equal(result.body.shippingCopy.postagePurchased,false);
      assert.equal(result.body.shippingCopy.physicalPrintVerified,false);
      assert.match(result.body.reply,language==='es'?/aceptada en la cola/:/accepted in the queue/);
      assert.equal(f.claimsSeen.at(-1)?.binding.document,document);
      assert.equal(await f.count('ww_ai_shipping_copy_authorizations',String(request.id)),1);
      const source=(await f.db.query<Record<string,any>>('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0];
      assert.equal(source.message,message);assert.equal(source.state,'complete');
    }
    assert.deepEqual({...f.calls},{semantic:2,genericModel:0,printers:2,preflight:2,posts:2,gets:0,ops:0,unmocked:0});
    const lastPost=f.events.lastIndexOf('BRIDGE_POST');assert.equal(f.events.slice(lastPost+1).some(v=>v==='SEMANTIC'||v==='GENERIC_MODEL'),false);
  }finally{await f.close();}
});

test('work resume typed reload request returns recorded source receipts without new model provider or original mutations',async()=>{
 const f=await fixture();
 try{
  const original=f.request();await f.call(original);
  const before={...f.calls},stored=(await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[original.id])).rows[0];
  const audit=(await f.db.query('SELECT * FROM ww_ai_audit WHERE entity_id=$1 ORDER BY id',[original.id])).rows;
  const request=f.request({message:'Where did we leave off?'}),r=await f.call(request);
  assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.workResume.status,'available');
  assert.equal(r.body.workResume.entries.length,1);const entry=r.body.workResume.entries[0];
  assert.equal(entry.requestId,original.id);assert.equal(entry.sourceKind,'typed');assert.equal(entry.excerpt,EN);
  assert.equal(entry.receiptStatus,'queued');assert.ok(entry.requestCreatedAt);assert.ok(entry.receiptRecordedAt);
  assert.equal(r.body.workResume.providerQueried,false);assert.equal(r.body.workResume.atomicAcrossRecords,false);
  assert.equal(r.body.shippingCopy,undefined);assert.deepEqual(f.calls,before);assert.match(r.body.reply,/recorded results|Saved receipt/);
  assert.deepEqual((await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[original.id])).rows[0],stored);
  assert.deepEqual((await f.db.query('SELECT * FROM ww_ai_audit WHERE entity_id=$1 ORDER BY id',[original.id])).rows,audit);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',request.id),0);
  const replay=await f.call(request);assert.deepEqual(replay.body.workResume,r.body.workResume);assert.deepEqual(f.calls,before);
 }finally{await f.close();}
});

test('work resume typed separates a saved pending processing state from an absent queue receipt',async()=>{
 const f=await fixture();
 try{
  const original=f.request();await f.call(original);
  await f.db.query("UPDATE ww_ai_chat_requests SET state='pending' WHERE id=$1",[original.id]);
  await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{shippingCopy}','null'::jsonb) WHERE action='employee_assisted' AND entity_id=$1",[original.id]);
  const before={...f.calls},r=await f.call(f.request({message:'Resume my work'}));
  assert.equal(r.body.workResume.entries[0].processingState,'pending');assert.equal(r.body.workResume.entries[0].receiptStatus,'unverified');
  assert.equal(r.body.workResume.entries[0].receiptRecordedAt,null);assert.doesNotMatch(r.body.reply,/Saved receipt: queued/);
  assert.match(r.body.reply,/processing state: pending/);assert.deepEqual(f.calls,before);
 }finally{await f.close();}
});

test('work resume typed withholds incompatible original sources and excludes other sessions and test contexts',async()=>{
 const f=await fixture();
 try{
  const good=f.request(),incompatible=f.request({message:ES});await f.call(good);await f.call(incompatible);
  await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{mode}','\"read_only\"'::jsonb) WHERE action='assist_caller_bound' AND entity_id=$1",[incompatible.id]);
  const before={...f.calls},r=await f.call(f.request({message:'What were we working on?'}));
  assert.equal(r.body.workResume.status,'partial');assert.equal(r.body.workResume.entries.length,1);
  assert.equal(r.body.workResume.entries[0].requestId,good.id);assert.equal(JSON.stringify(r.body.workResume).includes('lista de empaque'),false);
  const other=await f.call(f.request({message:'Where did we leave off?'}),'aOtherSession');
  assert.equal(other.body.workResume.status,'empty');assert.equal(other.body.workResume.entries.length,0);
  const test=await f.call(f.request({message:'Where did we leave off?',isTest:true}));
  assert.equal(test.body.workResume.status,'unavailable');assert.equal(test.body.workResume.entries.length,0);
  assert.deepEqual(f.calls,before);
 }finally{await f.close();}
});
test('resume selection typed checks the second saved original once and caches its dated source answer',async()=>{
 const f=await fixture();
 try{
  const first=f.request(),second=f.request({message:ES});await f.call(first);await f.call(second);
  const resume=f.request({message:'Where did we leave off?'}),list=await f.call(resume);
  assert.equal(list.body.workResume.entries.length,2);
  const selected=list.body.workResume.entries[1].requestId;
  const original=(await f.db.query<Record<string,unknown>>('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[selected])).rows[0];
  const before={...f.calls},question=f.request({message:'Check the second request'}),r=await f.call(question);
  assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.originalCopyStatus.status,'queued');
  assert.equal(r.body.originalCopyStatus.originalRequestId,selected);assert.equal(r.body.originalCopyStatus.resumeRequestId,resume.id);
  assert.equal(r.body.originalCopyStatus.selection,2);assert.equal(r.body.originalCopyStatus.sourceKind,'typed');assert.equal(r.body.shippingCopy,undefined);
  assert.equal(f.calls.gets,before.gets+1);
  for(const key of ['semantic','genericModel','posts','preflight','printers','ops'] as const)assert.equal(f.calls[key],before[key],key);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',question.id),0);
  const after=(await f.db.query<Record<string,unknown>>('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[selected])).rows[0];
  for(const key of ['id','actor_id','entity_type','entity_id','message','state','created_at','updated_at'])assert.deepEqual(after[key],original[key],key);
  const calls={...f.calls},again=await f.call(question);assert.deepEqual(again.body.originalCopyStatus,r.body.originalCopyStatus);assert.deepEqual(f.calls,calls);
 }finally{await f.close();}
});

test('resume selection typed clarifies missing stale intervening out of range or different session lists without model or provider work',async()=>{
 for(const mode of ['missing','stale','topic','range','session','test']){
  const f=await fixture();
  try{
   await f.call(f.request());const resume=f.request({message:'Where did we leave off?'});
   if(mode!=='missing')assert.equal((await f.call(resume)).body.workResume.status,'available');
   if(mode==='stale')await f.db.query("UPDATE ww_ai_audit SET created_at=now()-interval '31 minutes' WHERE action='employee_assisted' AND entity_id=$1",[resume.id]);
   if(mode==='topic')await f.call(f.request({message:'How should I organize tomorrow?'}));
   const before={...f.calls},r=await f.call(f.request({message:mode==='range'?'Check the third request':'Check the first request',isTest:mode==='test'}),mode==='session'?'aOtherSession':'a');
   assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.originalCopyStatus.status,'clarification',mode);
   assert.equal(r.body.originalCopyStatus.originalRequestId,undefined);assert.deepEqual(f.calls,before,mode);
  }finally{await f.close();}
 }
});

test('resume selection typed rejects an altered original source association without a fallback or new grant',async()=>{
 const f=await fixture();
 try{
  const original=f.request();await f.call(original);await f.call(f.request({message:'Where did we leave off?'}));
  await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{mode}','\"voice_copy_capable\"'::jsonb) WHERE action='assist_caller_bound' AND entity_id=$1",[original.id]);
  const before={...f.calls},question=f.request({message:'Check the first request'}),r=await f.call(question);
  assert.equal(r.body.originalCopyStatus.status,'unavailable');assert.equal(r.body.shippingCopy,undefined);assert.deepEqual(f.calls,before);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',question.id),0);
 }finally{await f.close();}
});

test('natural saved status typed English Spanish resolves one older original with bounded model usage and cached status',async()=>{
 for(const [message,language] of [['Can you check on the older label from that list?','en'],['¿Puedes revisar la etiqueta anterior de esa lista?','es']]){
  const f=await fixture();
  try{
   const older=f.request();await f.call(older);await f.call(f.request({message:ES}));
   const resume=f.request({message:'Where did we leave off?'});assert.equal((await f.call(resume)).body.workResume.entries.length,2);
   const before={...f.calls},question=f.request({message,language}),r=await f.call(question);
   assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.originalCopyStatus.status,'queued');
   assert.equal(r.body.originalCopyStatus.originalRequestId,older.id);assert.equal(r.body.originalCopyStatus.resumeRequestId,resume.id);
   assert.equal(r.body.shippingCopy,undefined);assert.equal(f.calls.gets,before.gets+1);assert.equal(f.getReferenceCalls(),1);
   for(const key of ['semantic','genericModel','posts','preflight','printers','ops'] as const)assert.equal(f.calls[key],before[key],key);
   const usage=(await f.db.query<Record<string,unknown>>("SELECT status,usage FROM ww_ai_model_usage WHERE operation='saved_copy_reference' AND entity_id=$1",[question.id])).rows;
   assert.equal(usage.length,1);assert.equal(usage[0].status,'complete');assert.deepEqual(usage[0].usage,{model:{input_tokens:23,output_tokens:7},accepted:true});
   assert.equal(await f.count('ww_ai_shipping_copy_authorizations',question.id),0);
   const calls={...f.calls},again=await f.call(question);assert.deepEqual(again.body.originalCopyStatus,r.body.originalCopyStatus);assert.deepEqual(f.calls,calls);assert.equal(f.getReferenceCalls(),1);
  }finally{await f.close();}
 }
});

test('natural saved status missing ambiguous intervening different session or exhausted budget closes before model and provider',async()=>{
 for(const mode of ['missing','three','topic','session','source','budget','negative']){
  const f=await fixture();
  try{
   await f.call(f.request());await f.call(f.request({message:ES}));if(mode==='three')await f.call(f.request());
   if(mode!=='missing')await f.call(f.request({message:'Where did we leave off?'}));
   if(mode==='topic')await f.call(f.request({message:'How should I organize tomorrow?'}));
   if(mode==='source')await f.db.query('UPDATE ww_ai_shipping_copy_authorizations SET session_hash=$1 WHERE actor_id=$2',[digest(users.aOtherSession.token),users.a.id]);
   if(mode==='budget')await f.db.query("INSERT INTO ww_ai_model_usage(actor_id,operation,entity_id) SELECT $1,'synthetic_budget','synthetic' FROM generate_series(1,150)",[users.a.id]);
   const before={...f.calls},r=await f.call(f.request({message:mode==='negative'?'¿Puedes revisar la etiqueta de esa lista que no sea la anterior?':'Can you check on the older label from that list?'}),mode==='session'?'aOtherSession':'a');
   assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.body.originalCopyStatus.status,mode==='source'?'unavailable':'clarification',mode);
   assert.deepEqual(f.calls,before,mode);assert.equal(f.getReferenceCalls(),0,mode);
  }finally{await f.close();}
 }
});

test('natural saved status invalid model outage and changed list never fall through to copy or generic model',async()=>{
 for(const mode of ['invalid','outage','source-change'] as const){
  const f=await fixture({referenceMode:mode});
  try{
   await f.call(f.request());await f.call(f.request({message:ES}));await f.call(f.request({message:'Where did we leave off?'}));
   const before={...f.calls},question=f.request({message:'Can you check on the older label from that list?'}),r=await f.call(question);
   assert.equal(r.body.originalCopyStatus.status,mode==='source-change'?'unavailable':'clarification',mode);assert.deepEqual(f.calls,before,mode);assert.equal(f.getReferenceCalls(),1);
   const jobs=(await f.db.query<{status:string}>("SELECT status FROM ww_ai_model_usage WHERE operation='saved_copy_reference' AND entity_id=$1",[question.id])).rows;
   assert.equal(jobs.length,1);assert.equal(jobs[0].status,mode==='outage'?'failed':'complete');assert.equal(await f.count('ww_ai_shipping_copy_authorizations',question.id),0);
  }finally{await f.close();}
 }
});

test('followup resume typed reload recovers a pending native question without treating its model record as worker or queue success',async()=>{
 const f=await fixture({holdReference:true});let pending:ReturnType<typeof f.call>|undefined;
 try{
  await f.call(f.request());await f.call(f.request({message:ES}));await f.call(f.request({message:'Where did we leave off?'}));
  const question=f.request({message:'Can you check on the older label from that list?'});pending=f.call(question);
  await Promise.race([f.waitReference(),pending.then(()=>{throw Error('Synthetic reference request ended before its latch');})]);
  const before={...f.calls},refs=f.getReferenceCalls(),jobs=(await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_model_usage')).rows[0].n;
  const r=await f.call(f.request({message:'Where did we leave off?'}));assert.equal(r.response.status,200,JSON.stringify(r.body));
  const saved=r.body.workResume.statusFollowups;assert.equal(saved.status,'available');assert.equal(saved.entries.length,1);
  const e=saved.entries[0];assert.equal(e.questionRequestId,question.id);assert.equal(e.sourceKind,'typed');assert.equal(e.excerpt,question.message);
   assert.equal(e.processingState,'pending');assert.equal(e.modelState,'started');assert.equal(e.answerStatus,'unverified');assert.equal(e.originalRequestId,undefined);
  assert.equal(saved.workerLivenessVerified,false);assert.equal(saved.providerQueried,false);assert.equal(saved.physicalPrintVerified,false);
  assert.equal(r.body.workResume.entries.length,2);assert.equal(r.body.workResume.entries.some((e:{requestId:string})=>e.requestId===question.id),false);
  assert.deepEqual(f.calls,before);assert.equal(f.getReferenceCalls(),refs);assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_model_usage')).rows[0].n,jobs);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',question.id),0);
 }finally{f.releaseReference();if(pending)await pending;await f.close();}
});

test('followup resume typed completed question returns a dated validated original snapshot and caches recovery without another check',async()=>{
 const f=await fixture();
 try{
  const original=f.request();await f.call(original);await f.call(f.request({message:ES}));await f.call(f.request({message:'Where did we leave off?'}));
  const question=f.request({message:'Can you check on the older label from that list?'}),answer=await f.call(question);assert.equal(answer.body.originalCopyStatus.status,'queued');
  const before={...f.calls},refs=f.getReferenceCalls(),source=(await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[question.id])).rows[0];
  const request=f.request({message:'Resume my work'}),r=await f.call(request),saved=r.body.workResume.statusFollowups;
  assert.equal(saved.status,'available');assert.equal(saved.entries[0].questionRequestId,question.id);assert.equal(saved.entries[0].answerStatus,'queued');
  assert.equal(saved.entries[0].originalRequestId,original.id);assert.equal(saved.entries[0].originalSourceKind,'typed');assert.equal(saved.entries[0].originalCheckedAt,answer.body.originalCopyStatus.checkedAt);
  assert.equal(saved.entries[0].processingState,'complete');assert.equal(saved.entries[0].modelState,'complete');assert.ok(saved.entries[0].answerRecordedAt);
  assert.deepEqual(f.calls,before);assert.equal(f.getReferenceCalls(),refs);assert.deepEqual((await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[question.id])).rows[0],source);
  const again=await f.call(request);assert.deepEqual(again.body.workResume.statusFollowups,saved);assert.deepEqual(f.calls,before);assert.equal(f.getReferenceCalls(),refs);
 }finally{await f.close();}
});

test('followup resume typed malformed revoked failed and other scope records cannot promote an old answer to current authority',async()=>{
 for(const mode of ['malformed','revoked','failed','session','test']){
  const f=await fixture();
  try{
   await f.call(f.request());await f.call(f.request({message:ES}));await f.call(f.request({message:'Where did we leave off?'}));
   const question=f.request({message:'Can you check on the older label from that list?'});await f.call(question);
   if(mode==='malformed')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{originalCopyStatus,version}','99'::jsonb) WHERE action='employee_assisted' AND entity_id=$1",[question.id]);
   if(mode==='revoked')await f.db.query('UPDATE ww_ai_shipping_copy_authorizations SET session_hash=$1 WHERE actor_id=$2',[digest(users.aOtherSession.token),users.a.id]);
   if(mode==='failed'){
    await f.db.query("UPDATE ww_ai_chat_requests SET state='failed' WHERE id=$1",[question.id]);
    await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{originalCopyStatus}','null'::jsonb) WHERE action='employee_assisted' AND entity_id=$1",[question.id]);
    await f.db.query("UPDATE ww_ai_model_usage SET status='complete' WHERE operation='saved_copy_reference' AND entity_id=$1",[question.id]);
   }
   const before={...f.calls},refs=f.getReferenceCalls(),r=await f.call(f.request({message:'Where did we leave off?',isTest:mode==='test'}),mode==='session'?'aOtherSession':'a');
   assert.equal(r.response.status,200,JSON.stringify(r.body));const saved=r.body.workResume.statusFollowups;
   if(mode==='session'||mode==='test'){assert.equal(saved.entries.length,0);assert.equal(saved.status,mode==='test'?'unavailable':'empty');}
   else {assert.equal(saved.entries.length,1);assert.equal(saved.entries[0].answerStatus,'unverified');assert.equal(saved.entries[0].originalRequestId,undefined);if(mode==='failed'){assert.equal(saved.entries[0].processingState,'failed');assert.equal(saved.entries[0].modelState,'complete');}}
   assert.deepEqual(f.calls,before);assert.equal(f.getReferenceCalls(),refs);
  }finally{await f.close();}
 }
});

test('same request retries reconcile status only and altered route, actor or context cannot redirect it',async()=>{
  const f=await fixture();
  try{
    const request=f.request();assert.equal((await f.call(request)).body.shippingCopy.status,'queued');
    const before={...f.calls};const replay=await f.call(request);
    assert.equal(replay.response.status,200,JSON.stringify(replay.body));assert.equal(replay.body.shippingCopy.status,'queued');assert.equal(replay.body.shippingCopy.reconciled,true);
    assert.equal(f.calls.gets,before.gets+1);
    for(const key of ['semantic','genericModel','printers','preflight','posts','ops'] as const)assert.equal(f.calls[key],before[key]);
    for(const [changed,user] of [
      [{...request,shippingRoute:{...route,printerId:44}},'a'],
      [{...request},'b'],[{...request,entityType:'work_order',entityId:'wo-other'},'a']
    ] as const)assert.equal((await f.call(changed,user)).response.status,409);
    assert.equal(f.calls.posts,1);
  }finally{await f.close();}
});
test('lost acknowledgment and final reply database failure both retry by GET without another dispatch',async()=>{
  for(const options of [{lostAck:true},{failFinalReply:true}]){
    const f=await fixture(options);
    try{
      const request=f.request(),first=await f.call(request);
      if(options.lostAck){assert.equal(first.response.status,200);assert.equal(first.body.shippingCopy.status,'unknown');}
      else assert.equal(first.response.status,503);
      assert.equal(f.calls.posts,1);assert.equal(await f.count('ww_ai_shipping_copy_authorizations',String(request.id)),1);
      const before={...f.calls},retry=await f.call(request);
      assert.equal(retry.response.status,200,JSON.stringify(retry.body));assert.equal(retry.body.shippingCopy.status,'queued');assert.equal(retry.body.shippingCopy.reconciled,true);
      assert.equal(f.calls.gets,1);
      for(const key of ['semantic','genericModel','printers','preflight','posts','ops'] as const)assert.equal(f.calls[key],before[key]);
    }finally{await f.close();}
  }
});
test('missing route issues no grant and another active session for the same actor cannot revive that request',async()=>{
  const f=await fixture();
  try{
    const request=f.request({shippingRoute:null}),first=await f.call(request);
    assert.equal(first.response.status,200);assert.equal(first.body.shippingCopy.status,'route_required');
    assert.equal(await f.count('ww_ai_shipping_copy_authorizations',String(request.id)),0);
    assert.equal(f.calls.semantic,1);assert.equal(f.calls.printers,0);assert.equal(f.calls.posts,0);
    const before={...f.calls},other=await f.call(request,'aOtherSession');
    assert.equal(other.response.status,409);assert.equal(other.body.code,'caller_conflict');assert.deepEqual(f.calls,before);
  }finally{await f.close();}
});
test('test evidence and verification actors remain read-only without semantic classification or bridge calls',async()=>{
  const f=await fixture();
  try{
    for(const [changes,user] of [[{isTest:true},'a'],[{},'verification']] as const){
      const request=f.request(changes),result=await f.call(request,user);
      assert.equal(result.response.status,200);assert.equal(result.body.shippingCopy,undefined);
      assert.equal(await f.count('ww_ai_shipping_copy_authorizations',String(request.id)),0);
      const row=(await f.db.query<Record<string,any>>('SELECT is_test FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0];assert.equal(row.is_test,true);
    }
    assert.equal(f.calls.semantic,0);assert.equal(f.calls.posts,0);assert.equal(f.calls.gets,0);assert.equal(f.calls.printers,0);assert.equal(f.calls.preflight,0);
    assert.equal(f.calls.genericModel,2);
  }finally{await f.close();}
});
test('historical read-only requests cannot be promoted and a new Live delegation UUID cannot obtain a grant',async()=>{
  const f=await fixture();
  try{
    const old=f.request();
    await f.db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,is_test,state) VALUES($1,$2,'general','warehouse',$3,false,'failed')",[old.id,users.a.id,EN]);
    await f.db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4)',[users.a.id,'assist_caller_bound',old.id,JSON.stringify({mode:'read_only',shippingRoute:null,sessionHash:null})]);
    const oldResult=await f.call(old);assert.equal(oldResult.response.status,409);assert.equal(oldResult.body.code,'caller_conflict');assert.equal(f.calls.semantic,0);
    const fresh=f.request(),liveSession=randomUUID();
    await f.db.query("INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,context_snapshot,expires_at) VALUES($1,$2,'general','warehouse',$3,false,'en',$4,'{}',now()+interval '2 minutes')",[liveSession,users.a.id,randomUUID(),'f'.repeat(64)]);
    await f.db.query('INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text) VALUES($1,$2,$3,1000,$4)',[liveSession,'synthetic-delegation',fresh.id,EN]);
    const liveResult=await f.call(fresh);assert.equal(liveResult.response.status,403);assert.equal(liveResult.body.code,'shipping_live_read_only');
    assert.equal(await f.count('ww_ai_shipping_copy_authorizations',String(fresh.id)),0);
    assert.equal(f.calls.printers,0);assert.equal(f.calls.preflight,0);assert.equal(f.calls.posts,0);
  }finally{await f.close();}
});
test('stored work-order copy status remains available during an Ops outage without reading Ops again',async()=>{
  const f=await fixture();
  try{
    const request=f.request({entityType:'work_order',entityId:'wo-a'}),first=await f.call(request);
    assert.equal(first.response.status,200);assert.equal(first.body.shippingCopy.status,'queued');assert.ok(f.calls.ops>0);
    const before={...f.calls};f.setOpsOutage();
    const retry=await f.call(request);assert.equal(retry.response.status,200,JSON.stringify(retry.body));assert.equal(retry.body.shippingCopy.status,'queued');
    assert.equal(f.calls.ops,before.ops);assert.equal(f.calls.semantic,before.semantic);assert.equal(f.calls.posts,before.posts);assert.equal(f.calls.gets,before.gets+1);
  }finally{await f.close();}
});

test('production execution kill gate preserves queued recovery and never promotes a flag-disabled original request',async()=>{
  const f=await fixture(),savedEnvironment=process.env.NODE_ENV,savedDisable=process.env.WW_AI_TYPED_COPY_DISABLED;
  try{
    const queuedRequest=f.request();assert.equal((await f.call(queuedRequest)).body.shippingCopy.status,'queued');
    const grant=(await f.db.query<Record<string,any>>('SELECT binding FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[queuedRequest.id])).rows[0];
    const ticket=issueShippingCopyTicket(grant.binding,'execute',secret).ticket;
    const redeem=()=>handleAi(new Request('https://wildwolf-team.vercel.app/api/wild-wolf-ai?op=shipping-copy-redeem',{headers:{authorization:'Bearer '+ticket}}));
    assert.equal((await (await redeem()).json()).dispatchAllowed,true);
    const before={...f.calls};Object.assign(process.env,{NODE_ENV:'production',WW_AI_TYPED_COPY_DISABLED:'1'});
    const killed=await redeem();assert.equal(killed.status,200);assert.equal((await killed.json()).dispatchAllowed,false,'Previously issued execute capabilities cannot pass dispatch revalidation after the kill switch');
    const recovered=await f.call(queuedRequest);assert.equal(recovered.response.status,200);assert.equal(recovered.body.shippingCopy.status,'queued');
    assert.equal(f.calls.gets,before.gets+1);
    for(const key of ['semantic','genericModel','printers','preflight','posts','ops'] as const)assert.equal(f.calls[key],before[key]);
    const disabledRequest=f.request(),disabled=await f.call(disabledRequest);
    assert.equal(disabled.response.status,200);assert.equal(disabled.body.shippingCopy,undefined);
    assert.equal(f.calls.semantic,before.semantic);assert.equal(f.calls.posts,before.posts);
    assert.equal(await f.count('ww_ai_shipping_copy_authorizations',String(disabledRequest.id)),0);
    const audit=(await f.db.query<Record<string,any>>("SELECT details FROM ww_ai_audit WHERE entity_id=$1 AND action='assist_caller_bound'",[disabledRequest.id])).rows[0].details;
    assert.equal(audit.mode,'copy_capable');assert.equal(audit.dispatchAuthority,false);
    // Simulate a response failure and a later enabled process. Original authority
    // remains false rather than inheriting the newer process's execution setting.
    await f.db.query("UPDATE ww_ai_chat_requests SET state='failed',reply=null WHERE id=$1",[disabledRequest.id]);
    Object.assign(process.env,{NODE_ENV:'test'});delete process.env.WW_AI_TYPED_COPY_DISABLED;
    const retry=await f.call(disabledRequest);assert.equal(retry.response.status,200);assert.equal(retry.body.shippingCopy,undefined);
    assert.equal(f.calls.semantic,before.semantic);assert.equal(f.calls.posts,before.posts);
    assert.equal(await f.count('ww_ai_shipping_copy_authorizations',String(disabledRequest.id)),0);
  }finally{Object.assign(process.env,{NODE_ENV:savedEnvironment});if(savedDisable===undefined)delete process.env.WW_AI_TYPED_COPY_DISABLED;else process.env.WW_AI_TYPED_COPY_DISABLED=savedDisable;await f.close();}
});
test('manager intent preview is semantic-only and employees cannot use the preview endpoint',async()=>{
  const f=await fixture();
  try{
    const missingTest=await f.call(f.request(),'a','shipping-copy-preview');assert.equal(missingTest.response.status,403);assert.equal(f.calls.semantic,0);
    const request=f.request({isTest:true}),preview=await f.call(request,'a','shipping-copy-preview');
    assert.equal(preview.response.status,200);assert.equal(preview.body.plan.decision,'execute');
    assert.equal(preview.body.executionEnabled,false);assert.equal(preview.body.printQueued,false);assert.equal(preview.body.postagePurchased,false);
    assert.equal(await f.count('ww_ai_shipping_copy_authorizations',String(request.id)),0);
    assert.equal(f.calls.semantic,1);assert.equal(f.calls.posts,0);assert.equal(f.calls.printers,0);assert.equal(f.calls.preflight,0);
    const audit=(await f.db.query<Record<string,any>>("SELECT details FROM ww_ai_audit WHERE entity_id=$1 AND action='shipping_copy_intent_previewed'",[request.id])).rows;
    assert.equal(audit.length,1);assert.equal(audit[0].details.isTest,true);assert.equal(audit[0].details.executionEnabled,false);
    await f.db.query('UPDATE "User" SET role=$1 WHERE id=$2',['EMPLOYEE',users.b.id]);
    const denied=await f.call(f.request({isTest:true}),'b','shipping-copy-preview');
    assert.equal(denied.response.status,403);assert.equal(f.calls.semantic,1);assert.equal(f.calls.posts,0);
  }finally{await f.close();}
});


const statusBody=(request:ReturnType<Awaited<ReturnType<typeof fixture>>['request']>,changes:Record<string,unknown>={})=>({id:request.id,entityType:request.entityType,entityId:request.entityId,isTest:false,language:'en',...changes});
test('typed status endpoint recovers a lost acknowledgement using only its original status grant, including multi-cookie sessions',async()=>{
 const f=await fixture({lostAck:true});try{
  const request=f.request(),first=await f.call(request);assert.equal(first.body.shippingCopy.status,'unknown');const before={...f.calls};
  const old=(await f.db.query<Record<string,unknown>>('SELECT message,state,updated_at,is_test FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0];
  const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=shipping-copy-status&actorId='+users.a.id,{method:'POST',headers:{origin:'http://localhost:3000',cookie:'other=x; ww_ai_session='+users.a.token+'; another=y','content-type':'application/json'},body:JSON.stringify({actorId:users.a.id,...statusBody(request),message:'A replacement request',shippingRoute:{...route,printerId:999,station:'Different station'}})}));
  const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.id,request.id);assert.equal(body.shippingCopy.status,'queued');assert.equal(body.shippingCopy.requestId,request.id);assert.equal(body.shippingCopy.station,route.station);assert.equal(body.shippingCopy.orderId,ORDER);
  assert.equal(f.calls.gets,before.gets+1);for(const key of ['semantic','genericModel','printers','preflight','posts','ops'] as const)assert.equal(f.calls[key],before[key],key);
  assert.equal(f.claimsSeen.at(-1)?.mode,'status');assert.equal(f.claimsSeen.at(-1)?.binding.printerId,route.printerId);
  assert.deepEqual((await f.db.query<Record<string,unknown>>('SELECT message,state,updated_at,is_test FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0],old);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',request.id),1);
 }finally{await f.close();}
});
test('typed status without an existing grant stays unknown and cannot create authority, submit or restart the source',async()=>{
 const f=await fixture();try{
  const request=f.request({shippingRoute:null});assert.equal((await f.call(request)).body.shippingCopy.status,'route_required');
  const before={...f.calls},old=(await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0],audits=await f.count('ww_ai_audit',request.id);
  const result=await f.call(statusBody(request),'a','shipping-copy-status');assert.equal(result.response.status,200);assert.equal(result.body.shippingCopy.status,'unknown');assert.equal(result.body.shippingCopy.requestId,request.id);
  assert.deepEqual(f.calls,before);assert.equal(await f.count('ww_ai_shipping_copy_authorizations',request.id),0);assert.equal(await f.count('ww_ai_audit',request.id),audits);
  assert.deepEqual((await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0],old);
 }finally{await f.close();}
});
test('typed status rejects other actors, sessions, contexts, tests and missing originals before any bridge request',async()=>{
 const f=await fixture();try{
  const request=f.request();await f.call(request);const before={...f.calls};
  for(const [body,user,expected] of [[statusBody(request),'b',409],[statusBody(request),'aOtherSession',409],[statusBody(request,{entityId:'elsewhere'}),'a',409],[statusBody(request,{entityType:'work_order'}),'a',409],[statusBody(request,{isTest:true}),'a',403],[statusBody(request),'verification',403],[statusBody(request,{id:randomUUID()}),'a',409]] as const)assert.equal((await f.call(body,user,'shipping-copy-status')).response.status,expected);
  const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=shipping-copy-status',{method:'POST',headers:{origin:'http://localhost:3000','content-type':'application/json'},body:JSON.stringify(statusBody(request))}));assert.equal(response.status,401);
  assert.deepEqual(f.calls,before);
 }finally{await f.close();}
});
test('typed status recovers after failed final reply without changing source failure, retry clock, usage or original dispatch',async()=>{
 const f=await fixture({failFinalReply:true});try{
  const request=f.request();assert.equal((await f.call(request)).response.status,503);
  const old=(await f.db.query<Record<string,unknown>>('SELECT message,state,updated_at,is_test FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0];assert.equal(old.state,'failed');
  const usage=(await f.db.query('SELECT * FROM ww_ai_model_usage WHERE entity_id=$1',[request.id])).rows,before={...f.calls};
  const result=await f.call(statusBody(request,{language:'es'}),'a','shipping-copy-status');assert.equal(result.response.status,200);assert.equal(result.body.shippingCopy.status,'queued');assert.match(result.body.reply,/aceptada en la cola/);
  assert.deepEqual((await f.db.query<Record<string,unknown>>('SELECT message,state,updated_at,is_test FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0],old);assert.deepEqual((await f.db.query('SELECT * FROM ww_ai_model_usage WHERE entity_id=$1',[request.id])).rows,usage);
  assert.equal(f.calls.posts,before.posts);assert.equal(f.calls.semantic,before.semantic);assert.equal(f.calls.gets,before.gets+1);
  assert.equal((await f.db.query<{n:number}>("SELECT count(*)::int n FROM ww_ai_audit WHERE action='shipping_copy_dispatch_attempt' AND entity_id=$1",[request.id])).rows[0].n,1);
 }finally{await f.close();}
});
test('typed status preserves pending, rejected and unavailable receipt distinctions and never retries execution',async()=>{
 const f=await fixture();try{
  const request=f.request();await f.call(request);const before={...f.calls},mock=globalThis.fetch;
  for(const [httpStatus,phase,printStatus,expected] of [[202,'working','not_submitted','pending'],[409,'failed','not_accepted','not_accepted'],[409,'uncertain','unknown','unknown'],[404,'failed','not_accepted','unknown']] as const){
   globalThis.fetch=async(input,init)=>{const response=await mock(input,init);if(new URL(String(input)).pathname==='/api/assistant-copy'&&init?.method==='GET')return Response.json({id:request.id,phase,ok:false,status:httpStatus,printStatus,physicalPrintVerified:false,postagePurchased:false},{status:httpStatus});return response;};
   const result=await f.call(statusBody(request),'a','shipping-copy-status');assert.equal(result.response.status,200);assert.equal(result.body.shippingCopy.status,expected);
  }
  assert.equal(f.calls.gets,before.gets+4);for(const key of ['posts','semantic','genericModel','printers','preflight','ops'] as const)assert.equal(f.calls[key],before[key]);
 }finally{await f.close();}
});
test('typed status cannot use a voice or historical read-only caller record',async()=>{
 const f=await fixture();try{
  const request=f.request();await f.call(request);const before={...f.calls};
  for(const mode of ['voice_copy_capable','read_only']){
   await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{mode}',$2::jsonb) WHERE action='assist_caller_bound' AND entity_id=$1",[request.id,JSON.stringify(mode)]);
   assert.equal((await f.call(statusBody(request),'a','shipping-copy-status')).response.status,409);
  }
  assert.deepEqual(f.calls,before);
 }finally{await f.close();}
});


const referenceBody=(request:ReturnType<Awaited<ReturnType<typeof fixture>>['request']>,changes:Record<string,unknown>={})=>({...statusBody(request),message:request.message,shippingRoute:request.shippingRoute,...changes});
test('typed reference verification is metadata-only and preserves exact original text, destination and all business state',async()=>{
 const f=await fixture({lostAck:true});try{
  const request=f.request({message:'  '+EN+'  '});await f.call(request);
  const before={...f.calls},source=(await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0],audits=await f.count('ww_ai_audit',request.id);
  const response=await f.call(referenceBody(request),'a','shipping-copy-status-reference');assert.equal(response.response.status,200,JSON.stringify(response.body));
  assert.deepEqual(response.body,{id:request.id,referenceVerified:true,statusControl:true});assert.deepEqual(f.calls,before);assert.equal(await f.count('ww_ai_audit',request.id),audits);
  assert.deepEqual((await f.db.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[request.id])).rows[0],source);
  assert.equal(await f.count('ww_ai_shipping_copy_authorizations',request.id),1);
 }finally{await f.close();}
});
test('typed reference verification rejects altered saved text/route and other sessions, owners, contexts and tests without provider access',async()=>{
 const f=await fixture();try{
  const request=f.request();await f.call(request);const before={...f.calls};
  for(const [body,user,status] of [
   [referenceBody(request,{message:EN+' changed'}),'a',409],[referenceBody(request,{shippingRoute:{...route,printerId:999}}),'a',409],
   [referenceBody(request),'aOtherSession',409],[referenceBody(request),'b',409],[referenceBody(request,{entityId:'other'}),'a',409],
   [referenceBody(request,{isTest:true}),'a',403],[referenceBody(request,{id:randomUUID()}),'a',409]
  ] as const)assert.equal((await f.call(body,user,'shipping-copy-status-reference')).response.status,status);
  assert.deepEqual(f.calls,before);
 }finally{await f.close();}
});
test('typed reference verification never turns a completed non-copy into an unresolved print, but retains a failed granted original',async()=>{
 for(const failed of [false,true]){
  const f=await fixture({failFinalReply:failed});try{
   const request=f.request(failed?{}:{shippingRoute:null});const first=await f.call(request);
   assert.equal(first.response.status,failed?503:200);
   const before={...f.calls},response=await f.call(referenceBody(request),'a','shipping-copy-status-reference');
   assert.equal(response.response.status,200);assert.deepEqual(response.body,{id:request.id,referenceVerified:true,statusControl:failed});assert.deepEqual(f.calls,before);
  }finally{await f.close();}
 }
});
