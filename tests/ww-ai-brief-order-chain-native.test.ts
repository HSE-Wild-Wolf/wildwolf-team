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

async function setup(f:Awaited<ReturnType<typeof fixture>>){const root=f.request();assert.equal((await f.call(root)).status,200);const parent=f.request({message:'How many were cancelled?'});assert.equal((await f.call(parent)).body.orderBriefFollowup.status,'available');return {root,parent};}
test('order chain native typed successive buckets and inclusions keep the original snapshot and cached lineage',async()=>{
 const f=await fixture();try{const {root,parent}=await setup(f),before={...f.calls};let prior=parent.id;const lineage=[];
 for(const [message,language] of [['And without a status?','en'],['¿Eso incluye pedidos cancelados?','es'],['Does that include orders without a status?','en']]){const b=f.request({message,language}),r=await f.call(b);assert.equal(r.status,200);assert.equal(r.body.orderBriefFollowup.status,'available',JSON.stringify(r.body));const a=r.body.orderBriefFollowup;assert.equal(a.sourceBriefRequestId,root.id);assert.equal(a.sourceFollowupRequestId,prior);assert.equal(a.orders.counts.unknownStatusOrders,1);assert.equal(a.orders.counts.cancelledOrders,2);assert.equal(a.sourceKind,'typed');assert.equal(a.providerQueried,false);assert.equal(a.modelCalled,false);assert.equal(a.newAction,false);assert.equal(JSON.stringify(a).includes('savedWork'),false);assert.equal(JSON.stringify(a).includes('shippingRoute'),false);assert.deepEqual(f.calls,before);assert.deepEqual((await f.call(b)).body.orderBriefFollowup,a);lineage.push(b.id);prior=b.id;}
 for(const id of lineage){assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_model_usage WHERE entity_id=$1',[id])).rows[0].n,0);assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[id])).rows[0].n,0);}
 const reads=f.statements.filter(sql=>sql.includes('recent AS (SELECT'));assert.ok(reads.some(sql=>sql.includes('p.started_at AS cutoff_at')));assert.ok(reads.every(sql=>!sql.includes("->'savedWork'")&&!sql.includes('c.reply')));
 }finally{await f.close();}
});
test('order chain native recorded current parent and original sources preserve normal once-only ASR and saved status recovery',async()=>{
 for(const [rootVoice,parentVoice,currentVoice] of [[false,false,true],[true,false,true],[false,true,false],[true,true,true]]){const f=await fixture();try{
 const root={...f.request(),evidenceId:randomUUID(),shippingOrderId:null};if(rootVoice){await recording(f,root);f.setSpoken('Give me my operations brief for today');assert.equal((await f.call(root,'a','voice-assist')).status,200);}else await f.call(root);
 const parent={...f.request({message:'How many were cancelled?'}),evidenceId:randomUUID(),shippingOrderId:null};if(parentVoice){await recording(f,parent);f.setSpoken('How many were cancelled?');assert.equal((await f.call(parent,'a','voice-assist')).body.orderBriefFollowup.status,'available');}else assert.equal((await f.call(parent)).body.orderBriefFollowup.status,'available');
 const before={...f.calls},b={...f.request({message:'¿Y los que no tienen estado?',language:'es'}),evidenceId:randomUUID(),shippingOrderId:null,statusContinuation:'after_response_v1'},raw='  ¿Y los que no tienen estado? \n';let r;
 if(currentVoice){await recording(f,b);f.setSpoken(raw);r=await f.call({...b,message:'Client rewrite'},'a','voice-assist');assert.equal(r.body.transcript,raw);}else r=await f.call(b);
 assert.equal(r.status,200);assert.equal(r.body.orderBriefFollowup.status,'available',JSON.stringify({rootVoice,parentVoice,currentVoice,body:r.body}));assert.equal(r.body.orderBriefFollowup.sourceBriefRequestId,root.id);assert.equal(r.body.orderBriefFollowup.sourceFollowupRequestId,parent.id);assert.equal(r.body.orderBriefFollowup.sourceKind,rootVoice?'recorded_voice':'typed');assert.equal(f.calls.asr,before.asr+(currentVoice?1:0));for(const key of ['counts','model','ops','unmocked'] as const)assert.equal(f.calls[key],before[key]);
 const after={...f.calls};for(const op of currentVoice?['voice-status','voice-assist']:['assist'])assert.deepEqual((await f.call(b,'a',op)).body.orderBriefFollowup,r.body.orderBriefFollowup);assert.deepEqual(f.calls,after);assert.equal((await f.db.query<{n:number}>("SELECT count(*)::int AS n FROM ww_ai_audit WHERE entity_id=$1 AND action LIKE 'recorded_status_worker_%'",[b.id])).rows[0].n,0);
 }finally{await f.close();}}
});
test('order chain native never skips an incompatible or uncompleted immediate turn after the first follow-up',async()=>{
 for(const blocker of ['pending_voice','unrelated','context','test','session','fresh','unavailable','malformed']){const f=await fixture();try{const {parent}=await setup(f);
 if(blocker==='pending_voice')await f.call({...f.request(),evidenceId:randomUUID(),shippingOrderId:null},'a','voice-reserve');
 if(blocker==='unrelated')await f.call(f.request({message:'Explain a warehouse concept'}));
 if(blocker==='context')await f.call(f.request({entityType:'work_order',entityId:randomUUID(),message:'Explain this context'}));
 if(blocker==='test')await f.call(f.request({isTest:true}));
 if(blocker==='session')await f.call(f.request(),'same');
 if(blocker==='fresh')await f.call(f.request({message:'How many were cancelled today?'}));
 if(blocker==='unavailable')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{orderBriefFollowup,status}',to_jsonb('unavailable'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[parent.id]);
 if(blocker==='malformed')await f.db.query("UPDATE ww_ai_audit SET details=details-'orderBriefFollowup' WHERE entity_id=$1 AND action='employee_assisted'",[parent.id]);
 const before={...f.calls},r=await f.call(f.request({message:'And without a status?'}));assert.equal(r.body.orderBriefFollowup.status,'clarification',JSON.stringify({blocker,body:r.body}));assert.equal(r.body.orderBriefFollowup.orders,undefined);assert.deepEqual(f.calls,before);
 }finally{await f.close();}}
});
test('order chain native rejects changed original audit caller source and disagreement with the immediate snapshot',async()=>{
 for(const invalid of ['audit','usage','message','context','session','date','snapshot','answer_time','source_kind']){const f=await fixture();try{const {root,parent}=await setup(f);
 if(invalid==='audit')await f.db.query("DELETE FROM ww_ai_audit WHERE entity_id=$1 AND action='employee_assisted'",[root.id]);
 if(invalid==='usage')await f.db.query("UPDATE ww_ai_model_usage SET usage='{}'::jsonb WHERE entity_id=$1",[root.id]);
 if(invalid==='message')await f.db.query('UPDATE ww_ai_chat_requests SET message=$2 WHERE id=$1',[root.id,'Unrelated source question']);
 if(invalid==='context')await f.db.query("UPDATE ww_ai_chat_requests SET entity_id='other' WHERE id=$1",[root.id]);
 if(invalid==='session')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{sessionHash}',to_jsonb(repeat('b',64))) WHERE entity_id=$1 AND action='assist_caller_bound'",[root.id]);
 if(invalid==='date')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{operationsBrief,orders,date}',to_jsonb('2025-01-01'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[root.id]);
 if(invalid==='snapshot')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{orderBriefFollowup,orders,counts}',jsonb_build_object('allOrders',9,'notCancelledOrders',6,'cancelledOrders',2,'unknownStatusOrders',1)) WHERE entity_id=$1 AND action='employee_assisted'",[parent.id]);
 if(invalid==='answer_time')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{orderBriefFollowup,sourceAnswerRecordedAt}',to_jsonb('2025-01-01T00:00:00.000Z'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[parent.id]);
 if(invalid==='source_kind')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{orderBriefFollowup,sourceKind}',to_jsonb('recorded_voice'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[parent.id]);
 const before={...f.calls},r=await f.call(f.request({message:'And without a status?'}));assert.equal(r.body.orderBriefFollowup.status,'clarification',JSON.stringify({invalid,body:r.body}));assert.equal(r.body.orderBriefFollowup.orders,undefined);assert.deepEqual(f.calls,before);
 }finally{await f.close();}}
});
test('order chain native uses strict database completion ordering against parent start and current recorded reservation',async()=>{
 for(const invalid of ['root_before_parent','root_at_parent','root_after_parent','parent_at_current','parent_after_current','equal_turn']){const f=await fixture();try{const {root,parent}=await setup(f);const b={...f.request({message:'And without a status?'}),evidenceId:randomUUID(),shippingOrderId:null};await recording(f,b);
 if(invalid.startsWith('root_')){await f.db.query("UPDATE ww_ai_audit SET created_at=(SELECT created_at FROM ww_ai_chat_requests WHERE id=$2)+CASE WHEN $3='root_after_parent' THEN interval '1 microsecond' WHEN $3='root_before_parent' THEN interval '-1 microsecond' ELSE interval '0 microsecond' END WHERE entity_id=$1 AND action='employee_assisted'",[root.id,parent.id,invalid]);
 const answerAt=(await f.db.query<{at:Date}>("SELECT created_at AS at FROM ww_ai_audit WHERE entity_id=$1 AND action='employee_assisted'",[root.id])).rows[0].at;
 await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{orderBriefFollowup,sourceAnswerRecordedAt}',to_jsonb($2::text)) WHERE entity_id=$1 AND action='employee_assisted'",[parent.id,new Date(answerAt).toISOString()]);}
 if(invalid.startsWith('parent_'))await f.db.query("UPDATE ww_ai_audit SET created_at=(SELECT created_at FROM ww_ai_audit WHERE entity_id=$2 AND action='voice_request_reserved')+CASE WHEN $3='parent_after_current' THEN interval '1 microsecond' ELSE interval '0 microsecond' END WHERE entity_id=$1 AND action='employee_assisted'",[parent.id,b.id,invalid]);
 if(invalid==='equal_turn')await f.db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test,created_at) SELECT $1,actor_id,entity_type,entity_id,'Unrelated equal-time turn','pending',false,created_at FROM ww_ai_chat_requests WHERE id=$2",[randomUUID(),parent.id]);
 const before={...f.calls};f.setSpoken('And without a status?');const r=await f.call(b,'a','voice-assist');assert.equal(r.body.orderBriefFollowup.status,invalid==='root_before_parent'?'available':'clarification',JSON.stringify({invalid,body:r.body}));if(invalid!=='root_before_parent')assert.equal(r.body.orderBriefFollowup.orders,undefined);assert.equal(f.calls.asr,before.asr+1);assert.equal(f.calls.counts,before.counts);assert.equal(f.calls.model,before.model);
 }finally{await f.close();}}
});
