import test from 'node:test';
import assert from 'node:assert/strict';
import {readNaturalSavedCopyStatus,type ResumeStatusPresentation} from '../lib/ww-ai-resume-status';
import {naturalResumeStatusQuestion,naturalResumeStatusBlocked,proposeOlderSavedCopy} from '../lib/ww-ai-resume-interpretation';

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
 entries[1].requestCreatedAt='2026-12-21T02:00:00.000Z';originals[voice].created_at=entries[1].requestCreatedAt;
 for(const e of entries)Object.assign(e,{receiptStatus:'unknown',receiptRecordedAt:null});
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

const question='Can you check on the older label from that list?';
const spanish='¿Puedes revisar la etiqueta anterior de esa lista?';
function modelList():ResumeStatusPresentation{
 return {listRecordedAt:checked,listCheckedAt:checked,coverage:'most_recent_three',partial:true,hasMore:true,providerQueried:false,
  entries:[{ordinal:1,excerpt:'Original typed label.',requestRecordedAt:created,recordedReceiptStatus:'unknown',receiptRecordedAt:null},
   {ordinal:2,excerpt:'Original recorded label.',requestRecordedAt:'2026-12-21T02:00:00.000Z',recordedReceiptStatus:'pending',receiptRecordedAt:checked}]};
}
const response=(changes:Record<string,unknown>={})=>({status:'completed',usage:{input_tokens:23,output_tokens:7},output:[{type:'message',content:[{type:'output_text',
 text:JSON.stringify({decision:'older',ordinal:2,supportingText:'older label',...changes})}]}]});
async function modelStub<T>(result:unknown,work:(calls:Record<string,unknown>[])=>Promise<T>,status=200){
 const original=globalThis.fetch,calls:Record<string,unknown>[]=[];
 Object.assign(process.env,{OPENAI_API_KEY:'synthetic-never-live',OPENAI_PROJECT_ID:'synthetic-never-live'});
 globalThis.fetch=async(url,init)=>{
  assert.equal(String(url),'https://api.openai.com/v1/responses');assert.equal(init?.method,'POST');calls.push(JSON.parse(String(init?.body)));
  return Response.json(result,{status});
 };
 try{return await work(calls);}finally{globalThis.fetch=original;}
}

test('natural saved status gate admits status references in English Spanish and blocks compound or unrelated intents',()=>{
 assert.equal(naturalResumeStatusQuestion(question),true);assert.equal(naturalResumeStatusQuestion('  '+spanish+'\n'),true);
 assert.equal(naturalResumeStatusQuestion('How many orders today?'),false);assert.equal(naturalResumeStatusQuestion('Check the second request'),false);
 assert.equal(naturalResumeStatusQuestion('Check the older label\nfrom that list'),false);
 for(const text of [question+' and print it again',question+' but cancel it','Do not check the older label from that list','¿Puedes revisar la etiqueta de esa lista que no sea la anterior?'])assert.equal(naturalResumeStatusBlocked(text),true,text);
});

test('natural saved status model receives only bounded dated presentation with no tools and returns a validated older ordinal',async()=>{
 for(const [message,language,evidence] of [[question,'en','older label'],[spanish,'es','etiqueta anterior']] as const){
  const list=modelList();Object.assign(list,{sessionHash:'must-not-be-sent'});Object.assign(list.entries[0],{requestId:typed,shippingRoute:'must-not-be-sent'});
  await modelStub(response({supportingText:evidence}),async calls=>{
   const r=await proposeOlderSavedCopy(message,language,list,Date.now()+12000);assert.equal(r.ordinal,2);assert.equal(r.accepted,true);assert.deepEqual(r.usage,{input_tokens:23,output_tokens:7});
   assert.equal(calls.length,1);const body=calls[0];assert.equal(body.store,false);assert.equal(body.tools,undefined);
   assert.deepEqual(body.reasoning,{effort:'medium'});assert.equal(body.model,process.env.WW_AI_ASSIST_MODEL||'gpt-6.3-astra');
   const content=body.input as {content:{text:string}[]}[],packet=JSON.parse(content[0].content[0].text);
   assert.deepEqual(Object.keys(packet),['currentQuestion','savedList']);assert.equal(packet.currentQuestion,message);
   assert.equal(packet.savedList.providerQueried,false);assert.equal(packet.savedList.partial,true);assert.equal(packet.savedList.hasMore,true);
   assert.equal(packet.savedList.entries[0].recordedReceiptStatus,'unknown');assert.equal(packet.savedList.entries[1].recordedReceiptStatus,'pending');
   assert.equal(JSON.stringify(packet).includes('sessionHash'),false);assert.equal(JSON.stringify(packet).includes('requestId'),false);assert.equal(JSON.stringify(packet).includes('shippingRoute'),false);
  });
 }
});

test('natural saved status rejects wrong ordinal unsupported evidence malformed output tools and incomplete model results without another call',async()=>{
 const fixtures=[response({ordinal:1}),response({ordinal:99}),response({supportingText:'invented older label'}),response({extra:'untrusted'}),response({decision:'clarify',ordinal:null,supportingText:null}),
  {...response(),status:'incomplete'},{...response(),output:[{type:'function_call',name:'print_label'}]},
  {...response(),output:[{type:'message',content:[{type:'output_text',text:'not JSON'}]}]}];
 for(const data of fixtures)await modelStub(data,async calls=>{
  const r=await proposeOlderSavedCopy(question,'en',modelList(),Date.now()+12000);assert.equal(r.ordinal,null);assert.equal(r.accepted,false);assert.equal(calls.length,1);
 });
});

test('natural saved status unsupported equal dates negative and compound questions never call the model',async()=>{
 for(const mode of ['one','equal','unrelated','negative','spanish-negative','compound'])await modelStub(response(),async calls=>{
  const list=modelList();if(mode==='one')list.entries.pop();if(mode==='equal')list.entries[1].requestRecordedAt=list.entries[0].requestRecordedAt;
  const message=mode==='unrelated'?'Print a label.':mode==='negative'?'Do not check the older label from that list':mode==='spanish-negative'?'¿Puedes revisar la etiqueta de esa lista que no sea la anterior?':mode==='compound'?question+' and print it again':question;
  const r=await proposeOlderSavedCopy(message,'en',list,Date.now()+12000);assert.equal(r.ordinal,null);assert.equal(calls.length,0,mode);
 });
});

test('natural saved status existing model transport outages and expired deadlines do not retry',async()=>{
 await modelStub({error:{code:'synthetic_outage'}},async calls=>{
  await assert.rejects(()=>proposeOlderSavedCopy(question,'en',modelList(),Date.now()+12000));assert.equal(calls.length,1);
 },503);
 await modelStub(response(),async calls=>{
  await assert.rejects(()=>proposeOlderSavedCopy(question,'en',modelList(),Date.now()-1));assert.equal(calls.length,0);
 });
});

test('natural saved status native list is authorized before interpretation and rebound before its one original status read',async()=>{
 const f=fixture();let interpretations=0;
 const r=await readNaturalSavedCopyStatus({...input,message:question},{...f.deps,authorizeOriginal:async()=>true,interpret:async(list,limit)=>{
  interpretations++;assert.equal(f.calls.auth,1);assert.equal(f.calls.voice.length+f.calls.typed.length,0);assert.equal(limit,13000);
  assert.equal(list.entries.length,2);assert.equal(list.entries[1].recordedReceiptStatus,'unknown');assert.equal(list.providerQueried,false);
  assert.equal(JSON.stringify(list).includes(session),false);assert.equal(JSON.stringify(list).includes(voice),false);return 2;
 }});
 assert.equal(r.originalCopyStatus.status,'queued');assert.equal(r.originalCopyStatus.originalRequestId,voice);assert.equal(r.originalCopyStatus.resumeRequestId,list);
 assert.equal(interpretations,1);assert.equal(f.calls.voice.length,1);assert.equal(f.calls.typed.length,0);assert.equal(f.calls.auth,3);assert.equal(f.calls.queries.length,9);
});

test('natural saved status missing stale ambiguous denied and low budget contexts cannot send a model or native request',async()=>{
 for(const mode of ['missing','stale','equal','three','topic','session','denied','original-denied','test','budget']){
  const f=fixture();let interpretations=0;
  if(mode==='missing')f.setLatest([]);if(mode==='stale')f.latest.age_ms='1800001';
  if(mode==='equal')f.entries[1].requestCreatedAt=f.entries[0].requestCreatedAt;
  if(mode==='three')f.entries.push({...structuredClone(f.entries[0]),requestId:evidence});
  if(mode==='topic')f.latest.message='Another topic';if(mode==='session')f.latest.caller_scope.sessionHash='b'.repeat(64);if(mode==='denied')f.deny();
  const r=await readNaturalSavedCopyStatus({...input,message:question,isTest:mode==='test',deadline:mode==='budget'?12000:input.deadline},
   {...f.deps,authorizeOriginal:async()=>mode!=='original-denied',interpret:async()=>{interpretations++;return 2;}});
  assert.equal(r.originalCopyStatus.status,['denied','original-denied'].includes(mode)?'unavailable':'clarification',mode);assert.equal(interpretations,0);assert.equal(f.calls.voice.length+f.calls.typed.length,0);
 }
});

test('natural saved status changes during interpretation unsupported proposals and failures close before a source read',async()=>{
 for(const mode of ['changed','original-change','revoked','invalid','negative','throw']){
  const f=fixture();let interpretations=0;const r=await readNaturalSavedCopyStatus({...input,message:mode==='negative'?'¿Puedes revisar la etiqueta de esa lista que no sea la anterior?':question},{...f.deps,authorizeOriginal:async()=>true,interpret:async()=>{
   interpretations++;
   if(mode==='changed')f.latest.answer.workResume.checkedAt='2099-01-01T00:00:00.000Z';if(mode==='revoked')f.deny();
   if(mode==='original-change')f.originals[typed].message='Unselected original changed during interpretation.';
   if(mode==='throw')throw Error('private proposal error');return mode==='invalid'?null:2;
  }});
  assert.equal(r.originalCopyStatus.status,['invalid','negative'].includes(mode)?'clarification':'unavailable',mode);assert.equal(f.calls.voice.length+f.calls.typed.length,0);assert.doesNotMatch(r.reply,/private proposal/);
  if(mode==='negative'){assert.equal(interpretations,0);assert.equal(f.calls.queries.length,0);}
 }
});
