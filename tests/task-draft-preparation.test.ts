import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import * as receipt from '../lib/task-submission-receipt';
import * as voiceReference from '../lib/recorded-voice-task-submission-reference';

type Data=Record<string,unknown>;
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',ACTOR='synthetic-manager',STAMP='2026-12-20T13:00:00.000Z';
const TEXT='Ask Alec to count exactly 12 boxes for order 001234.';
const HASH=createHash('sha256').update(TEXT).digest('hex');
const proposed={title:null,details:null,target:null,assignedToId:null,departmentId:null};
function review(voice=false,text=TEXT,actorId=ACTOR){
  const hash=createHash('sha256').update(text).digest('hex');
  const source={chatRequestId:ID,actorId,entityType:'general',entityId:'warehouse',createdAt:STAMP};
  return voice?{version:1,kind:'recorded_voice_task_review',reviewOnly:true,creationEnabled:false,interfaceLanguage:'es',
    source:{...source,transcript:{text,sha256:hash,retainedAt:STAMP},
      originalAudio:{evidenceId:'2d5759b7-f23c-43a2-8574-f45becf4316b',sha256:'b'.repeat(64),mimeType:'audio/webm',byteLength:18}},proposed}
    :{version:1,kind:'task_review',state:'draft_not_submitted',reviewOnly:true,creationEnabled:false,interfaceLanguage:'en',
      source:{...source,originalText:text,originalTextSha256:hash},proposed};
}
const prepared={decision:'draft',title:'Count boxes for order 001234',details:'Count exactly 12 boxes.',
  supportingText:TEXT,clarification:null};
type Entry=(requestId:unknown)=>Promise<Data>;
function fixture(options:{voice?:boolean;denied?:boolean;missing?:boolean;alreadySaved?:boolean;readFailure?:boolean;
  modelFailure?:boolean;quotaFailure?:boolean;changed?:'owner'|'source'|'kind'|'saved'|'auth'|'late'|'receipt_late';clarify?:boolean}={}){
  const voice=options.voice===true,events:string[]=[],inputs:unknown[][]=[];
  let loads=0,reads=0,writes=0;
  const denied=new Error('Synthetic native authorization denied'),failure=new Error('Synthetic private model failure');
  const existing={id:'synthetic-task',aiChatRequestId:ID,assignedById:ACTOR,title:'Saved title',details:null,
    assignedToId:null,departmentId:null,status:'OPEN',createdAt:new Date(STAMP),completedAt:null};
  const load=async(kind:string,id:unknown)=>{
    events.push('load:'+kind);loads++;
    if(options.denied||options.changed==='auth'&&loads>1)throw denied;
    if(options.missing||id!==ID)return null;
    if(options.changed==='owner'&&loads>1)return review(voice,TEXT,'another-manager');
    if(options.changed==='source'&&loads>1)return review(voice,TEXT+' Different task.');
    if(options.changed==='kind'&&loads>1)return review(!voice);
    return review(voice);
  };
  const mocks:Record<string,unknown>={
    'server-only':{},
    '@/lib/db':{db:{task:{
      async findUnique(args:Data){events.push('task-read');reads++;if(options.changed==='receipt_late'&&reads>1)clock=initial+46_000;
        assert.deepEqual(args,{where:{aiChatRequestId:ID},select:receipt.TASK_SUBMISSION_SELECT});
        if(options.readFailure)throw failure;
        return options.alreadySaved||options.changed==='saved'&&reads>1?existing:null;
      },
      async create(){writes++;throw Error('No Task writes');},async update(){writes++;throw Error('No Task writes');}
    }}},
    './task-review-native':{loadNativeTaskReview:(id:unknown)=>load('typed',id)},
    './recorded-voice-task-review-native':{loadNativeRecordedVoiceTaskReview:(id:unknown)=>load('recorded_voice',id)},
    './recorded-voice-task-submission-reference':voiceReference,
    './task-submission-receipt':receipt,
    './ww-ai-model':{async prepareTaskDraftText(...args:unknown[]){
      events.push('model');inputs.push(args);if(options.modelFailure)throw failure;
      if(options.changed==='late')clock=initial+46_000;
      return {draft:options.clarify?{decision:'clarify',title:null,details:null,supportingText:null,clarification:'Which task should be prepared?'}:prepared,usage:{output_tokens:40}};
    }},
    './ww-ai-service':{async runTaskDraftModelJob(actor:string,id:string,work:()=>Promise<unknown>){
      events.push('reserve');assert.equal(actor,ACTOR);assert.equal(id,ID);if(options.quotaFailure)throw failure;return work();
    }}
  };
  const from=createRequire(import.meta.url),ts=from('typescript') as typeof import('typescript');
  const file=fileURLToPath(new URL('../lib/task-draft-preparation.ts',import.meta.url));
  const compiled=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const loaded={exports:{} as {prepareNativeTaskDraft:Entry;prepareNativeRecordedVoiceTaskDraft:Entry}};
  const initial=Date.now();let clock=initial;
  const actualNow=Date.now;Date.now=()=>clock;
  const run=vm.runInThisContext('(function(module,exports,require){'+compiled+'})',{filename:file}) as (m:unknown,e:unknown,r:(name:string)=>unknown)=>void;
  run(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Forbidden dependency '+name);return mocks[name];});
  const entry=voice?loaded.exports.prepareNativeRecordedVoiceTaskDraft:loaded.exports.prepareNativeTaskDraft;
  return {entry,denied,events,inputs,counts:()=>({loads,reads,writes}),close:()=>{Date.now=actualNow;assert.equal(writes,0);}};
}
const originalFetch=globalThis.fetch;let network=0;
globalThis.fetch=async()=>{network++;throw Error('No network in Task source fixtures');};
after(()=>{globalThis.fetch=originalFetch;assert.equal(network,0);});
test('typed and recorded sources prepare an editable draft with native binding, usage reservation and no audio/task execution',async()=>{
  for(const voice of [false,true]){
    const f=fixture({voice});
    try{
      const result=await f.entry(ID);
      assert.deepEqual(result,{kind:'prepared',sourceKind:voice?'recorded_voice':'typed',sourceId:ID,actorId:ACTOR,sourceHash:HASH,
        title:prepared.title,details:prepared.details,supportingText:TEXT});
      assert.deepEqual(f.events,['load:'+(voice?'recorded_voice':'typed'),'task-read','reserve','model',
        'load:'+(voice?'recorded_voice':'typed'),'task-read']);
      assert.equal(f.inputs[0][0],TEXT);assert.equal(f.inputs[0][1],voice?'es':'en');
      assert.equal(JSON.stringify(f.inputs).includes('originalAudio'),false);
      assert.deepEqual(f.counts(),{loads:2,reads:2,writes:0});
    }finally{f.close();}
  }
});
test('unauthorized, missing, already-saved or unverifiable sources never call a model',async()=>{
  for(const options of [{denied:true},{missing:true},{alreadySaved:true},{readFailure:true}]){
    const f=fixture(options);
    try{
      if(options.denied)await assert.rejects(f.entry(ID),error=>error===f.denied);
      else assert.deepEqual(await f.entry(ID),{kind:'unavailable'});
      assert.equal(f.events.includes('reserve'),false);assert.equal(f.events.includes('model'),false);
      if(options.denied||options.missing)assert.equal(f.counts().reads,0);
    }finally{f.close();}
  }
});
test('owner/source/kind/association/time changes after generation withhold the prepared fields',async()=>{
  for(const changed of ['owner','source','kind','saved','late','receipt_late'] as const){
    const f=fixture({changed});
    try{assert.deepEqual(await f.entry(ID),{kind:'unavailable'});assert.equal(f.events.includes('model'),true);}
    finally{f.close();}
  }
  const f=fixture({changed:'auth'});
  try{await assert.rejects(f.entry(ID),error=>error===f.denied);}finally{f.close();}
});
test('quota/model failures expose only unavailable and preserve native source and task state',async()=>{
  for(const options of [{modelFailure:true},{quotaFailure:true}]){
    const f=fixture(options);
    try{
      const result=await f.entry(ID);assert.deepEqual(result,{kind:'unavailable'});
      assert.doesNotMatch(JSON.stringify(result),/private|secret|title|details/);
      assert.equal(f.counts().writes,0);
    }finally{f.close();}
  }
});
test('a source-grounded clarification has a binding but no task fields or assignment',async()=>{
  const f=fixture({clarify:true});
  try{assert.deepEqual(await f.entry(ID),{kind:'clarify',sourceKind:'typed',sourceId:ID,actorId:ACTOR,sourceHash:HASH,question:'Which task should be prepared?'});}
  finally{f.close();}
});
test('separate draft actions pass unknown source unchanged to their fixed native entry and preserve native auth errors',async()=>{
  const from=createRequire(import.meta.url),ts=from('typescript') as typeof import('typescript');
  const file=fileURLToPath(new URL('../lib/actions/task-draft.ts',import.meta.url));
  const code=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const loaded={exports:{} as Record<string,Entry>},calls:string[]=[],source=new Proxy({}, {get(){throw Error('Source inspected before native auth');}});
  const denied=new Error('Synthetic native auth failure'),result={kind:'unavailable'};
  let fail=false;
  const mock={prepareNativeTaskDraft:async(id:unknown)=>{calls.push('typed');assert.equal(id,source);if(fail)throw denied;return result;},
    prepareNativeRecordedVoiceTaskDraft:async(id:unknown)=>{calls.push('recorded_voice');assert.equal(id,source);if(fail)throw denied;return result;}};
  const run=vm.runInThisContext('(function(module,exports,require){'+code+'})',{filename:file}) as (m:unknown,e:unknown,r:(name:string)=>unknown)=>void;
  run(loaded,loaded.exports,name=>{assert.equal(name,'@/lib/task-draft-preparation');return mock;});
  assert.deepEqual(Object.keys(loaded.exports).sort(),['prepareRecordedVoiceTaskSourceDraftAction','prepareTaskSourceDraftAction']);
  for(const name of ['prepareTaskSourceDraftAction','prepareRecordedVoiceTaskSourceDraftAction']){
    assert.equal(loaded.exports[name].constructor.name,'AsyncFunction');
    assert.equal(await loaded.exports[name](source),result);
  }
  assert.deepEqual(calls,['typed','recorded_voice']);fail=true;
  for(const action of Object.values(loaded.exports))await assert.rejects(action(source),error=>error===denied);
});
