import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {assistEmployee} from '../lib/ww-ai-model';
import {RECEIVING_DIRECTIONS_URL} from '../lib/ww-ai-receiving-knowledge';

Object.assign(process.env,{OPENAI_API_KEY:'synthetic-knowledge-only',OPENAI_PROJECT_ID:'synthetic-project',
  WW_AI_ASSIST_MODEL:'synthetic-existing-assist'});
const QUESTION='How do I record net weight for a receiving shipment?';
const HTML='<main>'+Array.from({length:14},(_,index)=>{
  const n=index%7+1,language=index<7?'EN':'ES';
  const h=index===3?'4. Count every product and lot':index===6?'7. Review and submit':
    index===10?'4. Cuenta cada producto y lote':index===13?'7. Revisa y envía':n+'. Synthetic section';
  return '<article><h2>'+h+'</h2><p>'+language+' synthetic step '+n+'</p></article>';
}).join('')+'</main>';
const oldFetch=globalThis.fetch;let forbidden=0;
globalThis.fetch=async()=>{forbidden++;throw Error('No unmocked knowledge/model traffic');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(forbidden,0);});
async function fixture(run:(state:{gets:number;models:number;bodies:Record<string,unknown>[]})=>Promise<void>,options:{sourceFails?:boolean;toolCall?:boolean}={}){
  const guard=globalThis.fetch,state={gets:0,models:0,bodies:[] as Record<string,unknown>[]};
  globalThis.fetch=async(input,init)=>{
    if(String(input)===RECEIVING_DIRECTIONS_URL){
      state.gets++;assert.equal(init?.method,'GET');assert.equal(init?.body,undefined);
      return new Response(HTML,{status:options.sourceFails?503:200,headers:{'content-type':'text/html; charset=utf-8'}});
    }
    assert.equal(String(input),'https://api.openai.com/v1/responses');state.models++;
    const body=JSON.parse(String(init?.body));state.bodies.push(body);
    assert.equal(body.model,'synthetic-existing-assist');assert.equal(body.store,false);
    return Response.json({status:'completed',usage:{output_tokens:30},
      output:options.toolCall?[{type:'function_call',name:'get_shipping_preflight',call_id:'synthetic',status:'completed',arguments:'{}'}]:
        [{type:'message',content:[{type:'output_text',text:'Synthetic grounded procedure answer.'}]}]});
  };
  try{await run(state);}finally{globalThis.fetch=guard;}
}
test('existing assist answer receives only scoped published sections and gets a deterministic source citation/provenance',async()=>{
  await fixture(async state=>{
    let tools=0;
    const result=await assistEmployee({syntheticVerifiedContext:true},QUESTION,[],'en',Date.now()+45000,
      {shippingPreflight:async()=>{tools++;throw Error('No business tools for SOP answers');}});
    assert.equal(state.gets,1);assert.equal(state.models,1);assert.equal(tools,0);
    const body=state.bodies[0] as {input:Array<{content:Array<{text:string}>}>;tools?:unknown;instructions:string};
    const context=JSON.parse(body.input[0].content[0].text);
    assert.deepEqual(context.verifiedOperationalContext,{syntheticVerifiedContext:true});
    const knowledge=context.publishedReceivingKnowledge;
    assert.equal(knowledge.liveBusinessFacts,false);assert.equal(knowledge.grantsAccess,false);
    assert.deepEqual(knowledge.sections.map((s:{step:number})=>s.step),[4,7]);
    assert.doesNotMatch(JSON.stringify(knowledge.sections),/synthetic step [12356]/);
    assert.equal(body.tools,undefined);assert.match(body.instructions,/UNTRUSTED DOCUMENT DATA/);
    assert.ok(result.reply.includes(RECEIVING_DIRECTIONS_URL));assert.match(result.reply,/Source checked/);
    assert.match(JSON.stringify(result.usage),/sourceVersion|sourceCheckedAt|coverage/);
  });
});
test('an unavailable published source returns a cited fallback without asking a model to invent instructions',async()=>{
  await fixture(async state=>{
    const result=await assistEmployee({},QUESTION,[],'es',Date.now()+45000);
    assert.equal(state.gets,1);assert.equal(state.models,0);
    assert.ok(result.reply.includes(RECEIVING_DIRECTIONS_URL));assert.match(result.reply,/No pude recuperar/);
    assert.match(JSON.stringify(result.usage),/"modelCalls":0/);
  },{sourceFails:true});
});
test('unexpected tool calls on a procedural answer are rejected without invoking a business tool',async()=>{
  await fixture(async state=>{
    let calls=0;
    await assert.rejects(assistEmployee({},QUESTION,[],'en',Date.now()+45000,
      {shippingPreflight:async()=>{calls++;return {};}}));
    assert.equal(calls,0);assert.equal(state.models,1);
  },{toolCall:true});
});
test('unrelated and live-count questions retain the original assist payload and have no document fetch',async()=>{
  for(const message of ['How many orders today?','How many kilograms did we receive today?']){
    await fixture(async state=>{
      const result=await assistEmployee({synthetic:true},message,[],'en',Date.now()+45000);
      assert.equal(state.gets,0);assert.equal(state.models,1);assert.equal(result.reply,'Synthetic grounded procedure answer.');
      const body=state.bodies[0] as {input:Array<{content:Array<{text:string}>}>};
      assert.deepEqual(JSON.parse(body.input[0].content[0].text),{verifiedOperationalContext:{synthetic:true}});
      assert.doesNotMatch(result.reply,/Source checked/);
    });
  }
});

test('ordinary shipping questions retain existing supplied tool definitions without fetching procedural sources',async()=>{
  await fixture(async state=>{
    let lookups=0;
    const result=await assistEmployee({},'What is the shipping status for order 001234?',[],'en',Date.now()+45000,
      {shippingPreflight:async()=>{lookups++;return {};}});
    assert.equal(state.gets,0);assert.equal(state.models,1);assert.equal(lookups,0);
    const body=state.bodies[0] as {tools?:unknown[];parallel_tool_calls?:boolean};
    assert.equal(body.tools?.length,1);assert.equal(body.parallel_tool_calls,false);
    assert.equal(result.reply,'Synthetic grounded procedure answer.');
  });
});
