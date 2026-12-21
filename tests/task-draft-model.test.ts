import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import type {Pool} from 'pg';
import {prepareTaskDraftText} from '../lib/ww-ai-model';
import {installAiTestPool,runTaskDraftModelJob} from '../lib/ww-ai-service';

Object.assign(process.env,{NODE_ENV:'test',OPENAI_API_KEY:'synthetic-task-draft-only',
  OPENAI_PROJECT_ID:'synthetic-project-only',WW_AI_ASSIST_MODEL:'synthetic-task-model'});
const SOURCE='Ask Alec to check TikTok order 001234 and count exactly 12 boxes. Do not print it.';
const draft={decision:'draft',title:'Check TikTok order 001234',details:'Count exactly 12 boxes. Do not print it.',
  supportingText:SOURCE,clarification:null};
const originalFetch=globalThis.fetch;let network=0;
globalThis.fetch=async()=>{network++;throw Error('Unmocked network forbidden in task draft fixtures');};
after(()=>{globalThis.fetch=originalFetch;assert.equal(network,0);});
async function reply(value:unknown,run:()=>Promise<void>,status='completed',extra:unknown[]=[]){
  const guard=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    assert.equal(String(input),'https://api.openai.com/v1/responses');assert.equal(init?.method,'POST');
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer synthetic-task-draft-only');
    const body=JSON.parse(String(init?.body));
    assert.equal(body.model,'synthetic-task-model');assert.equal(body.reasoning.effort,'medium');
    assert.equal(body.store,false);assert.equal(body.tools,undefined);
    assert.equal(body.text.format.name,'wild_wolf_task_draft');assert.equal(body.text.format.strict,true);
    assert.equal(body.input.length,1);
    assert.deepEqual(JSON.parse(body.input[0].content[0].text),{savedOriginalRequest:SOURCE});
    assert.doesNotMatch(body.input[0].content[0].text,/actorId|sessionHash|assistantReply|roster/);
    return Response.json({status,usage:{output_tokens:40},output:[...extra,
      {type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
  };
  try{await run();}finally{globalThis.fetch=guard;}
}
test('task drafting uses the existing configured reasoning route and only the saved source, with no tools or execution',async()=>{
  await reply(draft,async()=>{
    const result=await prepareTaskDraftText(SOURCE,'en',Date.now()+45000);
    assert.deepEqual(result.draft,draft);assert.deepEqual(result.usage,{output_tokens:40});
  });
});
test('unclear requests return a clarification rather than invented task fields',async()=>{
  const value={decision:'clarify',title:null,details:null,supportingText:null,clarification:'Which task should be prepared?'};
  await reply(value,async()=>assert.deepEqual((await prepareTaskDraftText(SOURCE,'es',Date.now()+45000)).draft,value));
});
test('malformed, oversized, unsupported or ungrounded model outputs never become a prepared draft',async()=>{
  const cases=[
    {...draft,assignedToId:'someone'}, {...draft,title:'x'.repeat(201)},
    {...draft,details:'x'.repeat(2001)}, {...draft,supportingText:'Invented source excerpt'},
    {...draft,supportingText:''}, {...draft,title:''}, {...draft,clarification:'unexpected'},
    {...draft,title:'bad\0title'}, {...draft,decision:'clarify'}, null
  ];
  for(const value of cases)await reply(value,async()=>{
    await assert.rejects(prepareTaskDraftText(SOURCE,'en',Date.now()+45000));
  });
  await reply(draft,async()=>{
    await assert.rejects(prepareTaskDraftText(SOURCE,'en',Date.now()+45000));
  },'incomplete');
  await reply(draft,async()=>{
    await assert.rejects(prepareTaskDraftText(SOURCE,'en',Date.now()+45000));
  },'completed',[{type:'function_call',name:'create_task'}]);
});
test('invalid source input and an expired request budget never reach the model transport',async()=>{
  let calls=0;const guard=globalThis.fetch;
  globalThis.fetch=async()=>{calls++;throw Error('Unexpected model transport');};
  try{
    for(const source of ['','   ','x'.repeat(12001),'bad\0source']){
      await assert.rejects(prepareTaskDraftText(source,'en',Date.now()+45000));
    }
    await assert.rejects(prepareTaskDraftText(SOURCE,'en',Date.now()-1));
    assert.equal(calls,0);
  }finally{globalThis.fetch=guard;}
});
function usage(total=0,actor=0){
  const events:string[]=[],queries:{sql:string;args:unknown[]}[]=[];
  const query=async(sql:string,args:unknown[]=[])=>{
    events.push(sql);queries.push({sql,args});
    if(sql.startsWith('SELECT count'))return {rows:[{total,actor}]};
    if(sql.startsWith('INSERT INTO ww_ai_model_usage'))return {rows:[{id:71}]};
    return {rows:[]};
  };
  installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
  return {events,queries};
}
test('task draft reservations share existing daily/per-actor limits and record usage under the original source',async()=>{
  const f=usage();
  const result=await runTaskDraftModelJob('synthetic-actor','synthetic-source',async()=>{
    assert.ok(f.events.includes('COMMIT'));assert.ok(f.events.some(s=>s.includes('pg_advisory_xact_lock(20261215)')));
    return {draft,usage:{output_tokens:40}};
  });
  assert.equal(result.draft,draft);
  const inserted=f.queries.find(q=>q.sql.startsWith('INSERT'))!;
  assert.deepEqual(inserted.args,['synthetic-actor','task_draft','synthetic-source']);
  assert.ok(f.queries.some(q=>q.sql.includes("status='complete'")&&q.args[0]===71));
  for(const [total,actor] of [[1000,0],[0,150]]){
    usage(total,actor);let worked=false;
    await assert.rejects(runTaskDraftModelJob('synthetic-actor','synthetic-source',async()=>{
      worked=true;return {usage:{}};
    }));assert.equal(worked,false);
  }
});
test('a failed model callback records a failed usage job and propagates its error without executing any task',async()=>{
  const f=usage(),failure=new Error('Synthetic model failure');
  await assert.rejects(runTaskDraftModelJob('synthetic-actor','synthetic-source',async()=>{throw failure;}),error=>error===failure);
  assert.ok(f.queries.some(q=>q.sql.includes("status='failed'")&&q.args[0]===71));
  assert.equal(f.queries.some(q=>q.sql.includes("status='complete'")),false);
});
