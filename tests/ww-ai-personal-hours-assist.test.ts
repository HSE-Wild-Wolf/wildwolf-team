import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';

async function fixture(){
  const db=new PGlite(),token='e'.repeat(64),user='synthetic-hours-actor';
  await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean);CREATE FUNCTION pg_advisory_xact_lock(integer) RETURNS void LANGUAGE SQL AS $$SELECT$$;');
  for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot','20261215130000_shipping_copy_authorization']){
    await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
  }
  // A synthetic manager with Chris's display name still has no attendance grant.
  await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,null,true)',[user,'Chris','ADMIN','EN']);
  await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[digest(token),user]);
  const statements:string[]=[];
  const query=async(sql:string,args:unknown[]=[])=>{
    statements.push(sql);
    const result=await db.query(sql,args);
    return {rows:result.rows,rowCount:result.affectedRows||result.rows.length};
  };
  installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
  const original=globalThis.fetch;let fetches=0;
  globalThis.fetch=async()=>{fetches++;throw Error('No network is allowed in this synthetic hours fixture');};
  const call=async(message:string,language='en',id=randomUUID())=>{
    const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=assist',{
      method:'POST',headers:{origin:'http://localhost:3000',cookie:'ww_ai_session='+token,'content-type':'application/json'},
      body:JSON.stringify({id,entityType:'general',entityId:'warehouse',message,language,isTest:false})
    }));
    return {status:response.status,body:await response.json(),id};
  };
  return {db,statements,call,close:async()=>{globalThis.fetch=original;await db.close();assert.equal(fetches,0);}};
}

test('current personal weekly hours use a deterministic pending-source answer, preserve request/audit and never infer authorization from a name',async()=>{
  const f=await fixture();
  try{
    const result=await f.call('How many hours have I worked this week on Jibble?');
    assert.equal(result.status,200);
    assert.match(result.body.reply,/private Jibble connection.*awaiting approval/);
    assert.equal(result.body.inventoryPosted,false);
    assert.deepEqual(result.body.shippingPreflights,[]);
    const saved=(await f.db.query<{message:string;reply:string;state:string}>('SELECT message,reply,state FROM ww_ai_chat_requests WHERE id=$1',[result.id])).rows[0];
    assert.equal(saved.message,'How many hours have I worked this week on Jibble?');
    assert.equal(saved.reply,result.body.reply);assert.equal(saved.state,'complete');
    const audit=(await f.db.query<{details:Record<string,unknown>}>("SELECT details FROM ww_ai_audit WHERE action='employee_assisted' AND entity_id=$1",[result.id])).rows[0].details;
    assert.equal(audit.answerMode,'personal_weekly_hours');
    assert.equal(audit.hoursStatus,'unavailable');assert.equal(audit.hoursReason,'private_connection_pending');
    const cached=await f.call(saved.message,'en',result.id);
    assert.equal(cached.status,200);assert.equal(cached.body.reply,result.body.reply);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_model_usage')).rows.length,0);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,0);
    assert.equal(f.statements.some(sql=>/ww_attendance|TimeEntries|jibble/i.test(sql)),false);
  }finally{await f.close();}
});
test('Spanish personal weekly hours receive the same source state without a model or private data query',async()=>{
  const f=await fixture();
  try{
    const result=await f.call('¿Cuántas horas he trabajado esta semana en Jibble?','es');
    assert.equal(result.status,200);
    assert.match(result.body.reply,/pendiente de aprobación/);
    assert.doesNotMatch(result.body.reply,/\b0\b/);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_model_usage')).rows.length,0);
  }finally{await f.close();}
});
