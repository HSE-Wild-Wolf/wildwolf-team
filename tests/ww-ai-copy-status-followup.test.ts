import test from 'node:test';
import assert from 'node:assert/strict';
import {originalCopyStatusQuestion,readOriginalCopyStatus} from '../lib/ww-ai-copy-status-followup';

const current='00000000-0000-4000-8000-000000000001',original='00000000-0000-4000-8000-000000000002',evidence='00000000-0000-4000-8000-000000000003';
const input=()=>({actorId:'synthetic-actor',sessionHash:'a'.repeat(64),entityType:'general',entityId:'warehouse',currentRequestId:current,askedAt:'2026-12-21T00:00:00.000Z',isTest:false,language:'en' as const,deadline:45000});
const row=(voice=false)=>({request_id:original,caller_scope:{mode:voice?'voice_copy_capable':'copy_capable',sessionHash:'a'.repeat(64),
  shippingRoute:null,...(voice?{voiceSource:{evidenceId:evidence,targetOrderId:null,sourceHash:'b'.repeat(64),transcriptHash:'c'.repeat(64)}}:{})}});
const response=(status='queued')=>Response.json({id:original,reply:'Original synthetic copy '+status+'; paper is unverified.',
  shippingCopy:{requestId:original,status,postagePurchased:false,physicalPrintVerified:false}});
type SavedRow={request_id:unknown;caller_scope:unknown};
function fixture(rows:SavedRow[]=[row()]){
 let clock=0,reads=0;const ports:{kind:string;body:Record<string,unknown>;deadline:number}[]=[];
 let load=()=>rows,transport=async()=>response();
 const deps={now:()=>clock,query:async(sql:string,args:unknown[])=>{
  reads++;assert.match(sql,/g\.actor_id=\$1 AND c\.actor_id=\$1 AND g\.session_hash=\$2/);
  assert.match(sql,/c\.is_test=false AND c\.id<>\$5/);assert.match(sql,/LIMIT 2/);
  assert.match(sql,/c\.created_at<\(SELECT r\.created_at/);assert.match(sql,/r\.action='voice_request_reserved'/);
  assert.match(sql,/r\.details->>'createdAt'=\$6/);
  assert.match(sql,/c\.id<>\$5::uuid/);assert.match(sql,/r\.entity_id=\$5::text/);
  assert.deepEqual(args,['synthetic-actor','a'.repeat(64),'general','warehouse',current,input().askedAt]);return {rows:load()};
 },typed:async(body:Record<string,unknown>,deadline:number)=>{ports.push({kind:'typed',body,deadline});return transport();},
 voice:async(body:Record<string,unknown>,deadline:number)=>{ports.push({kind:'recorded_voice',body,deadline});return transport();}};
 return {deps,ports,setClock:(n:number)=>{clock=n;},setRows:(fn:()=>typeof rows)=>{load=fn;},
  setTransport:(fn:()=>Promise<Response>)=>{transport=fn;},get reads(){return reads;}};
}

test('recorded status selector supports EN ES and outer ASR whitespace without accepting actions or live order questions',()=>{
 for(const text of ['  Did that print? \n','What happened to that label request?','Has that label printed?','¿Ya se imprimió esa etiqueta?'])assert.equal(originalCopyStatusQuestion(text),true,text);
 for(const text of ['Print that label again','Did that print? Send another copy.','What happened to order 001234?',
  'How many labels today?','Did that\nprint?','Did that print for order 001234?'])assert.equal(originalCopyStatusQuestion(text),false,text);
});
test('recorded status selection clarifies zero or multiple candidates without calling a source port',async()=>{
 for(const rows of [[],[row(),row()]]){
  const f=fixture(rows),answer=await readOriginalCopyStatus(input(),f.deps);
  assert.equal(answer.originalCopyStatus.status,'clarification');assert.equal(answer.originalCopyStatus.originalRequestId,undefined);
  assert.equal(f.reads,1);assert.equal(f.ports.length,0);
 }
});
test('recorded status test or incompatible caller inputs do not query original private status',async()=>{
 for(const changes of [{isTest:true},{sessionHash:''},{currentRequestId:'bad'},{entityType:'inventory'},{askedAt:'bad'}]){
  const f=fixture(),answer=await readOriginalCopyStatus({...input(),...changes},f.deps);
  assert.equal(answer.originalCopyStatus.status,'clarification');assert.equal(f.reads,0);assert.equal(f.ports.length,0);
 }
});
test('recorded status dispatches only to the native port for the original source kind and emits no old source data',async()=>{
 for(const voice of [false,true]){
  const f=fixture([row(voice)]),answer=await readOriginalCopyStatus(input(),f.deps);
  assert.equal(f.ports.length,1);assert.equal(f.ports[0].kind,voice?'recorded_voice':'typed');assert.equal(f.ports[0].body.id,original);
  assert.equal(f.ports[0].deadline,25000);assert.equal(f.ports[0].body.evidenceId,voice?evidence:undefined);
  assert.equal(answer.originalCopyStatus.originalRequestId,original);assert.equal(answer.originalCopyStatus.status,'queued');
  assert.equal(f.reads,2);assert.doesNotMatch(JSON.stringify(answer),/sessionHash|shippingRoute|sourceHash|transcriptHash|voiceSource/);
  assert.match(answer.reply,/Status checked/);assert.equal('shippingCopy' in answer,false);
 }
});
test('recorded status incompatible historical source modes cannot fall back to another native port',async()=>{
 for(const caller_scope of [{mode:'read_only',sessionHash:'a'.repeat(64)},{mode:'copy_capable',sessionHash:'d'.repeat(64)}, {mode:'voice_copy_capable',sessionHash:'a'.repeat(64),voiceSource:{evidenceId:'bad'}}]){
  const f=fixture([{request_id:original,caller_scope}]),answer=await readOriginalCopyStatus(input(),f.deps);
  assert.equal(answer.originalCopyStatus.status,'unavailable');assert.equal(answer.originalCopyStatus.originalRequestId,original);assert.equal(f.ports.length,0);
 }
});
test('recorded status port errors and mismatched receipts keep the selected identity unavailable without retry',async()=>{
 for(const value of ['error','http','id','flags']){
  const f=fixture();f.setTransport(async()=>{
   if(value==='error')throw Error('Synthetic native private error');
   if(value==='http')return new Response(null,{status:409});
   return Response.json({id:value==='id'?current:original,reply:'Untrusted candidate reply',
    shippingCopy:{requestId:original,status:'queued',postagePurchased:value==='flags',physicalPrintVerified:false}});
  });
  const answer=await readOriginalCopyStatus(input(),f.deps);
  assert.equal(answer.originalCopyStatus.status,'unavailable');assert.equal(answer.originalCopyStatus.originalRequestId,original);
  assert.equal(f.ports.length,1);assert.equal(f.reads,1);assert.doesNotMatch(answer.reply,/private error|Untrusted candidate/);
 }
});
test('recorded status requalifies the selected original after the read and refuses a changed association',async()=>{
 const f=fixture();let seen=0;f.setRows(()=>++seen===1?[row()]:[row(),row()]);
 const answer=await readOriginalCopyStatus(input(),f.deps);
 assert.equal(answer.originalCopyStatus.status,'unavailable');assert.equal(answer.originalCopyStatus.originalRequestId,original);
 assert.equal(f.reads,2);assert.equal(f.ports.length,1);
});
test('recorded status honors pre-query post-query and post-port caller deadlines without starting later work',async()=>{
 const expired=fixture();expired.setClock(45000);assert.equal((await readOriginalCopyStatus(input(),expired.deps)).originalCopyStatus.status,'unavailable');assert.equal(expired.reads,0);
 const query=fixture();query.setRows(()=>{query.setClock(44000);return [row()];});
 assert.equal((await readOriginalCopyStatus(input(),query.deps)).originalCopyStatus.status,'unavailable');assert.equal(query.ports.length,0);
 const port=fixture();port.setTransport(async()=>{port.setClock(44000);return response('unknown');});
 assert.equal((await readOriginalCopyStatus(input(),port.deps)).originalCopyStatus.status,'unavailable');assert.equal(port.reads,1);assert.equal(port.ports.length,1);
});
