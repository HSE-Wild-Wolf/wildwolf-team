import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {shippingCopyAuthorizations} from '../lib/ww-ai-shipping-copy-service';
import {issueShippingCopyTicket,type ShippingCopyBinding} from '../lib/ww-ai-shipping-copy';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';

const secret='synthetic-copy-service-secret-only',token='a'.repeat(64),session=digest(token),otherSession=digest('b'.repeat(64));
const binding=():ShippingCopyBinding=>({version:1,requestId:randomUUID(),actorId:'employee-a',entityType:'general',entityId:'warehouse',
  channel:'TikTok',orderId:'1730000000000000001',tracking:'1Z1234567890123456',requestedPrinterId:11,printerId:22,
  station:'Pack Station',document:'label',isTest:false});
const originalFetch=globalThis.fetch;
let networkCalls=0;
globalThis.fetch=async()=>{networkCalls++;throw Error('Network forbidden in service tests');};
after(()=>{globalThis.fetch=originalFetch;assert.equal(networkCalls,0);});
const status=(expected:number)=>(error:unknown)=>!!error&&typeof error==='object'&&'status' in error&&error.status===expected;

async function fixture(){
  const db=new PGlite(),events:string[]=[];
  await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean)');
  for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215130000_shipping_copy_authorization']){
    await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
  }
  await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,null,true),($5,$6,$3,$4,null,true)',['employee-a','Synthetic A','EMPLOYEE','EN','employee-b','Synthetic B']);
  await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day'),($3,$4,now()+interval '1 day')",[session,'employee-a',otherSession,'employee-b']);
  let now=Date.now(),failAudit=false;
  const query=async(sql:string,args:unknown[]=[])=>{
    events.push(sql);
    if(failAudit&&sql.startsWith('INSERT INTO ww_ai_audit'))throw Error('Synthetic audit failure');
    const result=await db.query<Record<string,any>>(sql,args);
    return {rows:result.rows,rowCount:result.affectedRows||result.rows.length};
  };
  const database={query};
  const transaction=async<T>(run:(value:typeof database)=>Promise<T>)=>{
    await db.exec('BEGIN');events.push('BEGIN');
    try{const result=await run(database);await db.exec('COMMIT');events.push('COMMIT');return result;}
    catch(error){await db.exec('ROLLBACK');events.push('ROLLBACK');throw error;}
  };
  const factory=()=>shippingCopyAuthorizations({database,transaction,secret:()=>{events.push('SECRET');return secret;},now:()=>now});
  const source=async(b:ShippingCopyBinding,overrides:Record<string,unknown>={})=>{
    const row={actorId:b.actorId,entityType:b.entityType,entityId:b.entityId,isTest:false,state:'pending',message:'Print the existing label for '+b.orderId+' on printer 11 at Pack Station.',...overrides};
    await db.query('INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,is_test,state) VALUES($1,$2,$3,$4,$5,$6,$7)',[b.requestId,row.actorId,row.entityType,row.entityId,row.message,row.isTest,row.state]);
    return row.message;
  };
  return {db,database,events,factory,source,advance:(ms:number)=>{now+=ms;},now:()=>now,failAudit:()=>{failAudit=true;}};
}

test('authorization persists exact immutable session binding and audit before issuing any ticket',async()=>{
  const f=await fixture();
  try{
    const copies=f.factory(),b=binding();await f.source(b);const issued=await copies.authorize(b,session);
    const row=(await f.db.query<Record<string,any>>('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows[0];
    assert.deepEqual(row.binding,b);assert.equal(row.actor_id,b.actorId);assert.equal(row.session_hash,session);
    assert.match(row.binding_hash,/^[a-f0-9]{64}$/);
    assert.equal(new Date(row.dispatch_expires_at).getTime()-new Date(row.created_at).getTime(),120000);
    const audit=(await f.db.query<Record<string,any>>('SELECT * FROM ww_ai_audit WHERE action=$1',['shipping_copy_ticket_issued'])).rows;
    assert.equal(audit.length,1);assert.equal(audit[0].actor_id,b.actorId);assert.equal(audit[0].entity_id,b.requestId);
    assert.deepEqual(audit[0].details,{bindingHash:row.binding_hash,mode:'execute',entityType:'general',entityId:'warehouse',postagePurchased:false});
    assert.ok(f.events.indexOf('COMMIT')<f.events.indexOf('SECRET'));
    const redeemed=await copies.redeem(issued.ticket);
    assert.deepEqual(redeemed.binding,b);assert.equal(redeemed.mode,'execute');assert.equal(redeemed.dispatchAllowed,true);
    assert.equal(redeemed.version,1);assert.equal(redeemed.checkedAt,new Date(f.now()).toISOString());
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,1);
    // Even another active session for the same profile cannot replace the original.
    await f.db.query("INSERT INTO ww_ai_sessions VALUES($1,$2,now()+interval '1 day',now())",[digest('c'.repeat(64)),'employee-a']);
    for(const [changed,hash] of [
      [{...b,actorId:'employee-b'},otherSession],
      [{...b,printerId:33},session],[{...b,requestedPrinterId:33},session],
      [{...b,station:'Another Station'},session],[{...b,tracking:'1Z9876543210987654'},session],
      [{...b,orderId:'1730000000000000002'},session],[{...b,document:'slip'},session],
      [{...b,entityType:'work_order',entityId:'WO-1'},session],
      [b,digest('c'.repeat(64))]
    ] as const)await assert.rejects(copies.authorize(changed,hash),status(changed.actorId!==b.actorId||changed.entityType!==b.entityType||changed.entityId!==b.entityId?403:409));
    assert.equal((await f.db.query('SELECT * FROM ww_ai_audit')).rows.length,1,'conflicts do not issue new grants or audits');
    assert.deepEqual((await f.db.query<Record<string,any>>('SELECT binding FROM ww_ai_shipping_copy_authorizations')).rows[0].binding,b);
  }finally{await f.db.close();}
});
test('audit failure rolls authorization back and cannot expose a ticket',async()=>{
  const f=await fixture();
  try{
    const b=binding();await f.source(b);
    f.failAudit();await assert.rejects(f.factory().authorize(b,session),/Synthetic audit failure/);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,0);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_audit')).rows.length,0);
    assert.equal(f.events.includes('SECRET'),false);assert.equal(f.events.at(-1),'ROLLBACK');
  }finally{await f.db.close();}
});
test('redemption requires exact saved row, active original session and active profile',async()=>{
  const f=await fixture();
  try{
    const copies=f.factory(),b=binding();await f.source(b);const issued=await copies.authorize(b,session);
    const before=f.events.length;
    await assert.rejects(copies.redeem('e30.'+'A'.repeat(43)),status(403));
    assert.equal(f.events.slice(before).some(event=>event.startsWith('SELECT')),false,'bad signature rejects before database reads');
    await assert.rejects(copies.redeem(issueShippingCopyTicket({...b,requestId:randomUUID()},'execute',secret,f.now()).ticket),status(403));
    await assert.rejects(copies.redeem(issueShippingCopyTicket({...b,printerId:33},'execute',secret,f.now()).ticket),status(403));
    await f.db.query('UPDATE ww_ai_shipping_copy_authorizations SET binding_hash=$1 WHERE request_id=$2',['0'.repeat(64),b.requestId]);
    await assert.rejects(copies.redeem(issued.ticket),status(403));
    const savedHash=digest(JSON.stringify(b));
    await f.db.query('UPDATE ww_ai_shipping_copy_authorizations SET binding_hash=$1,binding=$2 WHERE request_id=$3',[savedHash,JSON.stringify({...b,station:'Tampered Station'}),b.requestId]);
    await assert.rejects(copies.redeem(issued.ticket),status(403));
    await f.db.query('UPDATE ww_ai_shipping_copy_authorizations SET binding=$1 WHERE request_id=$2',[JSON.stringify(b),b.requestId]);
    await f.db.query('UPDATE "User" SET active=false WHERE id=$1',['employee-a']);
    await assert.rejects(copies.redeem(issued.ticket),status(403));
    await f.db.query('UPDATE "User" SET active=true WHERE id=$1',['employee-a']);
    await f.db.query("UPDATE ww_ai_sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[session]);
    await assert.rejects(copies.redeem(issued.ticket),status(403));
    await f.db.query("UPDATE ww_ai_sessions SET expires_at=now()+interval '1 day' WHERE token_hash=$1",[session]);
    await f.db.query('DELETE FROM ww_ai_sessions WHERE token_hash=$1',[session]);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,1,'logout revocation retains immutable authorization without session FK');
    await assert.rejects(copies.redeem(issued.ticket),status(403));
    await assert.rejects(copies.authorize(b,session),status(403));
  }finally{await f.db.close();}
});
test('expired dispatch may renew status only; it cannot renew execute or extend original window',async()=>{
  const f=await fixture();
  try{
    const copies=f.factory(),b=binding();await f.source(b);const issued=await copies.authorize(b,session);
    f.advance(120001);
    await assert.rejects(copies.redeem(issued.ticket),status(403));
    await assert.rejects(copies.authorize(b,session,'execute'),status(409));
    f.events.length=0;
    const renewed=await copies.authorize(b,session,'status'),statusResult=await copies.redeem(renewed.ticket);
    assert.equal(f.events.some(sql=>sql.startsWith('INSERT INTO ww_ai_shipping_copy_authorizations')),false,'status renewal never inserts authorization');
    assert.equal(statusResult.mode,'status');assert.equal(statusResult.dispatchAllowed,false);
    assert.deepEqual(statusResult.binding,b);
    const row=(await f.db.query<Record<string,any>>('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows[0];
    assert.equal(new Date(row.dispatch_expires_at).getTime(),issued.issuedAt+120000);
    const execute=issueShippingCopyTicket(b,'execute',secret,f.now());
    assert.equal((await copies.redeem(execute.ticket)).dispatchAllowed,false,'a valid fresh execute envelope cannot override expired durable dispatch');
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,1);
  }finally{await f.db.close();}
});
test('actual handler rejects missing/invalid tickets before DB, exposes GET redemption only and no issuer',async()=>{
  Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:secret});
  let dbCalls=0;
  const deniedQuery=async()=>{dbCalls++;throw Error('Database must not be reached');};
  installAiTestPool({query:deniedQuery,connect:async()=>({query:deniedQuery,release(){}})} as unknown as Pool);
  const request=(op:string,method='GET',authorization?:string,cookie='')=>new Request('http://localhost:3000/api/wild-wolf-ai?op='+op,{
    method,headers:{origin:'http://localhost:3000',...(authorization?{authorization}:{}),...(cookie?{cookie}:{}),...(method==='POST'?{'content-type':'application/json'}:{})},body:method==='POST'?'{}':undefined});
  assert.equal((await handleAi(request('shipping-copy-redeem'))).status,401);
  assert.equal((await handleAi(request('shipping-copy-redeem','GET','Bearer e30.'+'A'.repeat(43)))).status,403);
  assert.equal(dbCalls,0);
  const f=await fixture();
  try{
    installAiTestPool({query:f.database.query,connect:async()=>({query:f.database.query,release(){}})} as unknown as Pool);
    const copies=f.factory(),b=binding();await f.source(b);const issued=await copies.authorize(b,session);
    const valid=await handleAi(request('shipping-copy-redeem','GET','Bearer '+issued.ticket));
    assert.equal(valid.status,200);const result=await valid.json();assert.deepEqual(result.binding,b);assert.equal(result.dispatchAllowed,true);
    assert.equal(valid.headers.get('Cache-Control'),'private, no-store');
    const cookie='ww_ai_session='+token;
    assert.equal((await handleAi(request('shipping-copy-redeem','POST','Bearer '+issued.ticket,cookie))).status,404);
    for(const op of ['shipping-copy-authorize','shipping-copy-issue','shipping-copy-ticket']){
      assert.equal((await handleAi(request(op,'POST',undefined,cookie))).status,404);
      assert.equal((await handleAi(request(op,'GET',undefined,cookie))).status,404);
    }
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,1);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_audit')).rows.length,1);
    assert.equal(networkCalls,0);
  }finally{await f.db.close();}
});

test('first execution grant requires exact persisted non-test chat source actor/context and allowed state',async()=>{
  const f=await fixture();
  try{
    const copies=f.factory(),missing=binding();
    await assert.rejects(copies.authorize(missing,session),status(403));
    for(const overrides of [
      {actorId:'employee-b'},{entityType:'work_order',entityId:'warehouse'},
      {entityId:'another-context'},{isTest:true},{state:'failed'}
    ]){
      const b=binding();await f.source(b,overrides);
      await assert.rejects(copies.authorize(b,session),status(403));
    }
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,0);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_audit')).rows.length,0);
    assert.equal(f.events.includes('SECRET'),false,'denied source never reaches ticket signing');
    for(const state of ['pending','complete']){
      const b=binding(),message=await f.source(b,{state});
      const issued=await copies.authorize(b,session);
      assert.equal((await copies.redeem(issued.ticket)).dispatchAllowed,true);
      const saved=(await f.db.query<Record<string,any>>('SELECT * FROM ww_ai_chat_requests WHERE id=$1',[b.requestId])).rows[0];
      assert.equal(saved.message,message);assert.equal(saved.state,state);assert.equal(saved.is_test,false);
    }
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,2);
  }finally{await f.db.close();}
});
test('status ticket cannot establish a new grant even when a valid source request exists',async()=>{
  const f=await fixture();
  try{
    const b=binding();await f.source(b);
    await assert.rejects(f.factory().authorize(b,session,'status'),status(409));
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,0);
    assert.equal((await f.db.query('SELECT * FROM ww_ai_audit')).rows.length,0);
    assert.equal(f.events.some(sql=>sql.startsWith('INSERT INTO ww_ai_shipping_copy_authorizations')),false);
    assert.equal(f.events.includes('SECRET'),false);
  }finally{await f.db.close();}
});

test('later failed chat source still permits status reconciliation while fresh execution is blocked',async()=>{
  const f=await fixture();
  try{
    const copies=f.factory(),b=binding(),message=await f.source(b);
    const issued=await copies.authorize(b,session);
    await f.db.query("UPDATE ww_ai_chat_requests SET state='failed' WHERE id=$1",[b.requestId]);
    assert.equal((await copies.redeem(issued.ticket)).dispatchAllowed,false,'valid unexpired execute ticket cannot dispatch after source failure');
    await assert.rejects(copies.authorize(b,session,'execute'),status(403));
    f.events.length=0;
    const renewed=await copies.authorize(b,session,'status'),result=await copies.redeem(renewed.ticket);
    assert.equal(result.mode,'status');assert.equal(result.dispatchAllowed,false);
    assert.equal(f.events.some(sql=>sql.startsWith('INSERT INTO ww_ai_shipping_copy_authorizations')),false);
    assert.equal((await f.db.query<Record<string,any>>('SELECT message FROM ww_ai_chat_requests WHERE id=$1',[b.requestId])).rows[0].message,message);
    // Retained status authority still depends on exact original chat attribution.
    for(const [column,value,original] of [
      ['actor_id','employee-b','employee-a'],['entity_id','another-context','warehouse'],['is_test',true,false]
    ] as const){
      await f.db.query('UPDATE ww_ai_chat_requests SET '+column+'=$1 WHERE id=$2',[value,b.requestId]);
      await assert.rejects(copies.redeem(renewed.ticket),status(403));
      await f.db.query('UPDATE ww_ai_chat_requests SET '+column+'=$1 WHERE id=$2',[original,b.requestId]);
    }
    assert.equal((await f.db.query('SELECT * FROM ww_ai_shipping_copy_authorizations')).rows.length,1);
  }finally{await f.db.close();}
});
