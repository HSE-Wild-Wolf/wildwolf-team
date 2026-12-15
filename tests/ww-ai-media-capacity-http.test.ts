import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';

const manager='a'.repeat(64),employee='b'.repeat(64);
const privateValues=['PRIVATE_ORIGINAL_NAME','PRIVATE_NOTE_CONTENT','PRIVATE_TRANSCRIPT','PRIVATE_USER_NAME','PRIVATE_QUERY_ERROR'];
async function fixture(){
 Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:'synthetic-media-capacity-only'});
 const db=new PGlite(),queries:string[]=[],oldFetch=globalThis.fetch,oldBudget=process.env.WW_AI_STORAGE_BUDGET_BYTES;let broken=false,network=0;
 globalThis.fetch=async()=>{network++;throw Error('No network permitted');};
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,active boolean)');
 for(const migration of ['20261214000000_work_order_evidence','20261214010000_ai_processing'])
  await db.exec(await readFile(new URL('../prisma/migrations/'+migration+'/migration.sql',import.meta.url),'utf8'));
 await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,true),($5,$2,$6,$4,true)',['manager','PRIVATE_USER_NAME','MANAGER','EN','employee','EMPLOYEE']);
 await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day'),($3,$4,now()+interval '1 day')",[digest(manager),'manager',digest(employee),'employee']);
 const ids=[randomUUID(),randomUUID()];
 for(let i=0;i<ids.length;i++)await db.query("INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,note,upload_status,processing_status,transcript,is_test) VALUES($1,'general','warehouse','manager','audio','audio/wav',$2,$3,$4,$5,$6,$7,$8,$9)",[
  ids[i],'PRIVATE_ORIGINAL_NAME',i===0?10:20,'f'.repeat(64),'PRIVATE_NOTE_CONTENT',i===0?'pending':'uploaded',i===0?'failed':'complete','PRIVATE_TRANSCRIPT',i===0]);
 await db.query('INSERT INTO ww_ai_chunks VALUES($1,0,$2,$3),($4,0,$5,$3)',[ids[0],Buffer.alloc(3,1),'f'.repeat(64),ids[1],Buffer.alloc(20,2)]);
 await db.query('INSERT INTO ww_ai_frames VALUES($1,0,$2,$3)',[ids[1],Buffer.alloc(5,3),'e'.repeat(64)]);
 const query=async(sql:string,args:unknown[]=[])=>{
  assert.match(sql.trim(),/^(?:SELECT|WITH)\b/i);assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE)\b/i);
  queries.push(sql);if(broken&&sql.includes('WITH buckets'))throw Error('PRIVATE_QUERY_ERROR');
  const r=await db.query<Record<string,any>>(sql,args);return {rows:r.rows,rowCount:r.affectedRows||r.rows.length};
 };
 installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
 const call=async(token:string,method='GET',params='')=>{
  const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=media-capacity'+params,{method,
   headers:{origin:'http://localhost:3000',...(token?{cookie:'ww_ai_session='+token}:{}),...(method==='POST'?{'content-type':'application/json'}:{})},body:method==='POST'?'{}':undefined}));
  const body=await response.json(),serialized=JSON.stringify(body);
  for(const value of [...privateValues,manager,employee,...ids,'f'.repeat(64),'e'.repeat(64)])assert.equal(serialized.includes(value),false,'No private record values');
  return {response,body};
 };
 return {db,queries,call,breakQuery:()=>{broken=true;},close:async()=>{globalThis.fetch=oldFetch;if(oldBudget===undefined)delete process.env.WW_AI_STORAGE_BUDGET_BYTES;else process.env.WW_AI_STORAGE_BUDGET_BYTES=oldBudget;await db.close();assert.equal(network,0);}};
}
test('media capacity is manager GET only, aggregate-only and private/no-store',async()=>{
 const f=await fixture();
 try{
  process.env.WW_AI_STORAGE_BUDGET_BYTES='100';
  assert.equal((await f.call('')).response.status,401);assert.equal(f.queries.length,0);
  assert.equal((await f.call(employee)).response.status,403);assert.equal(f.queries.some(q=>q.includes('WITH buckets')),false);
  assert.equal((await f.call(manager,'POST')).response.status,404);
  assert.equal((await f.call(manager,'HEAD')).response.status,404);
  const r=await f.call(manager);assert.equal(r.response.status,200,JSON.stringify(r.body));assert.equal(r.response.headers.get('Cache-Control'),'private, no-store');
  assert.deepEqual(r.body.budget,{source:'configured',bytes:'100'});
  assert.deepEqual(r.body.logical,{reservedOriginalBytes:'30',derivedFrameBytes:'5',usedBytes:'35',remainingBytes:'65',overBudget:false});
  assert.equal(r.body.evidence.count,'2');assert.deepEqual(r.body.evidence.test,{count:'1',bytes:'10'});assert.deepEqual(r.body.evidence.nonTest,{count:'1',bytes:'20'});
  assert.equal(r.body.payload.chunkBytes,'23');assert.equal(r.body.payload.totalBytes,'28');assert.equal(r.body.providerDiskCapacity,'unverified');
  assert.equal(f.queries.filter(q=>q.includes('WITH buckets')).length,1);
 }finally{await f.close();}
});
test('invalid budget and database failure produce controlled503 with no raw values and no invented free capacity',async()=>{
 const f=await fixture();
 try{
  process.env.WW_AI_STORAGE_BUDGET_BYTES='PRIVATE_QUERY_ERROR';
  const invalid=await f.call(manager);assert.equal(invalid.response.status,503);assert.equal(invalid.body.code,'media_capacity_config');assert.equal(invalid.body.logical,undefined);assert.equal(f.queries.some(q=>q.includes('WITH buckets')),false);
  process.env.WW_AI_STORAGE_BUDGET_BYTES='100';f.breakQuery();
  const broken=await f.call(manager);assert.equal(broken.response.status,503);assert.equal(broken.body.code,'media_capacity_unavailable');assert.equal(broken.body.logical,undefined);
 }finally{await f.close();}
});
test('default allowance, full reservations and changed actor checks remain explicit without provider claims',async()=>{
 const f=await fixture();
 try{
  delete process.env.WW_AI_STORAGE_BUDGET_BYTES;
  const defaulted=await f.call(manager);assert.deepEqual(defaulted.body.budget,{source:'default',bytes:'262144000'});
  process.env.WW_AI_STORAGE_BUDGET_BYTES='25';
  const full=await f.call(manager);assert.equal(full.response.status,200);assert.equal(full.body.logical.overBudget,true);assert.equal(full.body.logical.remainingBytes,'0');
  const before=f.queries.filter(q=>q.includes('WITH buckets')).length;
  assert.equal((await f.call(manager,'GET','&actorId=employee')).response.status,403);assert.equal(f.queries.filter(q=>q.includes('WITH buckets')).length,before);
 }finally{await f.close();}
});
