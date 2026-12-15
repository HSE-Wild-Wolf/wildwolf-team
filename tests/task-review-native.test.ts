import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {PGlite} from '@electric-sql/pglite';
import * as sourceModule from '../lib/task-review-source';
import * as projectionModule from '../lib/task-review-projection';
import type {TaskReview} from '../lib/task-review';

type Data=Record<string,unknown>;
type Sql={text:string;values:unknown[];strings:readonly string[]};
type Database={query:(sql:string,parameters:readonly[string,string])=>Promise<unknown>};
const ID='8a1db44f-9cce-4702-9381-ff6f848a1135',OTHER='2d5759b7-f23c-43a2-8574-f45becf4316b',ACTOR='manager-a',OTHER_ACTOR='manager-b';
const ORIGINAL='  Exact <task source> & español 😀  ';
const wrapperFile=fileURLToPath(new URL('../lib/task-review-native.ts',import.meta.url));
const from=createRequire(wrapperFile),ts=from('typescript') as typeof import('typescript');
const compiled=ts.transpileModule(readFileSync(wrapperFile,'utf8'),{fileName:wrapperFile,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const oldFetch=globalThis.fetch;let network=0;globalThis.fetch=async()=>{network++;throw Error('No transport in native TaskReview tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});
const runtime=from('@prisma/client/runtime/client') as {sqltag:(strings:readonly string[],...parameters:unknown[])=>Sql};
function projection(changes:Data={}):Data{return {
 source:{id:ID,actor_id:ACTOR,entity_type:'work_order',entity_id:'WO-SYNTHETIC',message:ORIGINAL,state:'complete',is_test:false,created_at:'2026-12-15T13:00:00.000Z',...changes},
 callerBinding:{requestId:ID,actorId:ACTOR,mode:'copy_capable',hasVoiceSource:false},hasVoiceReservation:false,hasLiveDelegation:false,
};}
function fullUser(changes:Data={}):Data{return {id:ACTOR,name:'NEVER-RETURN-NAME',role:'MANAGER',active:true,preferredLang:'EN',departmentId:'NEVER-RETURN-DEPARTMENT',email:'NEVER-RETURN-EMAIL',...changes};}
type Options={user?:Data;authError?:Error;query?:(sql:Sql)=>Promise<unknown>;queryDrive?:boolean;constant?:string;sentSQL?:string;parameters?:readonly[string,string]};
function fixture(options:Options={}){
 let user=options.user??fullUser();const events:string[]=[],roles:string[][]=[],queries:Array<{text:string;values:unknown[];strings:readonly string[]}>=[];
 let forbidden=0,factories=0;
 const query=async(sql:Sql)=>{events.push('query');queries.push({text:sql.text,values:[...sql.values],strings:[...sql.strings]});return options.query?options.query(sql):[{projection:projection()}];};
 const db=new Proxy({$queryRaw:query},{get(target,key){if(key==='$queryRaw')return target.$queryRaw;forbidden++;throw Error('Forbidden database capability '+String(key));}});
 const prisma=new Proxy({sql:runtime.sqltag},{get(target,key){if(key==='sql')return target.sql;forbidden++;throw Error('Forbidden Prisma capability '+String(key));}});
 const constant=options.constant??projectionModule.TASK_REVIEW_PROJECTION_SQL;
 const injectedProjection={
  TASK_REVIEW_PROJECTION_SQL:constant,
  createTaskReviewProjectionReader(database:Database){
   factories++;
   if(!options.queryDrive)return projectionModule.createTaskReviewProjectionReader(database);
   // Drive only the actual wrapper's binder on malformed-statement tests.
   return async(id:string,actor:string)=>{await database.query(options.sentSQL??constant,options.parameters??[id,actor]);return projection();};
  },
 };
 const mocks:Record<string,unknown>={
  'server-only':{},
  '@/lib/generated/prisma/client':{Prisma:prisma},
  '@/lib/db':{db},
  '@/lib/auth':{MANAGER_ROLES:['ADMIN','MANAGER'],requireRole:async(allowed:string[])=>{events.push('auth');roles.push([...allowed]);if(options.authError)throw options.authError;return user;}},
  './task-review-source':sourceModule,
  './task-review-projection':injectedProjection,
 };
 const loaded={exports:{} as Record<string,unknown>};
 const evaluate=vm.runInThisContext('(function(module,exports,require){'+compiled+'})',{filename:wrapperFile}) as (loaded:unknown,exports:unknown,require:(id:string)=>unknown)=>void;
 evaluate(loaded,loaded.exports,id=>{assert.ok(Object.hasOwn(mocks,id),'Unexpected wrapper import '+id);return mocks[id];});
 const load=loaded.exports.loadNativeTaskReview as (id:unknown)=>Promise<TaskReview|null>;
 assert.equal(typeof load,'function');
 return {load,events,roles,queries,setUser(next:Data){user=next;},runtimeExports:loaded.exports,get forbidden(){return forbidden;},get factories(){return factories;}};
}
async function migrated(){
 const db=new PGlite();await db.exec('CREATE TABLE "User"(id text PRIMARY KEY)');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot'])await db.exec(readFileSync(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 await db.query('INSERT INTO "User"(id) VALUES($1),($2)',[ACTOR,OTHER_ACTOR]);
 await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test,created_at) VALUES($1,$2,'work_order','WO-SYNTHETIC',$3,'complete',false,'2026-12-15T13:00:00Z')",[ID,ACTOR,ORIGINAL]);
 const audit=async(action='assist_caller_bound',actor=ACTOR)=>{await db.query("INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,'{\"mode\":\"copy_capable\",\"sessionHash\":\"NEVER-RETURN-SESSION\"}')",[actor,action,ID]);};
 await audit();return {db,audit,close:()=>db.close()};
}

test('import allocates one reader closure without native auth, SQL, forbidden capability or route/action exports',()=>{
 const f=fixture();assert.equal(f.factories,1);assert.deepEqual(f.events,[]);assert.equal(f.queries.length,0);assert.equal(f.forbidden,0);
 assert.deepEqual(Object.keys(f.runtimeExports),['loadNativeTaskReview']);
});
test('actual wrapper uses real Prisma.sql with exact fixed text and two bound values, projecting only four native fields',async()=>{
 for(const role of ['ADMIN','MANAGER'])for(const preferredLang of ['EN','ES']){
  let privateReads=0;const user=fullUser({role,preferredLang});
  for(const key of ['name','email','departmentId','pinHash','privateRelation'])Object.defineProperty(user,key,{enumerable:true,get(){privateReads++;throw Error('Private User field read');}});
  const f=fixture({user}),view=await f.load(ID);assert.ok(view);assert.equal(view.creationEnabled,false);assert.equal(view.interfaceLanguage,preferredLang==='ES'?'es':'en');
  assert.equal(view.source.originalText,ORIGINAL);assert.doesNotMatch(JSON.stringify(view),/NEVER-RETURN/);assert.equal(privateReads,0);assert.equal(f.forbidden,0);
  assert.deepEqual(f.events,['auth','query']);assert.deepEqual(f.roles,[['ADMIN','MANAGER']]);
  assert.equal(f.queries[0].text,projectionModule.TASK_REVIEW_PROJECTION_SQL);assert.deepEqual(f.queries[0].values,[ID,ACTOR]);assert.equal(f.queries[0].strings.length,3);
  assert.equal(f.queries[0].text.includes(ID),false);assert.equal(f.queries[0].text.includes(ACTOR),false);assert.equal(Object.isFrozen(view),true);
 }
});
test('real wrapper Prisma-array normalization composes with actual migrated PGlite SQL and frozen foundation',async()=>{
 const p=await migrated();try{
  const f=fixture({query:async sql=>(await p.db.query(sql.text,[...sql.values])).rows});
  const en=await f.load(ID.toUpperCase());assert.ok(en);assert.equal(en.source.chatRequestId,ID);assert.equal(en.interfaceLanguage,'en');
  f.setUser(fullUser({preferredLang:'ES'}));const es=await f.load(ID);assert.ok(es);assert.equal(es.interfaceLanguage,'es');assert.equal(es.source.originalText,ORIGINAL);
  assert.deepEqual(f.queries.map(q=>q.values),[[ID,ACTOR],[ID,ACTOR]]);assert.equal(f.forbidden,0);
  f.setUser(fullUser({id:OTHER_ACTOR}));assert.equal(await f.load(ID),null);assert.deepEqual(f.queries.at(-1)?.values,[ID,OTHER_ACTOR]);
  f.setUser(fullUser());await p.audit();assert.equal(await f.load(ID),null);
 }finally{await p.close();}
});
test('real composition cannot bypass another-actor voice reservation through native wrapper',async()=>{
 const p=await migrated();try{
  await p.audit('voice_request_reserved',OTHER_ACTOR);
  const f=fixture({query:async sql=>(await p.db.query(sql.text,[...sql.values])).rows});assert.equal(await f.load(ID),null);assert.equal(f.queries.length,1);assert.equal(f.forbidden,0);
 }finally{await p.close();}
});
test('native auth/redirect errors propagate first even for malformed IDs, without SQL or private access',async()=>{
 for(const error of [new Error('Native auth denied'),Object.assign(new Error('Synthetic redirect'),{digest:'NEXT_REDIRECT;synthetic'})]){
  for(const id of [ID,null,{toString(){throw Error('No input coercion');}}]){
   const f=fixture({authError:error});await assert.rejects(f.load(id),value=>value===error);assert.deepEqual(f.events,['auth']);assert.equal(f.queries.length,0);assert.equal(f.forbidden,0);
  }
 }
});
test('malformed or inactive nonmanager native projections fail before source query without defaulting role language or actor',async()=>{
 for(const changes of [{role:'EMPLOYEE'},{role:'manager'},{active:false},{active:undefined},{preferredLang:'FR'},{preferredLang:undefined},{id:undefined},{id:"x' OR 1=1 --"},{id:'ww-ai-verification-native'}]){
  const f=fixture({user:fullUser(changes)});assert.equal(await f.load(ID),null);assert.deepEqual(f.events,['auth']);assert.equal(f.queries.length,0);assert.equal(f.forbidden,0);
 }
});
test('invalid request IDs still authorize first and never query; uppercase is canonicalized by outer loader',async()=>{
 const f=fixture();for(const id of [null,undefined,'',42,[],ID+'\n',ID+'?actor=other',Object(ID)]){assert.equal(await f.load(id),null);}
 assert.equal(f.queries.length,0);assert.equal(f.roles.length,8);assert.ok(await f.load(ID.toUpperCase()));assert.deepEqual(f.queries[0].values,[ID,ACTOR]);
});
test('native identity role and source are reread on each call with no eligibility cache',async()=>{
 let rows:unknown=[{projection:projection()}];const f=fixture({query:async()=>rows});
 const saved=await f.load(ID);assert.ok(saved);f.setUser(fullUser({role:'EMPLOYEE'}));assert.equal(await f.load(ID),null);assert.equal(f.queries.length,1);
 f.setUser(fullUser());rows=[];assert.equal(await f.load(ID),null);assert.equal(f.roles.length,3);assert.equal(f.queries.length,2);assert.equal(saved.source.originalText,ORIGINAL);
});
test('Prisma raw result must be an array with one minimal row; malformed source never falls back to create',async()=>{
 const values:unknown[]=[null,{}, {rows:[{projection:projection()}]},[],[{projection:projection()},{projection:projection()}],[{projection:null}],[{projection:projection(),extra:true}],[{projection:projection({id:OTHER})}],[{projection:projection({actor_id:OTHER_ACTOR})}]];
 for(const value of values){const f=fixture({query:async()=>value});assert.equal(await f.load(ID),null);assert.equal(f.queries.length,1);assert.equal(f.forbidden,0);}
});
test('query failures become source-unavailable without retries while native authorization remains separate',async()=>{
 for(const failure of [new Error('permission denied with synthetic private details'),Object.assign(new Error('synthetic timeout'),{name:'TimeoutError'}),new Error('connection refused')]){
  const f=fixture({query:async()=>{throw failure;}});assert.equal(await f.load(ID),null);assert.equal(f.queries.length,1);assert.deepEqual(f.events,['auth','query']);assert.equal(f.forbidden,0);
 }
});
test('wrong incoming statement and malformed positional markers fail before Prisma database call',async()=>{
 const original=projectionModule.TASK_REVIEW_PROJECTION_SQL;
 const identity=fixture({queryDrive:true,sentSQL:original+' '});assert.equal(await identity.load(ID),null);assert.deepEqual(identity.events,['auth']);assert.equal(identity.queries.length,0);
 const malformed=[
  'SELECT $2::text,$1::uuid',original.replace('$2','$1'),original.replace('$1','$0'),original.replace('$2','$3'),
  original.replace('$1','$10'),original.replace('$2','$20'),original.replace('$2','actor'),original+' /* $1 */',
 ];
 for(const constant of malformed){
  const f=fixture({queryDrive:true,constant});assert.equal(await f.load(ID),null);assert.deepEqual(f.events,['auth']);assert.equal(f.queries.length,0);assert.equal(f.forbidden,0);
 }
});
