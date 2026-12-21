import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {buildTaskReview,type TaskReview} from '../lib/task-review';
import type {RecordedVoiceTaskReview} from '../lib/recorded-voice-task-review';
import * as voiceReferences from '../lib/recorded-voice-task-submission-reference';
import * as receipts from '../lib/task-submission-receipt';
import * as voiceDestination from '../lib/recorded-voice-task-review-destination';
import * as typedDestination from '../lib/task-review-destination';
import {loginDestination} from '../lib/login-destination';
import type {TaskSourceSubmissionResult} from '../lib/task-source-submission';
type Data=Record<string,unknown>;
type Query={where:Data;select:Data};
type Create={data:Data;select:Data};
type Store={row:unknown};
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',EVIDENCE='2d5759b7-f23c-43a2-8574-f45becf4316b',OTHER='4f3e5172-096e-4ae6-a9db-a21774661abb',ACTOR='manager-a',PERSON='person-a',DEPT='department-a',TIME='2026-12-15T13:14:15.123Z';
const TEXT='  Exact ASR <script>untrusted()</script> & español 😀\nNo inferred Task title or recipient.  ',sha=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex'),INITIAL='/tasks/voice-review?source='+ID,STATUS=INITIAL+'&mode=status';
const SELECT={title:true,details:true,assignedToId:true,departmentId:true,status:true,createdAt:true,completedAt:true,assignedById:true,aiChatRequestId:true};
function voice(actor=ACTOR):RecordedVoiceTaskReview{return Object.freeze({version:1,kind:'recorded_voice_task_review',reviewOnly:true,creationEnabled:false,interfaceLanguage:'es',
 source:Object.freeze({chatRequestId:ID,actorId:actor,entityType:'general',entityId:'warehouse',createdAt:TIME,transcript:Object.freeze({text:TEXT,sha256:sha(TEXT),retainedAt:TIME}),originalAudio:Object.freeze({evidenceId:EVIDENCE,sha256:sha('synthetic previously retained original'),mimeType:'audio/wav',byteLength:44})}),
 proposed:Object.freeze({title:null,details:null,target:null,assignedToId:null,departmentId:null})});}
function typed():TaskReview{return buildTaskReview({source:{id:ID,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message:TEXT,state:'complete',is_test:false,created_at:TIME},callerBinding:{requestId:ID,actorId:ACTOR,mode:'copy_capable',hasVoiceSource:false},hasVoiceReservation:false,hasLiveDelegation:false},{id:ACTOR,role:'MANAGER',active:true,preferredLang:'ES'});}
function row(changes:Data={}):Data{return{title:'Saved manager <edited> title',details:'Saved exact details',assignedToId:null,departmentId:null,status:'OPEN',createdAt:new Date(TIME),completedAt:null,assignedById:ACTOR,aiChatRequestId:ID,...changes};}
function input(changes:Data={}):Data{return{title:'  Manager chosen <title>  ',details:'  Chosen details  ',target:'everyone',assignedToId:null,departmentId:null,...changes};}
const from=createRequire(import.meta.url),ts=from('typescript') as typeof import('typescript');
function evaluate(path:string,mocks:Record<string,unknown>){
 const file=fileURLToPath(new URL('../'+path,import.meta.url)),code=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,loaded={exports:{} as Record<string,unknown>};
 const run=vm.runInThisContext('(function(module,exports,require){'+code+'})',{filename:file}) as (loaded:unknown,exports:unknown,require:(name:string)=>unknown)=>void;
 run(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Unexpected real dependency '+name);return mocks[name];});return loaded.exports;
}
const oldFetch=globalThis.fetch;let network=0;globalThis.fetch=async()=>{network++;throw Error('No real Task/provider/audio transport');};after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});
function saved(result:TaskSourceSubmissionResult){assert.ok(result.kind==='submitted');return result.receipt;}
type Options={source?:unknown;typedSource?:unknown;sourceError?:Error;store?:Store;find?:(args:Query,index:number)=>Promise<unknown>;create?:(args:Create,store:Store)=>Promise<unknown>;targetError?:Error;pushError?:Error;cacheError?:boolean};
function service(options:Options={}){
 let source=Object.hasOwn(options,'source')?options.source:voice(),typedSource=Object.hasOwn(options,'typedSource')?options.typedSource:typed(),forbidden=0;
 const events:string[]=[],reads:Query[]=[],creates:Create[]=[],targetReads:Query[]=[],pushes:Array<{ids:unknown;messages:unknown}>=[],caches:string[]=[],store=options.store??{row:null};
 const strict=(methods:Data)=>new Proxy(methods,{get(target,key){if(typeof key==='string'&&Object.hasOwn(target,key))return target[key];forbidden++;throw Error('Forbidden DB '+String(key));}});
 const db=strict({task:strict({findUnique:async(args:Query)=>{events.push('receipt');reads.push(structuredClone(args));return options.find?options.find(args,reads.length):store.row;},create:async(args:Create)=>{events.push('create');creates.push(structuredClone(args));if(options.create)return options.create(args,store);if(store.row!==null)throw Object.assign(Error('Synthetic unique conflict'),{code:'P2002'});store.row={...args.data,status:'OPEN',createdAt:new Date(TIME),completedAt:null};return store.row;}}),
  user:strict({findUnique:async(args:Query)=>{events.push('person');targetReads.push(structuredClone(args));if(options.targetError)throw options.targetError;return{id:PERSON,name:'Native person <raw>',active:true};},findMany:async(args:Query)=>{events.push('members');targetReads.push(structuredClone(args));if(options.targetError)throw options.targetError;return[{id:PERSON}];}}),
  department:strict({findUnique:async(args:Query)=>{events.push('department');targetReads.push(structuredClone(args));if(options.targetError)throw options.targetError;return{id:DEPT,name:'Native department <raw>'};}})});
 const exports=evaluate('lib/task-source-submission.ts',{'server-only':{},'node:util':from('node:util'),'next/cache':{revalidatePath:(path:string)=>{events.push('cache');caches.push(path);if(options.cacheError)throw Error('Synthetic cache failure');}},'@/lib/db':{db},
  '@/lib/push':{sendLocalizedPushToUsers:async(ids:unknown,messages:unknown)=>{events.push('push');assert.notEqual(store.row,null);pushes.push({ids,messages});if(options.pushError)throw options.pushError;}},
  './task-review-native':{loadNativeTaskReview:async()=>{events.push('typed-source');if(options.sourceError)throw options.sourceError;return typedSource;}},
  './recorded-voice-task-review-native':{loadNativeRecordedVoiceTaskReview:async()=>{events.push('voice-source');if(options.sourceError)throw options.sourceError;return source;}},
  './recorded-voice-task-submission-reference':voiceReferences,'./task-submission-receipt':receipts});
 return{voice:exports.submitNativeRecordedVoiceTaskSource as (id:unknown,value:unknown)=>Promise<TaskSourceSubmissionResult>,typed:exports.submitNativeTaskSource as (id:unknown,value:unknown)=>Promise<TaskSourceSubmissionResult>,events,reads,creates,targetReads,pushes,caches,store,setSource(value:unknown){source=value;},setTyped(value:unknown){typedSource=value;},get forbidden(){return forbidden;}};
}
function noEffects(f:ReturnType<typeof service>){assert.equal(f.creates.length,0);assert.equal(f.pushes.length,0);assert.equal(f.caches.length,0);assert.equal(f.forbidden,0);}
function exactReads(f:ReturnType<typeof service>){for(const args of f.reads)assert.deepEqual(args,{where:{aiChatRequestId:ID},select:SELECT});}

test('distinct voice reference and shared receipt preserve typed parser denial without any cast or inferred fields',()=>{
 const v=voice(),t=typed(),before=structuredClone(v);
 assert.deepEqual(voiceReferences.parseRecordedVoiceTaskSubmissionReference(v),{chatRequestId:ID,actorId:ACTOR});assert.equal(receipts.parseTaskSubmissionReference(v),null);
 assert.equal(voiceReferences.parseRecordedVoiceTaskSubmissionReference(t),null);assert.deepEqual(receipts.parseTaskSubmissionReference(t),{chatRequestId:ID,actorId:ACTOR});
 for(const source of [v,t]){
  assert.deepEqual(receipts.buildTaskSubmissionReceipt(source,null),{kind:'unsubmitted'});
  for(const status of ['OPEN','DONE'] as const){const r=receipts.buildTaskSubmissionReceipt(source,row({status,completedAt:null}));assert.ok(r.kind==='submitted');assert.equal(r.receipt.title,'Saved manager <edited> title');assert.equal(r.receipt.completedAt,null);}
 }
 assert.deepEqual(v,before);assert.equal(v.source.transcript.text,TEXT);assert.equal(v.proposed.title,null);
});
test('voice DTO and shared actual-kind dispatch reject malformed data and every selected getter/proxy without execution',()=>{
 const base=structuredClone(voice()) as unknown as Data;let traps=0;
 const pick=(p:Data,name:string):Data=>name==='root'?p:name==='transcript'||name==='originalAudio'?(p.source as Data)[name] as Data:p[name] as Data;
 for(const group of ['root','source','proposed','transcript','originalAudio']){
  for(const key of Object.keys(pick(base,group))){
   const p=structuredClone(base);delete pick(p,group)[key];assert.equal(voiceReferences.parseRecordedVoiceTaskSubmissionReference(p),null);assert.deepEqual(receipts.buildTaskSubmissionReceipt(p as unknown as RecordedVoiceTaskReview,null),{kind:'unavailable'});
   const q=structuredClone(base);Object.defineProperty(pick(q,group),key,{get(){traps++;throw Error('No selected getter');}});assert.equal(voiceReferences.parseRecordedVoiceTaskSubmissionReference(q),null);assert.deepEqual(receipts.buildTaskSubmissionReceipt(q as unknown as RecordedVoiceTaskReview,row()),{kind:'unavailable'});
  }
  for(const key of ['extra',Symbol('extra')]){const p=structuredClone(base);Object.defineProperty(pick(p,group),key,{get(){traps++;throw Error('No extra getter');}});assert.equal(voiceReferences.parseRecordedVoiceTaskSubmissionReference(p),null);}
 }
 const handler={get(){traps++;throw Error('Proxy get');},getPrototypeOf(){traps++;throw Error('Proxy prototype');},ownKeys(){traps++;throw Error('Proxy keys');}};
 const proxy=new Proxy(voice(),handler);assert.equal(voiceReferences.parseRecordedVoiceTaskSubmissionReference(proxy),null);assert.deepEqual(receipts.buildTaskSubmissionReceipt(proxy,row()),{kind:'unavailable'});
 for(const mutate of [(p:Data)=>{p.kind='task_review';},(p:Data)=>{p.creationEnabled=true;},(p:Data)=>{(p.source as Data).actorId='ww-ai-verification-a';},(p:Data)=>{((p.source as Data).transcript as Data).sha256='0'.repeat(64);},(p:Data)=>{((p.source as Data).originalAudio as Data).evidenceId=ID;},(p:Data)=>{((p.source as Data).originalAudio as Data).byteLength=0;},(p:Data)=>{(p.proposed as Data).target='everyone';}]){
  const p=structuredClone(base);mutate(p);assert.equal(voiceReferences.parseRecordedVoiceTaskSubmissionReference(p),null);
 }
 assert.equal(traps,0);
});
test('fixed native service entrypoints reject cross-kind or unavailable sources before receipt/input/target and preserve auth errors',async()=>{
 let traps=0;const hostile=new Proxy({}, {get(){traps++;throw Error('No payload getter');},ownKeys(){traps++;throw Error('No payload reflection');}});
 const wrongVoice=service({source:typed()});assert.deepEqual(await wrongVoice.voice(ID,hostile),{kind:'unavailable'});assert.deepEqual(wrongVoice.events,['voice-source']);noEffects(wrongVoice);
 const wrongTyped=service({typedSource:voice()});assert.deepEqual(await wrongTyped.typed(ID,hostile),{kind:'unavailable'});assert.deepEqual(wrongTyped.events,['typed-source']);noEffects(wrongTyped);
 for(const value of [null,{}, {...voice(),creationEnabled:true}]){
  const f=service({source:value});assert.deepEqual(await f.voice(ID,hostile),{kind:'unavailable'});assert.equal(f.reads.length,0);assert.equal(f.targetReads.length,0);noEffects(f);
 }
 const failure=Object.assign(Error('Fresh native manager denial'),{digest:'NEXT_REDIRECT;synthetic'}),f=service({sourceError:failure});await assert.rejects(f.voice(ID,hostile),error=>error===failure);assert.equal(f.reads.length,0);noEffects(f);assert.equal(traps,0);
});
test('fresh source is reread for Save/retry and saved receipt precedes invalid edited input or target outage',async()=>{
 let traps=0;const hostile=new Proxy({}, {get(){traps++;throw Error('No payload read');},ownKeys(){traps++;throw Error('No payload keys');}}),f=service({store:{row:row({status:'DONE',completedAt:null})},targetError:Error('Unavailable targets')});
 const first=saved(await f.voice(ID,hostile));assert.equal(first.status,'DONE');assert.equal(first.title,'Saved manager <edited> title');assert.equal(f.targetReads.length,0);noEffects(f);exactReads(f);
 f.setSource(null);assert.deepEqual(await f.voice(ID,hostile),{kind:'unavailable'});assert.equal(f.reads.length,1);noEffects(f);assert.equal(traps,0);
});
test('voice existing-row failure/mismatch is unavailable before payload access and never means absent',async()=>{
 let traps=0;const hostile=new Proxy({}, {ownKeys(){traps++;throw Error('Input');}});
 for(const stored of [undefined,{},row({assignedById:'other-manager'}),row({aiChatRequestId:OTHER})]){
  const f=service({store:{row:stored}});assert.deepEqual(await f.voice(ID,hostile),{kind:'unavailable'});assert.equal(f.reads.length,1);noEffects(f);exactReads(f);
 }
 const failed=service({find:async()=>{throw Error('Private receipt query failure');}});assert.deepEqual(await failed.voice(ID,hostile),{kind:'unavailable'});noEffects(failed);assert.equal(traps,0);
});
test('one actual common core saves only explicit manager edits/target with voice source association and native winner push',async()=>{
 for(const [target,assignedToId,departmentId,ids]of [['everyone',null,null,'all'],['person',PERSON,null,[PERSON]],['department',null,DEPT,[PERSON]]] as const){
  const original=voice(),f=service({source:original}),before=structuredClone(original),result=saved(await f.voice(ID,input({target,assignedToId,departmentId})));
  assert.deepEqual(f.creates,[{data:{title:'Manager chosen <title>',details:'Chosen details',assignedToId,departmentId,assignedById:ACTOR,aiChatRequestId:ID},select:SELECT}]);assert.equal(result.title,'Manager chosen <title>');assert.notEqual(result.title,TEXT);
  assert.equal(f.pushes.length,1);assert.deepEqual(f.pushes[0].ids,ids);assert.deepEqual(f.caches,['/tasks','/']);assert.equal(f.events[0],'voice-source');assert.equal(f.events[1],'receipt');assert.equal(f.events.includes('typed-source'),false);assert.equal(f.forbidden,0);exactReads(f);assert.deepEqual(original,before);
 }
 const spoof=service();assert.deepEqual(await spoof.voice(ID,input({sourceKind:'typed'})),{kind:'invalid',code:'invalid_input'});assert.equal(spoof.targetReads.length,0);noEffects(spoof);
});
test('voice create uncertainty reconciles once without replay or recovered-winner notification',async()=>{
 for(const commit of [false,true])for(const code of ['P2002','AMBIGUOUS']){
  const f=service({create:async(args,store)=>{if(commit)store.row={...args.data,status:'OPEN',createdAt:new Date(TIME),completedAt:null};throw Object.assign(Error('Private lost acknowledgement'),{code});}});
  assert.equal((await f.voice(ID,input())).kind,commit?'submitted':'unavailable');assert.equal(f.creates.length,1);assert.equal(f.reads.length,2);assert.equal(f.pushes.length,0);assert.equal(f.caches.length,0);exactReads(f);
 }
 const malformed=service({create:async(args,store)=>{store.row={...args.data,status:'OPEN',createdAt:new Date(TIME),completedAt:null};return{...(store.row as Data),status:'DONE'};}});
 assert.equal(saved(await malformed.voice(ID,input())).status,'OPEN');assert.equal(malformed.creates.length,1);assert.equal(malformed.reads.length,2);assert.equal(malformed.pushes.length,0);
});
test('simultaneous voice submits share one current unique winner and only the known insert sends push',async()=>{
 const store:Store={row:null};let count=0,release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;}),find=async()=>{const before=store.row;if(++count<=2){if(count===2)release();await barrier;}return before;};
 const a=service({store,find}),b=service({store,find}),results=await Promise.all([a.voice(ID,input({title:'A chosen title'})),b.voice(ID,input({title:'B chosen title'}))]);
 assert.equal(saved(results[0]).title,saved(results[1]).title);assert.equal(a.creates.length+b.creates.length,2);assert.equal(a.pushes.length+b.pushes.length,1);assert.equal(a.reads.length+b.reads.length,3);
});
test('postinsert push/cache failures retain receipt and repeated voice Save returns saved status without resending',async()=>{
 const f=service({pushError:Error('Unverified delivery'),cacheError:true}),first=saved(await f.voice(ID,input()));assert.equal(f.pushes.length,1);assert.deepEqual(f.caches,['/tasks','/']);
 const second=saved(await f.voice(ID,input({title:'Must not overwrite'})));assert.deepEqual(second,first);assert.equal(f.creates.length,1);assert.equal(f.pushes.length,1);assert.equal(f.events.filter(e=>e==='voice-source').length,2);assert.equal(Object.hasOwn(second,'notificationDelivered'),false);
});
test('both thin action delegates pass raw unknown arguments unchanged to their fixed service, not a user kind switch',async()=>{
 const calls:string[]=[],opaque=new Proxy({}, {get(){throw Error('No argument read');}}),expected=Object.freeze({kind:'unavailable'});
 const exports=evaluate('lib/actions/task-source.ts',{'@/lib/task-source-submission':{submitNativeTaskSource:async(id:unknown,value:unknown)=>{calls.push('typed');assert.equal(id,opaque);assert.equal(value,opaque);return expected;},submitNativeRecordedVoiceTaskSource:async(id:unknown,value:unknown)=>{calls.push('voice');assert.equal(id,opaque);assert.equal(value,opaque);return expected;}}});
 assert.deepEqual(Object.keys(exports).sort(),['submitTaskSourceReviewAction','submitRecordedVoiceTaskSourceReviewAction'].sort());
 for(const name of ['submitTaskSourceReviewAction','submitRecordedVoiceTaskSourceReviewAction']){const action=exports[name] as (id:unknown,value:unknown)=>Promise<unknown>;assert.equal(action.constructor.name,'AsyncFunction');assert.equal(await action(opaque,opaque),expected);}
 assert.deepEqual(calls,['typed','voice']);
});


const link=(props:Data)=>React.createElement('a',props),runtime=from('react/jsx-runtime');
const Receipt=evaluate('app/tasks/review/submission-receipt.tsx',{'react/jsx-runtime':runtime,'next/link':{default:link,__esModule:true}}).default as (props:Data)=>React.ReactElement;
class Redirect extends Error{constructor(readonly location:string){super('Synthetic native redirect '+location);}}
async function redirected(promise:Promise<unknown>,location:string){await assert.rejects(promise,error=>error instanceof Redirect&&error.location===location);}
type PageOptions={user?:unknown;source?:unknown;sourceError?:Error;record?:unknown;taskError?:Error;optionError?:Error};
function page(options:PageOptions={}){
 const events:string[]=[],reads:Query[]=[],peopleQueries:unknown[]=[],departmentQueries:unknown[]=[],forms:Data[]=[];let forbidden=0;
 const current=Object.hasOwn(options,'user')?options.user:{id:ACTOR,active:true,role:'MANAGER',preferredLang:'ES'};
 const strict=(methods:Data)=>new Proxy(methods,{get(target,key){if(typeof key==='string'&&Object.hasOwn(target,key))return target[key];forbidden++;throw Error('Forbidden route DB '+String(key));}});
 const db=strict({task:strict({findUnique:async(args:Query)=>{events.push('receipt');reads.push(structuredClone(args));if(options.taskError)throw options.taskError;return Object.hasOwn(options,'record')?options.record:null;}}),
  user:strict({findMany:async(args:unknown)=>{events.push('people');peopleQueries.push(structuredClone(args));if(options.optionError)throw options.optionError;return[{id:PERSON,name:'Person <raw>',private:'NEVER-RETURN'}];}}),
  department:strict({findMany:async(args:unknown)=>{events.push('departments');departmentQueries.push(structuredClone(args));if(options.optionError)throw options.optionError;return[{id:DEPT,name:'Department <raw>',private:'NEVER-RETURN'}];}})});
 const actualForm=evaluate('app/tasks/review/task-review-form.tsx',{react:React,'react/jsx-runtime':runtime,'@/lib/task-review-destination':typedDestination,'@/lib/recorded-voice-task-review-destination':voiceDestination,
  '@/lib/actions/task-draft':{prepareTaskSourceDraftAction:()=>assert.fail('No draft preparation on page load'),prepareRecordedVoiceTaskSourceDraftAction:()=>assert.fail('No voice draft preparation on page load')},'@/lib/actions/task-source':{submitTaskSourceReviewAction:()=>assert.fail('No typed action on GET'),submitRecordedVoiceTaskSourceReviewAction:()=>assert.fail('No voice action on GET')},'./submission-receipt':{default:Receipt,__esModule:true}}).default as (props:Data)=>React.ReactElement;
 const OriginalAudio=evaluate('app/tasks/voice-review/original-audio.tsx',{react:React,'react/jsx-runtime':runtime}).default as (props:Data)=>React.ReactElement;
 const Form=(props:Data)=>{forms.push(props);return React.createElement(actualForm,props);},redirect=(location:string):never=>{events.push('redirect:'+location);throw new Redirect(location);};
 const auth={MANAGER_ROLES:['ADMIN','MANAGER'],getCurrentUser:async()=>{events.push('current');return current;}};
 const exports=evaluate('app/tasks/voice-review/page.tsx',{'react/jsx-runtime':runtime,'next/link':{default:link,__esModule:true},'@/components/app-shell':{default:({children}:Data)=>React.createElement('main',null,children as React.ReactNode),__esModule:true},
  '@/lib/auth':auth,'next/navigation':{redirect},'@/lib/db':{db},'@/lib/recorded-voice-task-review-destination':voiceDestination,'@/lib/recorded-voice-task-review-native':{loadNativeRecordedVoiceTaskReview:async(id:unknown)=>{events.push('voice-source');assert.equal(id,ID);if(options.sourceError)throw options.sourceError;return Object.hasOwn(options,'source')?options.source:voice();}},
  '@/lib/recorded-voice-task-submission-reference':voiceReferences,'@/lib/task-submission-receipt':receipts,'../review/submission-receipt':{default:Receipt,__esModule:true},'../review/task-review-form':{default:Form,__esModule:true},'./original-audio':{default:OriginalAudio,__esModule:true}});
 const Page=exports.default as (props:{searchParams:Promise<Data>})=>Promise<React.ReactNode>;
 return{events,reads,peopleQueries,departmentQueries,forms,db,auth,redirect,get forbidden(){return forbidden;},load:(query:Data={source:ID})=>Page({searchParams:Promise.resolve(query)}),async render(query:Data={source:ID}){return renderToStaticMarkup(await Page({searchParams:Promise.resolve(query)}));}};
}
function noEditor(f:ReturnType<typeof page>,html:string){assert.equal(f.forms.length,0);assert.equal(f.peopleQueries.length+f.departmentQueries.length,0);assert.doesNotMatch(html,/<form|Assign task|Asignar tarea/);assert.equal(f.forbidden,0);}
test('voice destination is a third closed login path and never changes typed or Supply source permissions',()=>{
 const canonical=voiceDestination.canonicalRecordedVoiceTaskReviewDestination;
 assert.equal(canonical(INITIAL),INITIAL);assert.equal(canonical('/tasks/voice-review?mode=status&source='+ID.toUpperCase()),STATUS);assert.equal(loginDestination(STATUS),STATUS);
 assert.equal(typedDestination.canonicalTaskReviewDestination(INITIAL),'/');assert.equal(canonical('/tasks/review?source='+ID),'/');assert.equal(loginDestination('/tasks/review?source='+ID),'/tasks/review?source='+ID);assert.equal(loginDestination('/inventory/new?lang=es'),'/inventory/new?lang=es');
 for(const value of [null,{},[INITIAL],'/tasks/voice-review','/tasks/voice-review/?source='+ID,'/tasks/%76oice-review?source='+ID,INITIAL+'#x',INITIAL+'&',INITIAL+'&source='+ID,INITIAL+'&mode=edit',INITIAL+'&mode=status&mode=status',INITIAL+'&lang=es',INITIAL+'&sourceKind=typed',INITIAL+'&evidenceId='+EVIDENCE,'https://wildwolf-team.vercel.app'+INITIAL,'//wildwolf-team.vercel.app'+INITIAL]){
  assert.equal(canonical(value),'/');assert.equal(loginDestination(value),'/');
 }
});
test('invalid voice page query has no route source/Task work and native current manager gate precedes source',async()=>{
 for(const query of [{},{source:[ID]},{source:'bad'},{source:ID,mode:['status']},{source:ID,sourceKind:'typed'},{source:ID,lang:'es'}]){
  const f=page(),html=await f.render(query);assert.match(html,/review link is invalid/);assert.deepEqual(f.events,[]);assert.equal(f.reads.length,0);noEditor(f,html);
 }
 for(const user of [null,{id:ACTOR,role:'MANAGER',active:false}]){
  const f=page({user});await redirected(f.load({source:ID.toUpperCase(),mode:'status'}),'/login?next='+encodeURIComponent(STATUS));assert.equal(f.reads.length,0);assert.equal(f.events.includes('voice-source'),false);
 }
 const employee=page({user:{id:ACTOR,role:'EMPLOYEE',active:true}});await redirected(employee.load(),'/');assert.deepEqual(employee.events,['current','redirect:/']);
});
test('voice page source type/actor/request mismatch or auth failure cannot reveal transcript or offer fallback',async()=>{
 const wrongId=structuredClone(voice()) as unknown as Data;(wrongId.source as Data).chatRequestId=OTHER;
 for(const source of [null,typed(),voice('other-manager'),wrongId,{...voice(),creationEnabled:true}]){
  const f=page({source}),html=await f.render();assert.match(html,/no está disponible|unavailable/);assert.doesNotMatch(html,/Exact ASR|audio\/wav|<form/);assert.equal(f.reads.length,0);noEditor(f,html);
 }
 const failure=new Redirect('/login'),f=page({sourceError:failure});await assert.rejects(f.load(),error=>error===failure);assert.equal(f.reads.length,0);
});
test('voice initial page renders exact escaped machine ASR/audio reference separately from blank manager editor',async()=>{
 for(const preferredLang of ['EN','ES']){
  const f=page({user:{id:ACTOR,role:'ADMIN',active:true,preferredLang}}),html=await f.render({source:ID.toUpperCase()});
  assert.deepEqual(f.events,['current','voice-source','receipt','people','departments']);assert.deepEqual(f.reads,[{where:{aiChatRequestId:ID},select:SELECT}]);
  assert.deepEqual(f.peopleQueries,[{where:{active:true},orderBy:{name:'asc'},select:{id:true,name:true}}]);assert.deepEqual(f.departmentQueries,[{orderBy:{name:'asc'},select:{id:true,name:true}}]);
  assert.deepEqual(Object.keys(f.forms[0]).sort(),['sourceKind','actorId','sourceId','sourceHash','language','people','departments'].sort());assert.equal(f.forms[0].sourceHash,voice().source.transcript.sha256);assert.equal(f.forms[0].sourceKind,'recorded_voice');assert.equal(f.forms[0].language,preferredLang==='ES'?'es':'en');
  assert.deepEqual(f.forms[0].people,[{id:PERSON,name:'Person <raw>'}]);assert.deepEqual(f.forms[0].departments,[{id:DEPT,name:'Department <raw>'}]);
  assert.ok(html.includes(preferredLang==='ES'?'Transcripción original guardada':'Saved original transcript'));assert.match(html,/Exact ASR &lt;script&gt;untrusted\(\)&lt;\/script&gt; &amp; español/);assert.match(html,/puede contener errores|may contain errors/);
  assert.ok(html.includes(EVIDENCE));assert.ok(html.includes(sha('synthetic previously retained original')));assert.match(html,/audio\/wav/);
  assert.match(html,/<input[^>]*name="title"[^>]*value=""/);assert.match(html,/<textarea[^>]*name="details"[^>]*><\/textarea>/);assert.match(html,/<option value="" disabled="" selected=""/);
  assert.ok(html.includes(preferredLang==='ES'?'Cargar la grabación original guardada':'Load saved original recording'));
  assert.doesNotMatch(html,/<audio|<video|op=media|<script>|NEVER-RETURN|sourceHash|sessionHash/);assert.equal(f.forbidden,0);
 }
});
test('submitted/unavailable/status-null voice pages have no editor/options or Save and show only actual saved fields/status',async()=>{
 for(const options of [{record:row()},{record:row({status:'DONE',completedAt:null})},{record:row({assignedById:'other-manager'})},{record:undefined},{taskError:Error('Private Task query failure')}] as PageOptions[])for(const status of [false,true]){
  const f=page(options),html=await f.render({source:ID,...(status?{mode:'status'}:{})});noEditor(f,html);assert.equal(f.reads.length,1);assert.ok(html.includes(STATUS.replace('&','&amp;')));assert.doesNotMatch(html,/Private Task query failure/);
 }
 const absent=page(),html=await absent.render({source:ID,mode:'status'});noEditor(absent,html);assert.match(html,/No se encontró una tarea guardada/);
 const done=page({record:row({status:'DONE',completedAt:null})}),savedHtml=await done.render();assert.match(savedHtml,/Saved manager &lt;edited&gt; title/);assert.match(savedHtml,/Fecha de finalización desconocida/);assert.match(savedHtml,/No se especifica en el registro actual/);
});
test('voice option failure before effects permits only initial GET and current login continuation stays closed',async()=>{
 const failed=page({optionError:Error('Private options failure')}),html=await failed.render();assert.match(html,/opciones de destinatario/);assert.doesNotMatch(html,/<form|Private options failure/);assert.ok(html.includes('href="'+INITIAL+'"'));
 for(const active of [false,true]){
  const f=page({user:active?{id:ACTOR,role:'MANAGER',active:true}:null});
  const exports=evaluate('app/login/page.tsx',{'react/jsx-runtime':runtime,'next/link':{default:link,__esModule:true},'next/image':{default:(p:Data)=>React.createElement('img',p),__esModule:true},
   '@/lib/auth':f.auth,'@/lib/db':{db:f.db},'next/navigation':{redirect:f.redirect},'@/lib/login-destination':{loginDestination},
   './login-form':{default:(p:Data)=>{assert.equal(p.returnTo,STATUS);assert.deepEqual(p.users,[{id:PERSON,name:'Person <raw>'}]);return React.createElement('form',{'data-native-selector':'true'});},__esModule:true}});
  const Login=exports.default as (p:{searchParams:Promise<Data>})=>Promise<React.ReactNode>;
  if(active){await redirected(Login({searchParams:Promise.resolve({next:STATUS})}),STATUS);assert.equal(f.peopleQueries.length,0);}
  else assert.match(renderToStaticMarkup(await Login({searchParams:Promise.resolve({next:STATUS})})),/data-native-selector="true"/);
 }
});
