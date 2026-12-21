import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';

const users={a:{id:'synthetic-brief-a',token:'a'.repeat(64)},b:{id:'synthetic-brief-b',token:'b'.repeat(64)},same:{id:'synthetic-brief-a',token:'d'.repeat(64)}};
const wav=Buffer.concat([Buffer.from('RIFF'),Buffer.from([40,0,0,0]),Buffer.from('WAVEfmt '),Buffer.alloc(32)]);
function total(date:string){const stamp=new Date().toISOString();return {available:true,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',metric:'distinct_orders_created',
 date,timeZone:'America/New_York',skuId:null,sourceQueriedAt:stamp,retrievedAt:stamp,sourceCoverage:'complete_for_synced_database_day',liveMarketplaceCompleteness:'unknown',syncWatermark:null,latestOrderUpdateAt:null,
 counts:{allOrders:8,notCancelledOrders:5,cancelledOrders:2,unknownStatusOrders:1},statuses:[{status:'AWAITING_SHIPMENT',orders:5},{status:'CANCELLED',orders:2},{status:'UNKNOWN',orders:1}],products:[],productsTruncated:false,productCount:0,units:null,unitsNote:'Units are not supplied.'};}
async function fixture(options:{failCounts?:boolean;failWork?:boolean;revokeDuringCount?:boolean}={}){
 Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:'synthetic-brief-only',OPENAI_API_KEY:'synthetic-never-live',WW_AI_OPS_READ_KEY:'synthetic-only',WW_AI_PROXY_SECRET:'synthetic-only'});
 const db=new PGlite(),calls={counts:0,asr:0,model:0,ops:0,unmocked:0},dates:string[]=[],statements:string[]=[];
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean);CREATE FUNCTION pg_advisory_xact_lock(integer) RETURNS void LANGUAGE SQL AS $$SELECT$$;');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot','20261215130000_shipping_copy_authorization'])await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 for(const user of Object.values(users)){
  await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,null,true) ON CONFLICT(id) DO NOTHING',[user.id,'Synthetic Profile','ADMIN','EN']);
  await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[digest(user.token),user.id]);
 }
 const query=async(sql:string,args:unknown[]=[])=>{
  statements.push(sql);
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
 return {db,calls,dates,statements,request,call,setSpoken:(text:string)=>{spoken=text;},close:async()=>{globalThis.fetch=oldFetch;await db.close();assert.equal(calls.unmocked,0);}};
}
async function recording(f:Awaited<ReturnType<typeof fixture>>,b:Record<string,unknown>){
 assert.equal((await f.call(b,'a','voice-reserve')).status,201);
 assert.equal((await f.call({id:b.evidenceId,entityType:b.entityType,entityId:b.entityId,mediaType:'audio',mime:'audio/wav',bytes:wav.length,sha256:digest(wav),name:'synthetic-brief.wav',note:'',isTest:false},'a','manifest')).status,200);
 assert.equal((await f.call({id:b.evidenceId,seq:0,data:wav.toString('base64')},'a','chunk')).status,200);assert.equal((await f.call({id:b.evidenceId},'a','finalize')).status,200);
}
test('brief order follow-up native typed EN/ES retains dated bucket/inclusion source and same cached result without new count/model/usage',async()=>{
 const f=await fixture();try{
  for(const [message,language] of [['How many were cancelled?','en'],['¿Cuántos no tienen estado?','es'],['Does that include cancelled orders?','en']]){
   const original=f.request();assert.equal((await f.call(original)).status,200);
   const before={...f.calls},b=f.request({message,language}),r=await f.call(b);assert.equal(r.status,200,JSON.stringify(r.body));const answer=r.body.orderBriefFollowup;assert.ok(answer,JSON.stringify(r.body));assert.equal(answer.status,'available',JSON.stringify(answer));
   assert.equal(answer.sourceBriefRequestId,original.id);assert.equal(answer.sourceKind,'typed');assert.equal(answer.orders.counts.cancelledOrders,2);assert.equal(answer.orders.counts.unknownStatusOrders,1);assert.equal(answer.orders.sourceCoverage,'complete_for_synced_database_day');assert.equal(answer.providerQueried,false);
   assert.deepEqual(f.calls,before);assert.equal(JSON.stringify(answer).includes('savedWork'),false);assert.equal(r.body.shippingCopy,undefined);
   const cached=await f.call(b);assert.deepEqual(cached.body.orderBriefFollowup,answer);assert.deepEqual(f.calls,before);
   assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[b.id])).rows[0].n,0);
   assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_model_usage WHERE entity_id=$1',[b.id])).rows[0].n,0);
  }
  const reads=f.statements.filter(sql=>sql.includes('recent AS (SELECT'));assert.ok(reads.length>=6);assert.ok(reads.every(sql=>!sql.includes("->'savedWork'")&&!sql.includes('c.reply')));
 }finally{await f.close();}
});
test('brief order follow-up native recorded and typed sources retain independent ASR and never enter background status work',async()=>{
 for(const sourceVoice of [false,true]){const f=await fixture();try{
  const original={...f.request(),evidenceId:randomUUID(),shippingOrderId:null};
  if(sourceVoice){await recording(f,original);f.setSpoken('Give me my operations brief for today');assert.equal((await f.call(original,'a','voice-assist')).status,200);}else assert.equal((await f.call(original)).status,200);
  const before={...f.calls},b={...f.request({language:'es'}),evidenceId:randomUUID(),shippingOrderId:null,statusContinuation:'after_response_v1'},raw='  ¿Cuántos fueron cancelados? \n';
  await recording(f,b);f.setSpoken(raw);const r=await f.call({...b,message:'Client rewrite is not the recording'},'a','voice-assist');assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.transcript,raw);assert.equal(r.body.orderBriefFollowup.status,'available',JSON.stringify(r.body));assert.equal(r.body.orderBriefFollowup.sourceKind,sourceVoice?'recorded_voice':'typed');
  assert.equal(f.calls.asr,before.asr+1);for(const key of ['counts','model','ops','unmocked'] as const)assert.equal(f.calls[key],before[key]);
  const after={...f.calls};for(const op of ['voice-status','voice-assist']){const saved=await f.call(b,'a',op);assert.deepEqual(saved.body.orderBriefFollowup,r.body.orderBriefFollowup);assert.equal(saved.body.transcript,raw);}assert.deepEqual(f.calls,after);
  assert.equal((await f.db.query<{n:number}>("SELECT count(*)::int AS n FROM ww_ai_audit WHERE entity_id=$1 AND action LIKE 'recorded_status_worker_%'",[b.id])).rows[0].n,0);
 }finally{await f.close();}}
});
test('brief order follow-up native blocks pending unrelated other-context/test/session turns instead of reaching past them',async()=>{
 for(const blocker of ['pending_voice','unrelated','other_context','test','other_session','equal']){const f=await fixture();try{
  const original=f.request();await f.call(original);
  if(blocker==='pending_voice')await f.call({...f.request(),evidenceId:randomUUID(),shippingOrderId:null},'a','voice-reserve');
  if(blocker==='unrelated')await f.call(f.request({message:'Explain a warehouse concept'}));
  if(blocker==='other_context')await f.call(f.request({entityType:'work_order',entityId:randomUUID(),message:'Explain this context'}));
  if(blocker==='test')await f.call(f.request({isTest:true}));
  if(blocker==='other_session')await f.call(f.request(),'same');
  if(blocker==='equal'){
   const id=randomUUID();await f.db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test,created_at) SELECT $1,actor_id,entity_type,entity_id,'Unrelated equal-time turn','pending',false,created_at FROM ww_ai_chat_requests WHERE id=$2",[id,original.id]);
  }
  const before={...f.calls},r=await f.call(f.request({message:'How many were cancelled?'}));assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.orderBriefFollowup.status,'clarification',JSON.stringify({blocker,body:r.body}));assert.equal(r.body.orderBriefFollowup.orders,undefined);assert.deepEqual(f.calls,before);
 }finally{await f.close();}}
});
test('brief order follow-up native needs qualified audit/usage/source snapshot; prose, changed source and unavailable order sections are not counts',async()=>{
 for(const invalid of ['prose','usage','date','source','unavailable']){const f=await fixture({failCounts:invalid==='unavailable'});try{
  const original=f.request();await f.call(original);
  if(invalid==='prose')await f.db.query("DELETE FROM ww_ai_audit WHERE entity_id=$1 AND action='employee_assisted'",[original.id]);
  if(invalid==='usage')await f.db.query("UPDATE ww_ai_model_usage SET usage='{}'::jsonb WHERE entity_id=$1",[original.id]);
  if(invalid==='date')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{operationsBrief,orders,date}',to_jsonb('2025-01-01'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[original.id]);
  if(invalid==='source')await f.db.query('UPDATE ww_ai_chat_requests SET message=$2 WHERE id=$1',[original.id,'Unrelated rewritten question']);
  const before={...f.calls},r=await f.call(f.request({message:'Does that include cancelled orders?'}));assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.orderBriefFollowup.status,'clarification',JSON.stringify({invalid,body:r.body}));assert.equal(r.body.orderBriefFollowup.orders,undefined);assert.deepEqual(f.calls,before);
 }finally{await f.close();}}
});
test('brief order follow-up native explicitly fresh questions clarify without lookup and other actors do not supply the source',async()=>{
 const f=await fixture();try{
  const original=f.request();await f.call(original);await f.call(f.request(),'b');const before={...f.calls};
  const r=await f.call(f.request({message:'How many had no status?'}));assert.equal(r.body.orderBriefFollowup.status,'available',JSON.stringify(r.body));assert.equal(r.body.orderBriefFollowup.sourceBriefRequestId,original.id);assert.deepEqual(f.calls,before);
  const statements=f.statements.length,fresh=await f.call(f.request({message:'How many were cancelled today?'}));assert.equal(fresh.body.orderBriefFollowup.status,'clarification');assert.equal(fresh.body.orderBriefFollowup.reason,'fresh_request');assert.deepEqual(f.calls,before);assert.equal(f.statements.slice(statements).some(sql=>sql.includes('recent AS (SELECT')),false);
 }finally{await f.close();}
});
