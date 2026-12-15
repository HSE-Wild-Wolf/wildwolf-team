import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import React from 'react';
import * as alertErrors from '../lib/inventory-alert-errors';
import {renderToStaticMarkup} from 'react-dom/server';
import {COMMON_SUPPLIES} from '../lib/constants';
import {BOX_SIZES,BOXES_ITEM_NAME,SIZED_SUPPLY_ITEMS} from '../lib/inventory';
import {canonicalSupplyDestination,type SupplyReview} from '../lib/supply-review';
const requireReal=createRequire(import.meta.url),ts=requireReal('typescript') as typeof import('typescript');
const filename=fileURLToPath(new URL('../app/inventory/new/alert-form.tsx',import.meta.url));
const id='8a1db44f-9cce-4702-9381-ff6f848a1135';
const draft=(changes:Partial<SupplyReview>={}):SupplyReview=>({id,actorId:'person-a',interfaceLanguage:'es',isTest:false,originalText:'Original libre: poca cinta.',itemName:'Original libre: poca cinta.',notes:'Original libre: poca cinta.',...changes});
type Props={draft?:SupplyReview;language?:'en'|'es'};
function compile(react:unknown,localStorage?:unknown){
 let actions=0;
 const action=()=>{actions++;throw Error('No real submission permitted');};
 const mocks:Record<string,unknown>={
  react,'react/jsx-runtime':requireReal('react/jsx-runtime'),
  '@/lib/actions/inventory':{createAlertAction:action},'@/lib/inventory-alert-errors':alertErrors,
  '@/lib/constants':{COMMON_SUPPLIES},'@/lib/inventory':{BOX_SIZES,BOXES_ITEM_NAME,SIZED_SUPPLY_ITEMS}
 };
 const compiled=ts.transpileModule(readFileSync(filename,'utf8'),{fileName:filename,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 const module={exports:{} as any};
 vm.runInNewContext(compiled,{module,exports:module.exports,require:(name:string)=>{assert.ok(Object.hasOwn(mocks,name),'Unexpected component dependency '+name);return mocks[name];},localStorage,Object,Array,console,fetch:()=>assert.fail('No network')},{filename});
 return {Component:module.exports.default as (props:Props)=>React.ReactElement,actions:()=>actions};
}
const render=(props:Props={})=>{const f=compile(React);const html=renderToStaticMarkup(React.createElement(f.Component,props));assert.equal(f.actions(),0);return html;};
function all(tree:any):any[]{
 if(Array.isArray(tree))return tree.flatMap(all);
 if(!React.isValidElement(tree))return [];
 return [tree,...all((tree.props as any).children)];
}
const text=(tree:any):string=>Array.isArray(tree)?tree.map(text).join(''):React.isValidElement(tree)?text((tree.props as any).children):typeof tree==='string'||typeof tree==='number'?String(tree):'';
// Documented hook fixture: executes actual component useState/useEffect callbacks,
// event handlers and dependency comparisons, preserving React's effect commit order.
// It does not simulate browser reconciliation, DOM validity or real localStorage.
function hooks(props:Props={},options:{stored?:Map<string,string>;readFails?:boolean;writeFails?:boolean;pending?:boolean;error?:string;errorCode?:unknown}={}){
 const stored=options.stored??new Map<string,string>(),events:Array<{op:string;key:string;value?:string}>=[],slots:any[]=[],effects=new Map<number,unknown[]>();let cursor=0,dirty=false,queue:Array<()=>void>=[],current=props,tree:any;
 const localStorage={getItem(key:string){events.push({op:'read',key});if(options.readFails)throw Error('Storage unavailable');return stored.get(key)??null;},setItem(key:string,value:string){events.push({op:'write',key,value});if(options.writeFails)throw Error('Quota');stored.set(key,value);}};
 const api={
  useActionState:(_action:unknown,initial:unknown)=>{cursor++;return [options.error!==undefined||options.errorCode!==undefined?{...(options.error!==undefined?{error:options.error}:{}),...(Object.hasOwn(options,'errorCode')?{errorCode:options.errorCode}:{})}:initial,()=>assert.fail('No submission'),options.pending??false];},
  useState:(initial:unknown)=>{const index=cursor++;if(!Object.hasOwn(slots,index))slots[index]=typeof initial==='function'?(initial as ()=>unknown)():initial;return [slots[index],(value:unknown)=>{const next=typeof value==='function'?(value as (v:unknown)=>unknown)(slots[index]):value;if(!Object.is(slots[index],next)){slots[index]=next;dirty=true;}}];},
  useEffect:(callback:()=>void,deps:unknown[])=>{const index=cursor++,prior=effects.get(index);if(!prior||prior.length!==deps.length||prior.some((value,n)=>!Object.is(value,deps[n]))){effects.set(index,[...deps]);queue.push(callback);}}
 };
 const f=compile(api,localStorage);
 function paint(next:Props=current){current=next;cursor=0;dirty=false;queue=[];tree=f.Component(current);assert.equal(f.actions(),0);return tree;}
 function commit(){const pending=queue;queue=[];for(const effect of pending)effect();}
 function flush(){for(let n=0;n<20;n++){if(queue.length)commit();if(!dirty)return tree;paint();}assert.fail('Hook fixture did not settle');}
 paint();
 return {events,stored,get tree(){return tree;},paint,commit,flush,
  node(name:string){const node=all(tree).find(n=>n.props.name===name);assert.ok(node,'Expected actual field '+name);return node;},
  quick(value:string){const button=all(tree).find(n=>n.type==='button'&&n.key===value);assert.ok(button,'Expected canonical quick pick '+value);button.props.onClick();paint();return tree;},
  edit(name:string,value:string){const node=all(tree).find(n=>n.props.name===name);assert.ok(node,'Expected editable field '+name);node.props.onChange({target:{value}});paint();},
  effectDeps:()=>[...effects.values()].map(deps=>[...deps]),
  html:()=>renderToStaticMarkup(tree)
 };
}
test('real SSR supports blank Spanish/English/default and draft preference always takes precedence',()=>{
 const es=render({language:'es'}),en=render({language:'en'}),defaultHtml=render();
 assert.match(es,/Categoría/);assert.match(es,/Cajas/);assert.match(es,/Enviar reporte/);assert.doesNotMatch(es,/>Quick pick</);
 assert.match(en,/Category/);assert.match(en,/Boxes/);assert.match(en,/Submit report/);assert.equal(defaultHtml,en);
 assert.match(render({language:'en',draft:draft()}),/Enviar reporte/);
 assert.match(render({language:'es',draft:draft({interfaceLanguage:'en'})}),/Submit report/);
 assert.match(render({draft:draft()}),/Original libre: poca cinta/);
});
test('Spanish quick picks retain all canonical values and Boxes still requires every exact preset',()=>{
 const f=hooks({language:'es'});f.flush();
 const quick=all(f.tree).filter(n=>n.type==='button'&&COMMON_SUPPLIES.includes(n.key as any));
 assert.equal(quick.length,COMMON_SUPPLIES.length);
 for(const canonical of COMMON_SUPPLIES){f.quick(canonical);assert.equal(f.node('itemName').props.value,canonical);}
 f.quick('Boxes');assert.equal(f.node('itemName').props.value,'Boxes');
 const box=f.node('boxSize');assert.equal(box.props.required,true);assert.match(f.html(),/caja|Caja/);
 assert.deepEqual(all(box).filter(n=>n.type==='option'&&n.props.value).map(n=>n.props.value),BOX_SIZES.map(s=>s.value));
 for(const preset of BOX_SIZES){f.edit('boxSize',preset.value);assert.equal(f.node('boxSize').props.value,preset.value);}
 for(const canonical of SIZED_SUPPLY_ITEMS){f.quick(canonical);assert.equal(f.node('supplySize').props.required,true);f.edit('supplySize','12x16 libre');assert.equal(f.node('supplySize').props.value,'12x16 libre');}
});
test('category enums, stock/raw status and urgency values remain canonical in Spanish',()=>{
 const f=hooks({language:'es'});f.flush();
 const categories=all(f.tree).filter(n=>n.props.name==='category');assert.deepEqual(categories.map(n=>n.props.value),['FINISHED_GOOD','RAW_MATERIAL','SUPPLY']);
 categories.find(n=>n.props.value==='FINISHED_GOOD').props.onChange();f.paint();
 assert.deepEqual(all(f.node('stockLevel')).filter(n=>n.type==='option').map(n=>n.props.value),['','UNDER_100','UNDER_50','UNDER_25','OUT_OF_STOCK']);
 all(f.tree).find(n=>n.props.name==='category'&&n.props.value==='RAW_MATERIAL').props.onChange();f.paint();
 assert.deepEqual(all(f.tree).filter(n=>n.props.name==='rawMaterialStatus').map(n=>n.props.value),['OUT','LOW']);assert.equal(f.node('quantity').props.required,true);
 all(f.tree).find(n=>n.props.name==='category'&&n.props.value==='SUPPLY').props.onChange();f.paint();
 assert.deepEqual(all(f.node('urgency')).filter(n=>n.type==='option').map(n=>n.props.value),['','LOW','MEDIUM','HIGH']);assert.equal(f.node('urgency').props.value,'MEDIUM');
});
test('freeform edits/original remain verbatim, escaped, and English action errors are not guessed translations',()=>{
 const attack='<img src=x onerror="submit()"> cinta original';
 const f=hooks({language:'es',draft:draft({originalText:attack,itemName:attack,notes:attack})},{error:'Exact English server failure <script>never()</script>'});f.flush();
 f.edit('itemName','Mi artículo <script>saved()</script>');f.edit('notes','Notas exactas & sin traducción');f.flush();
 assert.equal(f.node('itemName').props.value,'Mi artículo <script>saved()</script>');assert.equal(f.node('notes').props.value,'Notas exactas & sin traducción');
 const html=f.html();assert.ok(html.includes('&lt;script&gt;'));assert.match(html,/Exact English server failure/);assert.doesNotMatch(html,/<img src=x|<script>saved\(\)|<script>never\(\)/);
 assert.equal(f.node('aiDraft').props.value,id);assert.equal(f.node('draftLanguage').props.value,'es');
});
test('five restored edits load before any save under actor+request key and language rerender preserves both effects',()=>{
 const source=draft(),key='ww-supply-draft:'+source.actorId+':'+source.id;
 const edits={itemName:'Boxes',notes:'Saved Spanish/English free text',urgency:'HIGH',boxSize:BOX_SIZES[0].value,supplySize:'stored size'};
 const stored=new Map([[key,JSON.stringify(edits)]]),f=hooks({language:'en',draft:source},{stored});
 assert.equal(f.events.length,0);f.commit();assert.deepEqual(f.events.map(e=>e.op),['read']);assert.equal(stored.get(key),JSON.stringify(edits));
 f.paint();f.commit();assert.deepEqual(f.events.map(e=>e.op),['read','write']);assert.deepEqual(JSON.parse(f.events[1].value!),edits);
 for(const name of Object.keys(edits) as Array<keyof typeof edits>){if(name==='supplySize')continue;assert.equal(f.node(name).props.value,edits[name]);}
 const deps=f.effectDeps();assert.deepEqual(deps[0],[key]);assert.deepEqual(deps[1],[key,true,edits.itemName,edits.notes,edits.urgency,edits.boxSize,edits.supplySize]);
 const count=f.events.length;f.paint({language:'es',draft:source});f.flush();assert.equal(f.events.length,count);assert.deepEqual(f.effectDeps(),deps);
 f.paint({language:'es',draft:{...source,interfaceLanguage:'en'}});f.flush();assert.match(f.html(),/Submit report/);assert.equal(f.events.length,count);
 f.paint({language:'en',draft:source});f.flush();assert.match(f.html(),/Enviar reporte/);assert.equal(f.events.length,count);
 assert.equal(f.node('itemName').props.value,'Boxes');assert.equal(f.node('notes').props.value,edits.notes);
});
test('reload restores exact edits while distinct actor/request keys never borrow another stored form',()=>{
 const a=draft(),keyA='ww-supply-draft:'+a.actorId+':'+a.id;
 const stored=new Map<string,string>(),first=hooks({draft:a},{stored});first.flush();first.edit('itemName','Boxes');first.edit('notes','Owned A');first.edit('urgency','LOW');first.edit('boxSize',BOX_SIZES[1].value);first.flush();
 const reloaded=hooks({language:'en',draft:a},{stored});reloaded.flush();assert.equal(reloaded.node('notes').props.value,'Owned A');assert.equal(reloaded.node('boxSize').props.value,BOX_SIZES[1].value);
 for(const b of [draft({actorId:'person-b'}),draft({id:'7a1db44f-9cce-4702-9381-ff6f848a1135'})]){
  const other=hooks({language:'es',draft:b},{stored});other.flush();assert.equal(other.node('notes').props.value,b.notes);assert.notEqual(other.events[0].key,keyA);
 }
 assert.equal(JSON.parse(stored.get(keyA)!).notes,'Owned A');
});
test('malformed/oversized stored fields and unavailable storage do not crash or alter canonical defaults',()=>{
 const source=draft(),key='ww-supply-draft:'+source.actorId+':'+source.id;
 for(const raw of ['{broken',JSON.stringify({itemName:'x'.repeat(201),notes:'x'.repeat(2001),urgency:'ALTA',boxSize:'translated-box',supplySize:'x'.repeat(101)})]){
  const f=hooks({draft:source},{stored:new Map([[key,raw]])});f.flush();assert.equal(f.node('itemName').props.value,source.itemName);assert.equal(f.node('notes').props.value,source.notes);assert.equal(f.node('urgency').props.value,'');
 }
 for(const options of [{readFails:true},{writeFails:true},{readFails:true,writeFails:true}]){
  const f=hooks({draft:source},options);f.flush();f.edit('notes','Manual edit retained in memory');f.flush();assert.equal(f.node('notes').props.value,'Manual edit retained in memory');
 }
});
test('pending/test sources stay disabled and source category/hidden values are never translated',()=>{
 for(const pending of [false,true]){
  const f=hooks({language:'en',draft:draft({isTest:true})},{pending});f.flush();
  assert.equal(all(f.tree).find(n=>n.type==='button'&&n.props.type==='submit').props.disabled,true);
  assert.equal(f.node('draftLanguage').props.value,'es');assert.equal(f.node('aiDraft').props.value,id);
  for(const node of all(f.tree).filter(n=>n.props.name==='category'))assert.equal(node.props.disabled,node.props.value!=='SUPPLY');
 }
 const pending=hooks({language:'es'},{pending:true});assert.match(text(pending.tree),/Enviando/);assert.equal(all(pending.tree).find(n=>n.props.type==='submit').props.disabled,true);
});

async function actualPageForm(actorId:string,source?:SupplyReview,language?:'en'|'es'){
 const pageFile=fileURLToPath(new URL('../app/inventory/new/page.tsx',import.meta.url)),form=compile(React).Component;
 const mocks:Record<string,unknown>={
  'react/jsx-runtime':requireReal('react/jsx-runtime'),'next/link':({children,...props}:any)=>React.createElement('a',props,children),
  '@/components/app-shell':({children}:any)=>React.createElement('main',null,children),
  '@/lib/auth':{getCurrentUser:async()=>({id:actorId,active:true,preferredLang:'EN'})},
  'next/navigation':{redirect:()=>assert.fail('No redirect expected for valid isolated source')},
  '@/lib/db':{db:{inventoryAlert:{findUnique:()=>assert.fail('Key-only page fixture has no receipt reads')}}},
  '@/lib/supply-review':{canonicalSupplyDestination},
  '@/lib/supply-review-source':{loadSupplyReview:async(_id:string,actor:string)=>source?.actorId===actor?source:null},
  '@/lib/supply-submission-receipt':{loadSupplySubmissionReceipt:async()=>({kind:'unsubmitted'})},
  './submission-receipt':()=>assert.fail('No submitted source in key-only fixture'),'./alert-form':form
 };
 const code=ts.transpileModule(readFileSync(pageFile,'utf8'),{fileName:pageFile,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 const module={exports:{} as any};vm.runInNewContext(code,{module,exports:module.exports,require:(name:string)=>{assert.ok(Object.hasOwn(mocks,name),name);return mocks[name];},URLSearchParams},{filename:pageFile});
 const params={...(source?{aiDraft:source.id}:{}),...(language?{lang:language}:{})};
 const element=await module.exports.default({searchParams:Promise.resolve(params)});
 const node=all(element).find(n=>n.type===form);assert.ok(node,'Actual page produces form');return node;
}
test('actual parent keys drive fresh source/actor state while language-only reconciliation preserves edited five fields',async()=>{
 // Controlled key-driven host follows React key remount semantics; real browser
 // reconciliation/RSC transport remains a separate acceptance boundary.
 for(const partial of [false,true]){
  const a=draft({interfaceLanguage:'en'}),b=draft({actorId:'person-b',id:'7a1db44f-9cce-4702-9381-ff6f848a1135',originalText:'B original',itemName:'B original',notes:'B original'});
  const stored=new Map<string,string>(),keyA='ww-supply-draft:'+a.actorId+':'+a.id,keyB='ww-supply-draft:'+b.actorId+':'+b.id;
  if(partial)stored.set(keyB,JSON.stringify({notes:'B restored only'}));
  let active:ReturnType<typeof hooks>|null=null,activeKey:string|null=null;
  const reconcile=(element:any)=>{if(element.key!==activeKey){activeKey=element.key;active=hooks(element.props,{stored});}else active!.paint(element.props);active!.flush();return active!;};
  const first=await actualPageForm(a.actorId,a,'en'),mounted=reconcile(first);
  mounted.edit('itemName','Boxes');mounted.edit('notes','A private edited notes');mounted.edit('urgency','HIGH');mounted.edit('boxSize',BOX_SIZES[2].value);mounted.flush();
  const before=stored.get(keyA),readCount=mounted.events.length;
  const translated=await actualPageForm(a.actorId,{...a,interfaceLanguage:'es'},'es');assert.equal(translated.key,first.key);
  assert.equal(reconcile(translated),mounted);assert.equal(mounted.events.length,readCount);assert.equal(mounted.node('notes').props.value,'A private edited notes');assert.equal(stored.get(keyA),before);
  const next=await actualPageForm(b.actorId,b,'es');assert.notEqual(next.key,first.key);const replacement=reconcile(next);assert.notEqual(replacement,mounted);
  assert.equal(replacement.node('itemName').props.value,'B original');assert.equal(replacement.node('notes').props.value,partial?'B restored only':'B original');
  assert.doesNotMatch(stored.get(keyB)!,/A private|Boxes/);assert.equal(stored.get(keyA),before);
 }
 const blankA=await actualPageForm('person-a',undefined,'es'),blankB=await actualPageForm('person-b',undefined,'es');
 assert.ok(blankA.key);assert.notEqual(blankA.key,blankB.key);
});
test('actual form renders fixed EN/ES known-code guidance and code-only errors using current interface preference',()=>{
 for(const [code,en,es]of [
  ['ITEM_NAME_REQUIRED','Item name is required.','Escribe el nombre del artículo.'],
  ['BOX_SIZE_REQUIRED','Select a box size.','Selecciona un tamaño de caja.'],
  ['DRAFT_UNAVAILABLE','Draft unavailable for this person.','Borrador no disponible para esta persona.']
 ]){
  for(const language of ['en','es'] as const){
   const f=hooks({language},{errorCode:code,error:'PRIVATE raw exception details'});
   const html=f.html();assert.ok(html.includes(language==='es'?es:en));assert.doesNotMatch(html,/PRIVATE raw/);
  }
 }
 const codeOnly=hooks({language:'es'},{errorCode:'URGENCY_REQUIRED'});assert.match(codeOnly.html(),/Selecciona la urgencia/);
 const preferred=hooks({language:'en',draft:draft()},{errorCode:'BOX_SIZE_REQUIRED'});assert.match(preferred.html(),/Selecciona un tamaño de caja/);
});
test('unknown or malformed codes render generic guidance with no message guessing, while legacy errors remain escaped verbatim',()=>{
 for(const errorCode of ['NOT_A_REAL_CODE','box_size_required','__proto__',null,{},42]){
  const f=hooks({language:'es'},{errorCode,error:'Select a box size. PRIVATE failure'}),html=f.html();
  assert.match(html,/Revisa los campos del reporte/);assert.doesNotMatch(html,/Select a box size|PRIVATE failure/);
 }
 const legacy='Select a box size. <script>legacy()</script>';
 const f=hooks({language:'es'},{error:legacy}),html=f.html();assert.ok(html.includes('Select a box size.'));
 assert.ok(html.includes('&lt;script&gt;legacy()&lt;/script&gt;'));assert.doesNotMatch(html,/<script>legacy\(\)/);assert.doesNotMatch(html,/Selecciona un tamaño/);
 const empty=hooks({language:'es'});assert.doesNotMatch(empty.html(),/Revisa los campos del reporte/);
});
