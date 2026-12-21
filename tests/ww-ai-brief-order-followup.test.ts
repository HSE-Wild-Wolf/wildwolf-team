import test from 'node:test';
import assert from 'node:assert/strict';
import {briefOrderFollowupQuestion,readBriefOrderFollowup} from '../lib/ww-ai-brief-order-followup';

const CURRENT='11111111-1111-4111-8111-111111111111',BRIEF='22222222-2222-4222-8222-222222222222',OTHER='33333333-3333-4333-8333-333333333333';
const at='2026-12-20T12:00:00.000Z',now=Date.parse('2026-12-21T12:00:00.000Z');
const input=()=>({requestId:CURRENT,actorId:'synthetic-a',sessionHash:'a'.repeat(64),entityType:'general',entityId:'warehouse',isTest:false,sourceKind:'typed' as 'typed'|'recorded_voice',message:'How many were cancelled?',language:'en' as 'en'|'es',deadline:now+45000});
function row():Record<string,unknown>{return {request_id:BRIEF,actor_id:'synthetic-a',entity_type:'general',entity_id:'warehouse',is_test:false,message:'Give me my operations brief for today',state:'complete',started_at:at,updated_at:at,cutoff_at:'2026-12-21T12:00:00.000Z',before_current:true,unique_start:true,completed_before_current:true,has_copy_grant:false,
 caller_scope:{mode:'copy_capable',shippingRoute:null,sessionHash:'a'.repeat(64),dispatchAuthority:false},answer_mode:'operations_brief',answer_at:at,usage_status:'complete',usage:{deterministicOperationsBrief:true,modelCalls:0},
 snapshot:{version:1,source:'supported_wild_wolf_operations',requestId:BRIEF,requestedAt:at,checkedAt:at,day:'2026-12-20',dayAtCompletion:'2026-12-20',dayChangedDuringRead:false,timeZone:'America/New_York',status:'partial',coverage:'synced_tiktok_day_and_recent_own_saved_copy_work',ordersUnavailableReason:null,atomicAcrossSources:false,workerLivenessVerified:false,physicalPrintVerified:false,actionsExecuted:false,
 orders:{available:true,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',metric:'distinct_orders_created',date:'2026-12-20',timeZone:'America/New_York',skuId:null,sourceQueriedAt:at,retrievedAt:at,sourceCoverage:'complete_for_synced_database_day',liveMarketplaceCompleteness:'unknown',syncWatermark:null,counts:{allOrders:8,notCancelledOrders:5,cancelledOrders:2,unknownStatusOrders:1},units:null}}};}
function fixture(){let clock=now,queries=0,currentCalls=0,sourceCalls=0;let rows=[row()];const deps={now:()=>clock,query:async(sql:string,args:unknown[])=>{queries++;assert.equal(args[0],'synthetic-a');assert.equal(args[4],CURRENT);assert.ok(sql.includes('LIMIT 2'));assert.equal(sql.includes("->'savedWork'"),false);assert.equal(sql.includes('c.reply'),false);return {rows:structuredClone(rows)};},authorizeCurrent:async()=>{currentCalls++;return true;},authorizeSource:async(source:{requestId:string})=>{sourceCalls++;assert.equal(source.requestId,BRIEF);return true;}};
 return {deps,setRows:(value:Record<string,unknown>[])=>{rows=value;},setNow:(n:number)=>{clock=n;},stats:()=>({queries,currentCalls,sourceCalls})};}
test('brief order follow-up recognizes bounded EN/ES buckets/inclusions and closes explicit freshness or actions',()=>{
 for(const [q,kind] of [['How many were cancelled?','cancelled'],['How many were canceled?','cancelled'],['¿Cuántos pedidos fueron cancelados?','cancelled'],['And without a status?','unknown_status'],['¿Y los que no tienen estado?','unknown_status'],['Does that include cancelled orders?','includes_cancelled'],['¿Eso incluye pedidos sin estado?','includes_unknown_status'],['How many were cancelled today?','fresh'],['How many were cancelled for yesterday?','fresh']])assert.equal(briefOrderFollowupQuestion(q),kind,q);
 for(const q of ['Cancel that order','How many were cancelled? Print another label','What about refunds?','How many orders for product X?','Where did we leave off?'])assert.equal(briefOrderFollowupQuestion(q),null,q);
});
test('brief order follow-up answers only strict saved order snapshot with original dates and no source prose/private work',async()=>{
 for(const [message,language,match] of [['How many were cancelled?','en',/2 of 8/],['How many had no status?','en',/1 of 8/],['¿Cuántos fueron cancelados?','es',/2 de 8/],['Does that include cancelled orders?','en',/Yes/],['¿Eso incluye pedidos sin estado?','es',/Sí/]] as const){const f=fixture(),r=await readBriefOrderFollowup({...input(),message,language},f.deps);
  assert.equal(r.orderBriefFollowup.status,'available');assert.equal(r.orderBriefFollowup.sourceBriefRequestId,BRIEF);assert.equal(r.orderBriefFollowup.orders?.date,'2026-12-20');assert.equal(r.orderBriefFollowup.orders?.sourceQueriedAt,at);assert.match(r.reply,match);assert.ok(r.reply.includes('2026-12-20'));assert.equal(JSON.stringify(r).includes('savedWork'),false);
  assert.equal(r.orderBriefFollowup.providerQueried,false);assert.equal(r.orderBriefFollowup.modelCalled,false);assert.equal(r.orderBriefFollowup.newAction,false);assert.deepEqual(f.stats(),{queries:2,currentCalls:2,sourceCalls:2});
 }
});
test('brief order follow-up never reaches past pending unrelated different-context/test/session or equal turns',async()=>{
 for(const change of [{state:'pending'},{message:'An unrelated question'},{entity_id:'other-context'},{is_test:true},{caller_scope:{mode:'copy_capable',sessionHash:'b'.repeat(64)}},{unique_start:false},{before_current:false},{completed_before_current:false},{has_copy_grant:true}]){
  const f=fixture();f.setRows([{...row(),...change},row()]);const r=await readBriefOrderFollowup(input(),f.deps);assert.equal(r.orderBriefFollowup.status,'clarification');assert.equal(r.orderBriefFollowup.orders,undefined);assert.equal(f.stats().queries,1);assert.equal(f.stats().sourceCalls,0);
 }
 const f=fixture();f.setRows([]);assert.equal((await readBriefOrderFollowup(input(),f.deps)).orderBriefFollowup.status,'clarification');
});
test('brief order follow-up rejects copied prose/arbitrary usage or malformed source/header/count evidence',async()=>{
 const base=row(),snapshot=base.snapshot as Record<string,unknown>,orders=snapshot.orders as Record<string,unknown>;
 const changes=[{answer_mode:'something_else'},{usage:{deterministicOperationsBrief:true,modelCalls:1}},{usage_status:'started'},{snapshot:{...snapshot,requestId:OTHER}},{snapshot:{...snapshot,orders:{...orders,skuId:'123'}}},{snapshot:{...snapshot,orders:{...orders,date:'2026-12-21'}}},{snapshot:{...snapshot,orders:{...orders,counts:{allOrders:7,notCancelledOrders:5,cancelledOrders:2,unknownStatusOrders:1}}}},{snapshot:{...snapshot,actionsExecuted:true}},{snapshot:{...snapshot,checkedAt:'bad'}}];
 for(const change of changes){const f=fixture();f.setRows([{...row(),...change}]);const r=await readBriefOrderFollowup(input(),f.deps);assert.equal(r.orderBriefFollowup.status,'clarification');assert.equal(r.orderBriefFollowup.orders,undefined);}
});
test('brief order follow-up requalifies current/native source and exact chronology snapshot after reading',async()=>{
 for(const stage of ['current','source','changed','final-current','final-source']){const f=fixture();let source=0,current=0,query=0;
  f.deps.authorizeCurrent=async()=>{current++;return !(stage==='current'||stage==='final-current'&&current===2);};f.deps.authorizeSource=async()=>{source++;return !(stage==='source'||stage==='final-source'&&source===2);};
  if(stage==='changed')f.deps.query=async()=>({rows:[{...row(),answer_at:++query===1?at:'2026-12-20T12:00:01.000Z'}]});
  const r=await readBriefOrderFollowup(input(),f.deps);assert.notEqual(r.orderBriefFollowup.status,'available',stage);assert.equal(r.orderBriefFollowup.orders,undefined,stage);
 }
});
test('brief order follow-up respects deadline after every awaited read/authorization without provider fallback',async()=>{
 for(const stage of ['before','current','query','source']){const f=fixture();if(stage==='before')f.setNow(now+45000);if(stage==='current')f.deps.authorizeCurrent=async()=>{f.setNow(now+45000);return true;};if(stage==='query')f.deps.query=async()=>{f.setNow(now+45000);return {rows:[row()]};};if(stage==='source')f.deps.authorizeSource=async()=>{f.setNow(now+45000);return true;};
  const r=await readBriefOrderFollowup(input(),f.deps);assert.equal(r.orderBriefFollowup.status,'unavailable');assert.equal(r.orderBriefFollowup.reason,'budget');assert.equal(r.orderBriefFollowup.orders,undefined);
 }
});
test('brief order follow-up keeps fresh/test/invalid current identity off retained sources and missing DB unavailable',async()=>{
 for(const change of [{message:'How many were cancelled today?'},{isTest:true},{sessionHash:'bad'},{requestId:'bad'},{entityId:'not-warehouse'},{sourceKind:'recorded_voice' as const}]){const f=fixture(),r=await readBriefOrderFollowup({...input(),...change},f.deps);assert.equal(r.orderBriefFollowup.status,'clarification');assert.deepEqual(f.stats(),{queries:0,currentCalls:0,sourceCalls:0});}
 const f=fixture();f.deps.query=async()=>{throw Error('Synthetic unavailable');};const r=await readBriefOrderFollowup(input(),f.deps);assert.equal(r.orderBriefFollowup.status,'unavailable');assert.equal(r.orderBriefFollowup.orders,undefined);
});
test('brief order follow-up preserves zero and native recorded source kind without new copy identity',async()=>{
 const f=fixture(),r=row(),s=r.snapshot as Record<string,unknown>;s.orders={...(s.orders as Record<string,unknown>),counts:{allOrders:0,notCancelledOrders:0,cancelledOrders:0,unknownStatusOrders:0}};r.caller_scope={mode:'voice_copy_capable',sessionHash:'a'.repeat(64),voiceSource:{evidenceId:OTHER}};f.setRows([r]);const answer=await readBriefOrderFollowup(input(),f.deps);
 assert.equal(answer.orderBriefFollowup.status,'available');assert.equal(answer.orderBriefFollowup.sourceKind,'recorded_voice');assert.match(answer.reply,/0 of 0/);assert.equal(answer.orderBriefFollowup.requestId,CURRENT);assert.notEqual(answer.orderBriefFollowup.sourceBriefRequestId,CURRENT);
});
