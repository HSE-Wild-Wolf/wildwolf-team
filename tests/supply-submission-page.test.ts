import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as supplyReview from '../lib/supply-review';

const root=fileURLToPath(new URL('../',import.meta.url)),realRequire=createRequire(import.meta.url);
const ts=realRequire('typescript') as typeof import('typescript');
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',ACTOR='employee-a';
const original='Original request: we are low on tape.';
const savedItem='Reviewed packing tape, 48mm';
type Scenario={user?:Record<string,unknown>|null;source?:Record<string,unknown>|null;alert?:Record<string,unknown>|null;queryError?:boolean;sourceQueryError?:boolean};
function fixture(options:Scenario={}){
 const calls={source:0,finds:[] as any[],users:0,forbidden:[] as string[]};
 const user=Object.hasOwn(options,'user')?options.user:{id:ACTOR,name:'Employee A',role:'EMPLOYEE',preferredLang:'EN',active:true};
 const selectedActor=typeof user?.id==='string'?user.id:ACTOR;
 const source=Object.hasOwn(options,'source')?options.source:{id:ID,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message:original,state:'complete',is_test:false};
 const expectedSourceId=typeof source?.id==='string'?source.id:ID;
 let record:Record<string,unknown>|null=Object.hasOwn(options,'alert')?options.alert??null:{
  id:'synthetic-alert',aiChatRequestId:ID,reportedById:ACTOR,category:'SUPPLY',
  itemName:savedItem,notes:'Reviewed saved notes',urgency:'HIGH',boxSize:null,supplySize:null,
  status:'OPEN',resolution:null,createdAt:new Date('2026-12-15T10:00:00.000Z'),resolvedAt:null};
 const denied=(name:string)=>(..._args:unknown[])=>{calls.forbidden.push(name);throw Error('Forbidden effect '+name);};
 const database={
  user:{findUnique:async()=>{calls.users++;return user;}},
  $queryRaw:async(parts:TemplateStringsArray,...values:unknown[])=>{
   calls.source++;if(options.sourceQueryError)throw Error('PRIVATE_SOURCE_FAILURE');assert.match(parts.join('?'),/actor_id=\?/);assert.deepEqual(values,[expectedSourceId,selectedActor]);
   return source&&source.id===values[0]&&source.actor_id===values[1]?[source]:[];
  },
  inventoryAlert:{
   findUnique:async(args:any)=>{calls.finds.push(args);assert.equal(args.where.aiChatRequestId,expectedSourceId);if(options.queryError)throw Error('PRIVATE_DATABASE_FAILURE');return record;},
   create:denied('alert.create'),update:denied('alert.update'),delete:denied('alert.delete')
  },task:{create:denied('task.create'),update:denied('task.update')},
  $executeRaw:denied('executeRaw'),$transaction:denied('transaction')
 };
 const redirectMarker=Symbol('redirect');
 const redirect=(url:string)=>{throw Object.assign(new Error('redirect'),{marker:redirectMarker,url});};
 const cache=new Map<string,any>();
 const allowed=new Set([
  'app/inventory/new/page.tsx','app/inventory/new/submission-receipt.tsx','app/inventory/new/alert-form.tsx',
  'lib/inventory-alert-errors.ts','lib/generated/prisma/enums.ts','lib/auth.ts','lib/supply-review-source.ts','lib/supply-submission-receipt.ts','lib/inventory.ts','lib/constants.ts','lib/format.ts'
 ]);
 const mocks:Record<string,unknown>={
  'react':React,'react/jsx-runtime':realRequire('react/jsx-runtime'),'server-only':{},
  'next/link':({children,...props}:any)=>React.createElement('a',{'data-test-next-link':true,...props},children),
  'next/navigation':{redirect},
  'next/headers':{cookies:async()=>({get:()=>user?{value:'synthetic-session'}:undefined})},
  'jose':{jwtVerify:async()=>({payload:{userId:selectedActor,name:'Employee A',role:'EMPLOYEE'}}),SignJWT:class{}},
  '@/components/app-shell':({children}:any)=>React.createElement('main',null,children),
  '@/lib/db':{db:database},'./db':{db:database},
  '@/lib/supply-review':supplyReview,'./supply-review':supplyReview,
  '@/lib/actions/inventory':{createAlertAction:denied('createAlertAction'),resolveAlertAction:denied('resolveAlertAction'),reopenAlertAction:denied('reopenAlertAction')},
  '@/lib/push':{notifyManagers:denied('notifyManagers'),notifyUser:denied('notifyUser')}
 };
 function load(relative:string):any{
  relative=relative.replaceAll('\\','/');assert.ok(allowed.has(relative),'Unexpected actual-source module '+relative);
  if(cache.has(relative))return cache.get(relative).exports;
  const filename=path.join(root,relative);assert.ok(existsSync(filename),'Required staged actual source is missing: '+relative);
  const compiled=ts.transpileModule(readFileSync(filename,'utf8'),{fileName:filename,compilerOptions:{
   module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true
  }}).outputText;
  const module={exports:{} as any};cache.set(relative,module);
  const requireMock=(name:string)=>{
   if(Object.hasOwn(mocks,name))return mocks[name];
   let destination=name.startsWith('@/')?name.slice(2):name.startsWith('.')?path.posix.join(path.posix.dirname(relative),name):null;
   assert.ok(destination,'Unmocked external dependency '+name);
   if(!path.extname(destination))destination+=destination.startsWith('app/')?'.tsx':'.ts';
   return load(destination);
  };
  vm.runInNewContext(compiled,{module,exports:module.exports,require:requireMock,URLSearchParams,TextEncoder,TextDecoder,Date,Object,Array,
   process:{env:{SESSION_SECRET:'synthetic-SSR-only'}},console,
   fetch:denied('fetch'),setTimeout:denied('setTimeout')},{filename});
  return module.exports;
 }
 async function render(params:Record<string,string|string[]|undefined>={aiDraft:ID,lang:'en'}){
  try{
   const page=load('app/inventory/new/page.tsx').default;
   const element=await page({searchParams:Promise.resolve(params)});
   return {html:renderToStaticMarkup(element),redirect:null,element};
  }catch(error){
   if((error as any).marker===redirectMarker)return {html:'',redirect:(error as any).url as string,element:null};
   throw error;
  }finally{assert.deepEqual(calls.forbidden,[],'Opening page must not write, notify or access external services');}
 }
 return {render,calls,record:()=>record,setRecord:(value:Record<string,unknown>|null)=>{record=value;}};
}
const noForm=(html:string)=>assert.doesNotMatch(html,/<form\b/);
test('actual page and receipt render submitted edited OPEN report separately from original with safe recovery link',async()=>{
 const f=fixture(),r=await f.render();assert.equal(r.redirect,null);noForm(r.html);
 assert.ok(r.html.includes(original));assert.ok(r.html.includes(savedItem));assert.ok(r.html.includes('Reviewed saved notes'));
 assert.match(r.html,/href="\/inventory\?status=open"/);assert.match(r.html,/Open|OPEN/);
 assert.match(r.html,/High/);assert.match(r.html,/UTC/);assert.match(r.html,/unverified|not verified|cannot verify/i);
 const refresh=[...r.html.matchAll(/<a\b[^>]*>/g)].map(m=>m[0]).find(tag=>tag.includes('/inventory/new?aiDraft='+ID));
 assert.ok(refresh,'Same-source refresh link remains present');assert.ok(!refresh.includes('data-test-next-link'),'Refresh uses native GET rather than Next client navigation');
 assert.equal(f.calls.finds.length,1);assert.equal(f.calls.source,1);
});
test('resolved restocked and discontinued receipts use resolved list and bilingual saved status',async()=>{
 for(const resolution of ['RESTOCKED','DISCONTINUED']){
  const f=fixture();f.setRecord({...f.record(),status:'RESOLVED',resolution,resolvedAt:new Date('2026-12-15T11:00:00Z')});
  const en=(await f.render()).html,es=(await f.render({aiDraft:ID,lang:'es'})).html;
  for(const html of [en,es]){noForm(html);assert.match(html,/href="\/inventory\?status=resolved"/);assert.ok(html.includes(savedItem));assert.match(html,/UTC/);}
  assert.match(en,resolution==='RESTOCKED'?/restocked/i:/discontinued/i);
  assert.match(es,/resuelt|cerrad|resuelt|reabastecid|descontinuad/i);
  assert.notEqual(en,es);
 }
});
test('legacy nullable resolution remains unknown rather than invented restocked, and fresh read sees reopen',async()=>{
 const f=fixture();f.setRecord({...f.record(),status:'RESOLVED',resolution:null,resolvedAt:null});
 const resolved=(await f.render()).html;noForm(resolved);assert.match(resolved,/href="\/inventory\?status=resolved"/);
 assert.match(resolved,/unknown|not recorded|unavailable|not specified/i);
 f.setRecord({...f.record(),status:'OPEN',resolution:null,resolvedAt:null});
 const reopened=(await f.render()).html;assert.match(reopened,/href="\/inventory\?status=open"/);noForm(reopened);
 assert.equal(f.calls.finds.length,2);
});
test('missing alert leaves existing manual form but opening a test draft cannot query or submit a report',async()=>{
 const unsent=fixture({alert:null}),normal=(await unsent.render()).html;
 assert.match(normal,/<form\b/);assert.match(normal,/Submit report/);assert.equal(unsent.calls.finds.length,1);
 const testDraft=fixture({source:{id:ID,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message:original,state:'complete',is_test:true}});
 const html=(await testDraft.render()).html;assert.match(html,/TEST|PRUEBA/);
 assert.match(html,/<button[^>]*type="submit"[^>]*disabled/);assert.equal(testDraft.calls.finds.length,0);
});
test('cross-actor and incomplete saved sources never reach submitted-record lookup or reveal another receipt',async()=>{
 for(const change of [{actor_id:'employee-b'},{state:'failed'}]){
  const f=fixture({source:{id:ID,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message:original,state:'complete',is_test:false,...change}});
  const html=(await f.render()).html;noForm(html);assert.match(html,/unavailable|no est/);assert.equal(f.calls.finds.length,0);assert.ok(!html.includes(savedItem));
 }
 const broken=fixture({sourceQueryError:true}),html=(await broken.render()).html;
 noForm(html);assert.match(html,/unavailable/);assert.doesNotMatch(html,/PRIVATE_SOURCE_FAILURE/);assert.equal(broken.calls.finds.length,0);
});
test('inactive or signed-out person must use canonical login continuation before any source or receipt read',async()=>{
 for(const user of [null,{id:ACTOR,name:'Employee A',role:'EMPLOYEE',preferredLang:'EN',active:false}]){
  const f=fixture({user}),r=await f.render({aiDraft:ID,lang:'es'});
  assert.equal(r.redirect,'/login?next='+encodeURIComponent('/inventory/new?aiDraft='+ID+'&lang=es'));
  assert.equal(f.calls.source,0);assert.equal(f.calls.finds.length,0);
 }
});
test('invalid or repeated source parameters never borrow a draft, actor, or record',async()=>{
 for(const params of [{aiDraft:'bad',lang:'en'},{aiDraft:[ID,ID],lang:'en'},{aiDraft:ID,actorId:'employee-b'}]){
  const f=fixture();const html=(await f.render(params)).html;noForm(html);assert.match(html,/invalid|no es/);
  assert.equal(f.calls.source,0);assert.equal(f.calls.finds.length,0);
 }
});
test('receipt read failures or attribution/source/category/status mismatches are unavailable without editable form',async()=>{
 const scenarios:Scenario[]=[{queryError:true}];
 for(const change of [{reportedById:'employee-b'},{aiChatRequestId:'7a1db44f-9cce-4702-9381-ff6f848a1135'},{category:'RAW_MATERIAL'},{status:'INVENTED'}]){
  const base=fixture().record();scenarios.push({alert:{...base,...change}});
 }
 for(const options of scenarios){
  const f=fixture(options),html=(await f.render()).html;noForm(html);assert.match(html,/unavailable|no est|no disponible/i);
  assert.ok(!html.includes(savedItem));assert.doesNotMatch(html,/PRIVATE_DATABASE_FAILURE|Submit report/);
 }
});
test('hostile original and saved fields are escaped by actual SSR and never interpreted as effects',async()=>{
 const attack='<script>submitReceive()</script><img src=x onerror="notifyManagers()">';
 const f=fixture({source:{id:ID,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message:attack,state:'complete',is_test:false}});
 f.setRecord({...f.record(),itemName:attack,notes:attack});const html=(await f.render()).html;noForm(html);
 assert.ok(html.includes('&lt;script&gt;'));assert.ok(html.includes('&lt;img'));assert.doesNotMatch(html,/<script>|<img src=x/);
 assert.deepEqual(f.calls.forbidden,[]);
});
test('ordinary blank report remains manual and does not look up AI source or submitted receipt',async()=>{
 const f=fixture(),html=(await f.render({})).html;assert.match(html,/<form\b/);assert.match(html,/Submit report/);
 assert.equal(f.calls.source,0);assert.equal(f.calls.finds.length,0);
});
test('actual blank page passes explicit Spanish to full form without looking up a saved source',async()=>{
 const es=fixture(),spanish=(await es.render({lang:'es'})).html;
 assert.match(spanish,/Categoría/);assert.match(spanish,/Cajas/);assert.match(spanish,/Enviar reporte/);
 assert.doesNotMatch(spanish,/>Quick pick</);assert.equal(es.calls.source,0);assert.equal(es.calls.finds.length,0);
 for(const params of [{lang:'en'},{}]){const english=(await fixture().render(params)).html;assert.match(english,/Category/);assert.match(english,/Submit report/);}
});
test('actual unsent Spanish draft keeps raw source text and canonical hidden provenance while form is translated',async()=>{
 const message='Nos queda poca cinta.',f=fixture({alert:null,source:{id:ID,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message,state:'complete',is_test:false}});
 const html=(await f.render({aiDraft:ID,lang:'es'})).html;
 assert.match(html,/Cajas/);assert.match(html,/Enviar reporte/);assert.ok(html.includes(message));
 assert.match(html,/name="draftLanguage" value="es"/);assert.ok(html.includes('name="aiDraft" value="'+ID+'"'));
 assert.equal(f.calls.source,1);assert.equal(f.calls.finds.length,1);
});

test('blank native Spanish preference applies only when explicit URL language is absent',async()=>{
 const user={id:ACTOR,name:'Synthetic Spanish employee',role:'EMPLOYEE',preferredLang:'ES',active:true};
 assert.match((await fixture({user}).render({})).html,/Enviar reporte/);
 assert.match((await fixture({user}).render({lang:'en'})).html,/Submit report/);
 assert.match((await fixture({user}).render({lang:'es'})).html,/Enviar reporte/);
 const english={...user,preferredLang:'EN'};assert.match((await fixture({user:english}).render({})).html,/Submit report/);
});
test('actual page remount key follows actor and draft identity while language alone preserves the same key',async()=>{
 const form=(element:any):any=>{
  if(Array.isArray(element))return element.map(form).find(Boolean);
  if(!React.isValidElement(element))return null;
  if(typeof element.type==='function'&&element.type.name==='AlertForm')return element;
  return form((element.props as any).children);
 };
 const a=fixture({alert:null}),en=form((await a.render({aiDraft:ID,lang:'en'})).element),es=form((await a.render({aiDraft:ID,lang:'es'})).element);
 assert.ok(en&&es);assert.ok(en.key);assert.equal(en.key,es.key);assert.ok(en.key.includes(ACTOR));assert.ok(en.key.includes(ID));
 const otherId='7a1db44f-9cce-4702-9381-ff6f848a1135';
 const source={id:otherId,actor_id:ACTOR,entity_type:'general',entity_id:'warehouse',message:original,state:'complete',is_test:false};
 const other=fixture({alert:null,source}),otherForm=form((await other.render({aiDraft:otherId,lang:'es'})).element);
 assert.ok(otherForm);assert.notEqual(otherForm.key,en.key);
 const blankEn=form((await fixture().render({lang:'en'})).element),blankEs=form((await fixture().render({lang:'es'})).element);
 assert.ok(blankEn.key);assert.equal(blankEn.key,blankEs.key);assert.notEqual(blankEn.key,en.key);
 const b={id:'employee-b',name:'Person B',role:'EMPLOYEE',preferredLang:'ES',active:true};
 const blankB=form((await fixture({user:b}).render({})).element);assert.ok(blankB);assert.notEqual(blankB.key,blankEn.key);
});