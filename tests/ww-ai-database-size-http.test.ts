import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {DATABASE_SIZE_SQL} from '../lib/ww-ai-database-size';
import {digest} from '../lib/ww-ai-rules';

const SQL='SELECT CURRENT_TIMESTAMP::text AS checked_at,\n       pg_database_size(current_database())::text AS database_bytes';
const tokens={manager:'a'.repeat(64),admin:'b'.repeat(64),employee:'c'.repeat(64),inactive:'d'.repeat(64),expired:'e'.repeat(64)};
const privateValues=['PRIVATE_MANAGER_ID','PRIVATE_ADMIN_ID','PRIVATE_EMPLOYEE_ID','PRIVATE_INACTIVE_ID','PRIVATE_EXPIRED_ID','PRIVATE_PERSON_NAME','PRIVATE_SOURCE_FAILURE','private-host.example'];
const expectedKeys=['accounting','checkedAt','databaseBytes','providerDiskCapacity','scope','status','version'];
Object.assign(process.env,{NODE_ENV:'test',WW_AI_STORAGE_BUDGET_BYTES:'1234'});
async function fixture(){
 const db=new PGlite(),oldFetch=globalThis.fetch,queries:string[]=[];let network=0,sizeQueries=0;
 let rows:unknown[]=[{checked_at:'2026-12-15 12:34:56.123456-05',database_bytes:'9007199254740993'}],failure:unknown=null;
 globalThis.fetch=async()=>{network++;throw Error('External transport forbidden');};
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,active boolean)');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing'])
  await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 for(const [kind,token]of Object.entries(tokens)){
  const id='PRIVATE_'+kind.toUpperCase()+'_ID',role=kind==='admin'?'ADMIN':kind==='employee'?'EMPLOYEE':'MANAGER';
  await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,$5)',[id,'PRIVATE_PERSON_NAME',role,'ES',kind!=='inactive']);
  await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+($3::int*interval '1 day'))",[digest(token),id,kind==='expired'?-1:1]);
 }
 const query=async(sql:string,args:unknown[]=[])=>{
  assert.match(sql.trim(),/^(SELECT|WITH)\b/i);assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE)\b/i);
  queries.push(sql);
  if(sql===SQL){sizeQueries++;assert.equal(args.length,0);if(failure)throw failure;return {rows:rows as Record<string,unknown>[],rowCount:rows.length};}
  assert.doesNotMatch(sql,/pg_database_size|current_database\(\)/i,'Provider-specific function must be intercepted only by exact fixed SQL');
  const result=await db.query<Record<string,unknown>>(sql,args);return {rows:result.rows,rowCount:result.affectedRows||result.rows.length};
 };
 installAiTestPool({query,connect:async()=>assert.fail('Diagnostic must not open a transaction')} as unknown as Pool);
 async function call(token:string=tokens.manager,method='GET',params:Record<string,string>={},headers:Record<string,string>={}){
  const search=new URLSearchParams({op:'database-size',...params});
  const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?'+search,{method,
   headers:{origin:'http://localhost:3000',...(token?{cookie:'ww_ai_session='+token}:{}),...headers},
   ...(method==='POST'?{body:'{}'}:{})}));
  const body:Record<string,unknown>=await response.json(),serialized=JSON.stringify(body);
  for(const value of [...privateValues,...Object.values(tokens),...Object.values(tokens).map(digest)])assert.equal(serialized.includes(value),false,'No private/session/error values in response');
  assert.equal(response.headers.get('Cache-Control'),'private, no-store');assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  return {response,body};
 }
 return {call,queries,sizeQueries:()=>sizeQueries,setRows:(value:unknown[])=>{rows=value;},fail:(value:unknown)=>{failure=value;},
  close:async()=>{globalThis.fetch=oldFetch;await db.close();assert.equal(network,0);}};
}
function projection(body:Record<string,unknown>){
 assert.deepEqual(Object.keys(body).sort(),expectedKeys);
 assert.equal(body.version,1);assert.equal(body.scope,'current_database');assert.equal(body.accounting,'postgresql_reported_database_size');assert.equal(body.providerDiskCapacity,'unverified');
}
test('manager GET uses only exact aggregate and returns private bigint-safe fixed projection, never quota/headroom',async()=>{
 assert.equal(DATABASE_SIZE_SQL,SQL);const f=await fixture();
 try{
  const r=await f.call(tokens.manager,'GET',{sql:'PRIVATE_SOURCE_FAILURE',database:'private-host.example'});
  assert.equal(r.response.status,200);projection(r.body);assert.equal(r.body.status,'available');
  assert.equal(r.body.databaseBytes,'9007199254740993');assert.equal(r.body.checkedAt,'2026-12-15T17:34:56.123Z');
  assert.equal(f.sizeQueries(),1);assert.equal(f.queries.length,2);assert.equal(f.queries[1],SQL);
  assert.equal(r.body.remainingBytes,undefined);assert.equal(r.body.budget,undefined);assert.equal(r.body.databaseName,undefined);
 }finally{await f.close();}
});
test('admin accepts genuine zero from source as available, without inventing an allowance',async()=>{
 const f=await fixture();try{
  f.setRows([{checked_at:'2026-12-15T10:00:00Z',database_bytes:'0'}]);const r=await f.call(tokens.admin);
  assert.equal(r.response.status,200);projection(r.body);assert.equal(r.body.status,'available');assert.equal(r.body.databaseBytes,'0');assert.equal(f.sizeQueries(),1);
 }finally{await f.close();}
});
test('anonymous, malformed, employee, inactive, expired and changed-actor requests never query database size',async()=>{
 const f=await fixture();try{
  for(const [token,status]of [['',401],['bad-cookie',401],[tokens.employee,403],[tokens.inactive,401],[tokens.expired,401]] as const){
   const r=await f.call(token);assert.equal(r.response.status,status);assert.equal(f.sizeQueries(),0);
   if(token===''||token==='bad-cookie')assert.equal(f.queries.length,0);
  }
  const r=await f.call(tokens.manager,'GET',{actorId:'PRIVATE_EMPLOYEE_ID'});assert.equal(r.response.status,403);assert.equal(f.sizeQueries(),0);
 }finally{await f.close();}
});
test('non-GET methods and denied origin retain existing gates and never execute aggregate or mutations',async()=>{
 const f=await fixture();try{
  for(const method of ['POST','HEAD','PUT','PATCH','DELETE','OPTIONS']){const r=await f.call(tokens.manager,method);assert.equal(r.response.status,404,method);assert.equal(f.sizeQueries(),0);}
  const count=f.queries.length,r=await f.call(tokens.manager,'POST',{}, {origin:'https://foreign.invalid'});
  assert.equal(r.response.status,403);assert.equal(f.sizeQueries(),0);assert.equal(f.queries.length,count);
 }finally{await f.close();}
});
test('source permission/function/timeout failures return503 unavailable/null with one read and no fallback/leak',async()=>{
 for(const failure of [Error('PRIVATE_SOURCE_FAILURE private-host.example'),Object.assign(Error('permission denied'),{code:'42501'}),new TypeError('unsupported function'),Object.assign(Error('PRIVATE_SOURCE_FAILURE'),{name:'TimeoutError'})]){
  const f=await fixture();try{
   f.fail(failure);const r=await f.call();assert.equal(r.response.status,503);projection(r.body);
   assert.equal(r.body.status,'unavailable');assert.equal(r.body.checkedAt,null);assert.equal(r.body.databaseBytes,null);
   assert.equal(f.sizeQueries(),1);assert.equal(f.queries.length,2);assert.equal(r.body.error,undefined);
  }finally{await f.close();}
 }
});
test('malformed/no/multiple provider rows remain unavailable rather than false zero/current data',async()=>{
 for(const rows of [[],[{checked_at:'2026-12-15T10:00:00Z',database_bytes:'1'},{checked_at:'2026-12-15T10:00:00Z',database_bytes:'2'}],[null],
  [{checked_at:'2026-12-15',database_bytes:'1'}],[{checked_at:'2026-12-15T10:00:00Z',database_bytes:0}],[{checked_at:'2026-12-15T10:00:00Z',database_bytes:'9223372036854775808'}]]){
  const f=await fixture();try{
   f.setRows(rows);const r=await f.call();assert.equal(r.response.status,503);projection(r.body);
   assert.equal(r.body.status,'unavailable');assert.equal(r.body.checkedAt,null);assert.equal(r.body.databaseBytes,null);assert.equal(f.sizeQueries(),1);assert.equal(f.queries.length,2);
  }finally{await f.close();}
 }
});
test('existing media logical-budget route stays separate from current database size and makes no size query',async()=>{
 const f=await fixture();try{
  const r=await f.call(tokens.manager,'GET',{op:'media-capacity'});assert.equal(r.response.status,200);
  assert.deepEqual(r.body.budget,{source:'configured',bytes:'1234'});
  assert.deepEqual(r.body.logical,{reservedOriginalBytes:'0',derivedFrameBytes:'0',usedBytes:'0',remainingBytes:'1234',overBudget:false});
  assert.equal(r.body.databaseBytes,undefined);assert.equal(f.sizeQueries(),0);assert.equal(f.queries.length,2);
 }finally{await f.close();}
});
