import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {mediaStorageBudget,readMediaCapacity,DEFAULT_MEDIA_BUDGET_BYTES} from '../lib/ww-ai-media-capacity';
const db=new PGlite();
after(async()=>{await db.close();});
const ready=(async()=>{
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text)');
 for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing'])
  await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
 await db.exec("INSERT INTO \"User\" VALUES('capacity-synthetic','Synthetic','MANAGER')");
})();
const database={query:async(sql:string)=>db.query<Record<string,unknown>>(sql)};
const fails=(code:string)=>(e:unknown)=>!!e&&typeof e==='object'&&'status' in e&&e.status===503&&'code' in e&&e.code===code;
const row=()=>({checked_at:'2026-12-15T15:00:00Z',buckets:[],chunk_count:'0',chunk_bytes:'0',frame_count:'0',frame_bytes:'0'});
const fake=(value:unknown)=>({query:async()=>({rows:[value as Record<string,unknown>]})});
test('explicit safe budget configuration has no environment dependency and rejects malformed settings',()=>{
 assert.equal(DEFAULT_MEDIA_BUDGET_BYTES,262144000);
 for(const value of [undefined,null,''])assert.deepEqual(mediaStorageBudget(value),{source:'default',bytes:'262144000'});
 assert.deepEqual(mediaStorageBudget('1000'),{source:'configured',bytes:'1000'});
 assert.deepEqual(mediaStorageBudget('9007199254740991'),{source:'configured',bytes:'9007199254740991'});
 for(const value of ['0','-1',' 1000','1000 ','01','1.5','1e6','Infinity','NaN','9007199254740992',0,1000,{},true])
  assert.throws(()=>mediaStorageBudget(value),fails('media_capacity_config'));
});
test('empty actual migrated database is zero with default budget; SQL is a single read-only aggregate',async()=>{
 await ready;
 let seen='';
 const result=await readMediaCapacity({query:async(sql)=>{seen=sql;return database.query(sql);}});
 assert.equal(result.logical.usedBytes,'0');assert.equal(result.logical.remainingBytes,'262144000');
 assert.equal(result.payload.totalBytes,'0');assert.deepEqual(result.evidence.buckets,[]);
 assert.equal(result.providerDiskCapacity,'unverified');assert.equal(result.limits.originalBytes,12582912);
 assert.equal(result.limits.chunkBytes,524288);assert.equal(result.limits.frameBytes,460800);
 assert.ok(seen.startsWith('\nWITH buckets AS'));
 assert.doesNotMatch(seen,/\b(insert|update|delete|drop|alter)\b/i);
 assert.doesNotMatch(seen,/\b(transcript|note|original_name|uploader_id|entity_id)\b/i);
});
test('pending/failed/test reservations and partial chunks are counted without join multiplication',async()=>{
 await ready;
 const hash='a'.repeat(64);
 for(const [index,bytes,upload,processing,isTest] of [
  [1,1000,'pending','pending',false],[2,2000,'uploaded','failed',false],
  [3,3000,'uploaded','complete',true],[4,0,'uploaded','complete',false]
 ] as const){
  const id='00000000-0000-4000-8000-'+String(index).padStart(12,'0');
  await db.query("INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,note,upload_status,processing_status,context_snapshot,is_test) VALUES($1,'general','warehouse','capacity-synthetic',$2,$3,'secret filename',$4,$5,'private note',$6,$7,'{}',$8)",
   [id,bytes?'photo':'note',bytes?'image/jpeg':'text/plain',bytes,hash,upload,processing,isTest]);
 }
 for(const [index,bytes] of [[1,100],[2,2000],[3,3000]])
  await db.query('INSERT INTO ww_ai_chunks(evidence_id,seq,data,sha256) VALUES($1,0,$2,$3)',['00000000-0000-4000-8000-'+String(index).padStart(12,'0'),Buffer.alloc(bytes),hash]);
 for(const seq of [0,1,2])
  await db.query('INSERT INTO ww_ai_frames(evidence_id,seq,data,sha256) VALUES($1,$2,$3,$4)',['00000000-0000-4000-8000-000000000003',seq,Buffer.alloc(10),hash]);
 const result=await readMediaCapacity(database,'6050');
 assert.equal(result.evidence.count,'4');assert.equal(result.evidence.test.bytes,'3000');
 assert.equal(result.evidence.nonTest.bytes,'3000');assert.equal(result.evidence.nonTest.count,'3');
 assert.equal(result.evidence.buckets.length,4);assert.equal(result.logical.reservedOriginalBytes,'6000');
 assert.equal(result.payload.chunkBytes,'5100');assert.equal(result.payload.chunkCount,'3');
 assert.equal(result.payload.frameBytes,'30');assert.equal(result.payload.totalBytes,'5130');
 assert.equal(result.logical.usedBytes,'6030');assert.equal(result.logical.remainingBytes,'20');
 assert.equal(result.logical.overBudget,false);
 assert.doesNotMatch(JSON.stringify(result),/secret filename|private note|capacity-synthetic|00000000/);
 const full=await readMediaCapacity(database,'6030');assert.equal(full.logical.overBudget,false);assert.equal(full.logical.remainingBytes,'0');
 const lowered=await readMediaCapacity(database,'6000');assert.equal(lowered.logical.overBudget,true);assert.equal(lowered.logical.remainingBytes,'0');
});
test('bigint aggregate totals remain exact decimal strings beyond JavaScript precision',async()=>{
 const value={...row(),buckets:[{uploadStatus:'pending',processingStatus:'pending',isTest:true,count:'9007199254740993',bytes:'9007199254740993000'}]};
 const result=await readMediaCapacity(fake(value),'9007199254740991');
 assert.equal(result.evidence.count,'9007199254740993');
 assert.equal(result.logical.usedBytes,'9007199254740993000');assert.equal(result.logical.overBudget,true);
 assert.equal(JSON.parse(JSON.stringify(result)).logical.usedBytes,'9007199254740993000');
});
test('invalid configuration fails before SQL and query errors do not leak backend details',async()=>{
 let reads=0;
 await assert.rejects(readMediaCapacity({query:async()=>{reads++;return {rows:[]};}},'-1'),fails('media_capacity_config'));
 assert.equal(reads,0);
 try{await readMediaCapacity({query:async()=>{throw Error('secret database password');}});assert.fail();}
 catch(error){assert.ok(fails('media_capacity_unavailable')(error));assert.doesNotMatch(String(error),/secret|password/);}
});
test('malformed, negative, unsafe number, duplicate or impossible SQL aggregates never invent capacity',async()=>{
 const bucket={uploadStatus:'pending',processingStatus:'failed',isTest:false,count:'1',bytes:'100'};
 for(const value of [
  {...row(),checked_at:'bad'}, {...row(),chunk_bytes:'-1'}, {...row(),chunk_count:0},
  {...row(),frame_count:'1',frame_bytes:'460801'}, {...row(),chunk_count:'1',chunk_bytes:'1'},
  {...row(),buckets:[{...bucket,bytes:'12582913'}]},
  {...row(),buckets:[{...bucket,count:'0'}]},
  {...row(),buckets:[{...bucket,isTest:'false'}]},
  {...row(),buckets:[{...bucket,uploadStatus:'invented'}]},
  {...row(),buckets:[bucket,bucket]},
  {...row(),buckets:[bucket],chunk_count:'1',chunk_bytes:'101'},
  {...row(),buckets:[bucket],frame_count:'4',frame_bytes:'4'},
  {...row(),buckets:'[]'},
 ]){
  await assert.rejects(readMediaCapacity(fake(value)),fails('media_capacity_unavailable'));
 }
 await assert.rejects(readMediaCapacity({query:async()=>({rows:[]})}),fails('media_capacity_unavailable'));
});
