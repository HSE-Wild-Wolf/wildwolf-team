import test from 'node:test';
import assert from 'node:assert/strict';
import {readSelectedSavedCopyStatus,resumeStatusSelection} from '../lib/ww-ai-resume-status';

const current='10000000-0000-4000-8000-000000000001',list='20000000-0000-4000-8000-000000000002';
const typed='30000000-0000-4000-8000-000000000003',voice='40000000-0000-4000-8000-000000000004';
const evidence='50000000-0000-4000-8000-000000000005',session='a'.repeat(64);
const created='2026-12-21T03:00:00.000Z',started='2026-12-21T04:00:00.000Z',checked='2026-12-21T04:00:01.000Z';
const input={actorId:'employee',sessionHash:session,entityType:'general',entityId:'warehouse',currentRequestId:current,
  isTest:false,language:'en' as const,deadline:50000,selection:{ordinal:2 as const}};
function fixture(){
 const entries=[{requestId:typed,sourceKind:'typed',excerpt:'Original typed copy.',requestCreatedAt:created},
  {requestId:voice,sourceKind:'recorded_voice',excerpt:'Original recorded copy.',requestCreatedAt:created}];
 const scope={mode:'copy_capable',sessionHash:session,shippingRoute:null};
 const latest={request_id:list,message:'Where did we leave off?',state:'complete',created_at:started,started_at:started,
  caller_scope:scope,answer_at:checked,age_ms:'1000',answer:{answerMode:'saved_copy_work_resume',workResume:{version:1,status:'available',
   source:'retained_original_copy_requests',coverage:'most_recent_three',checkedAt:checked,providerQueried:false,
   physicalPrintVerified:false,atomicAcrossRecords:false,hasMore:false,someSourcesUnavailable:false,entries}}};
 const originals:Record<string,{request_id:string;message:string;created_at:string;caller_scope:Record<string,unknown>}>= {
  [typed]:{request_id:typed,message:entries[0].excerpt,created_at:created,caller_scope:structuredClone(scope)},
  [voice]:{request_id:voice,message:entries[1].excerpt,created_at:created,caller_scope:{mode:'voice_copy_capable',sessionHash:session,
   shippingRoute:{version:1,printerId:22},voiceSource:{evidenceId:evidence,targetOrderId:'1730000000000000001'}}}
 };
 const calls:{queries:{sql:string;args:unknown[]}[];typed:Record<string,unknown>[];voice:Record<string,unknown>[];auth:number;limits:number[]}=
  {queries:[],typed:[],voice:[],auth:0,limits:[]};
 let latestRows:unknown[]=[latest],authorize=true;
 let native=async(body:Record<string,unknown>,limit:number)=>{
  calls.limits.push(limit);return Response.json({id:body.id,reply:'Recorded original is queued; paper unverified.',shippingCopy:{version:1,requestId:body.id,
   status:'queued',postagePurchased:false,physicalPrintVerified:false}});
 };
 const deps={now:()=>1000,query:async(sql:string,args:unknown[])=>{
  calls.queries.push({sql,args});
  if(sql.startsWith('WITH asked AS'))return {rows:structuredClone(latestRows) as never[]};
  const row=originals[String(args[5])];return {rows:row?[structuredClone(row)]:[]};
 },authorizeResume:async()=>{calls.auth++;return authorize;},
 typed:async(body:Record<string,unknown>,limit:number)=>{calls.typed.push(body);return native(body,limit);},
 voice:async(body:Record<string,unknown>,limit:number)=>{calls.voice.push(body);return native(body,limit);}};
 return {latest,entries,originals,calls,deps,setLatest:(rows:unknown[])=>{latestRows=rows;},deny:()=>{authorize=false;},
  setNative:(f:typeof native)=>{native=f;}};
}

test('resume selection recognizes bounded English Spanish and invalid ordinals without admitting compound requests',()=>{
 for(const [text,n] of [['Check the first request',1],['Check the status of the second request?',2],['What is the status of the third item?',3],
  ['  Revisa la segunda solicitud. \n',2],['Consulta el estado de la primera petición',1],['Revisa el tercer elemento',3],['Check the fourth request',null]])
  assert.deepEqual(resumeStatusSelection(String(text)),{ordinal:n},String(text));
 for(const text of ['check the second request and print it again','please buy postage','Check the\nsecond request','where did we leave off'])
  assert.equal(resumeStatusSelection(text),null,text);
});

test('resume selection routes a structured list entry to one compatible native port and retains original and list identity',async()=>{
 for(const ordinal of [1,2] as const){
  const f=fixture(),r=await readSelectedSavedCopyStatus({...input,selection:{ordinal}},f.deps);
  assert.equal(r.originalCopyStatus.status,'queued');assert.equal(r.originalCopyStatus.originalRequestId,ordinal===1?typed:voice);
  assert.equal(r.originalCopyStatus.resumeRequestId,list);assert.equal(r.originalCopyStatus.selection,ordinal);
  assert.equal(r.originalCopyStatus.sourceKind,ordinal===1?'typed':'recorded_voice');assert.equal(r.originalCopyStatus.physicalPrintVerified,false);
  assert.equal(f.calls.typed.length,ordinal===1?1:0);assert.equal(f.calls.voice.length,ordinal===2?1:0);assert.equal(f.calls.auth,2);
  assert.equal(f.calls.queries.length,4);assert.deepEqual(f.calls.limits,[26000]);assert.equal(JSON.stringify(r).includes(session),false);
  if(ordinal===2){assert.equal(f.calls.voice[0].evidenceId,evidence);assert.equal(f.calls.voice[0].shippingOrderId,'1730000000000000001');}
 }
});

test('resume selection clarifies missing expired intervening ambiguous or malformed lists before reading a provider',async()=>{
 for(const mode of ['missing','stale','future','pending','topic','tie','version','duplicate','scope','range']){
  const f=fixture();
  if(mode==='missing')f.setLatest([]);
  if(mode==='stale')f.latest.age_ms='1800001';
  if(mode==='future')f.latest.age_ms='0';
  if(mode==='pending')f.latest.state='pending';
  if(mode==='topic')f.latest.message='Another business topic.';
  if(mode==='tie')f.setLatest([f.latest,{...structuredClone(f.latest),request_id:typed}]);
  if(mode==='version')f.latest.answer.workResume.version=2;
  if(mode==='duplicate')f.entries[1].requestId=typed;
  if(mode==='scope')f.latest.caller_scope.sessionHash='b'.repeat(64);
  const r=await readSelectedSavedCopyStatus(mode==='range'?{...input,selection:{ordinal:3}}:input,f.deps);
  assert.equal(r.originalCopyStatus.status,'clarification',mode);assert.equal(r.originalCopyStatus.originalRequestId,undefined);
  assert.equal(f.calls.typed.length+f.calls.voice.length,0,mode);
 }
});

test('resume selection invalid actors sessions tests and missing ordinals cannot query saved business work',async()=>{
 for(const changes of [{actorId:''},{sessionHash:'bad'},{isTest:true},{entityType:'private_tasks'},{currentRequestId:'bad'},
  {voiceAskedAt:'yesterday'},{selection:{ordinal:null}}]){
  const f=fixture(),r=await readSelectedSavedCopyStatus({...input,...changes},f.deps);
  assert.equal(r.originalCopyStatus.status,'clarification');assert.equal(f.calls.queries.length,0);assert.equal(f.calls.auth,0);
 }
});

test('resume selection requalifies list and original associations after the single status read without another port',async()=>{
 for(const mode of ['snapshot','original','authority']){
  const f=fixture();
  f.setNative(async body=>{
   if(mode==='snapshot')f.latest.answer.workResume.checkedAt='2026-12-21T04:00:02.000Z';
   if(mode==='original')f.originals[voice].message='Changed original.';
   if(mode==='authority')f.deny();
   return Response.json({id:body.id,reply:'queued',shippingCopy:{version:1,requestId:body.id,status:'queued',postagePurchased:false,physicalPrintVerified:false}});
  });
  const r=await readSelectedSavedCopyStatus(input,f.deps);assert.equal(r.originalCopyStatus.status,'unavailable',mode);
  assert.equal(f.calls.voice.length,1);assert.equal(f.calls.typed.length,0);
 }
});

test('resume selection unavailable denied or incompatible originals never switch loaders or trust malformed native output',async()=>{
 for(const mode of ['denied','kind','date','excerpt','500','reply','id','version','physical','throw']){
  const f=fixture();
  if(mode==='denied')f.deny();
  if(mode==='kind')f.originals[voice].caller_scope={mode:'copy_capable',sessionHash:session};
  if(mode==='date')f.originals[voice].created_at=started;
  if(mode==='excerpt')f.originals[voice].message='Different original message';
  f.setNative(async body=>{
   if(mode==='throw')throw Error('private provider detail');
   if(mode==='500')return Response.json({}, {status:500});
   return Response.json({id:mode==='id'?typed:body.id,reply:mode==='reply'?'': 'queued',shippingCopy:{version:mode==='version'?2:1,
    requestId:body.id,status:'queued',postagePurchased:false,physicalPrintVerified:mode==='physical'}});
  });
  const r=await readSelectedSavedCopyStatus(input,f.deps);assert.equal(r.originalCopyStatus.status,'unavailable',mode);
  assert.equal(f.calls.typed.length,0);assert.ok(f.calls.voice.length<=1);assert.equal(JSON.stringify(r).includes('private provider detail'),false);
 }
});

test('resume selection queries native DB reservation chronology and exact original grant with explicit parameter casts',async()=>{
 const f=fixture(),r=await readSelectedSavedCopyStatus({...input,voiceAskedAt:checked},f.deps);assert.equal(r.originalCopyStatus.status,'queued');
 const latest=f.calls.queries[0],original=f.calls.queries[1];assert.equal(latest.args[5],checked);assert.equal(latest.args.length,6);
 assert.match(latest.sql,/voice_request_reserved/);assert.match(latest.sql,/started_at<asked.at/);assert.match(latest.sql,/LIMIT 2/);
 assert.match(latest.sql,/\$6::text/);assert.equal(original.args.length,7);assert.equal(original.args[5],voice);assert.equal(original.args[6],started);
 assert.match(original.sql,/g.session_hash=\$2/);assert.match(original.sql,/c.id=\$6::uuid/);assert.match(original.sql,/c.created_at<\$7::timestamptz/);
});

test('resume selection deadlines and query failures close without a model fallback or repeated status',async()=>{
 const expired=fixture();assert.equal((await readSelectedSavedCopyStatus({...input,deadline:2000},expired.deps)).originalCopyStatus.status,'unavailable');
 assert.equal(expired.calls.queries.length,0);
 const f=fixture(),r=await readSelectedSavedCopyStatus(input,{...f.deps,query:async()=>{throw Error('private DB detail');}});
 assert.equal(r.originalCopyStatus.status,'unavailable');assert.equal(f.calls.typed.length+f.calls.voice.length,0);assert.doesNotMatch(r.reply,/private DB/);
});
