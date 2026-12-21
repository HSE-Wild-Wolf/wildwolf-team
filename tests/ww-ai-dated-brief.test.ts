import test from 'node:test';
import assert from 'node:assert/strict';
import {readOperationsBriefTopic} from '../lib/ww-ai-brief-order-followup';
import {operationsBriefDateRequest,operationsBriefDate,operationsBriefDateEvidence,readOperationsBrief} from '../lib/ww-ai-operations-brief';

const ID='11111111-1111-4111-8111-111111111111',ORIGINAL='22222222-2222-4222-8222-222222222222',QUESTION='33333333-3333-4333-8333-333333333333';
const time=Date.parse('2026-12-21T12:00:00.000Z'),at='2026-12-21T11:00:00.000Z';
const input=()=>({requestId:ID,actorId:'synthetic-profile',sessionHash:'a'.repeat(64),entityType:'general',entityId:'warehouse',isTest:false,language:'en' as 'en'|'es',deadline:time+45000});
function order(date='2026-12-21'){
 return {available:true,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',metric:'distinct_orders_created',date,timeZone:'America/New_York',skuId:null,
  sourceQueriedAt:at,retrievedAt:at,sourceCoverage:'complete_for_synced_database_day',liveMarketplaceCompleteness:'unknown',syncWatermark:null,units:null,
  counts:{allOrders:8,notCancelledOrders:5,cancelledOrders:2,unknownStatusOrders:1},products:[{title:'Untrusted arbitrary product text'}]};
}
function saved(){return {reply:'Untrusted assistant prose: 999 prints completed today.',workResume:{version:1,status:'available',source:'retained_original_copy_requests',coverage:'most_recent_three',checkedAt:at,
 providerQueried:false,physicalPrintVerified:false,atomicAcrossRecords:false,hasMore:true,someSourcesUnavailable:false,entries:[{requestId:ORIGINAL,sourceKind:'typed',excerpt:'Print the existing copy.',requestCreatedAt:at,
 processingState:'complete',stateRecordedAt:at,receiptStatus:'queued',receiptRecordedAt:at}],statusFollowups:{version:1,status:'available',source:'retained_native_status_questions',coverage:'most_recent_two',checkedAt:at,
 providerQueried:false,workerLivenessVerified:false,physicalPrintVerified:false,atomicAcrossRecords:false,hasMore:false,someSourcesUnavailable:false,entries:[{questionRequestId:QUESTION,sourceKind:'recorded_voice',excerpt:'Did that print?',questionRecordedAt:at,
 processingState:'pending',processingRecordedAt:at,modelState:'started',modelRecordedAt:at,answerStatus:'unverified',answerRecordedAt:null,originalCheckedAt:null}]}}};}
function fixture(){
 let now=time,authorized=true;const calls:string[]=[],snapshots:Date[]=[];
 const deps={now:()=>now,authorize:async()=>{calls.push('authorize');return authorized;},readOrders:async(snapshot:Date)=>{calls.push('orders');snapshots.push(snapshot);return order();},
  readSavedWork:async(deadline:number)=>{calls.push('work');assert.equal(deadline,time+45000);return saved();}};
 return {deps,calls,snapshots,setNow:(v:number)=>{now=v;},deny:()=>{authorized=false;}};
}

test('dated brief parses full EN/ES yesterday intent and short date correction without actions or arbitrary dates',()=>{
 for(const text of ["Give me yesterday's operations brief",'Give me my operations brief for yesterday','Operations brief for yesterday','Dame mi resumen de operaciones de ayer','Muéstrame el resumen de operaciones de ayer'])assert.deepEqual(operationsBriefDateRequest(text),{relativeDay:'yesterday',mode:'explicit'},text);
 for(const text of ['What about yesterday?','And yesterday?','¿Y ayer?'])assert.deepEqual(operationsBriefDateRequest(text),{relativeDay:'yesterday',mode:'continuation'},text);
 assert.deepEqual(operationsBriefDateRequest('Give me my operations brief for today'),{relativeDay:'today',mode:'explicit'});
 for(const text of ['What about last week?','Give me my operations brief for 2025-01-01','Give me yesterday’s operations brief and print it','Email me yesterday’s operations brief','What about yesterday? Buy postage','Y ayer?\nPrint','How many were cancelled yesterday?'])assert.equal(operationsBriefDateRequest(text),null,text);
});
test('dated brief resolves the prior Eastern calendar day through year leap and DST boundaries',()=>{
 for(const [at,target] of [['2027-01-01T05:00:00.000Z','2026-12-31'],['2026-03-08T07:01:00.000Z','2026-03-07'],['2026-11-01T05:30:00.000Z','2026-10-31'],['2026-11-01T06:30:00.000Z','2026-10-31'],['2028-03-01T05:00:00.000Z','2028-02-29'],['2026-12-22T04:59:59.000Z','2026-12-20']])assert.equal(operationsBriefDate(at,'yesterday'),target,at);
 assert.equal(operationsBriefDate('bad','yesterday'),null);
});
test('dated brief explicit EN/ES captures one native reference day and reads exactly the requested old day',async()=>{
 for(const language of ['en','es'] as const){const f=fixture();f.deps.readOrders=async snapshot=>{f.calls.push('orders');f.snapshots.push(snapshot);return order('2026-12-20');};const r=await readOperationsBrief({...input(),requestedAt:'2026-12-21T11:59:59.000Z',dateRequest:{relativeDay:'yesterday',mode:'explicit'},language},f.deps);
 assert.equal(r.operationsBrief.day,'2026-12-20');assert.equal(r.operationsBrief.dayChangedDuringRead,false);assert.equal(r.operationsBrief.dateSelection?.referenceDay,'2026-12-21');assert.equal(r.operationsBrief.orders?.date,'2026-12-20');assert.equal(f.snapshots.length,1);assert.equal(operationsBriefDate(f.snapshots[0].toISOString(),'today'),'2026-12-20');assert.deepEqual(f.calls,['authorize','orders','authorize','work','authorize']);assert.equal(r.operationsBrief.orders?.sourceQueriedAt,at);assert.ok(r.reply.includes('2026-12-20'));assert.equal(r.operationsBrief.actionsExecuted,false);}
});
test('dated brief native reservation before midnight survives later ASR/read day without relabeling yesterday',async()=>{
 const f=fixture(),anchor='2026-12-22T04:59:59.000Z',later=Date.parse('2026-12-22T05:00:02.000Z');f.setNow(later);f.deps.readOrders=async snapshot=>{f.snapshots.push(snapshot);return order('2026-12-20');};f.deps.readSavedWork=async()=>saved();
 const r=await readOperationsBrief({...input(),deadline:later+45000,requestedAt:anchor,dateRequest:{relativeDay:'yesterday',mode:'explicit'}},f.deps);assert.equal(r.operationsBrief.day,'2026-12-20');assert.equal(r.operationsBrief.dateSelection?.referenceDay,'2026-12-21');assert.equal(r.operationsBrief.dayAtCompletion,'2026-12-22');assert.equal(r.operationsBrief.dayChangedDuringRead,true);assert.equal(f.snapshots.length,1);assert.match(r.reply,/not the new day/);
});
test('dated brief source evidence requires actual question native anchor exact selection date and safe topic lineage',()=>{
 const at='2026-12-21T12:00:00.000Z',explicit={relativeDay:'yesterday',referenceDay:'2026-12-21',mode:'explicit'},short={...explicit,mode:'continuation',topic:{sourceBriefRequestId:ORIGINAL}};
 assert.equal(operationsBriefDateEvidence('Give me my operations brief for yesterday',at,at,explicit,'2026-12-20','2026-12-21',false,ID),true);
 assert.equal(operationsBriefDateEvidence('What about yesterday?',at,at,short,'2026-12-20','2026-12-21',false,ID),true);
 for(const [message,anchor,selection,date,changed] of [['Unrelated',at,explicit,'2026-12-20',false],['Give me my operations brief for yesterday','2026-12-21T11:59:59.000Z',explicit,'2026-12-20',false],['Give me my operations brief for yesterday',at,null,'2026-12-20',false],['Give me my operations brief for yesterday',at,{...explicit,referenceDay:'2026-12-20'},'2026-12-20',false],['Give me my operations brief for yesterday',at,{...explicit,extra:'forbidden'},'2026-12-20',false],['Give me my operations brief for yesterday',at,explicit,'2026-12-21',false],['Give me my operations brief for yesterday',at,explicit,'2026-12-20',true],['What about yesterday?',at,explicit,'2026-12-20',false],['What about yesterday?',at,{...short,topic:{sourceBriefRequestId:ID}},'2026-12-20',false]])assert.equal(operationsBriefDateEvidence(String(message),at,String(anchor),selection,date,'2026-12-21',changed,ID),false,JSON.stringify({message,anchor,selection,date,changed}));
});
test('dated brief missing topic or unavailable count remains clarification or partial and never fabricated zero',async()=>{
 const f=fixture(),request={...input(),dateRequest:{relativeDay:'yesterday' as const,mode:'continuation' as const}};const missing=await readOperationsBrief(request,f.deps);assert.equal(missing.operationsBrief.status,'clarification');assert.equal(missing.operationsBrief.orders,null);assert.deepEqual(f.calls,[]);
 const partial=fixture();partial.deps.readOrders=async()=>{throw Error('Synthetic unavailable');};const r=await readOperationsBrief({...request,topic:{sourceBriefRequestId:ORIGINAL}},partial.deps);assert.equal(r.operationsBrief.status,'partial');assert.equal(r.operationsBrief.orders,null);assert.match(r.reply,/does not mean zero/);
});
const CURRENT='11111111-1111-4111-8111-111111111111',BRIEF='22222222-2222-4222-8222-222222222222';
const topicAt='2026-12-20T12:00:00.000Z',now=Date.parse('2026-12-21T12:00:00.000Z');
const topicInput=()=>({requestId:CURRENT,actorId:'synthetic-a',sessionHash:'a'.repeat(64),entityType:'general',entityId:'warehouse',isTest:false,sourceKind:'typed' as 'typed'|'recorded_voice',message:'How many were cancelled?',language:'en' as 'en'|'es',deadline:now+45000});
function row():Record<string,unknown>{return {request_id:BRIEF,actor_id:'synthetic-a',entity_type:'general',entity_id:'warehouse',is_test:false,message:'Give me my operations brief for today',state:'complete',started_at:topicAt,updated_at:topicAt,cutoff_at:'2026-12-21T12:00:00.000Z',before_current:true,unique_start:true,completed_before_current:true,has_copy_grant:false,
 caller_scope:{mode:'copy_capable',shippingRoute:null,sessionHash:'a'.repeat(64),dispatchAuthority:false},answer_mode:'operations_brief',answer_at:topicAt,usage_status:'complete',usage:{deterministicOperationsBrief:true,modelCalls:0},
 snapshot:{version:1,source:'supported_wild_wolf_operations',requestId:BRIEF,requestedAt:topicAt,checkedAt:topicAt,day:'2026-12-20',dayAtCompletion:'2026-12-20',dayChangedDuringRead:false,timeZone:'America/New_York',status:'partial',coverage:'synced_tiktok_day_and_recent_own_saved_copy_work',ordersUnavailableReason:null,atomicAcrossSources:false,workerLivenessVerified:false,physicalPrintVerified:false,actionsExecuted:false,
 orders:{available:true,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',metric:'distinct_orders_created',date:'2026-12-20',timeZone:'America/New_York',skuId:null,sourceQueriedAt:topicAt,retrievedAt:topicAt,sourceCoverage:'complete_for_synced_database_day',liveMarketplaceCompleteness:'unknown',syncWatermark:null,counts:{allOrders:8,notCancelledOrders:5,cancelledOrders:2,unknownStatusOrders:1},units:null}}};}

const PARENT='44444444-4444-4444-8444-444444444444';
function parent():Record<string,unknown>{const root=row();return {...root,request_id:PARENT,message:'How many were cancelled?',answer_mode:'operations_brief_order_followup',usage_status:null,usage:null,answer_before_current:true,
 followup_snapshot:{version:1,source:'retained_native_operations_brief',requestId:PARENT,status:'available',kind:'cancelled',checkedAt:'2026-12-20T12:01:00.000Z',sourceBriefRequestId:BRIEF,sourceKind:'typed',orders:(root.snapshot as Record<string,unknown>).orders,sourceAnswerRecordedAt:topicAt,providerQueried:false,modelCalled:false,atomicAcrossRecords:false,newAction:false}};}
function chain(){let clock=now,queries=0,current=0;const authorizations:string[]=[],sqls:string[]=[],p=parent(),root=row();
 const deps={now:()=>clock,query:async(sql:string,args:unknown[])=>{queries++;sqls.push(sql);assert.equal(args[4],CURRENT);assert.equal(sql.includes("->'savedWork'"),false);assert.equal(sql.includes('c.reply'),false);if(args.length===8){assert.equal(args[6],BRIEF);assert.equal(args[7],PARENT);assert.ok(sql.includes('p.started_at AS cutoff_at'));return {rows:[structuredClone(root)]};}assert.ok(sql.includes('LIMIT 2'));return {rows:[structuredClone(p),structuredClone(root)]};},authorizeCurrent:async()=>{current++;return true;},authorizeSource:async(source:{requestId:string})=>{authorizations.push(source.requestId);return true;}};
 return {deps,p,root,setNow:(t:number)=>{clock=t;},stats:()=>({queries,current,authorizations,sqls})};}

test('dated brief topic reader reuses only qualified immediate source and returns a stable private fingerprint with safe lineage',async()=>{
 const f=chain(),request={...topicInput(),message:'What about yesterday?'};const r=await readOperationsBriefTopic(request,f.deps);assert.equal(r.status,'available');if(r.status!=='available')return;assert.match(r.proof,/^[a-f0-9]{64}$/);assert.deepEqual(r.topic,{sourceBriefRequestId:BRIEF,sourceFollowupRequestId:PARENT});assert.equal(JSON.stringify(r).includes('shippingRoute'),false);assert.equal(JSON.stringify(r).includes('orders'),false);assert.equal(f.stats().queries,4);
 for(const change of [{state:'pending'},{is_test:true},{message:'How many were cancelled today?'},{has_copy_grant:true},{caller_scope:{mode:'copy_capable',sessionHash:'b'.repeat(64)}}]){const bad=chain();Object.assign(bad.p,change);assert.equal((await readOperationsBriefTopic(request,bad.deps)).status,'clarification');assert.equal(bad.stats().queries,1);}
 const changed=chain(),query=changed.deps.query;let reads=0;changed.deps.query=async(sql,args)=>{const r=await query(sql,args);if(++reads===4)r.rows[0].updated_at='2026-12-20T12:02:00.000Z';return r;};assert.equal((await readOperationsBriefTopic(request,changed.deps)).status,'clarification');
});
