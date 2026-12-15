import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

// Evaluate the actual use-server module; mock only its imported side effects.
// Real Zod performs all original transforms/bounds/first-issue validation.
const actionFile=fileURLToPath(new URL('../lib/actions/tasks.ts',import.meta.url));
const requireSource=createRequire(actionFile);
const ts=requireSource('typescript') as typeof import('typescript');
const realZod:unknown=requireSource('zod');
const compiled=ts.transpileModule(readFileSync(actionFile,'utf8'),{
 fileName:actionFile,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;
const oldFetch=globalThis.fetch;let externalCalls=0;
globalThis.fetch=async()=>{externalCalls++;throw Error('External transport forbidden in task-create tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(externalCalls,0);});

type Actor={id:string;name:string;role:string};
type Person={id:string;name:string;active:boolean};
type Department={id:string;name:string};
type CreateData={title:string;details:string|undefined;assignedToId:string|undefined;departmentId:string|undefined;assignedById:string};
type TargetArgs={where:{id:string}};
type MemberArgs={where:{departmentId:string;active:true;id:{not:string}};select:{id:true}};
type Fault='auth'|'person'|'department'|'members'|'create'|'push'|'cache';
type Scenario={actor?:Actor;person?:Person|null;department?:Department|null;members?:Array<{id:string}>;fault?:Fault;failure?:Error};
type State={error?:string};
const MANAGER:Actor={id:'synthetic-manager',name:'Synthetic Manager',role:'MANAGER'};
const PERSON:Person={id:'synthetic-person',name:'Synthetic <Person>',active:true};
const DEPARTMENT:Department={id:'synthetic-department',name:'Synthetic Department'};
const CONFLICT='Choose one target: a person or a department. / Elige un destinatario: una persona o un departamento.';
function fixture(scenario:Scenario={}){
 const actor=scenario.actor??MANAGER,failure=scenario.failure??new Error('Synthetic injected '+scenario.fault);
 const person=Object.hasOwn(scenario,'person')?scenario.person:PERSON,department=Object.hasOwn(scenario,'department')?scenario.department:DEPARTMENT;
 const calls={events:[] as string[],roles:[] as string[][],people:[] as TargetArgs[],departments:[] as TargetArgs[],members:[] as MemberArgs[],
  creates:[] as {data:CreateData}[],persisted:[] as CreateData[],pushes:[] as {recipients:string[]|'all';payload:unknown}[],cache:[] as string[],redirects:[] as string[]};
 const fail=(at:Fault)=>{if(scenario.fault===at)throw failure;};
 const marker=Symbol('synthetic redirect');
 const mocks:Record<string,unknown>={
  zod:realZod,
  'next/cache':{revalidatePath(path:string){calls.events.push('cache:'+path);calls.cache.push(path);fail('cache');}},
  'next/navigation':{redirect(path:string){calls.events.push('redirect');calls.redirects.push(path);throw Object.assign(new Error('Synthetic NEXT_REDIRECT'),{marker});}},
  '@/lib/auth':{
   MANAGER_ROLES:['ADMIN','MANAGER'],
   async requireRole(roles:string[]){calls.events.push('auth');calls.roles.push([...roles]);fail('auth');if(!roles.includes(actor.role))throw failure;return actor;},
   async requireUser(){throw Error('Unexpected completion auth in create fixture');},
  },
  '@/lib/db':{db:{
   user:{
    async findUnique(args:TargetArgs){calls.events.push('person');calls.people.push(structuredClone(args));fail('person');return person;},
    async findMany(args:MemberArgs){calls.events.push('members');calls.members.push(structuredClone(args));fail('members');return scenario.members??[{id:'synthetic-member-a'},{id:'synthetic-member-b'}];},
   },
   department:{async findUnique(args:TargetArgs){calls.events.push('department');calls.departments.push(structuredClone(args));fail('department');return department;}},
   task:{
    async create(args:{data:CreateData}){calls.events.push('create');calls.creates.push(structuredClone(args));fail('create');calls.persisted.push(structuredClone(args.data));return {id:'synthetic-task',...args.data};},
    async findUnique(){throw Error('Unexpected completion task read');},async update(){throw Error('Unexpected task update');},async updateMany(){throw Error('Unexpected completion CAS');},
   },
  }},
  '@/lib/push':{
   async sendLocalizedPushToUsers(recipients:string[]|'all',payload:unknown){calls.events.push('push');calls.pushes.push({recipients:structuredClone(recipients),payload:structuredClone(payload)});fail('push');},
   async notifyUser(){throw Error('Unexpected completion notification');},
  },
 };
 const loaded={exports:{} as Record<string,unknown>};
 const evaluate=vm.runInThisContext('(function(module,exports,require){'+compiled+'})',{filename:actionFile}) as (loaded:unknown,exports:unknown,require:(name:string)=>unknown)=>void;
 evaluate(loaded,loaded.exports,name=>{assert.ok(Object.hasOwn(mocks,name),'Unexpected actual action dependency '+name);return mocks[name];});
 const create=loaded.exports.createTaskAction as (state:State,form:FormData)=>Promise<State>;
 assert.equal(typeof create,'function');
 function form(changes:Record<string,string|Blob|null>={}){
  const data=new FormData();for(const [name,value]of Object.entries({title:'  Synthetic <task>  ',details:'  Retained details  ',...changes}))if(value!==null)data.set(name,value);return data;
 }
 async function run(changes:Record<string,string|Blob|null>|FormData={}){
  try{return {state:await create({},changes instanceof FormData?changes:form(changes)),redirected:false};}
  catch(error){if((error as {marker?:symbol}).marker===marker)return {state:undefined,redirected:true};throw error;}
 }
 return {calls,run,form,failure,runtimeExports:loaded.exports};
}
function noOperational(calls:ReturnType<typeof fixture>['calls']){
 assert.equal(calls.people.length,0);assert.equal(calls.departments.length,0);assert.equal(calls.members.length,0);
 assert.equal(calls.creates.length,0);assert.equal(calls.persisted.length,0);assert.equal(calls.pushes.length,0);assert.equal(calls.cache.length,0);assert.equal(calls.redirects.length,0);
}
function successful(f:ReturnType<typeof fixture>,result:{redirected:boolean},expected:CreateData,recipients:string[]|'all',target:string|null){
 assert.equal(result.redirected,true);assert.deepEqual(f.calls.roles,[['ADMIN','MANAGER']]);assert.deepEqual(f.calls.persisted,[expected]);assert.equal(f.calls.creates.length,1);
 assert.deepEqual(f.calls.pushes,[{recipients,payload:{EN:{title:target?'New task for '+target:'New task for everyone',body:expected.title,url:'/tasks'},ES:{title:target?'Nueva tarea para '+target:'Nueva tarea para todos',body:expected.title,url:'/tasks'}}}]);
 assert.deepEqual(f.calls.cache,['/tasks','/']);assert.deepEqual(f.calls.redirects,['/tasks']);
 assert.ok(f.calls.events.indexOf('create')<f.calls.events.indexOf('push'));assert.ok(f.calls.events.indexOf('push')<f.calls.events.indexOf('cache:/tasks'));
}

test('both trimmed nonempty targets fail with fixed bilingual error before lookup, create, push or navigation',async()=>{
 for(const targets of [
  {assignedToId:PERSON.id,departmentId:DEPARTMENT.id},
  {assignedToId:'  '+PERSON.id+'  ',departmentId:' \t'+DEPARTMENT.id+'\n'},
  {assignedToId:'unknown-person',departmentId:'unknown-department'},
 ]){
  for(const scenario of [{},{person:null,department:null},{person:{...PERSON,active:false}}] as Scenario[]){
   const f=fixture(scenario),result=await f.run(targets);assert.deepEqual(result,{state:{error:CONFLICT},redirected:false});assert.deepEqual(f.calls.events,['auth']);noOperational(f.calls);
  }
 }
});
test('manager role gate runs before input access or conflict validation',async()=>{
 for(const actor of [MANAGER,{...MANAGER,role:'EMPLOYEE'}]){
  const failure=new Error('Synthetic unauthenticated/inactive/role denial'),f=fixture({actor,fault:'auth',failure});
  class UnreadableForm extends FormData{override get():FormDataEntryValue|null{throw Error('Input must not be read before auth');}}
  await assert.rejects(f.run(new UnreadableForm()),error=>error===failure);assert.deepEqual(f.calls.events,['auth']);noOperational(f.calls);
 }
 const employee=fixture({actor:{...MANAGER,role:'EMPLOYEE'}});await assert.rejects(employee.run({assignedToId:PERSON.id,departmentId:DEPARTMENT.id}),error=>error===employee.failure);noOperational(employee.calls);
});
test('original schema first-issue messages precede target conflict including trim and bounds',async()=>{
 const cases:Array<[Record<string,string|Blob|null>,string]>=[
  [{title:'  ',details:'x'.repeat(2001)},'Title is required'],
  [{title:'x'.repeat(201),details:'x'.repeat(2001)},'Too big: expected string to have <=200 characters'],
  [{details:'x'.repeat(2001)},'Too big: expected string to have <=2000 characters'],
 ];
 for(const [changes,error]of cases){const f=fixture(),result=await f.run({assignedToId:PERSON.id,departmentId:DEPARTMENT.id,...changes});assert.deepEqual(result.state,{error});noOperational(f.calls);}
 for(const changes of [{title:null},{title:new Blob(['not text'])},{assignedToId:new Blob(['not text'])}] as Array<Record<string,string|Blob|null>>){
  const f=fixture(),result=await f.run({assignedToId:PERSON.id,departmentId:DEPARTMENT.id,...changes});assert.ok(result.state?.error);assert.notEqual(result.state?.error,CONFLICT);noOperational(f.calls);
 }
});
test('everyone remains valid for absent, empty or whitespace targets with exact server assigner and trimmed content',async()=>{
 for(const targets of [{},{assignedToId:'',departmentId:''},{assignedToId:'  \t',departmentId:'\n '},{assignedToId:'',departmentId:' '}] as Array<Record<string,string>>){
  const f=fixture(),result=await f.run({...targets,assignedById:'forged-client',actorId:'forged-client'});
  successful(f,result,{title:'Synthetic <task>',details:'Retained details',assignedToId:undefined,departmentId:undefined,assignedById:MANAGER.id},'all',null);
  assert.equal(f.calls.people.length+f.calls.departments.length+f.calls.members.length,0);
 }
});
test('person-only and person plus whitespace department preserve target lookup, data and person recipients',async()=>{
 for(const departmentId of [null,'',' \t']){
  const f=fixture(),result=await f.run({assignedToId:'  '+PERSON.id+'  ',departmentId});
  successful(f,result,{title:'Synthetic <task>',details:'Retained details',assignedToId:PERSON.id,departmentId:undefined,assignedById:MANAGER.id},[PERSON.id],PERSON.name);
  assert.deepEqual(f.calls.people,[{where:{id:PERSON.id}}]);assert.equal(f.calls.departments.length+f.calls.members.length,0);
 }
});
test('department-only plus whitespace person preserves filtered members and canonical department recipients',async()=>{
 for(const assignedToId of [null,'',' \t']){
  const f=fixture(),result=await f.run({departmentId:'  '+DEPARTMENT.id+'  ',assignedToId});
  successful(f,result,{title:'Synthetic <task>',details:'Retained details',assignedToId:undefined,departmentId:DEPARTMENT.id,assignedById:MANAGER.id},['synthetic-member-a','synthetic-member-b'],DEPARTMENT.name);
  assert.equal(f.calls.people.length,0);assert.deepEqual(f.calls.departments,[{where:{id:DEPARTMENT.id}}]);
  assert.deepEqual(f.calls.members,[{where:{departmentId:DEPARTMENT.id,active:true,id:{not:MANAGER.id}},select:{id:true}}]);
 }
 const f=fixture({members:[]}),result=await f.run({departmentId:DEPARTMENT.id});
 successful(f,result,{title:'Synthetic <task>',details:'Retained details',assignedToId:undefined,departmentId:DEPARTMENT.id,assignedById:MANAGER.id},[],DEPARTMENT.name);
});
test('exact content bounds and original empty details semantics remain accepted for manager and admin',async()=>{
 for(const role of ['MANAGER','ADMIN'])for(const details of [null,'','  ',' '+'d'.repeat(2000)+' ']){
  const f=fixture({actor:{...MANAGER,role}}),result=await f.run({title:' '+'t'.repeat(200)+' ',details});
  successful(f,result,{title:'t'.repeat(200),details:details===null||details===''?undefined:details.trim(),assignedToId:undefined,departmentId:undefined,assignedById:MANAGER.id},'all',null);
 }
});
test('single missing/inactive person or missing department keeps original error and produces no task',async()=>{
 for(const person of [null,{...PERSON,active:false}]){
  const f=fixture({person}),result=await f.run({assignedToId:PERSON.id});assert.deepEqual(result.state,{error:'Selected person not found.'});
  assert.equal(f.calls.people.length,1);assert.equal(f.calls.departments.length+f.calls.members.length+f.calls.creates.length+f.calls.pushes.length+f.calls.cache.length+f.calls.redirects.length,0);
 }
 const f=fixture({department:null}),result=await f.run({departmentId:DEPARTMENT.id});assert.deepEqual(result.state,{error:'Selected department not found.'});
 assert.equal(f.calls.departments.length,1);assert.equal(f.calls.people.length+f.calls.members.length+f.calls.creates.length+f.calls.pushes.length+f.calls.cache.length+f.calls.redirects.length,0);
});
test('original lookup/create/member errors propagate unchanged with no automatic retry',async()=>{
 for(const fault of ['person','department','create','members'] as const){
  const failure=new Error('Synthetic '+fault+' failure'),f=fixture({fault,failure});
  const targets:Record<string,string>=fault==='person'?{assignedToId:PERSON.id}:fault==='department'||fault==='members'?{departmentId:DEPARTMENT.id}:{};
  await assert.rejects(f.run(targets),error=>error===failure);
  assert.equal(f.calls.creates.length,fault==='create'||fault==='members'?1:0);assert.equal(f.calls.persisted.length,fault==='members'?1:0);
  assert.equal(f.calls.pushes.length+f.calls.cache.length+f.calls.redirects.length,0);
 }
});
test('best-effort push failure after create remains one attempt and still refreshes and redirects',async()=>{
 const f=fixture({fault:'push'}),result=await f.run({assignedToId:PERSON.id});
 successful(f,result,{title:'Synthetic <task>',details:'Retained details',assignedToId:PERSON.id,departmentId:undefined,assignedById:MANAGER.id},[PERSON.id],PERSON.name);
});
test('cache exception after persisted create and push remains an exception without retry or redirect',async()=>{
 const failure=new Error('Synthetic cache failure'),f=fixture({fault:'cache',failure});
 await assert.rejects(f.run(),error=>error===failure);assert.equal(f.calls.creates.length,1);assert.equal(f.calls.persisted.length,1);assert.equal(f.calls.pushes.length,1);assert.deepEqual(f.calls.cache,['/tasks']);assert.equal(f.calls.redirects.length,0);
});
test('use-server module retains exactly three async runtime actions',()=>{
 const f=fixture();assert.deepEqual(Object.keys(f.runtimeExports).sort(),['completeTaskAction','createTaskAction','reopenTaskAction']);
 for(const value of Object.values(f.runtimeExports))assert.equal((value as {constructor:{name:string}}).constructor.name,'AsyncFunction');
});
