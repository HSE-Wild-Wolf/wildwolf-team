import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {parseReceivingDirections,receivingProcedureQuestion,readReceivingKnowledge,
  receivingKnowledgeFooter,RECEIVING_DIRECTIONS_URL} from '../lib/ww-ai-receiving-knowledge';

const QUESTION='How should I record net weight and supplier lots in receiving?';
function documentHtml(change:{step?:number;text?:string;heading?:string}={}){
  return '<html><head><title>Synthetic guide</title></head><main>'+Array.from({length:14},(_,index)=>{
    const n=index%7+1,language=index<7?'EN':'ES';
    const heading=index===3?'4. Count every product and lot':index===6?'7. Review and submit':
      index===10?'4. Cuenta cada producto y lote':index===13?'7. Revisa y envía':n+'. Synthetic '+language+' heading';
    const text=language+' synthetic instruction '+n+(n===4?' &amp; exact record 001234':'');
    return '<article><h2>'+((change.step===index&&change.heading)||heading)+'</h2><p>'+((change.step===index&&change.text)||text)+'</p></article>';
  }).join('')+'</main></html>';
}
const HTML=documentHtml();
const oldFetch=globalThis.fetch;let unmocked=0;
globalThis.fetch=async()=>{unmocked++;throw Error('No unmocked transport in public guide fixtures');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(unmocked,0);});
async function withFetch(body:BodyInit|null,run:(calls:()=>number)=>Promise<void>,options:{status?:number;type?:string;failure?:boolean}={}){
  const guard=globalThis.fetch;let calls=0;
  globalThis.fetch=async(input,init)=>{
    calls++;assert.equal(String(input),RECEIVING_DIRECTIONS_URL);assert.equal(init?.method,'GET');
    assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'error');assert.equal(init?.credentials,'omit');
    assert.deepEqual(init?.headers,{Accept:'text/html'});assert.equal(init?.body,undefined);
    if(options.failure)throw Error('Synthetic private source transport details');
    return new Response(body,{status:options.status??200,headers:{'content-type':options.type??'text/html; charset=utf-8'}});
  };
  try{await run(()=>calls);}finally{globalThis.fetch=guard;}
}
test('bounded receiving process questions match without treating live quantities or unrelated work as SOP requests',()=>{
  for(const message of [QUESTION,'Do I include boxes when weighing receiving shipments?',
    'What weight should I record for receiving?','¿Cómo debo registrar el peso neto al recibir?',
    'How should I record net weight for an incoming shipment?','¿Cómo debo registrar el peso de una entrega entrante?',
    '¿Qué unidad debo usar en recepción para contar piezas?','Should we release product after the receiving report?']){
    assert.equal(receivingProcedureQuestion(message),true,message);
  }
  for(const message of ['How many kilograms did we receive today?','What weight arrived in receiving today?',
    '¿Cuántos kilos recibimos hoy?','¿Qué peso se registró ayer en recepción?','¿Cómo fue el peso total de la recepción?',
    'How many orders today for TikTok SKU 001234?','How do I assign a task?','How many hours have I worked this week?',
    'How do I print a receipt report for net weight?','How do I create a task to count receiving lots?',
    'What weight should I record for a shipping receipt?','¿Qué peso debo registrar para un recibo de despacho?',
    'What weight should I record for a shipment?','¿Qué peso debo registrar para un recibo de envío?']){
    assert.equal(receivingProcedureQuestion(message),false,message);
  }
});
test('document-specific projection returns only counting and report sections in the requested language',()=>{
  for(const language of ['en','es'] as const){
    const source=parseReceivingDirections(HTML,language);assert.ok(source);
    assert.deepEqual(source.sections.map(s=>s.step),[4,7]);
    assert.equal(source.sections[0].text,(language==='en'?'EN':'ES')+' synthetic instruction 4 & exact record 001234');
    assert.match(source.sourceVersion,/^sha256:[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(source.sections),/instruction [12356]/);
  }
});
test('content fingerprint changes with document text and excludes unrelated scripts/comments',()=>{
  const source=parseReceivingDirections(HTML,'en')!;
  const changed=parseReceivingDirections(documentHtml({step:3,text:'Synthetic changed record'}),'en')!;
  assert.notEqual(source.sourceVersion,changed.sourceVersion);
  const noisy=HTML.replace('<main>','<script>const fake="<article><h2>fake</h2></article>";</script><!-- source comment --><main>');
  assert.equal(parseReceivingDirections(noisy,'en')!.sourceVersion,source.sourceVersion);
  assert.equal(parseReceivingDirections(HTML,'es')!.sourceVersion,source.sourceVersion);
});
test('changed layout/headings, incomplete coverage, active content or malformed text are unavailable',()=>{
  for(const html of [
    HTML.replace(/<article>[\s\S]*?<\/article>/,''),
    HTML+'<article><h2>Extra</h2><p>Extra</p></article>',
    documentHtml({step:3,heading:'4. Unverified renamed process'}),
    documentHtml({step:3,text:'<script>active()</script>Hidden'}),
    documentHtml({step:3,text:'<style>hidden{display:none}</style>Hidden'}),
    documentHtml({step:3,text:'Bad &#0; text'}),
    documentHtml({step:3,text:'Bad &unknown; text'}),
    documentHtml({step:3,text:'x'.repeat(1801)}),
    '<script>Unclosed'+HTML,
    HTML+'x'.repeat(131072)
  ])assert.equal(parseReceivingDirections(html,'en'),null);
});
test('retrieval records a content version and machine receipt time without claiming live business facts or access',async()=>{
  await withFetch(HTML,async calls=>{
    const before=Date.now(),result=await readReceivingKnowledge(QUESTION,'es',Date.now()+45000);
    assert.ok(result?.status==='available');
    assert.equal(calls(),1);assert.equal(result.liveBusinessFacts,false);assert.equal(result.grantsAccess,false);
    assert.equal(result.versionKind,'retrieved_content_fingerprint');
    assert.ok(Date.parse(result.sourceCheckedAt)>=before);
    assert.deepEqual(result.sections.map(s=>s.step),[4,7]);
    assert.match(receivingKnowledgeFooter(result,'es'),/Fuente consultada/);
    assert.match(receivingKnowledgeFooter(result,'en'),/Source checked/);
    assert.ok(receivingKnowledgeFooter(result,'en').includes(RECEIVING_DIRECTIONS_URL));
  });
});
test('irrelevant questions and exhausted budget do not fetch a document',async()=>{
  await withFetch(HTML,async calls=>{
    assert.equal(await readReceivingKnowledge('How many orders today?','en',Date.now()+45000),null);
    assert.deepEqual(await readReceivingKnowledge(QUESTION,'en',Date.now()),
      {status:'unavailable',sourceUrl:RECEIVING_DIRECTIONS_URL,coverage:'receiving_counting_and_report_review'});
    assert.equal(calls(),0);
  });
});
test('transport/status/type/encoding/size failures expose no procedure text and do not retry',async()=>{
  for(const options of [{status:503},{status:206},{type:'application/json'},{type:'text/html; charset=iso-8859-1'},{failure:true}]){
    await withFetch(HTML,async calls=>{
      const result=await readReceivingKnowledge(QUESTION,'en',Date.now()+45000);
      assert.deepEqual(result,{status:'unavailable',sourceUrl:RECEIVING_DIRECTIONS_URL,coverage:'receiving_counting_and_report_review'});
      assert.equal(calls(),1);assert.doesNotMatch(JSON.stringify(result),/synthetic instruction|private source/);
    },options);
  }
  for(const body of [new Uint8Array([0xff,0xfe]),'x'.repeat(131073),HTML.slice(0,80)]){
    await withFetch(body,async calls=>{
      assert.equal((await readReceivingKnowledge(QUESTION,'en',Date.now()+45000))?.status,'unavailable');
      assert.equal(calls(),1);
    });
  }
});
