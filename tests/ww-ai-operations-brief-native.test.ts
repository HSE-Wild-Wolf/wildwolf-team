import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';
import {normalizeShippingCopyBinding} from '../lib/ww-ai-shipping-copy';

const users={a:{id:'synthetic-brief-a',token:'a'.repeat(64)},b:{id:'synthetic-brief-b',token:'b'.repeat(64)}};
const ORDER='1732904685127346081',route={version:1,requestedPrinterId:11,printerId:22,station:'Synthetic Station'};
const wav=Buffer.concat([Buffer.from('RIFF'),Buffer.from([40,0,0,0]),Buffer.from('WAVEfmt '),Buffer.alloc(32)]);
function total(date:string){const stamp=new Date().toISOString();return {available:true,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',metric:'distinct_orders_created',
 date,timeZone:'America/New_York',skuId:null,sourceQueriedAt:stamp,retrievedAt:stamp,sourceCoverage:'complete_for_synced_database_day',liveMarketplaceCompleteness:'unknown',syncWatermark:null,latestOrderUpdateAt:null,
 counts:{allOrders:8,notCancelledOrders:5,cancelledOrders:2,unknownStatusOrders:1},statuses:[{status:'AWAITING_SHIPMENT',orders:5},{status:'CANCELLED',orders:2},{status:'UNKNOWN',orders:1}],products:[],productsTruncated:false,productCount:0,units:null,unitsNote:'Units are not supplied.'};}
async function fixture(options:{failCounts?:boolean;failWork?:boolean;revokeDuringCount?:boolean}={}){
 Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:'synthetic-brief-only',OPENAI_API_KEY:'synthetic-never-live',WW_AI_OPS_READ_KEY:'synthetic-only',WW_AI_PROXY_SECRET:'synthetic-only'});
 const db=new PGlite(),calls={counts:0,asr:0,model:0,ops:0,unmocked:0},dates:string[]=[];
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean);CREATE FUNCTION pg_advisory_xact_lock(integer) RETURNS void LANGUAGE SQL AS $$SELECT$$;');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot','20261215130000_shipping_copy_authorization'])await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 for(const user of Object.values(users)){
  await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,null,true)',[user.id,'Synthetic Profile','ADMIN','EN']);
  await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[digest(user.token),user.id]);
 }
 const query=async(sql:string,args:unknown[]=[])=>{
  if(options.failWork&&(sql.includes('FROM ww_ai_shipping_copy_authorizations g JOIN ww_ai_chat_requests c')||sql.startsWith('WITH asked AS')))throw Error('Synthetic saved source unavailable');
  const r=await db.query<Record<string,unknown>>(sql,args);return {rows:r.rows,rowCount:r.affectedRows||r.rows.length};
 };
 installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
 let spoken='Dame mi resumen de operaciones de hoy';
 const oldFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.origin==='https://ww-pack-check.vercel.app'&&url.pathname==='/api/order-counts'){
   calls.counts++;assert.equal(init?.method,'GET');assert.equal(init?.cache,'no-store');assert.equal(url.searchParams.has('skuId'),false);assert.equal(init?.body,undefined);
   const date=url.searchParams.get('date')!;assert.match(date,/^20\d{2}-\d{2}-\d{2}$/);dates.push(date);
   if(options.revokeDuringCount)await db.query('UPDATE "User" SET active=false WHERE id=$1',[users.a.id]);
   return Response.json(options.failCounts?{error:'Synthetic unavailable'}:total(date),{status:options.failCounts?503:200});
  }
  if(url.origin==='https://api.openai.com'&&url.pathname==='/v1/audio/transcriptions'){calls.asr++;return Response.json({text:spoken});}
  if(url.origin==='https://api.openai.com'&&url.pathname==='/v1/responses'){
   calls.model++;return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Synthetic generic reply, not source authority.'}]}]});
  }
  if(url.origin==='https://plapngxupmczstrqlhmg.supabase.co'&&['/rest/v1/work_orders','/rest/v1/skus'].includes(url.pathname)){calls.ops++;assert.equal(init?.method,'GET');return Response.json([]);}
  calls.unmocked++;throw Error('Real network forbidden: '+url.origin+url.pathname);
 };
 const request=(changes:Record<string,unknown>={})=>({id:randomUUID(),entityType:'general',entityId:'warehouse',isTest:false,language:'en',shippingRoute:null,message:'Give me my operations brief for today',...changes});
 const call=async(body:Record<string,unknown>,user:keyof typeof users='a',op='assist')=>{
  const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op='+op,{method:'POST',headers:{origin:'http://localhost:3000',cookie:'ww_ai_session='+users[user].token,'content-type':'application/json'},body:JSON.stringify({actorId:users[user].id,...body})}));
  return {status:response.status,body:await response.json()};
 };
 const audit=async(actorId:string,action:string,id:string,details:unknown)=>db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',[actorId,action,id,JSON.stringify(details)]);
 async function seed(user:keyof typeof users='a',context='warehouse',isTest=false){
  const entityType=context==='warehouse'?'general':'work_order',id=randomUUID(),question=randomUUID(),actorId=users[user].id,sessionHash=digest(users[user].token),scope={mode:'copy_capable',shippingRoute:route,sessionHash,dispatchAuthority:true};
  await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,reply,state,is_test,created_at) VALUES($1,$2,$6,$3,$4,'Synthetic saved receipt','complete',$5,now()-interval '1 minute')",[id,actorId,context,'Print the existing copy for '+ORDER+'.',isTest,entityType]);
  await audit(actorId,'assist_caller_bound',id,scope);
  const binding=normalizeShippingCopyBinding({version:1,requestId:id,actorId,entityType,entityId:context,channel:'TikTok',orderId:ORDER,tracking:'1Z1234567890123456',requestedPrinterId:11,printerId:22,station:route.station,document:'label',isTest:false});
  await db.query("INSERT INTO ww_ai_shipping_copy_authorizations(request_id,actor_id,session_hash,binding,binding_hash,created_at,dispatch_expires_at) VALUES($1,$2,$3,$4::jsonb,$5,now()-interval '1 minute',now()+interval '1 minute')",[id,actorId,sessionHash,JSON.stringify(binding),digest(JSON.stringify(binding))]);
  await audit(actorId,'employee_assisted',id,{entityType,entityId:context,shippingCopy:{version:1,status:'queued',requestId:id,postagePurchased:false,physicalPrintVerified:false}});
  await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test,created_at) VALUES($1,$2,$5,$3,'Check the first request','pending',$4,now()-interval '30 seconds')",[question,actorId,context,isTest,entityType]);
  await audit(actorId,'assist_caller_bound',question,scope);await db.query("INSERT INTO ww_ai_model_usage(actor_id,operation,entity_id) VALUES($1,'saved_copy_reference',$2)",[actorId,question]);
  return {id,question};
 }
 return {db,calls,dates,request,call,seed,setSpoken:(text:string)=>{spoken=text;},close:async()=>{globalThis.fetch=oldFetch;await db.close();assert.equal(calls.unmocked,0);}};
}
async function recording(f:Awaited<ReturnType<typeof fixture>>,b:Record<string,unknown>){
 assert.equal((await f.call(b,'a','voice-reserve')).status,201);
 assert.equal((await f.call({id:b.evidenceId,entityType:b.entityType,entityId:b.entityId,mediaType:'audio',mime:'audio/wav',bytes:wav.length,sha256:digest(wav),name:'synthetic-brief.wav',note:'',isTest:false},'a','manifest')).status,200);
 assert.equal((await f.call({id:b.evidenceId,seq:0,data:wav.toString('base64')},'a','chunk')).status,200);assert.equal((await f.call({id:b.evidenceId},'a','finalize')).status,200);
}
test('operations briefing native typed EN/ES combines qualified sources and recovers same saved structured result without reads',async()=>{
 const f=await fixture();try{const original=await f.seed();for(const [message,language] of [['Give me my operations brief for today','en'],['Dame mi resumen de operaciones de hoy','es']]){
  const b=f.request({message,language}),r=await f.call(b);assert.equal(r.status,200,JSON.stringify(r.body));const brief=r.body.operationsBrief;assert.ok(brief,JSON.stringify(r.body));
  assert.equal(brief.requestId,b.id);assert.equal(brief.orders.counts.allOrders,8);assert.equal(brief.orders.date,f.dates.at(-1));assert.equal(brief.savedWork.entries[0].requestId,original.id);
  assert.equal(brief.savedWork.statusFollowups.entries[0].questionRequestId,original.question);assert.equal(brief.savedWork.statusFollowups.entries[0].modelState,'started');assert.equal(brief.savedWork.statusFollowups.entries[0].answerStatus,'unverified');
  const before={...f.calls},cached=await f.call(b);assert.deepEqual(cached.body.operationsBrief,brief);assert.equal(cached.body.reply,r.body.reply);assert.deepEqual(f.calls,before);
  assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[b.id])).rows[0].n,0);
  const usage=(await f.db.query<{operation:string;status:string;usage:{deterministicOperationsBrief:boolean;modelCalls:number}}>('SELECT operation,status,usage FROM ww_ai_model_usage WHERE entity_id=$1',[b.id])).rows;assert.equal(usage.length,1);assert.equal(usage[0].operation,'assist');assert.equal(usage[0].status,'complete');assert.deepEqual(usage[0].usage,{deterministicOperationsBrief:true,modelCalls:0});
  assert.equal(f.calls.model,0);assert.equal(f.calls.ops,0);assert.equal(r.body.shippingCopy,undefined);
 }}finally{await f.close();}
});
test('operations briefing native recorded Spanish keeps separate ASR and cached voice-status without background admission',async()=>{
 const f=await fixture();try{await f.seed();const raw='  Dame mi resumen de operaciones de hoy. \n';f.setSpoken(raw);const b={...f.request({language:'es'}),evidenceId:randomUUID(),shippingOrderId:null,statusContinuation:'after_response_v1'};
  await recording(f,b);const r=await f.call({...b,message:'Client rewrite is not authority'},'a','voice-assist');assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.status,'complete');assert.equal(r.body.transcript,raw);assert.equal(r.body.operationsBrief.orders.counts.allOrders,8);
  assert.equal((await f.db.query<{n:number}>("SELECT count(*)::int AS n FROM ww_ai_audit WHERE entity_id=$1 AND action LIKE 'recorded_status_worker_%'",[b.id])).rows[0].n,0);
  const before={...f.calls};for(const op of ['voice-status','voice-assist']){const saved=await f.call(b,'a',op);assert.deepEqual(saved.body.operationsBrief,r.body.operationsBrief);assert.equal(saved.body.transcript,raw);}assert.deepEqual(f.calls,before);assert.equal(f.calls.asr,1);assert.equal(f.calls.model,0);
 }finally{await f.close();}
});
test('operations briefing native uses source guards for actor context tests revoked original grants and bound question source',async()=>{
 const f=await fixture();try{const own=await f.seed();await f.seed('b');await f.seed('a',randomUUID());await f.seed('a','warehouse',true);
  await f.db.query('DELETE FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[own.id]);
  const r=await f.call(f.request());assert.ok(r.body.operationsBrief,JSON.stringify(r.body));assert.equal(r.body.operationsBrief.savedWork.entries.length,0);
  const entries=r.body.operationsBrief.savedWork.statusFollowups.entries;assert.equal(entries.length,1);assert.equal(entries[0].questionRequestId,own.question);
  const beforeInvalid={...f.calls},invalid=await f.call(f.request({entityId:'not-warehouse'}));assert.equal(invalid.status,400);assert.equal(invalid.body.code,'entity');assert.deepEqual(f.calls,beforeInvalid);
  const b=f.request({isTest:true}),before={...f.calls},testResult=await f.call(b);assert.equal(testResult.body.operationsBrief.status,'unavailable');assert.deepEqual(f.calls,before);
  const normal=f.request();await f.call(normal);const wrongActor=await f.call({...normal,actorId:users.b.id});assert.equal(wrongActor.status,403);
  const changed=await f.call({...normal,message:'Changed question'});assert.equal(changed.status,409);
 }finally{await f.close();}
});
test('operations briefing native partial count or saved-source outages never invoke model or action fallback',async()=>{
 for(const options of [{failCounts:true},{failWork:true}]){
  const f=await fixture(options);try{await f.seed();const r=await f.call(f.request());assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.operationsBrief.status,'partial');
   if(options.failCounts){assert.equal(r.body.operationsBrief.orders,null);assert.match(r.body.reply,/does not mean zero/);assert.equal(r.body.operationsBrief.savedWork.entries.length,1);}
   else{assert.equal(r.body.operationsBrief.orders.counts.allOrders,8);assert.equal(r.body.operationsBrief.savedWork.status,'unavailable');assert.equal(r.body.operationsBrief.savedWork.statusFollowups.status,'unavailable');}
   assert.equal(f.calls.model,0);assert.equal(f.calls.ops,0);assert.equal(r.body.shippingCopy,undefined);
  }finally{await f.close();}
 }
});
test('operations briefing native revoked session during count withholds sections and keeps normal unchanged general path',async()=>{
 const f=await fixture({revokeDuringCount:true});try{await f.seed();const r=await f.call(f.request());assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.operationsBrief.status,'unavailable');assert.equal(r.body.operationsBrief.orders,null);assert.equal(r.body.operationsBrief.savedWork,null);assert.equal(f.calls.model,0);assert.equal(f.calls.counts,1);
 }finally{await f.close();}
 const general=await fixture();try{const r=await general.call(general.request({message:'Explain a general warehouse concept'}));assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.operationsBrief,undefined);assert.equal(general.calls.counts,0);assert.equal(general.calls.model,1);assert.equal(general.calls.ops,2);}finally{await general.close();}
});

test('operations briefing native preserves existing per-actor usage limit before any count read',async()=>{
 const f=await fixture();try{
  await f.db.query("INSERT INTO ww_ai_model_usage(actor_id,operation,entity_id) SELECT $1,'assist','synthetic-quota' FROM generate_series(1,150)",[users.a.id]);
  const r=await f.call(f.request());assert.equal(r.status,429,JSON.stringify(r.body));assert.equal(r.body.code,'ai_daily_limit');assert.deepEqual(f.calls,{counts:0,asr:0,model:0,ops:0,unmocked:0});
 }finally{await f.close();}
});
