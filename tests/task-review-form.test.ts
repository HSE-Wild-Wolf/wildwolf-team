import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as destination from '../lib/task-review-destination';
import * as voiceDestination from '../lib/recorded-voice-task-review-destination';
type Data=Record<string,unknown>;
type Props={actorId:string;sourceId:string;people:Array<{id:string;name:string}>;departments:Array<{id:string;name:string}>;language:'en'|'es';sourceKind?:'typed'|'recorded_voice';sourceHash?:string};
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',OTHER='2d5759b7-f23c-43a2-8574-f45becf4316b',ACTOR='manager-a',PERSON='person-a',DEPT='department-a',DATE='2026-12-15T13:00:00.000Z';
const INITIAL='/tasks/review?source='+ID,STATUS=INITIAL+'&mode=status';
const props=(changes:Partial<Props>={}):Props=>({actorId:ACTOR,sourceId:ID,people:[{id:PERSON,name:'Person <script>raw()</script>'}],departments:[{id:DEPT,name:'Department <b>raw</b>'}],language:'en',...changes});
const saved=(changes:Data={})=>({kind:'submitted',receipt:{title:'Actually saved <title>',details:'Saved & details',assignedToId:null,departmentId:null,status:'OPEN',createdAt:DATE,completedAt:null,...changes}});
const from=createRequire(import.meta.url),ts=from('typescript') as typeof import('typescript');
function evaluate(path:string,mocks:Record<string,unknown>,windowMock:unknown){
 const file=fileURLToPath(new URL('../'+path,import.meta.url)),code=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,loaded={exports:{} as Record<string,unknown>};
 const run=vm.runInThisContext('(function(module,exports,require,window){'+code+'})',{filename:file}) as (loaded:unknown,exports:unknown,require:(name:string)=>unknown,windowMock:unknown)=>void;
 run(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Forbidden real dependency '+name);return mocks[name];},windowMock);return loaded.exports;
}
function all(tree:React.ReactNode):React.ReactElement<Data>[]{
 if(Array.isArray(tree))return tree.flatMap(all);
 if(!React.isValidElement<Data>(tree))return [];
 return [tree,...all(tree.props.children as React.ReactNode)];
}
type Effect={deps:unknown[];cleanup?:()=>void};
type Instance={slots:unknown[];effects:Map<number,Effect>;queue:Array<()=>void>;cursor:number;pending:boolean};
const instance=():Instance=>({slots:[],effects:new Map(),queue:[],cursor:0,pending:false});
// Controlled hook fixture executes actual component callbacks, dependency checks,
// ref lock and cleanup. It does not prove browser hydration, DOM native validity,
// React scheduling/concurrency, history persistence across real reloads or HTTP.
function fixture(initial:Props=props(),options:{historyError?:boolean}={}){
 let active=instance(),current=initial,key:unknown=null,tree:React.ReactNode,mounted=true,prevented=0;
 const draftCalls:Array<{kind:string;id:unknown}>=[];
 const events:string[]=[],history:string[]=[],calls:Array<{id:unknown;input:unknown}>=[],actionKinds:string[]=[],work:Array<Promise<unknown>>=[];
 const waiting:Array<{resolve:(value:unknown)=>void;reject:(error:unknown)=>void}>=[];
 const api={
  useState:(initialValue:unknown)=>{const own=active,index=own.cursor++;if(!Object.hasOwn(own.slots,index))own.slots[index]=typeof initialValue==='function'?(initialValue as ()=>unknown)():initialValue;
   return [own.slots[index],(value:unknown)=>{own.slots[index]=typeof value==='function'?(value as (prior:unknown)=>unknown)(own.slots[index]):value;}];},
  useRef:(value:unknown)=>{const own=active,index=own.cursor++;if(!Object.hasOwn(own.slots,index))own.slots[index]={current:value};return own.slots[index];},
  useEffect:(callback:()=>void|(()=>void),deps:unknown[])=>{const own=active,index=own.cursor++,prior=own.effects.get(index);if(!prior||prior.deps.length!==deps.length||prior.deps.some((v,n)=>!Object.is(v,deps[n]))){own.queue.push(()=>{prior?.cleanup?.();const cleanup=callback();own.effects.set(index,{deps:[...deps],...(typeof cleanup==='function'?{cleanup}:{})});});}},
  useTransition:()=>{const own=active;own.cursor++;return[own.pending,(callback:()=>unknown)=>{events.push('transition');own.pending=true;const promise=Promise.resolve(callback()).finally(()=>{own.pending=false;});work.push(promise);}];},
 };
 const location={pathname:initial.sourceKind==='recorded_voice'?'/tasks/voice-review':'/tasks/review',search:'?source='+initial.sourceId};
 const navigate=(url:string)=>{const parsed=new URL(url,'https://local.invalid');location.pathname=parsed.pathname;location.search=parsed.search;};
 const windowMock={location,history:{replaceState:(_state:unknown,_title:string,url:string)=>{events.push('history:'+url);if(options.historyError)throw Error('Synthetic history unavailable');history.push(url);navigate(url);}}};
 const runtime=from('react/jsx-runtime'),link=(p:Data)=>React.createElement('a',p);
 const receipt=evaluate('app/tasks/review/submission-receipt.tsx',{'react/jsx-runtime':runtime,'next/link':{default:link,__esModule:true}},windowMock).default;
 const invoke=(kind:string,id:unknown,input:unknown)=>{events.push('action');actionKinds.push(kind);calls.push({id,input});return new Promise<unknown>((resolve,reject)=>waiting.push({resolve,reject}));};
 const invokeDraft=(kind:string,id:unknown)=>{events.push('draft');draftCalls.push({kind,id});return new Promise<unknown>((resolve,reject)=>waiting.push({resolve,reject}));};
 const exports=evaluate('app/tasks/review/task-review-form.tsx',{react:api,'react/jsx-runtime':runtime,'@/lib/task-review-destination':destination,'@/lib/recorded-voice-task-review-destination':voiceDestination,'./submission-receipt':{default:receipt,__esModule:true},
  '@/lib/actions/task-source':{submitTaskSourceReviewAction:(id:unknown,input:unknown)=>invoke('typed',id,input),submitRecordedVoiceTaskSourceReviewAction:(id:unknown,input:unknown)=>invoke('recorded_voice',id,input)},'@/lib/actions/task-draft':{prepareTaskSourceDraftAction:(id:unknown)=>invokeDraft('typed',id),prepareRecordedVoiceTaskSourceDraftAction:(id:unknown)=>invokeDraft('recorded_voice',id)}},windowMock);
 const Component=exports.default as (p:Props)=>React.ReactElement;
 function cleanup(){for(const effect of active.effects.values())effect.cleanup?.();active.queue=[];}
 function paint(next:Props=current){mounted=true;current=next;active.cursor=0;const outer=Component(current);
  if(typeof outer.type==='function'){
   if(outer.key!==key){cleanup();active=instance();key=outer.key;}active.cursor=0;
   tree=(outer.type as (p:unknown)=>React.ReactNode)(outer.props);
  }else{if(key!==null){cleanup();active=instance();key=null;}tree=outer;}
  for(const effect of active.queue.splice(0))effect();return tree;
 }
 function node(name:string){const found=all(tree).find(n=>n.props.name===name);assert.ok(found,'Expected actual field '+name);return found;}
 function form(){return all(tree).find(n=>n.type==='form');}
 function submit(){const found=form();if(!found)return false;const handler=found.props.onSubmit as (event:unknown)=>void;handler({preventDefault(){prevented++;}});return true;}
 function edit(name:string,value:string){const field=node(name),target={value};(field.props.onChange as (event:unknown)=>void)({target,currentTarget:target});paint();}
 paint();
 return{events,history,calls,actionKinds,draftCalls,prepare(){const button=all(tree).find(n=>n.props['data-task-draft']==='prepare');assert.ok(button,'Expected explicit prepare control');(button.props.onClick as ()=>void)();paint();},navigate,get tree(){return tree;},get prevented(){return prevented;},node,form,paint,submit,edit,unmount:()=>{cleanup();mounted=false;},html:()=>renderToStaticMarkup(tree),
  async resolve(value:unknown,index=0){assert.ok(waiting[index]);waiting.splice(index,1)[0].resolve(value);await work.splice(index,1)[0];if(mounted)paint();},
  async reject(error:unknown,index=0){assert.ok(waiting[index]);waiting.splice(index,1)[0].reject(error);await work.splice(index,1)[0];if(mounted)paint();},
  ready(){edit('title','Edited <title>');edit('details','Edited details');edit('target','everyone');},
 };
}
const oldFetch=globalThis.fetch;let network=0;globalThis.fetch=async()=>{network++;throw Error('No Task form transport');};after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});

test('actual editor begins blank/unchosen in both languages, with canonical required controls and no automatic action',()=>{
 for(const language of ['en','es'] as const){
  const f=fixture(props({language}));assert.equal(f.node('title').props.value,'');assert.equal(f.node('details').props.value,'');assert.equal(f.node('target').props.value,'');
  assert.equal(f.node('title').props.required,true);assert.equal(f.node('title').props.maxLength,200);assert.equal(f.node('details').props.maxLength,2000);assert.equal(f.node('target').props.required,true);
  assert.deepEqual(all(f.node('target')).filter(n=>n.type==='option').map(n=>n.props.value),['','everyone','person','department']);
  assert.equal(f.form()!.props.method,'post');assert.equal(f.form()!.props.action,undefined);assert.equal(f.form()!.props.formAction,undefined);assert.equal(f.calls.length,0);assert.deepEqual(f.history,[]);
  assert.ok(f.html().includes(language==='es'?'Asignar tarea':'Assign task'));
 }
});
test('person/department controls keep exact escaped names and IDs; changing target clears stale selections',async()=>{
 const f=fixture();f.ready();f.edit('target','person');assert.equal(f.node('assignedToId').props.required,true);assert.match(f.html(),/Person &lt;script&gt;raw\(\)&lt;\/script&gt;/);
 f.edit('assignedToId',PERSON);f.edit('target','department');assert.equal(f.node('departmentId').props.value,'');assert.match(f.html(),/Department &lt;b&gt;raw&lt;\/b&gt;/);f.edit('departmentId',DEPT);
 f.submit();assert.deepEqual(f.calls,[{id:ID,input:{title:'Edited <title>',details:'Edited details',target:'department',assignedToId:null,departmentId:DEPT}}]);
 await f.resolve({kind:'invalid',code:'department_unavailable'});f.edit('target','person');assert.equal(f.node('assignedToId').props.value,'');assert.doesNotMatch(f.html(),/<script>|<b>raw/);
});
test('synchronous lock blocks duplicate handler calls and status URL precedes transition/action',async()=>{
 const f=fixture();f.ready();const handler=f.form()!.props.onSubmit as (event:unknown)=>void;
 const event={preventDefault(){}};handler(event);handler(event);
 assert.deepEqual(f.events,['history:'+STATUS,'transition','action']);assert.equal(f.calls.length,1);f.paint();
 assert.equal(all(f.tree).find(n=>n.type==='fieldset')!.props.disabled,true);assert.equal(all(f.tree).find(n=>n.type==='button'&&n.props.type==='submit')!.props.disabled,true);
 assert.deepEqual(f.calls[0],{id:ID,input:{title:'Edited <title>',details:'Edited details',target:'everyone',assignedToId:null,departmentId:null}});
 await f.resolve({kind:'unavailable'});assert.equal(f.form(),undefined);handler(event);assert.equal(f.calls.length,1);assert.deepEqual(f.history,[STATUS]);
});
test('each closed invalid result retains edits, restores initial URL and allows only explicit corrected Save',async()=>{
 for(const code of ['invalid_input','title_required','title_too_long','details_too_long','target_required','target_conflict','person_unavailable','department_unavailable']){
  const f=fixture(props({language:'es'}));f.ready();f.submit();await f.resolve({kind:'invalid',code});
  assert.equal(f.node('title').props.value,'Edited <title>');assert.equal(f.node('details').props.value,'Edited details');assert.equal(f.node('target').props.value,'everyone');
  assert.deepEqual(f.history,[STATUS,INITIAL]);assert.equal(f.calls.length,1);assert.ok(all(f.tree).some(n=>n.props.role==='alert'));
  f.edit('title','Corrected title');f.submit();assert.equal(f.calls.length,2);assert.equal((f.calls[1].input as Data).title,'Corrected title');
  await f.resolve(saved({title:'Actually saved corrected title'}));assert.equal(f.form(),undefined);assert.match(f.html(),/Actually saved corrected title/);assert.deepEqual(f.history,[STATUS,INITIAL,STATUS]);
 }
});
test('valid serialized receipt replaces editor with exact saved fields and status-only link',async()=>{
 for(const changes of [{},{status:'DONE',completedAt:null,assignedToId:PERSON},{status:'DONE',completedAt:DATE,departmentId:DEPT}]){
  const f=fixture();f.ready();f.submit();await f.resolve(saved(changes));assert.equal(f.form(),undefined);assert.match(f.html(),/Actually saved &lt;title&gt;/);assert.doesNotMatch(f.html(),/Edited &lt;title&gt;|Assign task|notification delivered|completed by/);
  assert.deepEqual(f.history,[STATUS]);assert.equal(f.submit(),false);assert.equal(f.calls.length,1);
 }
});
test('malformed/unavailable/unknown-code responses block all POST retry and preserve escaped attempt context',async()=>{
 const cases:unknown[]=[undefined,null,{},[],{kind:'unavailable'},{kind:'invalid',code:'unknown'},{kind:'invalid',code:'title_required',extra:true},{kind:'submitted',receipt:{}},
  saved({status:'OPEN',completedAt:DATE}),saved({createdAt:'2026-02-30T00:00:00.000Z'}),saved({assignedToId:PERSON,departmentId:DEPT}),saved({title:'bad\0title'}),{...saved(),extra:'unexpected'}];
 for(const value of cases){
  const f=fixture();f.ready();f.submit();await f.resolve(value);assert.equal(f.form(),undefined);assert.match(f.html(),/saved outcome could not be verified/);assert.match(f.html(),/Edited &lt;title&gt;/);assert.equal(f.submit(),false);assert.equal(f.calls.length,1);assert.deepEqual(f.history,[STATUS]);
 }
 const f=fixture();f.ready();f.submit();await f.reject(Error('Private transport problem'));assert.equal(f.form(),undefined);assert.doesNotMatch(f.html(),/Private transport problem/);assert.match(f.html(),/Edited details/);assert.equal(f.calls.length,1);
});
test('language-only rerender preserves controlled edits; actor/source key change starts a fresh isolated editor',()=>{
 const f=fixture();f.ready();f.edit('target','person');f.edit('assignedToId',PERSON);f.paint(props({language:'es'}));
 assert.equal(f.node('title').props.value,'Edited <title>');assert.equal(f.node('assignedToId').props.value,PERSON);assert.match(f.html(),/Asignar tarea/);
 f.navigate('/tasks/review?source='+OTHER);f.paint(props({sourceId:OTHER}));assert.equal(f.node('title').props.value,'');assert.equal(f.node('target').props.value,'');
 f.edit('title','Other source edits');f.paint(props({actorId:'manager-b',sourceId:OTHER}));assert.equal(f.node('title').props.value,'');assert.equal(f.calls.length,0);assert.deepEqual(f.history,[]);
});
test('late response after actor/source cleanup cannot restore old URL or alter new editor',async()=>{
 for(const result of [{kind:'invalid',code:'title_required'},saved(),{kind:'unavailable'}]){
  const f=fixture();f.ready();f.submit();f.navigate('/tasks/review?source='+OTHER);f.paint(props({actorId:'manager-b',sourceId:OTHER,language:'es'}));f.edit('title','New owner exact edits');
  await f.resolve(result);assert.equal(f.node('title').props.value,'New owner exact edits');assert.equal(f.node('target').props.value,'');assert.deepEqual(f.history,[STATUS]);assert.equal(f.calls.length,1);
 }
 const gone=fixture();gone.ready();gone.submit();gone.unmount();await gone.resolve({kind:'invalid',code:'title_required'});assert.deepEqual(gone.history,[STATUS]);assert.equal(gone.calls.length,1);
});
test('navigation during pending response blocks recovery unlock and never rewrites current route',async()=>{
 const f=fixture();f.ready();f.submit();f.navigate('/tasks/review?source='+OTHER);await f.resolve({kind:'invalid',code:'title_required'});
 assert.equal(f.form(),undefined);assert.deepEqual(f.history,[STATUS]);assert.equal(f.calls.length,1);assert.match(f.html(),/Edited &lt;title&gt;/);
});
test('retained submit after cleanup and mounted handler on another/status route cannot dispatch or change history',()=>{
 const stale=fixture();stale.ready();const handler=stale.form()!.props.onSubmit as (event:unknown)=>void;stale.unmount();handler({preventDefault(){}});
 assert.equal(stale.calls.length,0);assert.deepEqual(stale.history,[]);
 for(const url of ['/tasks',STATUS,'/tasks/review?source='+OTHER]){
  const f=fixture();f.ready();f.navigate(url);f.submit();assert.equal(f.calls.length,0,url);assert.deepEqual(f.history,[],url);
 }
});
test('history failure prevents dispatch and leaves status-only attempted context',()=>{
 const f=fixture(props(),{historyError:true});f.ready();f.submit();f.paint();assert.equal(f.calls.length,0);assert.equal(f.form(),undefined);assert.match(f.html(),/Edited &lt;title&gt;/);assert.equal(f.submit(),false);
});


const VOICE_INITIAL='/tasks/voice-review?source='+ID,VOICE_STATUS=VOICE_INITIAL+'&mode=status';
test('recorded voice form stays blank/unchosen and binds only its fixed action and status URL before dispatch',async()=>{
 for(const language of ['en','es'] as const){
  const f=fixture(props({sourceKind:'recorded_voice',language}));assert.equal(f.node('title').props.value,'');assert.equal(f.node('details').props.value,'');assert.equal(f.node('target').props.value,'');assert.equal(f.calls.length,0);
  f.ready();f.submit();f.submit();assert.deepEqual(f.events,['history:'+VOICE_STATUS,'transition','action']);assert.deepEqual(f.actionKinds,['recorded_voice']);assert.equal(f.calls[0].id,ID);
  assert.deepEqual(f.calls[0].input,{title:'Edited <title>',details:'Edited details',target:'everyone',assignedToId:null,departmentId:null});
  await f.resolve(saved());assert.equal(f.form(),undefined);assert.deepEqual(f.history,[VOICE_STATUS]);assert.equal(f.submit(),false);
 }
});
test('known voice invalid retains exact edits and restores only voice initial URL before explicit correction',async()=>{
 const f=fixture(props({sourceKind:'recorded_voice',language:'es'}));f.ready();f.submit();await f.resolve({kind:'invalid',code:'target_required'});
 assert.equal(f.node('title').props.value,'Edited <title>');assert.equal(f.node('details').props.value,'Edited details');assert.deepEqual(f.history,[VOICE_STATUS,VOICE_INITIAL]);assert.deepEqual(f.actionKinds,['recorded_voice']);
 f.edit('target','person');f.edit('assignedToId',PERSON);f.submit();assert.deepEqual(f.actionKinds,['recorded_voice','recorded_voice']);assert.equal((f.calls[1].input as Data).assignedToId,PERSON);
 await f.resolve(saved({assignedToId:PERSON}));assert.equal(f.form(),undefined);assert.deepEqual(f.history,[VOICE_STATUS,VOICE_INITIAL,VOICE_STATUS]);
});
test('uncertain voice outcomes keep readonly attempt context and voice status only with no typed or repeated action',async()=>{
 for(const value of [{kind:'unavailable'},{kind:'invalid',code:'unrecognized'},saved({status:'OPEN',completedAt:DATE})]){
  const f=fixture(props({sourceKind:'recorded_voice'}));f.ready();f.submit();await f.resolve(value);assert.equal(f.form(),undefined);assert.match(f.html(),/Edited &lt;title&gt;/);assert.ok(f.html().includes(VOICE_STATUS.replace('&','&amp;')));assert.equal(f.submit(),false);assert.deepEqual(f.actionKinds,['recorded_voice']);assert.deepEqual(f.history,[VOICE_STATUS]);
 }
 const f=fixture(props({sourceKind:'recorded_voice'}));f.ready();f.submit();await f.reject(Error('Private voice task transport failure'));assert.equal(f.form(),undefined);assert.doesNotMatch(f.html(),/Private voice task transport failure/);assert.deepEqual(f.actionKinds,['recorded_voice']);
});
test('kind joins actor/source owner key while language alone preserves voice edits',()=>{
 const f=fixture(props());f.ready();f.navigate(VOICE_INITIAL);f.paint(props({sourceKind:'recorded_voice'}));assert.equal(f.node('title').props.value,'');assert.equal(f.node('target').props.value,'');
 f.ready();f.edit('target','person');f.edit('assignedToId',PERSON);f.paint(props({sourceKind:'recorded_voice',language:'es'}));assert.equal(f.node('title').props.value,'Edited <title>');assert.equal(f.node('assignedToId').props.value,PERSON);assert.match(f.html(),/Asignar tarea/);
 f.navigate(INITIAL);f.paint(props({sourceKind:'typed'}));assert.equal(f.node('title').props.value,'');assert.equal(f.node('target').props.value,'');assert.equal(f.calls.length,0);
});
test('late old-kind invalid cannot restore its URL or prevent a fresh same-ID other-kind explicit Save',async()=>{
 for(const firstKind of ['typed','recorded_voice'] as const){
  const firstVoice=firstKind==='recorded_voice',nextKind=firstVoice?'typed':'recorded_voice',f=fixture(props({sourceKind:firstKind}));f.ready();f.submit();
  f.navigate(firstVoice?INITIAL:VOICE_INITIAL);f.paint(props({sourceKind:nextKind}));f.edit('title','New kind exact edit');f.edit('target','everyone');
  await f.resolve({kind:'invalid',code:'title_required'});assert.equal(f.node('title').props.value,'New kind exact edit');assert.deepEqual(f.history,[firstVoice?VOICE_STATUS:STATUS]);
  f.submit();assert.deepEqual(f.actionKinds,[firstKind,nextKind]);await f.resolve(saved());assert.equal(f.form(),undefined);assert.deepEqual(f.history,[firstVoice?VOICE_STATUS:STATUS,firstVoice?STATUS:VOICE_STATUS]);
 }
});
test('unknown sourceKind and cross-kind current URL never default to typed or dispatch',()=>{
 for(const sourceKind of [null,'voice','other',42]){
  const f=fixture({...props(),sourceKind} as unknown as Props);assert.equal(f.form(),undefined);assert.equal(f.calls.length,0);assert.deepEqual(f.history,[]);assert.deepEqual(f.actionKinds,[]);
 }
 const voice=fixture(props({sourceKind:'recorded_voice'}));voice.ready();voice.navigate(INITIAL);voice.submit();assert.equal(voice.calls.length,0);assert.deepEqual(voice.history,[]);
 const typed=fixture(props());typed.ready();typed.navigate(VOICE_INITIAL);typed.submit();assert.equal(typed.calls.length,0);assert.deepEqual(typed.history,[]);
});

const DRAFT_HASH='d'.repeat(64);
const preparedDraft=(changes:Data={})=>({kind:'prepared',sourceKind:'typed',sourceId:ID,actorId:ACTOR,sourceHash:DRAFT_HASH,
 title:'Count exactly 12 boxes',details:'Check order 001234.',supportingText:'Please count exactly 12 boxes for order 001234.',...changes});
test('explicit preparation fills editable source-bound title/details in either language without choosing a target or assigning',async()=>{
 for(const sourceKind of ['typed','recorded_voice'] as const)for(const language of ['en','es'] as const){
  const f=fixture(props({sourceKind,language,sourceHash:DRAFT_HASH}));
  assert.equal(f.draftCalls.length,0);assert.equal(f.calls.length,0);assert.equal(f.node('target').props.value,'');
  f.prepare();assert.deepEqual(f.draftCalls,[{kind:sourceKind,id:ID}]);assert.equal(f.calls.length,0);assert.deepEqual(f.history,[]);
  await f.resolve(preparedDraft({sourceKind}));assert.equal(f.node('title').props.value,'Count exactly 12 boxes');assert.equal(f.node('details').props.value,'Check order 001234.');
  assert.equal(f.node('target').props.value,'');assert.equal(f.calls.length,0);assert.match(f.html(),/001234/);
  f.edit('target','everyone');f.submit();assert.equal(f.calls.length,1);assert.equal((f.calls[0].input as Data).title,'Count exactly 12 boxes');
  await f.resolve(saved());assert.equal(f.form(),undefined);
 }
});
test('prepare is single-flight and blocks even a stale Save handler while the model draft is pending',async()=>{
 const f=fixture(props({sourceHash:DRAFT_HASH})),submit=f.form()!.props.onSubmit as (event:unknown)=>void;
 const button=all(f.tree).find(n=>n.props['data-task-draft']==='prepare')!,click=button.props.onClick as ()=>void;
 click();click();submit({preventDefault(){}});f.paint();assert.equal(f.draftCalls.length,1);assert.equal(f.calls.length,0);
 assert.equal(all(f.tree).find(n=>n.type==='fieldset')!.props.disabled,true);
 await f.resolve(preparedDraft());assert.equal(f.calls.length,0);
});
test('preparation preserves selected recipients and cannot overwrite current or later manual edits',async()=>{
 const f=fixture(props({sourceHash:DRAFT_HASH}));f.edit('target','person');f.edit('assignedToId',PERSON);f.prepare();
 await f.resolve(preparedDraft());assert.equal(f.node('target').props.value,'person');assert.equal(f.node('assignedToId').props.value,PERSON);
 const g=fixture(props({sourceHash:DRAFT_HASH})),stale=all(g.tree).find(n=>n.props['data-task-draft']==='prepare')!.props.onClick as ()=>void;
 g.edit('title','My manual title');stale();assert.equal(g.draftCalls.length,0);
 const h=fixture(props({sourceHash:DRAFT_HASH}));h.prepare();h.edit('details','A late manual edit');await h.resolve(preparedDraft());
 assert.equal(h.node('title').props.value,'');assert.equal(h.node('details').props.value,'A late manual edit');assert.equal(h.calls.length,0);
});
test('draft results cannot cross actor/source/kind/hash boundaries or a changed navigation',async()=>{
 for(const changes of [{actorId:'other-manager'},{sourceId:OTHER},{sourceKind:'recorded_voice'},{sourceHash:'a'.repeat(64)}]){
  const f=fixture(props({sourceHash:DRAFT_HASH}));f.prepare();await f.resolve(preparedDraft(changes));
  assert.equal(f.node('title').props.value,'');assert.equal(f.node('target').props.value,'');assert.equal(f.calls.length,0);
 }
 const f=fixture(props({sourceHash:DRAFT_HASH}));f.prepare();f.navigate(STATUS);await f.resolve(preparedDraft());assert.equal(f.node('title').props.value,'');
 const g=fixture(props({sourceHash:DRAFT_HASH}));g.prepare();g.paint(props({sourceHash:DRAFT_HASH,actorId:'another-manager'}));
 await g.resolve(preparedDraft());assert.equal(g.node('title').props.value,'');assert.equal(g.calls.length,0);
 const h=fixture(props({sourceHash:DRAFT_HASH}));h.prepare();h.paint(props({sourceHash:'e'.repeat(64)}));
 await h.resolve(preparedDraft());assert.equal(h.node('title').props.value,'');assert.equal(h.calls.length,0);
});
test('unavailable, malformed and rejected draft results keep manual editing available without any automatic Save',async()=>{
 for(const value of [undefined,{kind:'unavailable'},preparedDraft({title:''}),preparedDraft({title:'x'.repeat(201)}),preparedDraft({assignedToId:PERSON}),preparedDraft({details:'bad\0details'})]){
  const f=fixture(props({sourceHash:DRAFT_HASH}));f.prepare();await f.resolve(value);
  assert.ok(f.form());assert.equal(f.node('title').props.value,'');assert.equal(f.calls.length,0);assert.equal(f.draftCalls.length,1);assert.deepEqual(f.history,[]);
 }
 const f=fixture(props({sourceHash:DRAFT_HASH}));f.prepare();await f.reject(Error('Synthetic private transport message'));
 assert.ok(f.form());assert.doesNotMatch(f.html(),/Synthetic private/);assert.equal(f.calls.length,0);
});
test('clarification is escaped source-bound guidance and never a submitted Task',async()=>{
 const f=fixture(props({sourceHash:DRAFT_HASH}));f.prepare();
 await f.resolve({kind:'clarify',sourceKind:'typed',sourceId:ID,actorId:ACTOR,sourceHash:DRAFT_HASH,question:'Which <task> do you mean?'});
 assert.match(f.html(),/Which &lt;task&gt; do you mean/);assert.equal(f.node('title').props.value,'');assert.equal(f.calls.length,0);assert.deepEqual(f.history,[]);
});
