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
async function fixture(options:{failCounts?:boolean;failWork?:boolean;revokeDuringCount?:boolean;nativeStartedAt?:string;zero?:boolean}={}){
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
  const r=await db.query<Record<string,unknown>>(sql,args);if(options.nativeStartedAt&&sql.startsWith('INSERT INTO ww_ai_chat_requests'))await db.query('UPDATE ww_ai_chat_requests SET created_at=$2 WHERE id=$1',[args[0],options.nativeStartedAt]);return {rows:r.rows,rowCount:r.affectedRows||r.rows.length};
 };
 installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
 let duringCount:(()=>Promise<void>)|null=null;
 let spoken='Dame mi resumen de operaciones de hoy';
 const oldFetch=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.origin==='https://ww-pack-check.vercel.app'&&url.pathname==='/api/order-counts'){
   calls.counts++;if(duringCount)await duringCount();assert.equal(init?.method,'GET');assert.equal(init?.cache,'no-store');assert.equal(url.searchParams.has('skuId'),false);assert.equal(init?.body,undefined);
   const date=url.searchParams.get('date')!;assert.match(date,/^20\d{2}-\d{2}-\d{2}$/);dates.push(date);
   if(options.revokeDuringCount)await db.query('UPDATE "User" SET active=false WHERE id=$1',[users.a.id]);
   const count=total(date);if(options.zero){count.counts={allOrders:0,notCancelledOrders:0,cancelledOrders:0,unknownStatusOrders:0};count.statuses=[];}return Response.json(options.failCounts?{error:'Synthetic unavailable'}:count,{status:options.failCounts?503:200});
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
 return {db,calls,dates,statements,request,call,onCount:(fn:()=>Promise<void>)=>{duringCount=fn;},setSpoken:(text:string)=>{spoken=text;},close:async()=>{globalThis.fetch=oldFetch;await db.close();assert.equal(calls.unmocked,0);}};
}
async function recording(f:Awaited<ReturnType<typeof fixture>>,b:Record<string,unknown>){
 assert.equal((await f.call(b,'a','voice-reserve')).status,201);
 assert.equal((await f.call({id:b.evidenceId,entityType:b.entityType,entityId:b.entityId,mediaType:'audio',mime:'audio/wav',bytes:wav.length,sha256:digest(wav),name:'synthetic-brief.wav',note:'',isTest:false},'a','manifest')).status,200);
 assert.equal((await f.call({id:b.evidenceId,seq:0,data:wav.toString('base64')},'a','chunk')).status,200);assert.equal((await f.call({id:b.evidenceId},'a','finalize')).status,200);
}

const eastern=(date:Date)=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
function priorDay(day:string){const d=new Date(day+'T12:00:00.000Z');d.setUTCDate(d.getUTCDate()-1);return d.toISOString().slice(0,10);}
test('dated briefing native explicit yesterday EN/ES needs no parent and caches exactly one day read and usage',async()=>{
 const f=await fixture();try{for(const [message,language] of [["Give me yesterday's operations brief",'en'],['Dame mi resumen de operaciones de ayer','es']]){const b=f.request({message,language}),before={...f.calls},r=await f.call(b);assert.equal(r.status,200);assert.ok(r.body.operationsBrief,JSON.stringify(r.body));const a=r.body.operationsBrief;assert.equal(a.status,'available');assert.equal(a.dateSelection.mode,'explicit');assert.equal(a.day,priorDay(a.dateSelection.referenceDay));assert.equal(a.orders.date,a.day);assert.equal(f.calls.counts,before.counts+1);assert.equal(f.calls.model,before.model);assert.equal(f.calls.ops,before.ops);assert.equal(f.dates.at(-1),a.day);assert.equal(a.actionsExecuted,false);assert.equal(a.orders.units,null);assert.equal(a.orders.liveMarketplaceCompleteness,'unknown');
 const after={...f.calls};assert.deepEqual((await f.call(b)).body.operationsBrief,a);assert.deepEqual(f.calls,after);assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_model_usage WHERE entity_id=$1',[b.id])).rows[0].n,1);assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[b.id])).rows[0].n,0);}}
 finally{await f.close();}
});
test('dated briefing native continuation after direct or successive topic works in typed recorded EN/ES then feeds saved bucket questions',async()=>{
 for(const [parentFollowup,voice] of [[false,false],[true,false],[false,true],[true,true]]){const f=await fixture();try{const root=f.request();await f.call(root);let parentId:string|undefined;
 if(parentFollowup){const p=f.request({message:'How many were cancelled?'});assert.equal((await f.call(p)).body.orderBriefFollowup.status,'available');parentId=p.id;}
 const before={...f.calls},b={...f.request({message:'What about yesterday?',language:voice?'es':'en'}),evidenceId:randomUUID(),shippingOrderId:null,statusContinuation:'after_response_v1'};let r;
 if(voice){await recording(f,b);f.setSpoken('  ¿Y ayer? \n');r=await f.call({...b,message:'Client rewrite ignored'},'a','voice-assist');assert.equal(r.body.transcript,'  ¿Y ayer? \n');}else r=await f.call(b);
 assert.equal(r.status,200);assert.equal(r.body.operationsBrief?.status,'available',JSON.stringify(r.body));const a=r.body.operationsBrief;assert.equal(a.dateSelection.mode,'continuation');assert.equal(a.dateSelection.topic.sourceBriefRequestId,root.id);assert.equal(a.dateSelection.topic.sourceFollowupRequestId,parentId);assert.equal(a.day,priorDay(a.dateSelection.referenceDay));assert.equal(a.orders.date,a.day);assert.equal(f.calls.counts,before.counts+1);assert.equal(f.calls.asr,before.asr+(voice?1:0));assert.equal(f.calls.model,before.model);assert.equal(f.calls.ops,before.ops);
 const after={...f.calls};for(const op of voice?['voice-status','voice-assist']:['assist'])assert.deepEqual((await f.call(b,'a',op)).body.operationsBrief,a);assert.deepEqual(f.calls,after);
 for(const message of ['How many were cancelled?','And without a status?']){const follow=await f.call(f.request({message}));assert.equal(follow.body.orderBriefFollowup.status,'available',JSON.stringify(follow.body));assert.equal(follow.body.orderBriefFollowup.sourceBriefRequestId,b.id);assert.equal(follow.body.orderBriefFollowup.orders.date,a.day);assert.deepEqual(f.calls,after);}
 const fresh=await f.call(f.request({message:'How many were cancelled yesterday?'}));assert.equal(fresh.body.orderBriefFollowup.reason,'fresh_request');assert.deepEqual(f.calls,after);
 assert.equal((await f.db.query<{n:number}>("SELECT count(*)::int AS n FROM ww_ai_audit WHERE entity_id=$1 AND action LIKE 'recorded_status_worker_%'",[b.id])).rows[0].n,0);
 }finally{await f.close();}}
});
test('dated briefing native short correction refuses missing pending incompatible clarified unavailable and malformed topics before count or usage',async()=>{
 for(const blocker of ['missing','pending','context','test','session','generic','clarified','unavailable','malformed','tie']){const f=await fixture();try{const root=f.request();if(blocker!=='missing')await f.call(root);
 if(blocker==='pending')await f.call({...f.request(),evidenceId:randomUUID(),shippingOrderId:null},'a','voice-reserve');
 if(blocker==='context')await f.call(f.request({entityType:'work_order',entityId:randomUUID(),message:'Unrelated context'}));
 if(blocker==='test')await f.call(f.request({isTest:true}));
 if(blocker==='session')await f.call(f.request(),'same');
 if(blocker==='generic')await f.call(f.request({message:'Explain a warehouse concept'}));
 if(blocker==='clarified')await f.call(f.request({message:'How many were cancelled today?'}));
 if(blocker==='unavailable')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{operationsBrief,status}',to_jsonb('unavailable'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[root.id]);
 if(blocker==='malformed')await f.db.query("DELETE FROM ww_ai_audit WHERE entity_id=$1 AND action='employee_assisted'",[root.id]);
 if(blocker==='tie')await f.db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test,created_at) SELECT $1,actor_id,entity_type,entity_id,'Ambiguous turn','pending',false,created_at FROM ww_ai_chat_requests WHERE id=$2",[randomUUID(),root.id]);
 const before={...f.calls},b=f.request({message:'What about yesterday?'}),r=await f.call(b);assert.equal(r.body.operationsBrief?.status,'clarification',JSON.stringify({blocker,body:r.body}));assert.equal(r.body.operationsBrief.orders,null);assert.deepEqual(f.calls,before);assert.equal((await f.db.query<{n:number}>('SELECT count(*)::int AS n FROM ww_ai_model_usage WHERE entity_id=$1',[b.id])).rows[0].n,0);
 }finally{await f.close();}}
});
test('dated briefing native date comes from original current request start and ignores client date hints',async()=>{
 const anchor='2026-11-01T03:59:59.000Z',f=await fixture({nativeStartedAt:anchor});try{const b=f.request({message:'Give me my operations brief for yesterday',requestedAt:'2026-12-01T12:00:00.000Z',date:'2099-01-01'}),r=await f.call(b);assert.equal(r.body.operationsBrief.status,'available',JSON.stringify(r.body));assert.equal(r.body.operationsBrief.requestedAt,anchor);assert.equal(r.body.operationsBrief.dateSelection.referenceDay,eastern(new Date(anchor)));assert.equal(r.body.operationsBrief.day,'2026-10-30');assert.equal(f.dates[0],'2026-10-30');assert.equal(r.body.operationsBrief.dayChangedDuringRead,true);assert.equal(f.calls.counts,1);assert.equal(f.calls.model,0);}
 finally{await f.close();}
 const voice=await fixture();try{const b={...voice.request(),evidenceId:randomUUID(),shippingOrderId:null};await recording(voice,b);await voice.db.query("UPDATE ww_ai_audit SET created_at=$2 WHERE entity_id=$1 AND action='voice_request_reserved'",[b.id,anchor]);voice.setSpoken('Dame mi resumen de operaciones de ayer');const r=await voice.call(b,'a','voice-assist');assert.equal(r.body.operationsBrief.status,'available',JSON.stringify(r.body));assert.equal(r.body.operationsBrief.requestedAt,anchor);assert.equal(r.body.operationsBrief.day,'2026-10-30');assert.equal(voice.dates[0],'2026-10-30');const next=await voice.call(voice.request({message:'How many were cancelled?'}));assert.equal(next.body.orderBriefFollowup.status,'available',JSON.stringify(next.body));assert.equal(next.body.orderBriefFollowup.orders.date,'2026-10-30');assert.equal(voice.calls.counts,1);assert.equal(voice.calls.asr,1);assert.equal(voice.calls.model,0);}
 finally{await voice.close();}
});
test('dated briefing native partial unavailable zero and revocation preserve source limits without model fallback',async()=>{
 for(const variant of ['counts','work','zero','current-revoked','topic-revoked']){const f=await fixture({failCounts:variant==='counts',failWork:variant==='work',zero:variant==='zero',revokeDuringCount:variant==='current-revoked'});try{let message='Give me my operations brief for yesterday';
 if(variant==='topic-revoked'){const root=f.request();await f.call(root);message='What about yesterday?';f.onCount(async()=>{await f.db.query('UPDATE ww_ai_chat_requests SET message=$2 WHERE id=$1',[root.id,'Changed topic during count']);});}
 const r=await f.call(f.request({message}));assert.equal(r.status,200,JSON.stringify(r.body));const a=r.body.operationsBrief;
 if(variant==='counts'){assert.equal(a.orders,null);assert.equal(a.status,'partial');assert.match(r.body.reply,/does not mean zero/);}
 if(variant==='work'){assert.equal(a.status,'partial');assert.equal(a.orders.counts.allOrders,8);}
 if(variant==='zero'){assert.equal(a.status,'available');assert.equal(a.orders.counts.allOrders,0);}
 if(variant.endsWith('revoked')){assert.equal(a.status,'unavailable');assert.equal(a.orders,null);assert.equal(a.savedWork,null);}
 assert.equal(f.calls.model,0);assert.equal(f.calls.ops,0);assert.equal(r.body.shippingCopy,undefined);
 }finally{await f.close();}}
});
test('dated briefing native saved root rejects missing date metadata changed native day and malformed topic lineage',async()=>{
 for(const invalid of ['missing','date','reference','native','mode','topic_self']){const f=await fixture();try{const b=f.request({message:'Give me my operations brief for yesterday'});await f.call(b);
 if(invalid==='missing')await f.db.query("UPDATE ww_ai_audit SET details=details#-'{operationsBrief,dateSelection}' WHERE entity_id=$1 AND action='employee_assisted'",[b.id]);
 if(invalid==='date')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{operationsBrief,day}',to_jsonb('2025-01-01'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[b.id]);
 if(invalid==='reference')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{operationsBrief,dateSelection,referenceDay}',to_jsonb('2025-01-01'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[b.id]);
 if(invalid==='native')await f.db.query("UPDATE ww_ai_chat_requests SET created_at=created_at-interval '1 day' WHERE id=$1",[b.id]);
 if(invalid==='mode')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{operationsBrief,dateSelection,mode}',to_jsonb('continuation'::text)) WHERE entity_id=$1 AND action='employee_assisted'",[b.id]);
 if(invalid==='topic_self')await f.db.query("UPDATE ww_ai_audit SET details=jsonb_set(details,'{operationsBrief,dateSelection,topic}',jsonb_build_object('sourceBriefRequestId',$1::text)) WHERE entity_id=$1 AND action='employee_assisted'",[b.id]);
 const before={...f.calls},r=await f.call(f.request({message:'How many were cancelled?'}));assert.equal(r.body.orderBriefFollowup.status,'clarification',JSON.stringify({invalid,body:r.body}));assert.equal(r.body.orderBriefFollowup.orders,undefined);assert.deepEqual(f.calls,before);
 }finally{await f.close();}}
});
test('dated briefing native keeps existing actor usage budget and validates context before sources',async()=>{
 const f=await fixture();try{await f.db.query("INSERT INTO ww_ai_model_usage(actor_id,operation,entity_id) SELECT $1,'assist','synthetic-dated-quota' FROM generate_series(1,150)",[users.a.id]);const r=await f.call(f.request({message:'Give me my operations brief for yesterday'}));assert.equal(r.status,429,JSON.stringify(r.body));assert.equal(r.body.code,'ai_daily_limit');assert.deepEqual(f.calls,{counts:0,asr:0,model:0,ops:0,unmocked:0});}finally{await f.close();}
 const invalid=await fixture();try{const r=await invalid.call(invalid.request({entityId:'not-warehouse',message:'Give me my operations brief for yesterday'}));assert.equal(r.status,400);assert.deepEqual(invalid.calls,{counts:0,asr:0,model:0,ops:0,unmocked:0});}finally{await invalid.close();}
});
