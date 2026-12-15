import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {PGlite} from '@electric-sql/pglite';

// Actual server action + real Zod + actual Task migration fragments.
// The injected Prisma-shaped adapter runs CAS SQL in local PGlite. Its single
// connection proves SQL/side-effect semantics, not production lock contention.
const actionFile=fileURLToPath(new URL('../lib/actions/tasks.ts',import.meta.url));
const requireSource=createRequire(actionFile);
const ts=requireSource('typescript') as typeof import('typescript');
const realZod:unknown=requireSource('zod');
const compiled=ts.transpileModule(readFileSync(actionFile,'utf8'),{
 fileName:actionFile,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;
const first=readFileSync(new URL('../prisma/migrations/20260813122949_tasks_announcements_push/migration.sql',import.meta.url),'utf8');
const second=readFileSync(new URL('../prisma/migrations/20260814010000_departments_reactions_mentions_edit/migration.sql',import.meta.url),'utf8');
const taskEnum=first.match(/CREATE TYPE "TaskStatus"[^;]+;/)?.[0];
const taskTable=first.match(/CREATE TABLE "Task" \([\s\S]*?\n\);/)?.[0];
assert.ok(taskEnum&&taskTable,'Actual Task migration must remain available');
const taskForeignKeys=first.split(/\r?\n/).filter(line=>line.startsWith('ALTER TABLE "Task"')).join('\n');
const taskDepartment=second.split(/\r?\n/).filter(line=>line.startsWith('ALTER TABLE "Task"')||line.startsWith('CREATE INDEX "Task_departmentId_idx"')).join('\n');
assert.match(taskDepartment,/ADD COLUMN "departmentId"/);
const oldFetch=globalThis.fetch;let networkCalls=0;
globalThis.fetch=async()=>{networkCalls++;throw Error('No external transport in task completion tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(networkCalls,0);});

type Actor={id:string;name:string;role:string;departmentId:string|null};
type TaskRow={id:string;title:string;details:string|null;assignedToId:string|null;departmentId:string|null;assignedById:string;status:'OPEN'|'DONE';completedAt:Date|null;createdAt:Date};
type UpdateManyArgs={where:{id:string;status:'OPEN'};data:{status:'DONE';completedAt:Date}};
type UpdateArgs={where:{id:string};data:{status:'OPEN';completedAt:null}};
type Actions={completeTaskAction:(id:string)=>Promise<void>;reopenTaskAction:(id:string)=>Promise<void>};
type Scenario={task?:Partial<TaskRow>|null;authError?:Error;findError?:Error;writeError?:Error;notifyError?:Error;deleteBeforeCas?:boolean};
const A:Actor={id:'employee-a',name:'Synthetic A',role:'EMPLOYEE',departmentId:'department-a'};
const B:Actor={id:'employee-b',name:'Synthetic B',role:'EMPLOYEE',departmentId:'department-a'};
const OUTSIDE:Actor={id:'outside',name:'Synthetic Outside',role:'EMPLOYEE',departmentId:'department-b'};
const MANAGER:Actor={id:'manager',name:'Synthetic Manager',role:'MANAGER',departmentId:null};
const ADMIN:Actor={id:'admin',name:'Synthetic Admin',role:'ADMIN',departmentId:null};
const taskId='synthetic-task';
const initialTask={title:'Synthetic <task> "quoted"',details:'Retained details',assignedToId:A.id,departmentId:null,assignedById:MANAGER.id,status:'OPEN' as const,completedAt:null};
function latch(){let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return {promise,release};}
async function fixture(scenario:Scenario={}){
 const database=new PGlite();
 await database.exec('CREATE TABLE "Department"(id text PRIMARY KEY);CREATE TABLE "User"(id text PRIMARY KEY);');
 await database.exec(taskEnum!+'\n'+taskTable!+'\n'+taskForeignKeys+'\n'+taskDepartment);
 await database.exec('INSERT INTO "Department" VALUES (\'department-a\'),(\'department-b\');');
 for(const id of [A.id,B.id,OUTSIDE.id,MANAGER.id,ADMIN.id])await database.query('INSERT INTO "User"(id) VALUES($1)',[id]);
 if(scenario.task!==null){
  const row={...initialTask,...scenario.task};
  await database.query('INSERT INTO "Task"(id,title,details,"assignedToId","departmentId","assignedById",status,"completedAt") VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
   [taskId,row.title,row.details,row.assignedToId,row.departmentId,row.assignedById,row.status,row.completedAt]);
 }
 const calls={auth:[] as string[],finds:[] as unknown[],updates:[] as UpdateArgs[],cas:[] as UpdateManyArgs[],casCounts:[] as number[],
  notifications:[] as {recipient:string;actor:string;payload:unknown;persisted:TaskRow|null}[],revalidated:[] as string[],roleChecks:[] as string[][]};
 let barrier:{arrived:number;total:number;ready:ReturnType<typeof latch>;release:ReturnType<typeof latch>}|null=null;
 const row=async()=>(await database.query<TaskRow>('SELECT * FROM "Task" WHERE id=$1',[taskId])).rows[0]||null;
 const db={task:{
  async findUnique(args:{where:{id:string}}){
   calls.finds.push(structuredClone(args));if(scenario.findError)throw scenario.findError;
   const found=(await database.query<TaskRow>('SELECT * FROM "Task" WHERE id=$1',[args.where.id])).rows[0]||null;
   const gate=barrier;if(gate){gate.arrived++;if(gate.arrived===gate.total)gate.ready.release();await gate.release.promise;}
   return found;
  },
  async updateMany(args:UpdateManyArgs){
   calls.cas.push(structuredClone(args));assert.deepEqual(args.where,{id:taskId,status:'OPEN'});assert.equal(args.data.status,'DONE');assert.ok(args.data.completedAt instanceof Date);
   if(scenario.writeError)throw scenario.writeError;
   if(scenario.deleteBeforeCas)await database.query('DELETE FROM "Task" WHERE id=$1',[args.where.id]);
   const result=await database.query('UPDATE "Task" SET status=$2,"completedAt"=$3 WHERE id=$1 AND status=$4 RETURNING id',
    [args.where.id,args.data.status,args.data.completedAt,args.where.status]);
   const count=result.rows.length;calls.casCounts.push(count);return {count};
  },
  async update(args:UpdateArgs){
   calls.updates.push(structuredClone(args));assert.deepEqual(args,{where:{id:taskId},data:{status:'OPEN',completedAt:null}},'Only unchanged native reopen may use unconditional update');
   if(scenario.writeError)throw scenario.writeError;
   const result=await database.query<TaskRow>('UPDATE "Task" SET status=$2,"completedAt"=$3 WHERE id=$1 RETURNING *',[args.where.id,args.data.status,args.data.completedAt]);return result.rows[0];
  },
  async create(){throw Error('Unexpected task create in completion fixture');},
 }};
 function actions(actor:Actor=A){
  const mocks:Record<string,unknown>={
   'next/cache':{revalidatePath(path:string){calls.revalidated.push(path);}},
   'next/navigation':{redirect(){throw Error('Unexpected redirect in completion/reopen');}},
   '@/lib/db':{db},
   '@/lib/auth':{
    async requireUser(){calls.auth.push(actor.id);if(scenario.authError)throw scenario.authError;return actor;},
    async requireRole(roles:string[]){calls.roleChecks.push([...roles]);if(scenario.authError)throw scenario.authError;if(!roles.includes(actor.role))throw Error('Synthetic role denial');return actor;},
    MANAGER_ROLES:['ADMIN','MANAGER'],
   },
   '@/lib/push':{
    async notifyUser(recipient:string,actorId:string,payload:unknown){calls.notifications.push({recipient,actor:actorId,payload:structuredClone(payload),persisted:await row()});if(scenario.notifyError)throw scenario.notifyError;},
    async sendLocalizedPushToUsers(){throw Error('Unexpected new-task push in completion fixture');},
   },
   zod:realZod,
  };
  const loaded={exports:{} as Record<string,unknown>};
  const load=vm.runInThisContext('(function(module,exports,require){'+compiled+'})',{filename:actionFile}) as (module:unknown,exports:unknown,require:(name:string)=>unknown)=>void;
  load(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Unexpected actual action import '+name);return mocks[name];});
  return loaded.exports as unknown as Actions;
 }
 return {database,calls,row,actions,holdReads(total=2){const gate={arrived:0,total,ready:latch(),release:latch()};barrier=gate;return gate;},close:()=>database.close()};
}
function refreshed(paths:string[],times=1){assert.deepEqual(paths,Array.from({length:times},()=>['/tasks','/']).flat());}
function noWrites(calls:Awaited<ReturnType<typeof fixture>>['calls']){
 assert.equal(calls.cas.length,0);assert.equal(calls.updates.length,0);assert.equal(calls.notifications.length,0);assert.equal(calls.revalidated.length,0);
}

test('actual completed action saves one OPEN to DONE edge with exact bilingual notification and no create',async()=>{
 const f=await fixture();try{
  await f.actions().completeTaskAction(taskId);
  const saved=await f.row();assert.equal(saved?.status,'DONE');assert.ok(saved?.completedAt instanceof Date);assert.equal(saved?.details,initialTask.details);
  assert.deepEqual(f.calls.casCounts,[1]);assert.equal(f.calls.notifications.length,1);const notice=f.calls.notifications[0];
  assert.equal(notice.recipient,MANAGER.id);assert.equal(notice.actor,A.id);assert.equal(notice.persisted?.status,'DONE');
  assert.deepEqual(notice.payload,{EN:{title:'Task completed',body:'Synthetic A marked "Synthetic <task> "quoted"" done',url:'/tasks'},ES:{title:'Tarea completada',body:'Synthetic A marcó "Synthetic <task> "quoted"" como hecha',url:'/tasks'}});
  assert.equal(f.calls.updates.length,0);refreshed(f.calls.revalidated);
 }finally{await f.close();}
});
test('repeated completion and an already DONE record preserve first timestamp and do not notify again',async()=>{
 const firstDate=new Date('2026-12-01T12:00:00.000Z'),f=await fixture({task:{status:'DONE',completedAt:firstDate}});try{
  const before=await f.row();await f.actions().completeTaskAction(taskId);await f.actions().completeTaskAction(taskId);
  const after=await f.row();assert.equal(after?.completedAt?.toISOString(),before?.completedAt?.toISOString());assert.deepEqual(f.calls.casCounts,[0,0]);
  assert.equal(f.calls.notifications.length,0);refreshed(f.calls.revalidated,2);
 }finally{await f.close();}
});
test('two allowed callers that both read OPEN yield one local SQL CAS winner and one notification',async()=>{
 const f=await fixture({task:{assignedToId:null,departmentId:'department-a'}});try{
  const gate=f.holdReads(),one=f.actions(A).completeTaskAction(taskId),two=f.actions(B).completeTaskAction(taskId);
  await gate.ready.promise;assert.equal(gate.arrived,2);assert.equal(f.calls.cas.length,0);gate.release.release();await Promise.all([one,two]);
  assert.deepEqual([...f.calls.casCounts].sort(),[0,1]);assert.equal(f.calls.notifications.length,1);
  assert.ok([A.id,B.id].includes(f.calls.notifications[0].actor));assert.equal(f.calls.notifications[0].persisted?.status,'DONE');
  const timestamp=(await f.row())?.completedAt?.toISOString();await f.actions(A).completeTaskAction(taskId);
  assert.equal((await f.row())?.completedAt?.toISOString(),timestamp);assert.equal(f.calls.notifications.length,1);refreshed(f.calls.revalidated,3);
 }finally{await f.close();}
});
test('an explicit manager reopen permits one later completion edge with no reopening notification',async()=>{
 const f=await fixture();try{
  await f.actions().completeTaskAction(taskId);assert.equal(f.calls.notifications.length,1);
  await f.actions(MANAGER).reopenTaskAction(taskId);assert.equal((await f.row())?.status,'OPEN');assert.equal((await f.row())?.completedAt,null);assert.equal(f.calls.notifications.length,1);
  await f.actions().completeTaskAction(taskId);await f.actions().completeTaskAction(taskId);
  assert.deepEqual(f.calls.casCounts,[1,1,0]);assert.equal(f.calls.notifications.length,2);assert.equal(f.calls.updates.length,1);
  assert.deepEqual(f.calls.roleChecks,[['ADMIN','MANAGER']]);refreshed(f.calls.revalidated,4);
 }finally{await f.close();}
});
test('all existing permission branches may complete: assignee, everyone, department, manager and admin',async()=>{
 const cases:Array<{actor:Actor;task:Partial<TaskRow>}>= [
  {actor:A,task:{assignedToId:A.id,departmentId:null}},
  {actor:OUTSIDE,task:{assignedToId:null,departmentId:null}},
  {actor:B,task:{assignedToId:null,departmentId:'department-a'}},
  {actor:MANAGER,task:{assignedToId:OUTSIDE.id,departmentId:'department-b'}},
  {actor:ADMIN,task:{assignedToId:OUTSIDE.id,departmentId:'department-b'}},
 ];
 for(const entry of cases){const f=await fixture({task:entry.task});try{
  await f.actions(entry.actor).completeTaskAction(taskId);assert.deepEqual(f.calls.casCounts,[1]);assert.equal(f.calls.notifications.length,1);assert.equal(f.calls.notifications[0].actor,entry.actor.id);refreshed(f.calls.revalidated);
 }finally{await f.close();}}
});
test('unassigned is not everyone when department exists, and unrelated person/department cannot complete',async()=>{
 for(const task of [{assignedToId:A.id,departmentId:null},{assignedToId:null,departmentId:'department-a'}]){
  const f=await fixture({task});try{await f.actions(OUTSIDE).completeTaskAction(taskId);noWrites(f.calls);assert.equal((await f.row())?.status,'OPEN');}finally{await f.close();}
 }
});
test('missing task returns with no write, notification or refresh',async()=>{
 const f=await fixture({task:null});try{await f.actions().completeTaskAction(taskId);assert.equal(f.calls.finds.length,1);noWrites(f.calls);}finally{await f.close();}
});
test('native authentication exceptions remain exact and prevent any task lookup',async()=>{
 for(const reason of ['anonymous','inactive','expired']){const failure=new Error('Synthetic '+reason),f=await fixture({authError:failure});try{
  await assert.rejects(f.actions().completeTaskAction(taskId),e=>e===failure);assert.equal(f.calls.finds.length,0);noWrites(f.calls);
 }finally{await f.close();}}
});
test('read and CAS database errors propagate unchanged without notification or refresh',async()=>{
 for(const key of ['findError','writeError'] as const){const failure=new Error('Synthetic database failure'),f=await fixture({[key]:failure});try{
  await assert.rejects(f.actions().completeTaskAction(taskId),e=>e===failure);assert.equal(f.calls.notifications.length,0);assert.equal(f.calls.revalidated.length,0);
  assert.equal((await f.row())?.status,'OPEN');assert.equal(f.calls.cas.length,key==='findError'?0:1);
 }finally{await f.close();}}
});
test('best-effort notification rejection retains DONE and cannot resend on repeat completion',async()=>{
 const f=await fixture({notifyError:new Error('Synthetic push unavailable')});try{
  await assert.doesNotReject(f.actions().completeTaskAction(taskId));const first=(await f.row())?.completedAt?.toISOString();
  await f.actions().completeTaskAction(taskId);assert.equal((await f.row())?.completedAt?.toISOString(),first);
  assert.deepEqual(f.calls.casCounts,[1,0]);assert.equal(f.calls.notifications.length,1);refreshed(f.calls.revalidated,2);
 }finally{await f.close();}
});
test('native reopen remains manager-only and use-server runtime exports remain async actions',async()=>{
 const f=await fixture();try{
  await assert.rejects(f.actions(A).reopenTaskAction(taskId),/Synthetic role denial/);noWrites(f.calls);
  const actions=f.actions();assert.deepEqual(Object.keys(actions).sort(),['completeTaskAction','createTaskAction','reopenTaskAction']);
  for(const action of Object.values(actions))assert.equal(action.constructor.name,'AsyncFunction');
 }finally{await f.close();}
});

test('row removed after authorized lookup is a CAS zero no-op with refresh and no notification',async()=>{
 const f=await fixture({deleteBeforeCas:true});try{
  await assert.doesNotReject(f.actions().completeTaskAction(taskId));assert.equal(await f.row(),null);
  assert.equal(f.calls.finds.length,1);assert.deepEqual(f.calls.casCounts,[0]);assert.equal(f.calls.notifications.length,0);refreshed(f.calls.revalidated);
 }finally{await f.close();}
});
