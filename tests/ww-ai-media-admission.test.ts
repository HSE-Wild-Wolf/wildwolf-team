import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';

// Proof scope: actual route + migrated SQL + sequential allocations and lock ordering.
// PGlite is one connection; this does not assert real multi-connection advisory blocking.
const token='c'.repeat(64),jpeg=Buffer.from([255,216,255,0,1,2,3,4]);
async function fixture(){
 const prior={budget:process.env.WW_AI_STORAGE_BUDGET_BYTES,node:process.env.NODE_ENV};
 Object.assign(process.env,{NODE_ENV:'test'});
 const db=new PGlite(),oldFetch=globalThis.fetch;let network=0;
 globalThis.fetch=async()=>{network++;throw Error('Network forbidden');};
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean)');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot'])
  await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 await db.exec("INSERT INTO \"User\" VALUES('media-owner','Synthetic','MANAGER','EN',null,true),('media-other','Other','EMPLOYEE','EN',null,true)");
 await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,'media-owner',now()+interval '1 day')",[digest(token)]);
 const events:string[]=[];let inTransaction=false,locked=false;
 const query=async(sql:string,args:unknown[]=[])=>{
  events.push(sql);
  if(sql==='BEGIN'){assert.equal(inTransaction,false);inTransaction=true;locked=false;}
  if(sql.includes('pg_advisory_xact_lock(20261214)')){assert.equal(inTransaction,true);locked=true;}
  if(sql.includes('FOR UPDATE')||sql.includes('sum(byte_length)')||sql.startsWith('INSERT INTO ww_ai_frames'))assert.equal(locked,true,'Shared allocation lock precedes row lock, budget read and frame allocation');
  const result=await db.query<Record<string,any>>(sql,args);
  if(sql==='COMMIT'||sql==='ROLLBACK'){inTransaction=false;locked=false;}
  return {rows:result.rows,rowCount:result.affectedRows??result.rows.length};
 };
 installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
 const add=async(owner='media-owner',processing='complete')=>{
  const id=randomUUID(),bytes=Buffer.alloc(10,7),hash=digest(bytes);
  await db.query("INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,note,upload_status,processing_status,is_test) VALUES($1,'general','warehouse',$2,'video','video/webm','original.webm',10,$3,'','uploaded',$4,true)",[id,owner,hash,processing]);
  await db.query('INSERT INTO ww_ai_chunks(evidence_id,seq,data,sha256) VALUES($1,0,$2,$3)',[id,bytes,hash]);
  return {id,bytes,hash};
 };
 const call=async(op:string,body:Record<string,unknown>)=>{
  const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op='+op,{method:'POST',headers:{origin:'http://localhost:3000',cookie:'ww_ai_session='+token,'content-type':'application/json'},body:JSON.stringify(body)}));
  return {status:response.status,body:await response.json()};
 };
 const frame=(id:string,seq=0,data=jpeg)=>call('frame',{id,seq,data:data.toString('base64')});
 const manifest=(id:string,bytes:number)=>call('manifest',{id,entityType:'general',entityId:'warehouse',mediaType:'audio',mime:'audio/wav',bytes,sha256:'a'.repeat(64),isTest:true,name:'pending.wav'});
 const retained=async(original:{id:string;bytes:Buffer;hash:string})=>{
  const r=(await db.query<Record<string,any>>('SELECT e.upload_status,e.sha256,c.data FROM ww_ai_evidence e JOIN ww_ai_chunks c ON c.evidence_id=e.id WHERE e.id=$1',[original.id])).rows;
  assert.equal(r.length,1);assert.equal(r[0].upload_status,'uploaded');assert.equal(r[0].sha256,original.hash);assert.deepEqual(Buffer.from(r[0].data),original.bytes);
 };
 return {db,events,add,call,frame,manifest,retained,close:async()=>{
  globalThis.fetch=oldFetch;
  for(const [key,value] of [['WW_AI_STORAGE_BUDGET_BYTES',prior.budget],['NODE_ENV',prior.node]])if(value===undefined)delete process.env[key!];else process.env[key!]=value;
  await db.close();assert.equal(network,0);
 }};
}
test('different evidence frame admissions share allocation lock; second exhausted request keeps both originals',async()=>{
 const f=await fixture();try{
  const one=await f.add(),two=await f.add();process.env.WW_AI_STORAGE_BUDGET_BYTES='28';
  assert.equal((await f.frame(one.id)).status,200);
  const refused=await f.frame(two.id);assert.equal(refused.status,507);assert.equal(refused.body.code,'storage_budget');
  assert.equal((await f.db.query('SELECT * FROM ww_ai_frames')).rows.length,1);
  await f.retained(one);await f.retained(two);
  const transactions=f.events.join('\n').split('BEGIN\n').slice(1);
  for(const sequence of transactions){
   assert.ok(sequence.indexOf('pg_advisory_xact_lock(20261214)')<sequence.indexOf('FOR UPDATE'));
   assert.ok(sequence.indexOf('FOR UPDATE')<sequence.indexOf('sum(byte_length)'));
  }
 }finally{await f.close();}
});
test('saved frames reduce manifest allowance; pending manifests reserve fully before later frame admission',async()=>{
 const f=await fixture();try{
  const one=await f.add(),two=await f.add();process.env.WW_AI_STORAGE_BUDGET_BYTES='40';
  assert.equal((await f.frame(one.id)).status,200);
  const deniedId=randomUUID();assert.equal((await f.manifest(deniedId,13)).status,507);
  assert.equal((await f.db.query('SELECT id FROM ww_ai_evidence WHERE id=$1',[deniedId])).rows.length,0);
  const pending=randomUUID();assert.equal((await f.manifest(pending,12)).status,200);
  assert.equal((await f.frame(two.id)).status,507);
  const usage=(await f.db.query<Record<string,any>>('SELECT (SELECT sum(byte_length) FROM ww_ai_evidence)+(SELECT sum(octet_length(data)) FROM ww_ai_frames) AS bytes')).rows[0].bytes;
  assert.equal(Number(usage),40);await f.retained(one);await f.retained(two);
  assert.equal((await f.db.query('SELECT * FROM ww_ai_chunks WHERE evidence_id=$1',[pending])).rows.length,0);
 }finally{await f.close();}
});
test('same-byte retry succeeds when allowance is lowered, changed retry conflicts and adds no payload',async()=>{
 const f=await fixture();try{
  const one=await f.add();process.env.WW_AI_STORAGE_BUDGET_BYTES='18';assert.equal((await f.frame(one.id)).status,200);
  process.env.WW_AI_STORAGE_BUDGET_BYTES='1';const before=f.events.filter(q=>q.includes('sum(byte_length)')).length;
  assert.equal((await f.frame(one.id)).status,200);
  assert.equal((await f.frame(one.id,0,Buffer.from([255,216,255,9]))).status,409);
  assert.equal(f.events.filter(q=>q.includes('sum(byte_length)')).length,before);
  assert.equal((await f.db.query('SELECT * FROM ww_ai_frames')).rows.length,1);await f.retained(one);
 }finally{await f.close();}
});
test('wrong owner, processing record, invalid frame and exhausted admission cannot insert or remove originals',async()=>{
 const f=await fixture();try{
  const other=await f.add('media-other'),processing=await f.add('media-owner','processing'),one=await f.add();process.env.WW_AI_STORAGE_BUDGET_BYTES='1000';
  assert.equal((await f.frame(other.id)).status,403);
  assert.equal((await f.frame(processing.id)).status,409);
  assert.equal((await f.frame(one.id,3)).status,400);
  assert.equal((await f.frame(one.id,0,Buffer.from('bad'))).status,400);
  process.env.WW_AI_STORAGE_BUDGET_BYTES='30';assert.equal((await f.frame(one.id)).status,507);
  assert.equal((await f.db.query('SELECT * FROM ww_ai_frames')).rows.length,0);
  await f.retained(other);await f.retained(processing);await f.retained(one);
 }finally{await f.close();}
});
