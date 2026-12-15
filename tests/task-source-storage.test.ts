import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

// Complete relevant Task/department and AI source migrations, not sliced DDL.
// Local SQL constraints/CAS only; PGlite does not prove native multi-connection
// contention, Prisma P2002 mapping, notification delivery or source authorization.
const migrationNames=['20260813122949_tasks_announcements_push','20260814010000_departments_reactions_mentions_edit','20261214000000_work_order_evidence','20261214010000_ai_processing'];
const migrations=migrationNames.map(name=>readFileSync(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
const link=readFileSync(new URL('../prisma/migrations/20261215190000_task_chat_review_link/migration.sql',import.meta.url),'utf8');
const SOURCE='8a1db44f-9cce-4702-9381-ff6f848a1135',OTHER_SOURCE='2d5759b7-f23c-43a2-8574-f45becf4316b',MISSING='339053b4-f735-474d-95f1-6bc992185135';
const USER='synthetic-manager',OTHER_USER='synthetic-other',DEPARTMENT='synthetic-department';
type Data=Record<string,unknown>;
const oldFetch=globalThis.fetch;let network=0;
globalThis.fetch=async()=>{network++;throw Error('No external transport in local Task storage tests');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(network,0);});
const code=(expected:string)=>(error:unknown)=>(error as {code?:string}).code===expected;
const snapshotSQL='SELECT id,title,details,"assignedToId","departmentId","assignedById",status::text AS status,"completedAt"::text AS "completedAt","createdAt"::text AS "createdAt" FROM "Task" ORDER BY id';
async function fixture({applyLink=true,includeSource=true}={}){
 const db=new PGlite();
 await db.exec('CREATE TABLE "User"(id text PRIMARY KEY);CREATE TABLE "DailyBrief"(id text PRIMARY KEY);');
 for(const sql of migrations.slice(0,includeSource?4:2))await db.exec(sql);
 await db.query('INSERT INTO "User"(id) VALUES($1),($2)',[USER,OTHER_USER]);
 await db.query('INSERT INTO "Department"(id,name) VALUES($1,$2)',[DEPARTMENT,'Synthetic Department']);
 const insert=async(id:string,sourceId:unknown=undefined,changes:Data={})=>{
  const r={title:'Título <original> & task',details:'Exact details\nSin traducción',assignedToId:null,departmentId:null,assignedById:USER,status:'OPEN',completedAt:null,createdAt:'2026-12-01 08:09:10.123',...changes};
  const values=[id,r.title,r.details,r.assignedToId,r.departmentId,r.assignedById,r.status,r.completedAt,r.createdAt];
  if(sourceId===undefined)return db.query('INSERT INTO "Task"(id,title,details,"assignedToId","departmentId","assignedById",status,"completedAt","createdAt") VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamp,$9::timestamp) RETURNING id',values);
  return db.query('INSERT INTO "Task"(id,title,details,"assignedToId","departmentId","assignedById",status,"completedAt","createdAt","aiChatRequestId") VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamp,$9::timestamp,$10::uuid) RETURNING id',[...values,sourceId]);
 };
 await insert('legacy-everyone');
 await insert('legacy-person',undefined,{assignedToId:OTHER_USER,status:'DONE',completedAt:'2026-12-02 09:10:11.456'});
 await insert('legacy-department',undefined,{departmentId:DEPARTMENT});
 await insert('legacy-dual',undefined,{assignedToId:OTHER_USER,departmentId:DEPARTMENT,status:'DONE',completedAt:'2026-12-03 10:11:12.789'});
 if(includeSource){
  for(const id of [SOURCE,OTHER_SOURCE])await db.query("INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,state,is_test) VALUES($1,$2,'general','warehouse',$3,'complete',false)",[id,USER,'Exact <source> & original']);
 }
 const before=(await db.query<Data>(snapshotSQL)).rows;
 const apply=()=>db.exec(link);
 if(applyLink)await apply();
 const task=async(id:string)=>(await db.query<Data>('SELECT * FROM "Task" WHERE id=$1',[id])).rows[0]??null;
 return {db,insert,apply,before,task,close:()=>db.close()};
}

test('actual additive migration preserves every old Task scalar and supplies nullable UUID unique FK with no default',async()=>{
 const f=await fixture();try{
  assert.deepEqual((await f.db.query<Data>(snapshotSQL)).rows,f.before);
  const rows=(await f.db.query<{id:string;aiChatRequestId:string|null}>('SELECT id,"aiChatRequestId" FROM "Task" ORDER BY id')).rows;
  assert.equal(rows.length,4);assert.ok(rows.every(row=>row.aiChatRequestId===null));
  const columns=(await f.db.query<{data_type:string;is_nullable:string;column_default:string|null}>("SELECT data_type,is_nullable,column_default FROM information_schema.columns WHERE table_name='Task' AND column_name='aiChatRequestId'")).rows;
  assert.deepEqual(columns,[{data_type:'uuid',is_nullable:'YES',column_default:null}]);
  const index=(await f.db.query<{indexdef:string}>("SELECT indexdef FROM pg_indexes WHERE tablename='Task' AND indexname='Task_aiChatRequestId_key'")).rows;
  assert.equal(index.length,1);assert.match(index[0].indexdef,/CREATE UNIQUE INDEX/);assert.match(index[0].indexdef,/"aiChatRequestId"/);
  const fk=(await f.db.query<{confdeltype:string;confupdtype:string;convalidated:boolean;referenced_table:string}>("SELECT confdeltype,confupdtype,convalidated,confrelid::regclass::text AS referenced_table FROM pg_constraint WHERE conname='Task_aiChatRequestId_fkey'")).rows;
  assert.deepEqual(fk,[{confdeltype:'r',confupdtype:'a',convalidated:true,referenced_table:'ww_ai_chat_requests'}]);
 }finally{await f.close();}
});
test('manual Tasks may omit the source or use multiple NULL sources without changing old data or target defaults',async()=>{
 const f=await fixture();try{
  await f.insert('manual-omitted');await f.insert('manual-null-a',null);await f.insert('manual-null-b',null,{assignedToId:OTHER_USER});
  const rows=(await f.db.query<Data>('SELECT id,"aiChatRequestId","assignedToId","departmentId" FROM "Task" WHERE id LIKE \'manual-%\' ORDER BY id')).rows;
  assert.equal(rows.length,3);assert.ok(rows.every(row=>row.aiChatRequestId===null));
  assert.equal((await f.task('manual-omitted'))?.assignedToId,null);assert.equal((await f.task('manual-omitted'))?.departmentId,null);
  assert.deepEqual((await f.db.query<Data>(snapshotSQL)).rows.filter(row=>String(row.id).startsWith('legacy-')),f.before);
 }finally{await f.close();}
});
test('one source UUID links one Task regardless of UUID case, assigner target or status; other sources remain independent',async()=>{
 const f=await fixture();try{
  await f.insert('linked',SOURCE);
  await assert.rejects(f.insert('duplicate',SOURCE.toUpperCase(),{assignedById:OTHER_USER,assignedToId:OTHER_USER,status:'DONE'}),code('23505'));
  await f.insert('other-source',OTHER_SOURCE);
  assert.equal((await f.task('linked'))?.aiChatRequestId,SOURCE);assert.equal(await f.task('duplicate'),null);
  assert.equal((await f.task('other-source'))?.aiChatRequestId,OTHER_SOURCE);
 }finally{await f.close();}
});
test('competing local inserts with the same source yield one persisted winner and one unique rejection',async()=>{
 const f=await fixture();try{
  const results=await Promise.allSettled([f.insert('race-first',SOURCE),f.insert('race-second',SOURCE.toUpperCase(),{assignedById:OTHER_USER})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const failures=results.filter(r=>r.status==='rejected');assert.equal(failures.length,1);assert.equal((failures[0].reason as {code?:string}).code,'23505');
  const linked=(await f.db.query<Data>('SELECT id,"aiChatRequestId" FROM "Task" WHERE "aiChatRequestId"=$1::uuid',[SOURCE])).rows;
  assert.equal(linked.length,1);assert.equal(linked[0].aiChatRequestId,SOURCE);
  assert.equal((await f.db.query('SELECT id FROM ww_ai_chat_requests WHERE id=$1',[SOURCE])).rows.length,1);
 }finally{await f.close();}
});
test('missing or malformed source cannot leave a Task; explicit local transaction rollback preserves prior records',async()=>{
 const f=await fixture();try{
  await assert.rejects(f.insert('missing',MISSING),code('23503'));
  for(const id of ['','not-a-uuid'])await assert.rejects(f.insert('bad-'+id,id),code('22P02'));
  assert.equal(await f.task('missing'),null);assert.equal(await f.task('bad-'),null);assert.equal(await f.task('bad-not-a-uuid'),null);
  await f.db.exec('BEGIN');
  try{await f.insert('transaction-first',SOURCE);await assert.rejects(f.insert('transaction-missing',MISSING),code('23503'));}
  finally{await f.db.exec('ROLLBACK');}
  assert.equal(await f.task('transaction-first'),null);assert.equal(await f.task('transaction-missing'),null);
  assert.deepEqual((await f.db.query<Data>(snapshotSQL)).rows,f.before);
 }finally{await f.close();}
});
test('linked source DELETE and key UPDATE are restricted; deleting a Task never cascades to its source',async()=>{
 const f=await fixture();try{
  await f.insert('retained',SOURCE);const original=(await f.db.query<Data>('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[SOURCE])).rows[0];
  for(const status of ['OPEN','DONE']){
   await f.db.query('UPDATE "Task" SET status=$2 WHERE id=$1',['retained',status]);
   await assert.rejects(f.db.query('DELETE FROM ww_ai_chat_requests WHERE id=$1',[SOURCE]),code('23503'));
   assert.equal((await f.task('retained'))?.aiChatRequestId,SOURCE);
  }
  await assert.rejects(f.db.query('UPDATE ww_ai_chat_requests SET id=$2 WHERE id=$1',[SOURCE,MISSING]),code('23503'));
  assert.deepEqual((await f.db.query<Data>('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[SOURCE])).rows[0],original);
  await f.db.query('DELETE FROM ww_ai_chat_requests WHERE id=$1',[OTHER_SOURCE]);assert.equal((await f.db.query('SELECT id FROM ww_ai_chat_requests WHERE id=$1',[OTHER_SOURCE])).rows.length,0);
  await f.db.query('DELETE FROM "Task" WHERE id=$1',['retained']);assert.deepEqual((await f.db.query<Data>('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[SOURCE])).rows[0],original);
 }finally{await f.close();}
});
test('completion CAS and reopen retain source association for linked and manual Tasks',async()=>{
 const f=await fixture();try{
  await f.insert('linked-cas',SOURCE);await f.insert('manual-cas');
  for(const [id,expected]of [['linked-cas',SOURCE],['manual-cas',null]]){
   const before=await f.task(id!);const first=await f.db.query('UPDATE "Task" SET status=\'DONE\',"completedAt"=$2::timestamp WHERE id=$1 AND status=\'OPEN\' RETURNING id',[id,'2026-12-04 10:00:00.000']);
   assert.equal(first.rows.length,1);const done=await f.task(id!);assert.equal(done?.aiChatRequestId,expected);
   assert.equal((await f.db.query('UPDATE "Task" SET status=\'DONE\',"completedAt"=$2::timestamp WHERE id=$1 AND status=\'OPEN\' RETURNING id',[id,'2026-12-05 10:00:00.000'])).rows.length,0);
   assert.deepEqual(await f.task(id!),done);
   await f.db.query('UPDATE "Task" SET status=\'OPEN\',"completedAt"=NULL WHERE id=$1',[id]);assert.equal((await f.task(id!))?.aiChatRequestId,expected);assert.equal((await f.task(id!))?.completedAt,null);
   assert.equal((await f.db.query('UPDATE "Task" SET status=\'DONE\',"completedAt"=$2::timestamp WHERE id=$1 AND status=\'OPEN\' RETURNING id',[id,'2026-12-06 10:00:00.000'])).rows.length,1);
   const final=await f.task(id!);for(const field of ['title','details','assignedToId','departmentId','assignedById','createdAt'])assert.deepEqual(final?.[field],before?.[field]);assert.equal(final?.aiChatRequestId,expected);
  }
 }finally{await f.close();}
});
test('source FK enforces existence only and does not pretend to authorize actor state or test eligibility',async()=>{
 const f=await fixture();try{
  await f.db.query("UPDATE ww_ai_chat_requests SET actor_id=$2,state='pending',is_test=true WHERE id=$1",[OTHER_SOURCE,OTHER_USER]);
  await f.insert('constraint-only',OTHER_SOURCE,{assignedById:USER});assert.equal((await f.task('constraint-only'))?.aiChatRequestId,OTHER_SOURCE);
  // Native source validation/manual consent is deliberately a separate application gate.
 }finally{await f.close();}
});
test('missing source table fails migration; explicit test transaction protects fixture without claiming deployment atomicity',async()=>{
 const f=await fixture({applyLink:false,includeSource:false});try{
  await f.db.exec('BEGIN');try{await assert.rejects(f.apply(),code('42P01'));}finally{await f.db.exec('ROLLBACK');}
  assert.equal((await f.db.query("SELECT column_name FROM information_schema.columns WHERE table_name='Task' AND column_name='aiChatRequestId'")).rows.length,0);
  assert.deepEqual((await f.db.query<Data>(snapshotSQL)).rows,f.before);
 }finally{await f.close();}
});
