import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {buildTaskReview,type TaskReview} from '../lib/task-review';
import * as receiptModule from '../lib/task-submission-receipt';
import * as destinationModule from '../lib/task-review-destination';
import * as voiceDestinationModule from '../lib/recorded-voice-task-review-destination';
import {canonicalTaskReviewDestination} from '../lib/task-review-destination';
import {loginDestination} from '../lib/login-destination';
type Data=Record<string,unknown>;
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',ACTOR='manager-a',DATE='2026-12-15T13:00:00.000Z';
const ORIGINAL='  <script>untrusted()</script> original & español 😀  ',INITIAL='/tasks/review?source='+ID,STATUS=INITIAL+'&mode=status';
const SELECT={title:true,details:true,assignedToId:true,departmentId:true,status:true,createdAt:true,completedAt:true,assignedById:true,aiChatRequestId:true};
function review(actor=ACTOR):TaskReview{return buildTaskReview({source:{id:ID,actor_id:actor,entity_type:'general',entity_id:'warehouse',message:ORIGINAL,state:'complete',is_test:false,created_at:DATE},callerBinding:{requestId:ID,actorId:actor,mode:'copy_capable',hasVoiceSource:false},hasVoiceReservation:false,hasLiveDelegation:false},{id:actor,role:'MANAGER',active:true,preferredLang:'ES'});}
function row(changes:Data={}):Data{return{title:'Saved <edited> & title',details:'Exact saved details',assignedToId:null,departmentId:null,status:'OPEN',createdAt:new Date(DATE),completedAt:null,assignedById:ACTOR,aiChatRequestId:ID,...changes};}
const from=createRequire(import.meta.url),ts=from('typescript') as typeof import('typescript');
function evaluate(path:string,mocks:Record<string,unknown>){
 const file=fileURLToPath(new URL('../'+path,import.meta.url)),code=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,loaded={exports:{} as Record<string,unknown>};
 const run=vm.runInThisContext('(function(module,exports,require){'+code+'})',{filename:file}) as (loaded:unknown,exports:unknown,require:(name:string)=>unknown)=>void;
 run(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Forbidden real dependency '+name);return mocks[name];});return loaded.exports;
}
const oldFetch=globalThis.fetch;let network=0;globalThis.fetch=async()=>{network++;throw Error('No Task review transport');};after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});

const link=(props:Data)=>React.createElement('a',props);
const receiptExports=evaluate('app/tasks/review/submission-receipt.tsx',{'react/jsx-runtime':from('react/jsx-runtime'),'next/link':{default:link,__esModule:true}});
const Receipt=receiptExports.default as (props:{receipt:unknown;language:'en'|'es'})=>React.ReactElement;
function saved(changes:Data={}){const result=receiptModule.buildTaskSubmissionReceipt(review(),row(changes));assert.ok(result.kind==='submitted');return result.receipt;}
class Redirect extends Error{constructor(readonly location:string){super('Synthetic redirect '+location);}}
async function redirected(pending:Promise<unknown>,location:string){await assert.rejects(pending,error=>error instanceof Redirect&&error.location===location);}

test('closed Task destination canonicalizes only source/status and login retains either native Task or existing Supply',()=>{
 assert.equal(canonicalTaskReviewDestination(INITIAL),INITIAL);assert.equal(canonicalTaskReviewDestination(STATUS),STATUS);
 assert.equal(canonicalTaskReviewDestination('/tasks/review?mode=status&source='+ID.toUpperCase()),STATUS);
 assert.equal(loginDestination(STATUS),STATUS);assert.equal(loginDestination('/inventory/new?lang=es&aiDraft='+ID.toUpperCase()),'/inventory/new?aiDraft='+ID+'&lang=es');
 for(const value of [null,undefined,{},[INITIAL],'/tasks/review','/tasks/review?','/tasks/review/?source='+ID,'/tasks/%72eview?source='+ID,'https://wildwolf-team.vercel.app'+INITIAL,'//wildwolf-team.vercel.app'+INITIAL,INITIAL+'#x',INITIAL+'&',INITIAL+'&source='+ID,INITIAL+'&mode=status&mode=status',INITIAL+'&mode=',INITIAL+'&mode=edit',INITIAL+'&lang=es',INITIAL+'&actorId='+ACTOR,INITIAL+'&title=Injected','/tasks/review?source='+ID+'\n','/tasks/review?source=bad',INITIAL+'x'.repeat(513)]){
  assert.equal(canonicalTaskReviewDestination(value),'/',String(value));assert.equal(loginDestination(value),'/');
 }
 assert.equal(loginDestination('/inventory/new?lang=es&lang=en'),'/');
});
test('thin async action passes unknown input/source unchanged and preserves service return and auth errors',async()=>{
 let calls=0,traps=0;const source=new Proxy({}, {get(){traps++;throw Error('Source trap');}}),input=new Proxy({}, {get(){traps++;throw Error('Input trap');},ownKeys(){traps++;throw Error('Input keys');}});
 const result=Object.freeze({kind:'unavailable'}),exports=evaluate('lib/actions/task-source.ts',{'@/lib/task-source-submission':{submitNativeTaskSource:async(id:unknown,value:unknown)=>{calls++;assert.equal(id,source);assert.equal(value,input);return result;}}});
 assert.deepEqual(Object.keys(exports).sort(),['submitTaskSourceReviewAction','submitRecordedVoiceTaskSourceReviewAction'].sort());assert.equal((exports.submitRecordedVoiceTaskSourceReviewAction as (id:unknown,input:unknown)=>Promise<unknown>).constructor.name,'AsyncFunction');const action=exports.submitTaskSourceReviewAction as (id:unknown,input:unknown)=>Promise<unknown>;
 assert.equal(action.constructor.name,'AsyncFunction');assert.equal(await action(source,input),result);assert.equal(calls,1);assert.equal(traps,0);
 const denied=new Redirect('/login'),failing=evaluate('lib/actions/task-source.ts',{'@/lib/task-source-submission':{submitNativeTaskSource:async()=>{throw denied;}}});
 await assert.rejects((failing.submitTaskSourceReviewAction as typeof action)(ID,input),error=>error===denied);assert.equal(traps,0);
});
test('actual saved receipt shows exact escaped fields/status/UTC dates and target slots without names or completer inference',()=>{
 for(const language of ['en','es'] as const)for(const status of ['OPEN','DONE'])for(const target of [{assignedToId:null,departmentId:null},{assignedToId:'person-secret-id',departmentId:null},{assignedToId:null,departmentId:'department-secret-id'}]){
  const receipt=saved({...target,status,completedAt:null,title:'Saved <script>title()</script>',details:'Saved <img src=x> & details'}),html=renderToStaticMarkup(React.createElement(Receipt,{receipt,language}));
  assert.match(html,/Saved &lt;script&gt;title\(\)&lt;\/script&gt;/);assert.match(html,/Saved &lt;img src=x&gt; &amp; details/);assert.doesNotMatch(html,/<script>|<img src=x|person-secret-id|department-secret-id|completedBy|notification delivered|notified/);
  assert.ok(html.includes(status==='DONE'?'/tasks?status=done':'/tasks?status=open'));assert.match(html,/2026-12-15 13:00:00.000 UTC/);
  if(status==='DONE')assert.match(html,language==='es'?/Fecha de finalización desconocida/:/Completion date unknown/);
  if(target.assignedToId===null&&target.departmentId===null)assert.match(html,language==='es'?/No se especifica en el registro actual/:/Not specified in the current record/);
 }
 const done=renderToStaticMarkup(React.createElement(Receipt,{receipt:saved({status:'DONE',completedAt:new Date('2026-12-16T14:01:02.003Z'),details:null}),language:'en'}));
 assert.match(done,/2026-12-16 14:01:02.003 UTC/);assert.doesNotMatch(done,/Saved details/);
});

type PageOptions={user?:unknown;source?:unknown;sourceError?:Error;record?:unknown;taskError?:Error;optionError?:Error;people?:Data[];departments?:Data[]};
function pageFixture(options:PageOptions={}){
 const events:string[]=[],tasks:unknown[]=[],peopleQueries:unknown[]=[],departmentQueries:unknown[]=[],forms:Data[]=[];
 let forbidden=0;
 const fail=(key:PropertyKey):never=>{forbidden++;throw Error('Forbidden DB capability '+String(key));};
 const strict=(values:Data)=>new Proxy(values,{get(target,key){return typeof key==='string'&&Object.hasOwn(target,key)?target[key]:fail(key);}});
 const user=Object.hasOwn(options,'user')?options.user:{id:ACTOR,active:true,role:'MANAGER',preferredLang:'ES',privateField:'Do not serialize'};
 const db=strict({task:strict({findUnique:async(args:unknown)=>{events.push('receipt');tasks.push(structuredClone(args));if(options.taskError)throw options.taskError;return Object.hasOwn(options,'record')?options.record:null;}}),
  user:strict({findMany:async(args:unknown)=>{events.push('people');peopleQueries.push(structuredClone(args));if(options.optionError)throw options.optionError;return options.people??[{id:'person-a',name:'Person <raw>',private:'not serialized'}];}}),
  department:strict({findMany:async(args:unknown)=>{events.push('departments');departmentQueries.push(structuredClone(args));if(options.optionError)throw options.optionError;return options.departments??[{id:'department-a',name:'Department <raw>',private:'not serialized'}];}})});
 const runtime=from('react/jsx-runtime'),redirect=(location:string):never=>{events.push('redirect:'+location);throw new Redirect(location);};
 const formExports=evaluate('app/tasks/review/task-review-form.tsx',{react:React,'react/jsx-runtime':runtime,'@/lib/actions/task-draft':{prepareTaskSourceDraftAction:()=>assert.fail('No draft preparation on page load'),prepareRecordedVoiceTaskSourceDraftAction:()=>assert.fail('No voice draft preparation on page load')},'@/lib/actions/task-source':{submitTaskSourceReviewAction:()=>assert.fail('No action on SSR'),submitRecordedVoiceTaskSourceReviewAction:()=>assert.fail('No voice action on SSR')},'@/lib/task-review-destination':destinationModule,'@/lib/recorded-voice-task-review-destination':voiceDestinationModule,'./submission-receipt':{default:Receipt,__esModule:true}});
 const ActualForm=formExports.default as (props:Data)=>React.ReactElement;
 const Form=(props:Data)=>{forms.push(props);return React.createElement(ActualForm,props);};
 const auth={MANAGER_ROLES:['ADMIN','MANAGER'],getCurrentUser:async()=>{events.push('current');return user;}};
 const exports=evaluate('app/tasks/review/page.tsx',{'react/jsx-runtime':runtime,'next/link':{default:link,__esModule:true},'@/components/app-shell':{default:({children}:Data)=>React.createElement('main',null,children as React.ReactNode),__esModule:true},'@/lib/auth':auth,'next/navigation':{redirect},'@/lib/db':{db},
  '@/lib/task-review-destination':destinationModule,'@/lib/task-review-native':{loadNativeTaskReview:async(id:unknown)=>{events.push('source');assert.equal(id,ID);if(options.sourceError)throw options.sourceError;return Object.hasOwn(options,'source')?options.source:review();}},
  '@/lib/task-submission-receipt':receiptModule,'./submission-receipt':{default:Receipt,__esModule:true},'./task-review-form':{default:Form,__esModule:true}});
 const Page=exports.default as (props:{searchParams:Promise<Data>})=>Promise<React.ReactNode>;
 return {events,tasks,peopleQueries,departmentQueries,forms,auth,db,redirect,get forbidden(){return forbidden;},
  load:(query:Data={source:ID})=>Page({searchParams:Promise.resolve(query)}),
  async render(query:Data={source:ID}){return renderToStaticMarkup(await Page({searchParams:Promise.resolve(query)}));},
 };
}
function noOptions(f:ReturnType<typeof pageFixture>){assert.equal(f.peopleQueries.length,0);assert.equal(f.departmentQueries.length,0);assert.equal(f.forms.length,0);assert.equal(f.forbidden,0);}
test('invalid route queries stop before route user/source/Task reads or editor',async()=>{
 for(const query of [{},{source:[ID]},{source:'bad'},{source:ID,mode:['status']},{source:ID,lang:'es'},{source:ID,mode:'edit'},{source:ID,actorId:ACTOR}]){
  const f=pageFixture(),html=await f.render(query);assert.match(html,/review link is invalid/);assert.deepEqual(f.events,[]);assert.equal(f.tasks.length,0);noOptions(f);assert.doesNotMatch(html,/<form/);
 }
});
test('anonymous/inactive navigation preserves canonical Task login while employee gate blocks before source',async()=>{
 for(const user of [null,{id:ACTOR,active:false,role:'MANAGER'}]){
  const f=pageFixture({user});await redirected(f.load({source:ID.toUpperCase(),mode:'status'}),'/login?next='+encodeURIComponent(STATUS));assert.equal(f.tasks.length,0);noOptions(f);assert.deepEqual(f.events,['current','redirect:/login?next='+encodeURIComponent(STATUS)]);
 }
 const f=pageFixture({user:{id:ACTOR,active:true,role:'EMPLOYEE',preferredLang:'ES'}});await redirected(f.load(),'/');assert.deepEqual(f.events,['current','redirect:/']);noOptions(f);
});
test('actual login accepts fixed Task continuation for active users and retains selector without autoidentity for anonymous',async()=>{
 for(const active of [false,true]){
  const f=pageFixture({user:active?{id:ACTOR,active:true,role:'MANAGER'}:null});
  const exports=evaluate('app/login/page.tsx',{'react/jsx-runtime':from('react/jsx-runtime'),'next/link':{default:link,__esModule:true},'next/image':{default:(p:Data)=>React.createElement('img',p),__esModule:true},'@/lib/auth':f.auth,'@/lib/db':{db:f.db},'next/navigation':{redirect:f.redirect},'@/lib/login-destination':{loginDestination},
   './login-form':{default:(p:Data)=>{assert.equal(p.returnTo,STATUS);assert.deepEqual(p.users,[{id:'person-a',name:'Person <raw>'}]);return React.createElement('form',{'data-selector':'true'});},__esModule:true}});
  const Page=exports.default as (p:{searchParams:Promise<Data>})=>Promise<React.ReactNode>;
  if(active){await redirected(Page({searchParams:Promise.resolve({next:STATUS})}),STATUS);assert.equal(f.peopleQueries.length,0);}
  else {assert.match(renderToStaticMarkup(await Page({searchParams:Promise.resolve({next:STATUS})})),/data-selector="true"/);assert.equal(f.peopleQueries.length,1);}
 }
});
test('source null/crossactor/malformed is unavailable before Task read; native auth/source exceptions propagate',async()=>{
 for(const source of [null,review('other-manager'),{...review(),creationEnabled:true}]){
  const f=pageFixture({source}),html=await f.render();assert.match(html,/no está disponible|unavailable/);assert.doesNotMatch(html,/untrusted\(\)|<form/);assert.equal(f.tasks.length,0);noOptions(f);
 }
 for(const failure of [new Redirect('/login'),Error('Native source unavailable')]){
  const f=pageFixture({sourceError:failure});await assert.rejects(f.load(),error=>error===failure);assert.equal(f.tasks.length,0);noOptions(f);
 }
});
test('initial verified null renders actual blank editor after exact receipt query and projects minimal native options',async()=>{
 for(const language of ['EN','ES']){
  const f=pageFixture({user:{id:ACTOR,active:true,role:'ADMIN',preferredLang:language}}),html=await f.render({source:ID.toUpperCase()});
  assert.deepEqual(f.events,['current','source','receipt','people','departments']);assert.deepEqual(f.tasks,[{where:{aiChatRequestId:ID},select:SELECT}]);
  assert.deepEqual(f.peopleQueries,[{where:{active:true},orderBy:{name:'asc'},select:{id:true,name:true}}]);assert.deepEqual(f.departmentQueries,[{orderBy:{name:'asc'},select:{id:true,name:true}}]);
  assert.deepEqual(Object.keys(f.forms[0]).sort(),['actorId','sourceId','sourceHash','language','people','departments'].sort());assert.equal(f.forms[0].sourceHash,review().source.originalTextSha256);assert.deepEqual(f.forms[0].people,[{id:'person-a',name:'Person <raw>'}]);assert.deepEqual(f.forms[0].departments,[{id:'department-a',name:'Department <raw>'}]);
  assert.equal(f.forms[0].language,language==='ES'?'es':'en');assert.equal(f.forms[0].actorId,ACTOR);assert.equal(f.forms[0].sourceId,ID);
  assert.match(html,/&lt;script&gt;untrusted\(\)&lt;\/script&gt; original &amp; español/);assert.doesNotMatch(html,/<script>|privateField|Do not serialize/);
  assert.match(html,/<input[^>]*name="title"[^>]*value=""/);assert.match(html,/<textarea[^>]*name="details"[^>]*><\/textarea>/);
  assert.match(html,/<option value="" disabled="" selected=""/);assert.ok(html.includes(language==='ES'?'Asignar tarea':'Assign task'));assert.equal(f.forbidden,0);
 }
});
test('submitted receipt, unavailable and status-null views never load options or show editor/Save',async()=>{
 const scenarios:PageOptions[]=[{record:row()},{record:row({status:'DONE',completedAt:null})},{record:row({assignedById:'other-manager'})},{record:undefined},{taskError:Error('Private Task read failed')}];
 for(const options of scenarios)for(const mode of [undefined,'status']){
  const f=pageFixture(options),html=await f.render({source:ID,...(mode?{mode}:{})});noOptions(f);assert.equal(f.tasks.length,1);assert.doesNotMatch(html,/<form|Asignar tarea|Assign task/);assert.ok(html.includes(STATUS.replace('&','&amp;')));assert.doesNotMatch(html,/Private Task read failed/);
  if(options.record&&!(options.record as Data).assignedById?.toString().includes('other'))assert.match(html,/Saved &lt;edited&gt; &amp; title/);
 }
 const absent=pageFixture(),html=await absent.render({source:ID,mode:'status'});assert.match(html,/No se encontró una tarea guardada/);noOptions(absent);assert.doesNotMatch(html,/<form/);
});
test('option query failures before submission permit only a fresh initial GET with no editor or action',async()=>{
 const f=pageFixture({optionError:Error('Private option failure')}),html=await f.render();
 assert.match(html,/opciones de destinatario/);assert.match(html,/href="\/tasks\/review\?source=/);assert.doesNotMatch(html,/<form|Private option failure/);assert.equal(f.forms.length,0);assert.equal(f.tasks.length,1);assert.equal(f.forbidden,0);
});
