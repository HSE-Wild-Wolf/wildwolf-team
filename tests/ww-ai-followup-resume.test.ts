import test from 'node:test';
import assert from 'node:assert/strict';
import {readStatusFollowups} from '../lib/ww-ai-followup-resume';

const current='10000000-0000-4000-8000-000000000001',question='20000000-0000-4000-8000-000000000002';
const original='30000000-0000-4000-8000-000000000003',list='40000000-0000-4000-8000-000000000004',evidence='50000000-0000-4000-8000-000000000005';
const created='2026-12-21T03:00:00.000Z',updated='2026-12-21T03:00:01.000Z',checked='2026-12-21T03:00:02.000Z',session='a'.repeat(64);
const input={actorId:'employee',sessionHash:session,entityType:'general',entityId:'warehouse',currentRequestId:current,isTest:false,language:'en' as const,deadline:50000};
function fixture(){
 const scope={mode:'copy_capable',sessionHash:session,shippingRoute:null};
 const row:{request_id:string;message:string;created_at:string;updated_at:string;started_at:string;state:string;caller_scope:Record<string,unknown>;
  answer:unknown;answer_at:string|null;model_state:unknown;model_created_at:string;model_completed_at:string|null}={
  request_id:question,message:'Can you check on the older label from that list?',created_at:created,updated_at:updated,started_at:created,
  state:'pending',caller_scope:structuredClone(scope),answer:null,answer_at:null,model_state:'started',model_created_at:updated,model_completed_at:null};
 const source={request_id:original,message:'Print the existing label copy.',created_at:'2026-12-21T02:00:00.000Z',caller_scope:structuredClone(scope)};
 let rows:unknown[]=[row],originalRows:unknown[]=[source],questionAllowed=true,originalAllowed=true,questionReads=0;
 let afterRead=()=>{};
 const calls:{queries:{sql:string;args:unknown[]}[];questions:string[];originals:string[]}={queries:[],questions:[],originals:[]};
 const deps={now:()=>1000,query:async(sql:string,args:unknown[])=>{
  calls.queries.push({sql,args});if(sql.startsWith('WITH asked AS')){questionReads++;if(questionReads===2)afterRead();return {rows:structuredClone(rows)};}
  return {rows:structuredClone(originalRows)};
 },authorizeQuestion:async(s:{requestId:string})=>{calls.questions.push(s.requestId);return questionAllowed;},
 authorizeOriginal:async(s:{requestId:string})=>{calls.originals.push(s.requestId);return originalAllowed;}};
 function complete(){
  row.state='complete';row.updated_at=checked;row.model_state='complete';row.model_completed_at=checked;row.answer_at=checked;
  row.answer={entityType:'general',entityId:'warehouse',answerMode:'natural_saved_copy_status',originalCopyStatus:{version:1,status:'queued',checkedAt:checked,
   originalRequestId:original,sourceKind:'typed',resumeRequestId:list,selection:2,postagePurchased:false,physicalPrintVerified:false}};
 }
 return {row,source,calls,deps,complete,setRows:(v:unknown[])=>{rows=v;},setOriginals:(v:unknown[])=>{originalRows=v;},
  denyQuestion:()=>{questionAllowed=false;},denyOriginal:()=>{originalAllowed=false;},afterRead:(f:()=>void)=>{afterRead=f;}};
}
const snapshot=(row:ReturnType<typeof fixture>['row'])=>row.answer as {answerMode:string;originalCopyStatus:Record<string,unknown>};

test('followup resume retains pending question identity and recorded model state without implying a live worker or queue outcome',async()=>{
 const f=fixture(),r=await readStatusFollowups(input,f.deps),saved=r.statusFollowups;
 assert.equal(saved.status,'available');assert.equal(saved.entries.length,1);const e=saved.entries[0];
 assert.equal(e.questionRequestId,question);assert.equal(e.sourceKind,'typed');assert.equal(e.questionRecordedAt,created);assert.equal(e.processingRecordedAt,updated);
 assert.equal(e.processingState,'pending');assert.equal(e.modelState,'started');assert.equal(e.answerStatus,'unverified');assert.equal(e.originalRequestId,undefined);
 assert.equal(saved.providerQueried,false);assert.equal(saved.workerLivenessVerified,false);assert.equal(saved.physicalPrintVerified,false);assert.equal(saved.atomicAcrossRecords,false);
 assert.equal(f.calls.originals.length,0);assert.equal(f.calls.questions.length,2);assert.equal(JSON.stringify(r).includes(session),false);assert.match(r.reply,/recorded request state: pending/);
});

test('followup resume recorded answer is separate from its question and requalifies the original native source before returning dated detail',async()=>{
 const f=fixture();f.complete();const r=await readStatusFollowups(input,f.deps),e=r.statusFollowups.entries[0];
 assert.equal(e.questionRequestId,question);assert.equal(e.originalRequestId,original);assert.notEqual(e.questionRequestId,e.originalRequestId);
 assert.equal(e.answerStatus,'queued');assert.equal(e.originalSourceKind,'typed');assert.equal(e.originalCheckedAt,checked);assert.equal(e.answerRecordedAt,checked);
 assert.deepEqual(f.calls.originals,[original,original]);assert.equal(f.calls.queries.length,4);assert.equal(f.calls.questions.length,2);
 assert.equal(JSON.stringify(r).includes('shippingRoute'),false);assert.match(r.reply,/Saved answer: queued/);
});

test('followup resume malformed or unauthorized answer detail remains unverified with no original reference',async()=>{
 for(const mode of ['version','physical','id','kind','ordinal','mode','missing','denied']){
  const f=fixture();f.complete();const s=snapshot(f.row).originalCopyStatus;
  if(mode==='version')s.version=99;if(mode==='physical')s.physicalPrintVerified=true;if(mode==='id')s.originalRequestId='bad';
  if(mode==='kind')s.sourceKind='private_task';if(mode==='ordinal')s.selection='2';if(mode==='mode')snapshot(f.row).answerMode='recorded_original_copy_status';
  if(mode==='missing')f.setOriginals([]);if(mode==='denied')f.denyOriginal();
  const r=await readStatusFollowups(input,f.deps);assert.equal(r.statusFollowups.entries.length,1,mode);
  const e=r.statusFollowups.entries[0];assert.equal(e.answerStatus,'unverified',mode);assert.equal(e.originalRequestId,undefined);assert.equal(e.originalCheckedAt,null);assert.equal(e.answerRecordedAt,null);
  assert.equal(e.processingState,'complete');assert.doesNotMatch(r.reply,/Saved answer: queued/);
 }
});

test('followup resume denies incompatible question sources without exposing saved question text or identity',async()=>{
 for(const mode of ['scope','kind','message','denied']){
  const f=fixture();if(mode==='scope')f.row.caller_scope.sessionHash='b'.repeat(64);if(mode==='kind')f.row.caller_scope.mode='read_only';
  if(mode==='message')f.row.message='Private unrelated question';if(mode==='denied')f.denyQuestion();
  const r=await readStatusFollowups(input,f.deps);assert.equal(r.statusFollowups.status,'unavailable',mode);assert.equal(r.statusFollowups.entries.length,0);
  assert.equal(JSON.stringify(r).includes(question),false);assert.equal(JSON.stringify(r).includes('Private unrelated'),false);assert.equal(f.calls.originals.length,0);
 }
});

test('followup resume source changes withhold the question while original revocation or date change withholds receipt detail',async()=>{
 for(const mode of ['question','answer','grant','original-date']){
  const f=fixture();f.complete();f.afterRead(()=>{
   if(mode==='question')f.row.message='Changed question';if(mode==='answer')snapshot(f.row).originalCopyStatus.status='unknown';
   if(mode==='grant')f.denyOriginal();if(mode==='original-date')f.source.created_at='2026-12-21T01:59:00.000Z';
  });
  const r=await readStatusFollowups(input,f.deps);
  if(mode==='question'||mode==='answer')assert.equal(r.statusFollowups.entries.length,0,mode);
  else {assert.equal(r.statusFollowups.entries.length,1);assert.equal(r.statusFollowups.entries[0].answerStatus,'unverified');assert.equal(r.statusFollowups.entries[0].originalRequestId,undefined);}
  assert.equal(r.statusFollowups.someSourcesUnavailable,true);
 }
});

test('followup resume bounded coverage preserves pending failed and unknown request states independently from model records',async()=>{
 const f=fixture(),second={...structuredClone(f.row),request_id:list,state:'failed',model_state:'complete',model_completed_at:checked};
 const third={...structuredClone(f.row),request_id:evidence,message:'This third record must not be exposed'};
 f.setRows([f.row,second,third]);const r=await readStatusFollowups({...input,language:'es'},f.deps),saved=r.statusFollowups;
 assert.equal(saved.entries.length,2);assert.equal(saved.hasMore,true);assert.equal(saved.entries[1].processingState,'failed');assert.equal(saved.entries[1].modelState,'complete');
 assert.equal(saved.entries[1].answerStatus,'unverified');assert.equal(f.calls.questions.includes(evidence),false);assert.equal(JSON.stringify(r).includes(third.message),false);assert.match(r.reply,/fallida/);
 const unknown=fixture();unknown.row.state='unexpected';unknown.row.model_state='unexpected';
 const e=(await readStatusFollowups(input,unknown.deps)).statusFollowups.entries[0];assert.equal(e.processingState,'unknown');assert.equal(e.modelState,'unknown');
});

test('followup resume native DB chronology excludes grants and ordinary replies with explicit source and parameter boundaries',async()=>{
 const f=fixture();f.complete();await readStatusFollowups({...input,voiceAskedAt:checked},f.deps);
 const q=f.calls.queries[0],o=f.calls.queries[1];assert.equal(q.args.length,6);assert.equal(q.args[5],checked);
 assert.match(q.sql,/voice_request_reserved/);assert.match(q.sql,/started_at<asked.at/);assert.match(q.sql,/\$5::uuid/);assert.match(q.sql,/\$6::text/);assert.match(q.sql,/LIMIT 3/);
 assert.match(q.sql,/NOT EXISTS\(SELECT 1 FROM ww_ai_shipping_copy_authorizations/);assert.match(q.sql,/saved_copy_reference/);assert.doesNotMatch(q.sql,/c\.reply|INSERT|UPDATE|DELETE/);
 assert.equal(o.args.length,6);assert.equal(o.args[4],original);assert.equal(o.args[5],created);assert.match(o.sql,/g.session_hash=\$2/);assert.match(o.sql,/c.id=\$5::uuid/);
 for(const changes of [{isTest:true},{sessionHash:'bad'},{entityType:'private_tasks'},{currentRequestId:'bad'},{voiceAskedAt:'bad'}]){
  const x=fixture();assert.equal((await readStatusFollowups({...input,...changes},x.deps)).statusFollowups.status,'unavailable');assert.equal(x.calls.queries.length,0);
 }
});

test('followup resume expired reads and query failures close without raw errors or a processing replay',async()=>{
 const f=fixture();assert.equal((await readStatusFollowups({...input,deadline:2000},f.deps)).statusFollowups.status,'unavailable');assert.equal(f.calls.queries.length,0);
 const x=fixture(),r=await readStatusFollowups(input,{...x.deps,query:async()=>{throw Error('private source failure');}});
 assert.equal(r.statusFollowups.status,'unavailable');assert.doesNotMatch(r.reply,/private source/);assert.equal(x.calls.questions.length,0);assert.equal(x.calls.originals.length,0);
 for(const mode of ['first-question','first-question-denied','post-question','first-original','post-original-denied']){
  const f=fixture();let clock=1000,q=0,o=0;
  if(!mode.startsWith('first-question'))f.complete();
  if(mode.startsWith('first-question')||mode==='post-original-denied'){
   const second={...structuredClone(f.row),request_id:list,state:'pending',answer:null,answer_at:null};f.setRows([f.row,second]);
  }
  const result=await readStatusFollowups(input,{...f.deps,now:()=>clock,
   authorizeQuestion:async source=>{
    const allowed=await f.deps.authorizeQuestion(source);q++;
    if(mode.startsWith('first-question')&&q===1||mode==='post-question'&&q===2)clock=49000;
    return mode==='first-question-denied'&&q===1?false:allowed;
   },authorizeOriginal:async source=>{
    const allowed=await f.deps.authorizeOriginal(source);o++;
    if(mode==='first-original'&&o===1||mode==='post-original-denied'&&o===2)clock=49000;
    return mode==='post-original-denied'&&o===2?false:allowed;
   }});
  assert.equal(result.statusFollowups.status,'unavailable',mode);
  assert.equal(f.calls.queries.length,mode.startsWith('first-question')?1:mode==='first-original'?2:mode==='post-question'?3:4,mode);
  assert.equal(q,mode.startsWith('first-question')||mode==='first-original'?1:mode==='post-question'?2:3,mode);
  assert.equal(o,mode.startsWith('first-question')?0:mode==='post-original-denied'?2:1,mode);
 }
});
