import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {attendanceReadiness} from '../lib/ww-ai-attendance-readiness';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';

const SENTINELS=['PRIVATE_CLIENT_ID_VALUE','PRIVATE_CLIENT_SECRET_VALUE','PRIVATE_PIN_HASH_VALUE','PRIVATE_PERSON_NAME','PRIVATE_USER_ID',
  '11111111-1111-4111-8111-111111111111','PRIVATE_SESSION_TOKEN_HASH','PRIVATE_PROVIDER_ERROR', 'PRIVATE_CORRECTION_DESCRIPTION'];
const env={ATTENDANCE_JIBBLE_CLIENT_ID:SENTINELS[0],ATTENDANCE_JIBBLE_CLIENT_SECRET:SENTINELS[1]};
const managerToken='a'.repeat(64),employeeToken='b'.repeat(64),when=new Date('2026-12-15T16:00:00.000Z');
const oldFetch=globalThis.fetch;
let networkCalls=0;
globalThis.fetch=async()=>{networkCalls++;throw Error('Network forbidden in readiness diagnostics');};
after(()=>{globalThis.fetch=oldFetch;assert.equal(networkCalls,0);});
function safeOutput(value:unknown){
  const serialized=JSON.stringify(value);
  for(const sentinel of SENTINELS)assert.equal(serialized.includes(sentinel),false,'must not expose '+sentinel);
  assert.equal(serialized.includes(managerToken),false);assert.equal(serialized.includes(employeeToken),false);
}
function fixedClaims(result:Awaited<ReturnType<typeof attendanceReadiness>>){
  assert.equal(result.version,1);assert.equal(result.providerAccess,'not_checked');assert.equal(result.calendarWeekSettings,'not_checked');
  assert.equal(result.privateHoursEnabled,false);assert.equal(result.personalHoursExposed,false);assert.equal(result.providerWrites,false);
  assert.deepEqual(Object.keys(result.credentials),['clientIdPresent','clientSecretPresent']);safeOutput(result);
}
async function fixture(attendance:'absent'|'partial'|'full'='absent',seed=false){
  const db=new PGlite(),queries:string[]=[];
  await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean)');
  if(attendance!=='absent'){
    // Reviewed portable snapshot of the preserved branch migration, not a live migration.
    await db.exec(await readFile(new URL('./fixtures/attendance-kiosk-schema.sql',import.meta.url),'utf8'));
  }
  if(seed){
    const rows=[
      ['PRIVATE_USER_ID_1','PRIVATE_PERSON_NAME_1','PRIVATE_PIN_HASH_VALUE',true,true],
      ['PRIVATE_USER_ID_2','PRIVATE_PERSON_NAME_2',null,true,true],
      ['PRIVATE_USER_ID_3','PRIVATE_PERSON_NAME_3','PRIVATE_PIN_HASH_VALUE',false,true],
      ['PRIVATE_USER_ID_4','PRIVATE_PERSON_NAME_4','PRIVATE_PIN_HASH_VALUE',true,false],
      ['PRIVATE_USER_ID_5','PRIVATE_PERSON_NAME_5','   ',true,true],
      ['PRIVATE_USER_ID_6','PRIVATE_PERSON_NAME_6','',true,true],
      ['PRIVATE_USER_ID_UNMAPPED','PRIVATE_PERSON_NAME_UNMAPPED','PRIVATE_PIN_HASH_VALUE',true,null]
    ];
    for(let i=0;i<rows.length;i++){
      const [id,name,pin,active,enabled]=rows[i];
      await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,$5,$6)',[id,name,'EMPLOYEE','EN',pin,active]);
      if(enabled!==null)await db.query('INSERT INTO ww_attendance_members VALUES($1,$2,$3)',[id,i===0?SENTINELS[5]:randomUUID(),enabled]);
    }
    await db.query("INSERT INTO ww_attendance_sessions VALUES($1,$2,now()+interval '1 minute',now())",[SENTINELS[6],'PRIVATE_USER_ID_1']);
    await db.query("INSERT INTO ww_attendance_corrections(id,user_id,work_date,description) VALUES($1,$2,current_date,$3)",[randomUUID(),'PRIVATE_USER_ID_1',SENTINELS[8]]);
  }
  if(attendance==='partial')await db.exec('DROP TABLE ww_attendance_sessions;DROP TABLE ww_attendance_login_attempts;DROP TABLE ww_attendance_corrections;');
  const query=async(sql:string,args:unknown[]=[])=>{
    queries.push(sql);assert.match(sql.trim(),/^SELECT\b/i);
    assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE)\b/i,'diagnostic may only SELECT');
    return db.query<Record<string,unknown>>(sql,args);
  };
  return {db,queries,query,close:()=>db.close()};
}
test('absent tables and whitespace credentials remain non-private, disabled and explicitly unchecked',async()=>{
  const f=await fixture();
  try{
    const result=await attendanceReadiness(f.query,{ATTENDANCE_JIBBLE_CLIENT_ID:'  ',ATTENDANCE_JIBBLE_CLIENT_SECRET:undefined},when);
    fixedClaims(result);assert.equal(result.checkedAt,when.toISOString());
    assert.deepEqual(result.credentials,{clientIdPresent:false,clientSecretPresent:false});
    assert.deepEqual(result.privateStore,{state:'absent',tables:{ww_attendance_members:false,ww_attendance_sessions:false,ww_attendance_login_attempts:false,ww_attendance_corrections:false},enabledMappings:null,activeMappedProfiles:null,pinHashPresentMappings:null});
    assert.equal(f.queries.length,1);
  }finally{await f.close();}
});
test('partial schema reports exact table presence while aggregate mapping counts use actual preserved schema',async()=>{
  const f=await fixture('partial',true);
  try{
    const result=await attendanceReadiness(f.query,env,when);fixedClaims(result);
    assert.equal(result.privateStore.state,'partial');
    assert.deepEqual(result.privateStore.tables,{ww_attendance_members:true,ww_attendance_sessions:false,ww_attendance_login_attempts:false,ww_attendance_corrections:false});
    assert.equal(result.privateStore.enabledMappings,5);assert.equal(result.privateStore.activeMappedProfiles,4);assert.equal(result.privateStore.pinHashPresentMappings,1);
    assert.deepEqual(result.credentials,{clientIdPresent:true,clientSecretPresent:true});assert.equal(f.queries.length,2);
  }finally{await f.close();}
});
test('full empty schema reports zero setup counts without implying validated provider or private hours access',async()=>{
  const f=await fixture('full');
  try{
    const result=await attendanceReadiness(f.query,env,when);fixedClaims(result);
    assert.equal(result.privateStore.state,'present');assert.ok(Object.values(result.privateStore.tables!).every(Boolean));
    assert.equal(result.privateStore.enabledMappings,0);assert.equal(result.privateStore.activeMappedProfiles,0);assert.equal(result.privateStore.pinHashPresentMappings,0);
  }finally{await f.close();}
});
test('full schema projects only filtered aggregates and never renders hashes, person UUIDs, names or private row values',async()=>{
  const f=await fixture('full',true);
  try{
    const result=await attendanceReadiness(f.query,env,when);fixedClaims(result);
    assert.equal(result.privateStore.state,'present');assert.equal(result.privateStore.enabledMappings,5);assert.equal(result.privateStore.activeMappedProfiles,4);assert.equal(result.privateStore.pinHashPresentMappings,1);
    assert.equal(f.queries.length,2);
    assert.deepEqual(Object.keys(result.privateStore),['state','tables','enabledMappings','activeMappedProfiles','pinHashPresentMappings']);
  }finally{await f.close();}
});
test('metadata, aggregate and malformed source failures return unavailable null counts with no exception leak',async()=>{
  const f=await fixture('full',true);
  try{
    for(const mode of ['metadata','aggregate','malformed-metadata','malformed-count'] as const){
      let calls=0;
      const result=await attendanceReadiness(async(sql,args)=>{
        calls++;
        if(mode==='metadata'||mode==='aggregate'&&calls===2)throw Error(SENTINELS[7]+' '+SENTINELS[1]);
        if(mode==='malformed-metadata')return {rows:[{members:'yes',sessions:true,login_attempts:true,corrections:true}]};
        if(mode==='malformed-count'&&calls===2)return {rows:[{enabled:'5',active:'PRIVATE_PERSON_NAME',pin_present:'1'}]};
        return f.query(sql,args);
      },env,when);
      fixedClaims(result);assert.equal(result.privateStore.state,'unavailable');
      assert.equal(result.privateStore.enabledMappings,null);assert.equal(result.privateStore.activeMappedProfiles,null);assert.equal(result.privateStore.pinHashPresentMappings,null);
      if(mode==='metadata'||mode==='malformed-metadata')assert.equal(result.privateStore.tables,null);
    }
  }finally{await f.close();}
});
test('actual HTTP diagnostic is manager GET only and anonymous/employee requests cannot inspect readiness',async()=>{
  Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:'synthetic-readiness-session-only',...env});
  const f=await fixture('full',true);
  try{
    await f.db.exec(await readFile(new URL('../prisma/migrations/20261214000000_work_order_evidence/migration.sql',import.meta.url),'utf8'));
    await f.db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,$5,true),($6,$7,$8,$4,$5,true)',['manager','PRIVATE_PERSON_NAME_MANAGER','MANAGER','EN','PRIVATE_PIN_HASH_VALUE','employee','PRIVATE_PERSON_NAME_EMPLOYEE','EMPLOYEE']);
    await f.db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day'),($3,$4,now()+interval '1 day')",[digest(managerToken),'manager',digest(employeeToken),'employee']);
    let unavailable=false;
    const query=async(sql:string,args:unknown[]=[])=>{if(unavailable&&sql.includes('to_regclass'))throw Error(SENTINELS[7]);const r=await f.query(sql,args);return {rows:r.rows,rowCount:r.affectedRows||r.rows.length};};
    installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
    const call=async(token:string,method='GET')=>{
      const response=await handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op=attendance-readiness',{method,
        headers:{origin:'http://localhost:3000',...(token?{cookie:'ww_ai_session='+token}:{}),...(method==='POST'?{'content-type':'application/json'}:{})},body:method==='POST'?'{}':undefined}));
      return {response,body:await response.json()};
    };
    const anonymous=await call('');assert.equal(anonymous.response.status,401);assert.equal(f.queries.length,0);safeOutput(anonymous.body);
    const employee=await call(employeeToken);assert.equal(employee.response.status,403);safeOutput(employee.body);
    assert.equal(f.queries.some(sql=>sql.includes('to_regclass')),false);
    const manager=await call(managerToken);assert.equal(manager.response.status,200);fixedClaims(manager.body);
    assert.equal(manager.response.headers.get('Cache-Control'),'private, no-store');
    assert.equal(manager.body.privateStore.enabledMappings,5);assert.equal(manager.body.privateStore.activeMappedProfiles,4);assert.equal(manager.body.privateStore.pinHashPresentMappings,1);
    const before=f.queries.filter(sql=>sql.includes('to_regclass')).length;
    const deniedPost=await call(managerToken,'POST');assert.equal(deniedPost.response.status,404);safeOutput(deniedPost.body);
    assert.equal(f.queries.filter(sql=>sql.includes('to_regclass')).length,before);
    unavailable=true;
    const failed=await call(managerToken);assert.equal(failed.response.status,200);fixedClaims(failed.body);
    assert.equal(failed.body.privateStore.state,'unavailable');assert.equal(failed.body.privateStore.tables,null);assert.equal(failed.body.privateStore.enabledMappings,null);
    assert.equal(networkCalls,0);
  }finally{await f.close();}
});
