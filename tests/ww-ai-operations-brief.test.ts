import test from 'node:test';
import assert from 'node:assert/strict';
import {operationsBriefQuestion,readOperationsBrief} from '../lib/ww-ai-operations-brief';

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
test('operations brief recognizes explicit EN/ES whole requests without admitting other dates/actions/email',()=>{
 for(const text of ['Give me an operations brief','Show me my operations brief for today.','What is today’s operations brief?','Daily operations brief','Dame mi resumen de operaciones','Muéstrame mi resumen de operaciones de hoy','Resumen de operaciones de hoy'])assert.equal(operationsBriefQuestion(text),true,text);
 for(const text of ['Give me yesterday’s operations brief','Give me an operations brief and print a label','Email me an operations brief','No operations brief','Print an operations brief','Operations brief\nprint that','Give me a report on inventory','How many orders today?','Where did we leave off?'])assert.equal(operationsBriefQuestion(text),false,text);
});
test('operations brief composes verified typed/recorded snapshots and dates without source prose or action claims',async()=>{
 for(const language of ['en','es'] as const){const f=fixture(),r=await readOperationsBrief({...input(),language},f.deps),b=r.operationsBrief;
  assert.equal(b.status,'available');assert.equal(b.orders?.counts.allOrders,8);assert.equal(b.savedWork?.entries[0].receiptStatus,'queued');
  assert.equal(b.savedWork?.statusFollowups.entries[0].modelState,'started');assert.equal(b.orders?.sourceQueriedAt,at);assert.equal(b.savedWork?.checkedAt,at);
  assert.equal(b.actionsExecuted,false);assert.equal(b.workerLivenessVerified,false);assert.equal(b.atomicAcrossSources,false);assert.equal(b.physicalPrintVerified,false);
  assert.equal(JSON.stringify(b).includes('Untrusted'),false);assert.equal(r.reply.includes('999'),false);assert.equal(r.reply.includes(at),true);assert.equal(f.snapshots[0].getTime(),time);
  assert.deepEqual(f.calls,['authorize','orders','authorize','work','authorize']);assert.match(r.reply,language==='es'?/históricos/:/historical/);
 }
});
test('operations brief keeps useful partial sections and unavailable is never a fabricated zero',async()=>{
 for(const missing of ['orders','work','both']){
  const f=fixture();if(missing!=='work')f.deps.readOrders=async()=>{throw Error('Synthetic count unavailable');};if(missing!=='orders')f.deps.readSavedWork=async()=>{throw Error('Synthetic work unavailable');};
  const r=await readOperationsBrief(input(),f.deps);assert.equal(r.operationsBrief.status,missing==='both'?'unavailable':'partial');assert.equal(r.operationsBrief.orders===null,missing!=='work');assert.equal(r.operationsBrief.savedWork===null,missing!=='orders');
  if(missing!=='work')assert.match(r.reply,/does not mean zero/);
 }
});
test('operations brief pins one Eastern day and labels a midnight crossing without reading another day',async()=>{
 const start=Date.parse('2026-12-22T04:59:59.000Z'),f=fixture(),request={...input(),deadline:start+45000};f.setNow(start);
 f.deps.readOrders=async(snapshot)=>{f.snapshots.push(snapshot);f.calls.push('orders');f.setNow(start+2000);return order('2026-12-21');};
 f.deps.readSavedWork=async()=>saved();const r=await readOperationsBrief(request,f.deps);
 assert.equal(f.snapshots.length,1);assert.equal(f.snapshots[0].getTime(),start);assert.equal(r.operationsBrief.day,'2026-12-21');assert.equal(r.operationsBrief.dayAtCompletion,'2026-12-22');assert.equal(r.operationsBrief.dayChangedDuringRead,true);assert.match(r.reply,/not the new day/);
});
test('operations brief refuses wrong day/filter/source/count evidence and malformed saved-work flags',async()=>{
 for(const change of [{date:'2026-12-20'},{skuId:'123'},{source:'Other system'},{counts:{allOrders:7,notCancelledOrders:5,cancelledOrders:2,unknownStatusOrders:1}},{sourceQueriedAt:'not a date'}]){
  const f=fixture();f.deps.readOrders=async()=>({...order(),...change}) as ReturnType<typeof order>;
  const r=await readOperationsBrief(input(),f.deps);assert.equal(r.operationsBrief.orders,null);assert.equal(r.operationsBrief.status,'partial');
 }
 const f=fixture();f.deps.readSavedWork=async()=>({...saved(),workResume:{...saved().workResume,providerQueried:true}});
 const r=await readOperationsBrief(input(),f.deps);assert.equal(r.operationsBrief.savedWork,null);assert.equal(r.operationsBrief.status,'partial');
});
test('operations brief current authority is checked before each source and after work, withholding revoked sections',async()=>{
 for(const revoke of ['before','orders','work']){
  const f=fixture();if(revoke==='before')f.deny();
  if(revoke==='orders')f.deps.readOrders=async()=>{f.calls.push('orders');f.deny();return order();};
  if(revoke==='work')f.deps.readSavedWork=async()=>{f.calls.push('work');f.deny();return saved();};
  const r=await readOperationsBrief(input(),f.deps);assert.equal(r.operationsBrief.orders,null);assert.equal(r.operationsBrief.savedWork,null);assert.equal(r.operationsBrief.status,'unavailable');
  assert.equal(f.calls.includes('orders'),revoke!=='before');assert.equal(f.calls.includes('work'),revoke==='work');assert.equal(r.operationsBrief.ordersUnavailableReason,'authority');
 }
});
test('operations brief preserves original budget before and after slow source/authority work',async()=>{
 for(const slow of ['before','authorize','orders','work']){
  const f=fixture();if(slow==='before')f.setNow(time+45000);
  if(slow==='authorize')f.deps.authorize=async()=>{f.calls.push('authorize');f.setNow(time+45000);return true;};
  if(slow==='orders')f.deps.readOrders=async()=>{f.calls.push('orders');f.setNow(time+45000);return order();};
  if(slow==='work')f.deps.readSavedWork=async()=>{f.calls.push('work');f.setNow(time+45000);return saved();};
  const r=await readOperationsBrief(input(),f.deps);assert.equal(r.operationsBrief.orders,null);assert.equal(r.operationsBrief.savedWork,null);assert.equal(r.operationsBrief.ordersUnavailableReason,'budget');
 }
 const f=fixture();f.setNow(time+34000);f.deps.readSavedWork=async()=>saved();const r=await readOperationsBrief(input(),f.deps);assert.equal(f.calls.includes('orders'),false);assert.equal(r.operationsBrief.ordersUnavailableReason,'budget');assert.equal(r.operationsBrief.status,'partial');
});
test('operations brief test/invalid identity never queries business sources and empty bounded history is not a completion count',async()=>{
 for(const change of [{isTest:true},{sessionHash:'bad'},{requestId:'bad'},{entityType:'private_task'}]){const f=fixture(),r=await readOperationsBrief({...input(),...change},f.deps);assert.equal(f.calls.length,0);assert.equal(r.operationsBrief.status,'unavailable');}
 const f=fixture(),work=saved();work.workResume.status='empty';work.workResume.entries=[];work.workResume.statusFollowups.status='empty';work.workResume.statusFollowups.entries=[];f.deps.readSavedWork=async()=>work;
 f.deps.readOrders=async()=>({...order(),counts:{allOrders:0,notCancelledOrders:0,cancelledOrders:0,unknownStatusOrders:0}});
 const r=await readOperationsBrief(input(),f.deps);assert.equal(r.operationsBrief.status,'available');assert.equal(r.operationsBrief.orders?.counts.allOrders,0);assert.match(r.reply,/0 distinct synced orders/);assert.match(r.reply,/bounded view/);assert.match(r.reply,/not a count of work completed today/);
});
