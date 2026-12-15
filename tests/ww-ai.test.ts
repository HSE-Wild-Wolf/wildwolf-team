import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import { handleAi, installAiTestPool } from '../lib/ww-ai-service';
import { digest, CHUNK_BYTES, sortoutMeasurement, disposition, easternDay, validMedia } from '../lib/ww-ai-rules';

test('weights, safety holds and Eastern reporting days',()=>{
  assert.deepEqual(sortoutMeasurement('0.3','0.1','kg',true),{gross:0.3,tare:0.1,net:0.2,unit:'kg',confirmed:true});
  assert.equal(sortoutMeasurement('3','0','kg',false).confirmed,false);
  assert.deepEqual(sortoutMeasurement('','',null,false),{gross:null,tare:null,net:null,unit:null,confirmed:false});
  assert.throws(()=>sortoutMeasurement(2,3,'kg',true));
  assert.throws(()=>sortoutMeasurement(3,'','kg',true));
  assert.throws(()=>sortoutMeasurement(3,0,'lbs',true));
  assert.throws(()=>sortoutMeasurement('','',null,true));
  for(const reason of ['mold','potential contamination','moho','plagas','material extraño','glass'])assert.equal(disposition(reason),'safety_hold');
  assert.equal(disposition('too thin'),'review');
  assert.deepEqual(easternDay('2026-12-14'),{start:'2026-12-14T05:00:00.000Z',end:'2026-12-15T05:00:00.000Z'});
  assert.deepEqual(easternDay('2026-06-14'),{start:'2026-06-14T04:00:00.000Z',end:'2026-06-15T04:00:00.000Z'});
  assert.equal(Date.parse(easternDay('2026-03-08').end)-Date.parse(easternDay('2026-03-08').start),23*3600000);
  assert.equal(Date.parse(easternDay('2026-11-01').end)-Date.parse(easternDay('2026-11-01').start),25*3600000);
  assert.equal(validMedia('photo','image/jpeg',Buffer.from('<html>bad</html>')),false);
});

test('authenticated evidence lifecycle, isolation, retries, immutable originals and sort-out drafts',async()=>{
  Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:'local-test-salt-only',WW_AI_OPS_READ_KEY:'test-read-key',WW_AI_PROXY_SECRET:'local-test-proxy-only'});
  const db=new PGlite();
  await db.exec('CREATE TABLE "User" (id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean); CREATE FUNCTION pg_advisory_xact_lock(integer) RETURNS void LANGUAGE SQL AS $$SELECT$$;');
  await db.exec(await readFile(new URL('../prisma/migrations/20261214000000_work_order_evidence/migration.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../prisma/migrations/20261214010000_ai_processing/migration.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../prisma/migrations/20261215110000_live_voice_pilot/migration.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../prisma/migrations/20261214021000_sortout_context/migration.sql',import.meta.url),'utf8'));
  await db.query('INSERT INTO "User" VALUES ($1,$2,$3,$4,null,false)',['ww-ai-report-service','Report service','MANAGER','EN']);
  const hash=await bcrypt.hash('8765',4);
  await db.query('INSERT INTO "User" VALUES ($1,$2,$3,$4,$5,true),($6,$7,$8,$9,$5,true),($10,$11,$12,$13,null,true)',
    ['admin','Verification Admin','ADMIN','EN',hash,'employee','Verification Employee','EMPLOYEE','ES','nopin','No PIN Profile','ADMIN','EN']);
  const query=async(sql:string,args:unknown[]=[])=>{const r=await db.query(sql,args);return {rows:r.rows,rowCount:r.affectedRows || r.rows.length};};
  const adapter={query,connect:async()=>({query,release(){}})};
  installAiTestPool(adapter as unknown as Pool);
  const sourceCalls:string[]=[];
  let asrCalls=0,analysisCalls=0,failAnalysis=true,failAsr=false,orderCountReads=0,failOrderCount=false;
  let suppliedCustomerOrders:any=null,suppliedLiveArchive:any=null;
  let completeDuringAnalysis:(()=>Promise<void>)|null=null,closeDuringTranscription:(()=>Promise<void>)|null=null;
  const interpretation={language:'mixed',managementTranslation:'Two hundred bags; about three kilograms sorted out.',summary:'Test observation',employeeReply:'Guardado para revisión.',quantities:[{value:3,unit:'kg',sourceText:'about three kilos',kind:'sorted_weight',approximate:true,requiresConfirmation:true}],sortoutReasons:['too thin'],qualityConcerns:[],positiveFeedback:[],safetyConcern:false};
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    if(String(input).startsWith('https://ww-pack-check.vercel.app/api/order-counts?')){
      orderCountReads++;assert.equal(init?.method,'GET');assert.equal(init?.cache,'no-store');
      if(failOrderCount)return Response.json({error:'unavailable'},{status:503});
      const date=new URL(String(input)).searchParams.get('date');
      return Response.json({available:true,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',metric:'distinct_orders_created',date,timeZone:'America/New_York',skuId:null,sourceQueriedAt:new Date().toISOString(),retrievedAt:new Date().toISOString(),sourceCoverage:'complete_for_synced_database_day',liveMarketplaceCompleteness:'unknown',syncWatermark:null,latestOrderUpdateAt:null,counts:{allOrders:0,notCancelledOrders:0,cancelledOrders:0,unknownStatusOrders:0},statuses:[],products:[],productsTruncated:false,productCount:0,units:null,unitsNote:'Not units'});
    }
    if(String(input).startsWith('https://api.openai.com/')){
      assert.equal(init?.method,'POST');
      if(String(input).endsWith('audio/transcriptions')){asrCalls++;if(closeDuringTranscription){const finish=closeDuringTranscription;closeDuringTranscription=null;await finish();}return failAsr?Response.json({error:{code:'credit_balance_exhausted'}},{status:429}):Response.json({text:'Terminamos two hundred bags. Separamos about three kilos.'});}
      analysisCalls++;if(failAnalysis)return Response.json({error:{code:'insufficient_quota'}},{status:429});
      const payload=JSON.parse(String(init?.body));assert.equal(payload.store,false);
      if(payload.text?.format?.name==='wild_wolf_observation'){const context=JSON.parse(payload.input[0].content[0].text).verifiedContext;suppliedLiveArchive=context.liveConversation||null;if(suppliedLiveArchive){assert.equal(context.openWorkOrders,undefined);assert.equal(context.customerOrders,undefined);assert.match(payload.instructions,/archived Live conversation/);if(completeDuringAnalysis){const finish=completeDuringAnalysis;completeDuringAnalysis=null;await finish();}}}
      if(!payload.text){assert.equal(payload.model,process.env.WW_AI_ASSIST_MODEL || 'gpt-6.3-astra');assert.equal(payload.reasoning.effort,'medium');assert.equal(payload.max_output_tokens,3500);const context=JSON.parse(payload.input[0].content[0].text).verifiedOperationalContext;suppliedCustomerOrders=context.customerOrders || null;if(suppliedCustomerOrders)assert.match(payload.instructions,/MUST NOT be summed/);}
      if(payload.text?.format?.name!=='wild_wolf_management_english')assert.match(payload.instructions,/NO inventory-writing/);
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:payload.text?.format?.name==='wild_wolf_management_english'?JSON.stringify({managementTranslation:'We finished two hundred bags. We sorted out about three kilograms.',summary:'Test observation in English.'}):payload.text?JSON.stringify(interpretation):'Check the existing print queue; no print was submitted.'}]}]});
    }
    sourceCalls.push(init?.method || 'GET');assert.equal(init?.method,'GET','Ops adapter must never mutate source records');
    const u=new URL(String(input));const table=u.pathname.split('/').at(-1);
    let data:unknown=[];
    if(table==='work_orders'){
      const id=u.searchParams.get('id')?.slice(3);
      if(id==='wo-a'||id==='wo-b')data=[{id,wo_id:id==='wo-a'?'WW-A':'WW-B',type:id==='wo-a'?'production':'remove_goods',sku_id:'sku-a',qty:200,qty_done:0,status:'active',assign:'Susy'}];
      if(!id && u.searchParams.has('type')){assert.equal(u.searchParams.get('type'),'eq.production','AI packing queue must exclude removal orders');assert.match(u.searchParams.get('select')!,/\btype\b/);data=[{id:'wo-a',wo_id:'WW-A',type:'production',sku_id:'sku-a',qty:200,qty_done:0,status:'active'}];}
    }
    if(table==='skus')data=[{id:'sku-a',code:'12-BULLY-8OZ',name:'12 inch Bully Sticks 8 oz',container:'Bag'}];
    return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
  };
  const call=async(op:string,body?:unknown,cookie='',params:Record<string,string>={},headers:Record<string,string>={})=>{
    const r=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?'+new URLSearchParams({op,...params}),{
      method:body===undefined?'GET':'POST',headers:{origin:'http://localhost:3000',cookie,...headers,...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)}));
    return r;
  };
  try{
    assert.equal((await call('session')).status,401);
    assert.equal((await call('manifest',{},'',{}, {origin:'https://attacker.example'})).status,403);
    assert.equal((await call('health',undefined,'',{}, {'x-ww-ai-proxy':'wrong'})).status,403);
    const peopleResponse=await call('people');assert.equal(peopleResponse.status,200);
    const people=(await peopleResponse.json()).people;
    assert.ok(people.some((p:{id:string})=>p.id==='nopin'));
    assert.ok(people.every((p:Record<string,unknown>)=>!('pinHash' in p)&&!('role' in p)));
    assert.equal((await call('login',{userId:'ww-ai-report-service'})).status,401,'inactive service identity cannot sign in');
    assert.equal((await call('login',{userId:'not-a-person'})).status,401);
    const unpinned=await call('login',{userId:'nopin'});assert.equal(unpinned.status,200);
    assert.equal((await call('session',undefined,unpinned.headers.get('set-cookie')!.split(';')[0])).status,200,'profiles without a PIN retain usable sessions');
    const signed=await call('login',{userId:'admin'});
    assert.equal(signed.status,200);const admin=signed.headers.get('set-cookie')!.split(';')[0];
    assert.match(signed.headers.get('set-cookie')!,/HttpOnly; Secure; SameSite=Strict/);
    const signedEmployee=await call('login',{userId:'employee'});
    assert.equal(signedEmployee.status,200);const employee=signedEmployee.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await call('report',undefined,employee)).status,403);
    assert.equal((await call('context',undefined,admin,{entityId:'not-real'})).status,404);
    assert.equal((await (await call('context',undefined,admin,{entityType:'work_order',entityId:'wo-b'})).json()).context.operationType,'remove_goods','removal context remains explicitly distinct from packing');
    const id=randomUUID();const bytes=Buffer.alloc(CHUNK_BYTES+20,17);bytes[0]=255;bytes[1]=216;bytes[2]=255;
    const manifest={id,entityType:'work_order',entityId:'wo-a',mediaType:'photo',mime:'image/jpeg',name:'verification.jpg',bytes:bytes.length,sha256:digest(bytes),note:'',isTest:true};
    assert.equal((await call('manifest',{...manifest,actorId:'employee'},admin)).status,403,'another person cookie cannot create a queued original');
    assert.equal((await db.query('SELECT id FROM ww_ai_evidence WHERE id=$1',[id])).rows.length,0);
    assert.equal((await call('list',undefined,admin,{entityType:'work_order',entityId:'wo-a',actorId:'employee'})).status,403,'stale employee GET is rejected');
    assert.equal((await call('manifest',manifest,employee)).status,403);
    assert.equal((await call('manifest',manifest,admin)).status,200);
    assert.equal((await call('manifest',{...manifest,entityId:'wo-b'},admin)).status,409);
    assert.equal((await call('chunk',{id,seq:0,data:bytes.subarray(0,CHUNK_BYTES).toString('base64')},employee)).status,403);
    assert.equal((await call('finalize',{id},admin)).status,409);
    for(let seq=0;seq<2;seq++){
      const body={id,seq,data:bytes.subarray(seq*CHUNK_BYTES,(seq+1)*CHUNK_BYTES).toString('base64')};
      assert.equal((await call('chunk',body,admin)).status,200);
      assert.equal((await call('chunk',body,admin)).status,200,'identical chunk retry is a no-op');
    }
    const wrong=Buffer.alloc(CHUNK_BYTES,0);
    assert.equal((await call('chunk',{id,seq:0,data:wrong.toString('base64')},admin)).status,409);
    assert.equal((await call('finalize',{id},admin)).status,200);
    assert.equal((await call('finalize',{id},admin)).status,200);
    assert.equal((await db.query<{n:number}>('SELECT count(*)::int n FROM ww_ai_chunks WHERE evidence_id=$1',[id])).rows[0].n,2);
    const resumed=await (await call('manifest',manifest,admin)).json();assert.equal(resumed.status,'uploaded');assert.deepEqual(resumed.uploadedChunks,[0,1]);
    const a=await (await call('list',undefined,employee,{entityType:'work_order',entityId:'wo-a'})).json();
    const b=await (await call('list',undefined,employee,{entityType:'work_order',entityId:'wo-b'})).json();
    assert.equal(a.evidence.length,1);assert.equal(b.evidence.length,0,'two work orders never share evidence');
    const retrieved=await call('media',undefined,employee,{id},{range:'bytes=0-1023'});
    assert.equal(retrieved.status,206);assert.equal(retrieved.headers.get('content-range'),`bytes 0-1023/${bytes.length}`);
    assert.deepEqual(Buffer.from(await retrieved.arrayBuffer()),bytes.subarray(0,1024));
    assert.equal((await call('media',undefined,'',{id})).status,401);
    assert.equal((await call('media',undefined,admin,{id},{range:'bytes=9999999-'})).status,416);
    process.env.OPENAI_API_KEY='mock-only';
    const audioId=randomUUID(),audio=Buffer.from('RIFF0000WAVEtest recording');
    assert.equal((await call('manifest',{...manifest,id:audioId,mediaType:'audio',mime:'audio/wav',name:'test.wav',bytes:audio.length,sha256:digest(audio)},admin)).status,200);
    assert.equal((await call('chunk',{id:audioId,seq:0,data:audio.toString('base64')},admin)).status,200);
    assert.equal((await call('finalize',{id:audioId},admin)).status,200);
    assert.equal((await call('process',{id:audioId,language:'es'},admin)).status,503);
    let processed=(await db.query<{transcript:string;processing_status:string}>('SELECT transcript,processing_status FROM ww_ai_evidence WHERE id=$1',[audioId])).rows[0];
    assert.match(processed.transcript,/Terminamos/,'original transcript survives extraction failure');assert.equal(processed.processing_status,'failed');
    failAnalysis=false;
    const interpreted=await (await call('process',{id:audioId,language:'es'},admin)).json();
    assert.equal(interpreted.inventoryPosted,false);assert.equal(interpreted.analysis.quantities[0].requiresConfirmation,true);
    assert.equal(asrCalls,1,'retry reuses the saved original-language transcript');
    const completedCalls=analysisCalls;assert.equal((await call('process',{id:audioId},admin)).status,200);assert.equal(analysisCalls,completedCalls,'completed processing is duplicate-safe');

    // A completed pre-Live analysis refreshes from its own uploader's canonical historical answer.
    const liveId=randomUUID(),liveRequest=randomUUID(),liveSource='Live microphone transcript through 12000ms (provider sideband). Original speech follows:\nHow many TikTok customer orders were created today?';
    const historicalReply='40 distinct TikTok orders, as of 10:58:23 UTC. Live sync completeness is unverified.';
    await db.query("INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,state,context_snapshot,expires_at,finalization,closed_at) VALUES($1,'admin','work_order','wo-a',$2,true,'en','test-hash','closed','{}',now(),'confirmed',now())",[liveId,audioId]);
    await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,reply,state,is_test) VALUES($1,'admin','work_order','wo-a',$2,$3,'complete',true)",[liveRequest,liveSource,historicalReply]);
    await db.query("INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text,state,reply) VALUES($1,'delegation-one',$2,12000,$3,'complete',$4)",[liveId,liveRequest,liveSource,historicalReply]);
    await db.query("INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES('admin','employee_assisted',$1,$2)",[liveRequest,JSON.stringify({entityType:'work_order',entityId:'wo-a',customerOrders:{available:true,counts:{allOrders:40},sourceQueriedAt:'2026-12-15T10:58:23Z',liveMarketplaceCompleteness:'unknown'}})]);
    const originalTranscript=processed.transcript,sourceReadCount=sourceCalls.length,orderReadCount=orderCountReads,asrCount=asrCalls;
    const managerCookie=unpinned.headers.get('set-cookie')!.split(';')[0];
    const archiveResponse=await call('process',{id:audioId,language:'en'},managerCookie);
    assert.equal(archiveResponse.status,200);
    const archive=(await archiveResponse.json()).analysis;
    assert.equal(archive.liveConversation.actorId,'admin','a processing manager cannot substitute their own history');
    assert.equal(archive.liveConversation.responses[0].reply,historicalReply);
    assert.equal(archive.liveConversation.responses[0].sourceSnapshot.counts.allOrders,40);
    assert.equal(suppliedLiveArchive.kind,'historical_backend_responses');
    assert.equal(archive.liveConversation.heardByEmployee,'unverified');
    assert.deepEqual(archive.quantities,[],'historical backend counts cannot become observed quantities');
    assert.equal(sourceCalls.length,sourceReadCount,'archival analysis does not refetch a production queue');
    assert.equal(orderCountReads,orderReadCount,'archival analysis never fetches current customer facts');
    assert.equal(asrCalls,asrCount,'cached raw ASR stays separate and unchanged');
    assert.equal((await db.query<any>('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[audioId])).rows[0].transcript,originalTranscript);
    const archiveCalls=analysisCalls;
    assert.equal((await call('process',{id:audioId},admin)).status,200);
    assert.equal(analysisCalls,archiveCalls,'unchanged historical snapshot is duplicate-safe');
    const correctedRequest=randomUUID(),correctedSource=liveSource+'\nActually, use the corrected product.';
    await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test) VALUES($1,'admin','work_order','wo-a',$2,'pending',true)",[correctedRequest,correctedSource]);
    await db.query("INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text) VALUES($1,'delegation-two',$2,18000,$3)",[liveId,correctedRequest,correctedSource]);
    const correctedReply='The corrected product has 2 distinct orders in the historical snapshot; sync is unverified.';
    completeDuringAnalysis=async()=>{
      await db.query("UPDATE ww_ai_chat_requests SET state='complete',reply=$2,updated_at=now() WHERE id=$1",[correctedRequest,correctedReply]);
      await db.query("UPDATE ww_ai_live_delegations SET state='complete',reply=$2 WHERE request_id=$1",[correctedRequest,correctedReply]);
    };
    const pendingArchive=(await (await call('process',{id:audioId},admin)).json()).analysis.liveConversation;
    assert.equal(pendingArchive.historyCoverage,'incomplete','an in-flight model sees a labeled historical snapshot, never a false completeness claim');assert.equal(pendingArchive.responses.length,1);
    const correctedArchive=(await (await call('process',{id:audioId},admin)).json()).analysis.liveConversation;
    assert.equal(correctedArchive.responses.length,2);assert.equal(correctedArchive.responses[0].reply,historicalReply);
    assert.equal(correctedArchive.responses[1].reply,correctedReply);assert.notEqual(correctedArchive.fingerprint,pendingArchive.fingerprint);
    assert.equal(orderCountReads,orderReadCount);
    // Initial upload ASR may finish after the server observes close; summarize the newer final history.
    await db.query("UPDATE ww_ai_evidence SET transcript=null,processing_status='pending' WHERE id=$1",[audioId]);
    await db.query("UPDATE ww_ai_live_sessions SET state='closing',finalization='unconfirmed',closed_at=null WHERE id=$1",[liveId]);
    closeDuringTranscription=async()=>{await db.query("UPDATE ww_ai_live_sessions SET state='closed',finalization='confirmed',closed_at=now() WHERE id=$1",[liveId]);};
    const postAsr=await (await call('process',{id:audioId},admin)).json();
    assert.equal(postAsr.analysis.liveConversation.historyCoverage,'complete_for_recorded_delegations');
    assert.equal(suppliedLiveArchive.finalization,'confirmed','history is reloaded after transcription latency');
    assert.equal(postAsr.transcript,originalTranscript,'re-reading the original does not add backend speech');

    const question={id:randomUUID(),entityType:'work_order',entityId:'wo-a',message:'I need a label',isTest:true};
    assert.equal((await call('assist',question,admin)).status,200);const questionCalls=analysisCalls;
    assert.equal((await call('assist',question,admin)).status,200);assert.equal(analysisCalls,questionCalls,'same question retry does not bill twice');
    assert.equal((await call('assist',{...question,entityId:'wo-b'},admin)).status,409);
    assert.equal((await (await call('chat',undefined,admin,{entityType:'work_order',entityId:'wo-b'})).json()).messages.length,0);
    const salesQuestion={id:randomUUID(),entityType:'general',entityId:'warehouse',message:'How many TikTok customer orders today?',isTest:true};
    assert.equal((await call('assist',salesQuestion,admin)).status,200);assert.equal(orderCountReads,1);
    assert.equal(suppliedCustomerOrders.available,true);assert.equal(suppliedCustomerOrders.counts.allOrders,0);assert.equal(suppliedCustomerOrders.liveMarketplaceCompleteness,'unknown');
    const sourceAudit=(await db.query<any>("SELECT details FROM ww_ai_audit WHERE action='employee_assisted' AND entity_id=$1",[salesQuestion.id])).rows[0].details.customerOrders;
    assert.equal(sourceAudit.sourceQueriedAt,suppliedCustomerOrders.sourceQueriedAt,'exact source snapshot is retained in audit');
    assert.equal((await call('assist',salesQuestion,admin)).status,200);assert.equal(orderCountReads,1,'completed question keeps original as-of source without rereading');
    const otherAdmin=unpinned.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await call('assist',salesQuestion,otherAdmin)).status,409);assert.equal(orderCountReads,1,'cross-actor cached answer rejects before source read');
    failOrderCount=true;assert.equal((await call('assist',{...salesQuestion,id:randomUUID()},admin)).status,200);assert.equal(suppliedCustomerOrders.available,false);assert.equal(suppliedCustomerOrders.counts,undefined);failOrderCount=false;
    const videoId=randomUUID(),video=Buffer.from('0000ftypisom0000synthetic video'),frameBytes=Buffer.from([255,216,255,0,0]);
    assert.equal((await call('manifest',{...manifest,id:videoId,mediaType:'video',mime:'video/mp4',name:'test.mp4',bytes:video.length,sha256:digest(video)},admin)).status,200);
    assert.equal((await call('chunk',{id:videoId,seq:0,data:video.toString('base64')},admin)).status,200);
    assert.equal((await call('finalize',{id:videoId},admin)).status,200);
    assert.equal((await call('frame',{id:videoId,seq:0,data:frameBytes.toString('base64')},admin)).status,200);
    await db.query("UPDATE ww_ai_evidence SET processing_status='processing' WHERE id=$1",[videoId]);
    assert.equal((await call('frame',{id:videoId,seq:1,data:frameBytes.toString('base64')},admin)).status,409,'new frame cannot race an in-flight review');
    assert.equal((await call('frame',{id:videoId,seq:0,data:frameBytes.toString('base64')},admin)).status,200,'identical frame retry remains safe while processing');
    await db.query("UPDATE ww_ai_evidence SET processing_status='complete' WHERE id=$1",[videoId]);
    assert.equal((await call('frame',{id:videoId,seq:1,data:frameBytes.toString('base64')},admin)).status,200);
    assert.equal((await db.query<{processing_status:string}>('SELECT processing_status FROM ww_ai_evidence WHERE id=$1',[videoId])).rows[0].processing_status,'pending','later frame requires another review');
    failAsr=true;assert.equal((await call('process',{id:videoId},admin)).status,200);
    const warned=(await db.query<{processing_error:string}>('SELECT processing_error FROM ww_ai_evidence WHERE id=$1',[videoId])).rows[0];assert.match(warned.processing_error,/Audio transcription unavailable/);
    failAsr=false;const beforeRetry=asrCalls;assert.equal((await call('process',{id:videoId},admin)).status,200);assert.equal(asrCalls,beforeRetry+1,'partial video processing can retry missing transcription');
    assert.equal((await db.query<{processing_error:null}>('SELECT processing_error FROM ww_ai_evidence WHERE id=$1',[videoId])).rows[0].processing_error,null);
    delete process.env.OPENAI_API_KEY;
    const sort={id:randomUUID(),workOrderId:'wo-a',gross:3.5,tare:0.5,unit:'kg',measurementConfirmed:false,reason:'too thin',evidenceIds:[id],isTest:true};
    assert.equal((await call('sortout',{...sort,workOrderId:'wo-b'},admin)).status,400);
    const saved=await (await call('sortout',sort,admin)).json();assert.equal(saved.inventoryPosted,false);assert.equal(saved.measurement.confirmed,false);assert.equal(saved.measurement.net,3);
    assert.equal((await call('sortout',sort,admin)).status,200,'sort-out duplicate is a no-op');
    assert.equal((await call('sortout',{...sort,gross:4,tare:1},admin)).status,409,'even the same net must not hide different gross/tare');
    const safety=await (await call('sortout',{...sort,id:randomUUID(),reason:'moho',measurementConfirmed:true},admin)).json();assert.equal(safety.disposition,'safety_hold');
    assert.equal((await db.query<{n:number}>('SELECT count(*)::int n FROM ww_ai_outcomes')).rows[0].n,0,'test records never change real work-order reconciliation');
    const report=await (await call('report',undefined,admin,{date:new Date().toISOString().slice(0,10)})).json();
    process.env.WW_AI_REPORT_SECRET='test-report-secret';
    assert.equal((await call('report',undefined,'',{}, {'x-ww-ai-report':'wrong'})).status,403);
    assert.equal((await call('report',undefined,'',{}, {'x-ww-ai-report':'test-report-secret'})).status,200);
    assert.equal((await call('session',undefined,'',{}, {'x-ww-ai-report':'test-report-secret'})).status,401,'report secret grants no employee or media access');
    assert.deepEqual(report.evidence,[]);assert.deepEqual(report.sortouts,[]);assert.equal(report.supplierSortoutRates,null);
    const countSession='inventory-count:'+randomUUID(),countId=randomUUID();
    const observedUtc=new Date().toISOString(), spoken='Total 120 bags of 12 inch bully sticks 8 oz.';
    const countRow={kind:'FG',sourceId:'12-BULLY-8OZ',spokenProduct:'12 inch bully sticks 8 oz',quantity:120,unit:'bags',scope:'FULL',location:'',sourceText:spoken,confidence:'ESTIMATE',notes:''};
    const countContext=await (await call('context',undefined,employee,{entityType:'general',entityId:countSession})).json();
    assert.equal(countContext.context.inventoryCount,true);
    assert.equal((await call('context',undefined,employee,{entityType:'general',entityId:'inventory-count:invalid'})).status,400);
    assert.equal((await call('manifest',{id:countId,entityType:'general',entityId:countSession,mediaType:'note',mime:'text/plain',name:'walkthrough',bytes:0,sha256:digest(''),note:spoken,isTest:false,createdAt:observedUtc},employee)).status,200);
    assert.equal((await (await call('list',undefined,admin,{entityType:'general',entityId:countSession})).json()).evidence.length,1);
    assert.equal((await call('inventory-counts',undefined,employee)).status,403);
    await db.query("UPDATE ww_ai_evidence SET processing_status='complete',analysis=$2 WHERE id=$1",[countId,JSON.stringify({inventoryCounts:[countRow]})]);
    const counts=await (await call('inventory-counts',undefined,admin)).json();
    assert.equal(counts.inventoryPosted,false);assert.equal(counts.records.length,1);
    assert.equal(counts.records[0].countId,countId+':1');assert.equal(counts.records[0].quantity,120);assert.equal(counts.records[0].status,'PENDING');assert.equal(counts.records[0].observedUtc,observedUtc);
    assert.equal((await call('inventory-counts',undefined,'',{}, {'x-ww-ai-report':'wrong'})).status,403);
    assert.equal((await call('inventory-counts',undefined,'',{}, {'x-ww-ai-report':'test-report-secret'})).status,200);
    assert.equal((await call('inventory-count-redeem')).status,401);
    assert.equal((await call('inventory-count-ticket',{id},employee)).status,409);
    const ticketResponse=await call('inventory-count-ticket',{id:countId},employee);
    assert.equal(ticketResponse.status,200);const ticket=(await ticketResponse.json()).ticket;
    const redeemed=await (await call('inventory-count-redeem',undefined,'',{}, {authorization:'Bearer '+ticket})).json();
    assert.equal(redeemed.inventoryPosted,false);assert.equal(redeemed.records.length,1);assert.equal(redeemed.records[0].countId,countId+':1');
    const pushBody={countId:countId+':1',confirmedQuantity:121,confirmCurrent:true};
    assert.equal((await call('inventory-count-push-ticket',pushBody,employee)).status,403);
    assert.equal((await call('inventory-count-push-ticket',pushBody,admin)).status,403);
    await db.query('INSERT INTO "User" VALUES ($1,$2,$3,$4,$5,true)',['alec','Alec Townsend','ADMIN','EN',hash]);
    const alec=(await call('login',{name:'Alec Townsend'})).headers.get('set-cookie')!.split(';')[0];
    assert.equal((await call('inventory-count-push-ticket',{...pushBody,confirmCurrent:false},alec)).status,400);
    const pushResponse=await call('inventory-count-push-ticket',pushBody,alec);
    assert.equal(pushResponse.status,200);
    const pushTicket=(await pushResponse.json()).ticket;
    const pushRedeem=await (await call('inventory-count-push-redeem',undefined,'',{}, {authorization:'Bearer '+pushTicket})).json();
    assert.equal(pushRedeem.confirmedQuantity,121);assert.equal(pushRedeem.record.quantity,120);assert.equal(pushRedeem.confirmedBy,'Alec Townsend');assert.equal(pushRedeem.inventoryPosted,false);
    assert.equal((await call('inventory-count-redeem',undefined,'',{}, {authorization:'Bearer '+pushTicket})).status,403);
    assert.equal((await call('inventory-count-push-redeem',undefined,'',{}, {authorization:'Bearer '+ticket})).status,403);

    assert.equal((await call('inventory-count-redeem',undefined,'',{}, {authorization:'Bearer '+ticket.replace(/.$/,(x:string)=>x==='A'?'B':'A')})).status,403);


    assert.equal((await call('ledger',undefined,employee)).status,403);
    assert.equal((await (await call('ledger',undefined,admin)).json()).sortouts.length,0,'management search excludes test records');
    assert.equal((await call('sortout',{id:randomUUID(),workOrderId:'wo-b',gross:4,tare:1,unit:'kg',measurementConfirmed:true,supplier:'Barkhan',reason:'too thin',isTest:false},admin)).status,200);
    for(const q of ['Barkhan','WW-B','12-BULLY-8OZ','too thin','3.000000'])assert.equal((await (await call('ledger',undefined,admin,{q})).json()).sortouts.length,1,'ledger searches '+q);
    await assert.rejects(db.query("INSERT INTO ww_ai_sortouts(id,work_order_id,actor_id,gross,tare,net,unit,measurement_confirmed) VALUES($1,'wo-a','admin',3,null,null,'kg',true)",[randomUUID()]));
    await assert.rejects(db.query("INSERT INTO ww_ai_sortouts(id,work_order_id,actor_id,gross,tare,net,unit) VALUES($1,'wo-a','admin',3,1,3,'kg')",[randomUUID()]));
    for(let i=0;i<5;i++)assert.equal((await call('login',{name:'Nonexistent Profile'})).status,401);
    assert.equal((await call('login',{name:'Nonexistent Profile'})).status,429);
    await db.query('UPDATE "User" SET active=false WHERE id=$1',['employee']);
    assert.equal((await call('session',undefined,employee)).status,401,'deactivation invalidates an existing session');
    assert.ok(sourceCalls.length>0);assert.ok(sourceCalls.every(m=>m==='GET'));
  } finally { globalThis.fetch=originalFetch;await db.close(); }
});
