import test from 'node:test';
import assert from 'node:assert/strict';
import {workResumeQuestion,readSavedCopyWork,type ResumeCandidate} from '../lib/ww-ai-work-resume';

const current='00000000-0000-4000-8000-000000000001';
type Row={request_id:unknown;message:unknown;created_at:unknown;updated_at:unknown;state:unknown;
  caller_scope:unknown;receipt:unknown;receipt_at:unknown};
const input=()=>({actorId:'synthetic-actor',sessionHash:'a'.repeat(64),entityType:'general',entityId:'warehouse',
  currentRequestId:current,isTest:false,language:'en' as const,deadline:45000});
function row(n=2,voice=false):Row{
 const request_id='00000000-0000-4000-8000-'+String(n).padStart(12,'0');
 return {request_id,message:'Original synthetic copy '+n,created_at:'2026-12-20T10:00:00Z',updated_at:'2026-12-20T10:01:00Z',
  state:'complete',caller_scope:{mode:voice?'voice_copy_capable':'copy_capable',sessionHash:'a'.repeat(64),
   ...(voice?{voiceSource:{evidenceId:'00000000-0000-4000-8000-000000000099'}}:{})},
  receipt:{shippingCopy:{version:1,requestId:request_id,status:'queued',postagePurchased:false,physicalPrintVerified:false}},
  receipt_at:'2026-12-20T10:01:00Z'};
}
function fixture(rows:Row[]=[row()]){
 let clock=0,reads=0,load=()=>rows;let authorize:(candidate:ResumeCandidate)=>Promise<boolean>=async()=>true;const verified:ResumeCandidate[]=[];
 const deps={now:()=>clock,query:async(sql:string,args:unknown[])=>{
  reads++;assert.match(sql,/g\.actor_id=\$1 AND c\.actor_id=\$1 AND g\.session_hash=\$2/);
  assert.match(sql,/c\.is_test=false AND c\.id<>\$5::uuid/);assert.match(sql,/asked\.id=\$5::uuid/);
  assert.match(sql,/r\.entity_id=\$5::text/);assert.match(sql,/r\.details->>'createdAt'=\$6::text/);
  assert.match(sql,/c\.created_at</);assert.match(sql,/LIMIT 4/);assert.doesNotMatch(sql,/c\.reply/);
  assert.equal(args[0],'synthetic-actor');assert.equal(args[1],'a'.repeat(64));assert.equal(args[4],current);
  return {rows:load()};
 },authorize:async(c:ResumeCandidate)=>{verified.push(c);return authorize(c);}};
 return {deps,verified,get reads(){return reads;},setRows:(f:()=>Row[])=>{load=f;},
  setClock:(n:number)=>{clock=n;},setAuthorize:(f:(c:ResumeCandidate)=>Promise<boolean>)=>{authorize=f;}};
}

test('work resume selector supports bounded EN ES and outer ASR whitespace without compound actions',()=>{
 for(const s of ['Where did we leave off?','Resume my work','  ¿Dónde nos quedamos? \n','¿En qué estábamos trabajando?'])assert.equal(workResumeQuestion(s),true,s);
 for(const s of ['Resume my work and print a label','How many orders today?','Where did\nwe leave off?','Resume everyone’s tasks'])assert.equal(workResumeQuestion(s),false,s);
});
test('work resume empty sources are scoped availability, never a company-wide zero or fresh provider result',async()=>{
 const f=fixture([]),r=await readSavedCopyWork(input(),f.deps);
 assert.equal(r.workResume.status,'empty');assert.equal(r.workResume.entries.length,0);assert.equal(f.verified.length,0);
 assert.equal(r.workResume.providerQueried,false);assert.equal(r.workResume.physicalPrintVerified,false);
 assert.match(r.reply,/label-copy requests/);assert.doesNotMatch(r.reply,/zero orders|no pending tasks/);
});
test('work resume limits to three source-qualified recorded receipts and explicitly preserves time and partial coverage',async()=>{
 const f=fixture([row(2),row(3,true),row(4),row(5)]),r=await readSavedCopyWork(input(),f.deps);
 assert.equal(r.workResume.entries.length,3);assert.equal(r.workResume.hasMore,true);assert.equal(r.workResume.status,'available');
 assert.deepEqual(f.verified.map(c=>c.kind),['typed','recorded_voice','typed']);assert.equal(f.reads,2);
 assert.equal(r.workResume.entries[0].receiptRecordedAt,'2026-12-20T10:01:00.000Z');
 assert.equal(r.workResume.entries[0].receiptStatus,'queued');assert.equal(r.workResume.atomicAcrossRecords,false);
 assert.match(r.reply,/recorded results, not a fresh queue or paper check/);
 assert.doesNotMatch(JSON.stringify(r.workResume),/sessionHash|caller_scope|voiceSource/);
});
test('work resume withholds incompatible or denied sources without exposing their text or identity',async()=>{
 const denied={...row(3),message:'Private unverified source text'},malformed={...row(4),message:'Unsupported source text',caller_scope:{mode:'read_only',sessionHash:'a'.repeat(64)}};
 const f=fixture([row(),denied,malformed]);f.setAuthorize(async c=>c.requestId!==denied.request_id);
 const r=await readSavedCopyWork(input(),f.deps);
 assert.equal(r.workResume.status,'partial');assert.equal(r.workResume.entries.length,1);assert.equal(r.workResume.someSourcesUnavailable,true);
 assert.doesNotMatch(JSON.stringify(r),/Private unverified|Unsupported source/);assert.equal(f.verified.length,2);
});
test('work resume pending processing and malformed receipts do not become queue acceptance or copied model claims',async()=>{
 for(const shippingCopy of [null,{version:9,requestId:row().request_id,status:'queued',postagePurchased:false,physicalPrintVerified:false}]){
  const f=fixture([{...row(),state:'pending',receipt:{shippingCopy,reply:'Old model says everything shipped.'}}]);
  const r=await readSavedCopyWork(input(),f.deps),entry=r.workResume.entries[0];
  assert.equal(entry.processingState,'pending');assert.equal(entry.receiptStatus,'unverified');assert.equal(entry.receiptRecordedAt,null);
  assert.match(r.reply,/processing state: pending/);assert.doesNotMatch(r.reply,/everything shipped|Saved receipt: queued/);
 }
});
test('work resume requalifies original source associations before exposing a saved snapshot',async()=>{
 const f=fixture();let calls=0;f.setRows(()=>++calls===1?[row()]:[{...row(),message:'Changed source association'}]);
 const r=await readSavedCopyWork(input(),f.deps);
 assert.equal(r.workResume.status,'unavailable');assert.equal(r.workResume.entries.length,0);assert.equal(r.workResume.someSourcesUnavailable,true);
 assert.doesNotMatch(r.reply,/Original synthetic copy/);assert.equal(f.reads,2);
});
test('work resume invalid test or session sources fail closed without querying and voice cutoff remains native',async()=>{
 for(const changes of [{isTest:true},{sessionHash:''},{currentRequestId:'bad'},{voiceAskedAt:'bad'}]){
  const f=fixture(),r=await readSavedCopyWork({...input(),...changes},f.deps);
  assert.equal(r.workResume.status,'unavailable');assert.equal(f.reads,0);assert.equal(f.verified.length,0);
 }
 const f=fixture();const r=await readSavedCopyWork({...input(),voiceAskedAt:'2026-12-21T00:00:00.000Z'},f.deps);
 assert.equal(r.workResume.entries[0].sourceKind,'typed');
});
test('work resume query failure and expired reads never fall back to a model or expose unchecked entries',async()=>{
 const expired=fixture();expired.setClock(45000);assert.equal((await readSavedCopyWork(input(),expired.deps)).workResume.status,'unavailable');assert.equal(expired.reads,0);
 const late=fixture();late.setAuthorize(async()=>{late.setClock(44000);return true;});
 assert.equal((await readSavedCopyWork(input(),late.deps)).workResume.entries.length,0);assert.equal(late.reads,1);
 const failure=fixture();failure.setRows(()=>{throw Error('Synthetic private database details');});
 const r=await readSavedCopyWork(input(),failure.deps);assert.equal(r.workResume.status,'unavailable');assert.doesNotMatch(r.reply,/database details/);
});
