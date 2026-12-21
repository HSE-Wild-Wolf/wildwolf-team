import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import type {ReactNode} from 'react';

// Execute the actual server page and render it with real React. Only its imported
// native auth/database/action/components are replaced with synthetic fixtures.
const pageFile=fileURLToPath(new URL('../app/tasks/page.tsx',import.meta.url));
const requireSource=createRequire(pageFile);
const ts=requireSource('typescript') as typeof import('typescript');
const React=requireSource('react') as typeof import('react');
const {renderToStaticMarkup}=requireSource('react-dom/server') as typeof import('react-dom/server');
const jsx=requireSource('react/jsx-runtime') as unknown;
const compiled=ts.transpileModule(readFileSync(pageFile,'utf8'),{fileName:pageFile,
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const oldFetch=globalThis.fetch;let networkCalls=0;
globalThis.fetch=async()=>{networkCalls++;throw Error('No network in task views tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(networkCalls,0);});

type Actor={id:string;name:string;role:string;departmentId:string|null;preferredLang:'EN'|'ES'};
type Row={id:string;title:string;details:string|null;assignedToId:string|null;departmentId:string|null;
  assignedById:string;status:'OPEN'|'DONE';createdAt:Date;completedAt:Date|null;
  assignedTo:{id:string;name:string}|null;department:{id:string;name:string}|null;assignedBy:{name:string}};
type Predicate={status?:'OPEN'|'DONE';assignedToId?:string|null;departmentId?:string|null;assignedById?:string;OR?:Predicate[]};
type Query={where:Predicate;orderBy:{createdAt:string};include:unknown};
const A:Actor={id:'synthetic-a',name:'Synthetic A',role:'MANAGER',departmentId:'department-a',preferredLang:'EN'};
function task(id:string,changes:Partial<Row>={}):Row{
  const row:Row={id,title:'Title '+id,details:'Synthetic retained details',assignedToId:null,departmentId:null,
    assignedById:'synthetic-manager',status:'OPEN',createdAt:new Date('2026-12-20T12:00:00.000Z'),
    completedAt:null,assignedTo:null,department:null,assignedBy:{name:'Synthetic creator'},...changes};
  row.assignedTo=row.assignedToId?{id:row.assignedToId,name:'Person '+row.assignedToId}:null;
  row.department=row.departmentId?{id:row.departmentId,name:'Department '+row.departmentId}:null;
  return row;
}
function matches(row:Row,predicate:Predicate):boolean{
  for(const field of ['status','assignedToId','departmentId','assignedById'] as const){
    if(Object.hasOwn(predicate,field)&&row[field]!==predicate[field])return false;
  }
  return !predicate.OR||predicate.OR.some(choice=>matches(row,choice));
}
function fixture(actor:Actor|null=A,empty=false){
  const rows=empty?[]:[
    task('own',{assignedToId:A.id}),
    task('department',{departmentId:A.departmentId}),
    task('everyone'),
    task('other-person',{assignedToId:'synthetic-b'}),
    task('other-department',{departmentId:'department-b'}),
    task('created-by-me',{assignedToId:'synthetic-b',assignedById:A.id}),
    task('done-own',{assignedToId:A.id,status:'DONE',completedAt:new Date('2026-12-20T13:00:00.000Z')}),
    task('done-created-by-me',{assignedToId:'synthetic-b',assignedById:A.id,status:'DONE',completedAt:new Date('2026-12-20T13:00:00.000Z')})
  ];
  const calls={queries:[] as Query[],reactions:[] as string[][],auth:[] as string[],actions:0};
  const denied=new Error('Synthetic native sign-in required');
  const mocks:Record<string,unknown>={
    'react/jsx-runtime':jsx,
    'next/link':{default:(props:Record<string,unknown>)=>React.createElement('a',props)},
    '@/components/app-shell':{default:({children}:{children:ReactNode})=>React.createElement('main',null,children)},
    '@/components/reaction-bar':{default:()=>null},
    '@/lib/db':{db:{task:{async findMany(query:Query){calls.queries.push(structuredClone(query));return rows.filter(row=>matches(row,query.where));}}}},
    '@/lib/auth':{MANAGER_ROLES:['ADMIN','MANAGER'],
      async getCurrentUser(){calls.auth.push('current');return actor;},
      async requireUser(){calls.auth.push('required');if(!actor)throw denied;return actor;}},
    '@/lib/reactions':{async getReactionSummaries(type:string,ids:string[],actorId:string|null){
      assert.equal(type,'TASK');assert.equal(actorId,actor?.id??null);calls.reactions.push([...ids]);return {};
    }},
    '@/lib/format':{formatDateTime:(value:Date)=>value.toISOString()},
    '@/lib/actions/tasks':{
      completeTaskAction(){calls.actions++;throw Error('A task view cannot complete tasks');},
      reopenTaskAction(){calls.actions++;throw Error('A task view cannot reopen tasks');}
    }
  };
  const evaluatedPage={exports:{} as {default?:(props:{searchParams:Promise<Record<string,unknown>>})=>Promise<ReactNode>}};
  vm.runInNewContext(compiled,{module:evaluatedPage,exports:evaluatedPage.exports,require:(name:string)=>{
    if(!Object.hasOwn(mocks,name))throw Error('Unexpected page import '+name);return mocks[name];
  }},{filename:pageFile});
  const render=async(params:Record<string,unknown>={})=>renderToStaticMarkup(await evaluatedPage.exports.default!({searchParams:Promise.resolve(params)}));
  return {rows,calls,denied,render};
}

test('personal view contains own, department and everyone tasks without including all tasks just because the user manages them',async()=>{
  const f=fixture(),html=await f.render({scope:'mine'});
  assert.deepEqual(f.calls.reactions,[['own','department','everyone']]);
  assert.deepEqual(f.calls.auth,['required']);
  assert.match(html,/My tasks/);assert.match(html,/Assigned to you, your department or everyone/);
  assert.doesNotMatch(html,/Title other-person|Title other-department|Title created-by-me/);
  assert.equal(f.calls.actions,0);
});
test('a personal view without a department includes direct and everyone tasks only',async()=>{
  const f=fixture({...A,role:'EMPLOYEE',departmentId:null});
  await f.render({scope:'mine'});
  assert.deepEqual(f.calls.reactions,[['own','everyone']]);
  assert.equal(f.calls.actions,0);
});
test('assigned-by-me follow-through includes the current creator tasks across recipients',async()=>{
  const f=fixture(),html=await f.render({scope:'assigned'});
  assert.deepEqual(f.calls.reactions,[['created-by-me']]);
  assert.match(html,/Tasks you assigned/);
  assert.doesNotMatch(html,/Title other-person|Title own/);
  assert.equal(f.calls.actions,0);
});
test('done filtering and links retain the selected personal or creator view',async()=>{
  for(const [scope,id] of [['mine','done-own'],['assigned','done-created-by-me']]){
    const f=fixture(),html=await f.render({scope,status:'done'});
    assert.deepEqual(f.calls.reactions,[[id]]);
    assert.match(html,new RegExp('/tasks\\?status=open&amp;scope='+scope));
    assert.match(html,new RegExp('/tasks\\?status=done&amp;scope='+scope));
    assert.match(html,/<a[^>]+href="\/tasks\?status=done&amp;scope=mine"/);
    assert.match(html,/<a[^>]+href="\/tasks\?status=done&amp;scope=assigned"/);
    assert.match(html,/<a[^>]+href="\/tasks\?status=done&amp;scope=all"/);
    assert.equal(f.calls.actions,0);
  }
});
test('default and unknown view keep the established all-tasks listing and status semantics',async()=>{
  for(const scope of [undefined,'all','not-a-view',['mine','assigned']]){
    const f=fixture();await f.render({scope,status:['done','open']});
    assert.equal(f.calls.queries[0].where.status,'OPEN');
    assert.deepEqual(f.calls.reactions,[['own','department','everyone','other-person','other-department','created-by-me']]);
    assert.deepEqual(f.calls.auth,['current']);
    assert.deepEqual(f.calls.queries[0].orderBy,{createdAt:'desc'});
  }
});
test('personal and creator views require native sign-in before reading tasks or reactions',async()=>{
  for(const scope of ['mine','assigned']){
    const f=fixture(null);
    await assert.rejects(f.render({scope}),error=>error===f.denied);
    assert.equal(f.calls.queries.length,0);assert.equal(f.calls.reactions.length,0);assert.equal(f.calls.actions,0);
  }
});
test('URL actor and department values cannot select another persons personal or creator view',async()=>{
  for(const scope of ['mine','assigned']){
    const f=fixture();
    await f.render({scope,actorId:'synthetic-b',userId:'synthetic-b',departmentId:'department-b'});
    assert.deepEqual(f.calls.reactions,[scope==='mine'?['own','department','everyone']:['created-by-me']]);
    assert.doesNotMatch(JSON.stringify(f.calls.queries[0].where),/synthetic-b|department-b/);
  }
});
test('empty filtered views describe their actual scope in English and Spanish',async()=>{
  for(const preferredLang of ['EN','ES'] as const){
    for(const scope of ['mine','assigned']){
      const f=fixture({...A,preferredLang},true);
      const open=await f.render({scope}),done=await f.render({scope,status:'done'});
      assert.match(open,preferredLang==='ES'?/No hay tareas abiertas en esta vista/:/No open tasks in this view/);
      assert.match(done,preferredLang==='ES'?/No hay tareas completadas en esta vista/:/No completed tasks in this view/);
      assert.match(open,preferredLang==='ES'?/Mis tareas/:/My tasks/);
      assert.equal(f.calls.actions,0);
    }
  }
});
test('follow-through reads current synthetic task status after an explicit completion elsewhere',async()=>{
  const f=fixture();
  await f.render({scope:'assigned'});assert.deepEqual(f.calls.reactions.at(-1),['created-by-me']);
  const row=f.rows.find(row=>row.id==='created-by-me')!;row.status='DONE';row.completedAt=new Date('2026-12-20T14:00:00.000Z');
  await f.render({scope:'assigned'});assert.deepEqual(f.calls.reactions.at(-1),[]);
  const html=await f.render({scope:'assigned',status:'done'});
  assert.deepEqual(f.calls.reactions.at(-1),['created-by-me','done-created-by-me']);
  assert.match(html,/2026-12-20T14:00:00.000Z/);
  assert.equal(f.calls.actions,0);
});
