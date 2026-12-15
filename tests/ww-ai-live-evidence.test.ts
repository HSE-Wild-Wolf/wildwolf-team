import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {liveEvidenceArchive,liveArchiveModelContext} from '../lib/ww-ai-live-evidence';
import {analyzeEvidence} from '../lib/ww-ai-model';

type Row=Record<string,any>;
const CHECKED='2026-12-15T12:01:02.000Z';
const SOURCE_SNAPSHOT={
  available:true,source:'Wild Wolf synced TikTok customer orders',channel:'TikTok',metric:'distinct_orders_created',
  date:'2026-12-15',timeZone:'America/New_York',skuId:null,sourceQueriedAt:CHECKED,retrievedAt:CHECKED,
  sourceCoverage:'complete_for_synced_database_day',liveMarketplaceCompleteness:'unknown',syncWatermark:null,
  latestOrderUpdateAt:null,counts:{allOrders:4,notCancelledOrders:3,cancelledOrders:1,unknownStatusOrders:0},
  statuses:[{status:'AWAITING_SHIPMENT',orders:3},{status:'CANCELLED',orders:1}],
  products:[],productsTruncated:false,productCount:0,units:null,unitsNote:'Ordered package-unit semantics are unverified.'
};
async function fixture(){
  const db=new PGlite();
  await db.exec('CREATE TABLE "User"(id text PRIMARY KEY); INSERT INTO "User" VALUES (\'actor-a\'),(\'actor-b\');');
  for(const migration of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot']){
    await db.exec(await readFile(new URL('../prisma/migrations/'+migration+'/migration.sql',import.meta.url),'utf8'));
  }
  const evidence={id:randomUUID(),uploader_id:'actor-a',entity_type:'work_order',entity_id:'wo-a',is_test:true};
  const sessionId=randomUUID();
  await db.query('INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,upload_status,is_test) VALUES($1,$2,$3,$4,\'audio\',\'audio/webm\',\'retained-microphone.webm\',3,$5,\'uploaded\',$6)',
    [evidence.id,evidence.entity_type,evidence.entity_id,evidence.uploader_id,'a'.repeat(64),evidence.is_test]);
  await db.query('INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,context_snapshot,state,finalization,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,\'es\',\'synthetic\',\'{}\',\'ready\',\'unconfirmed\',$7,$8)',
    [sessionId,evidence.uploader_id,evidence.entity_type,evidence.entity_id,evidence.id,evidence.is_test,'2026-12-15T12:00:00Z','2026-12-15T12:02:00Z']);
  const query=async(sql:string,args:unknown[]=[])=>db.query<Row>(sql,args);
  let sequence=0;
  async function add(overrides:Row={}){
    const index=++sequence;
    const values:Row={
      delegationId:'delegation-'+index,requestId:randomUUID(),cutoffMs:index*1000,
      sourceText:'How many exact SKU customer orders today? Source question '+index,
      reply:'Historical reply '+index+': 4 TikTok orders created December 15, checked at '+CHECKED+'. Synced-source coverage only.',
      state:'complete',chatState:'complete',actorId:evidence.uploader_id,
      entityType:evidence.entity_type,entityId:evidence.entity_id,isTest:evidence.is_test,
      createdAt:'2026-12-15T12:00:'+String(index).padStart(2,'0')+'Z',
      completedAt:'2026-12-15T12:01:'+String(index).padStart(2,'0')+'Z',...overrides
    };
    await db.query('INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text,state,reply,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [sessionId,values.delegationId,values.requestId,values.cutoffMs,values.sourceText,values.state,values.reply,values.createdAt]);
    if(!values.noChat)await db.query('INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,reply,state,is_test,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [values.requestId,values.actorId,values.entityType,values.entityId,
        values.chatMessage??values.sourceText,values.chatReply??values.reply,values.chatState,values.isTest,values.completedAt]);
    return values;
  }
  async function audit(requestId:string,snapshot:unknown,overrides:Row={}){
    const values={actorId:evidence.uploader_id,entityType:evidence.entity_type,entityId:evidence.entity_id,
      action:'employee_assisted',createdAt:CHECKED,...overrides};
    await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details,created_at) VALUES($1,$2,$3,$4,$5)',
      [values.actorId,values.action,requestId,JSON.stringify({entityType:values.entityType,entityId:values.entityId,customerOrders:snapshot}),values.createdAt]);
  }
  const archive=(e=evidence)=>liveEvidenceArchive(query,e);
  const close=()=>db.query("UPDATE ww_ai_live_sessions SET state='closed',finalization='confirmed',closed_at=$2 WHERE id=$1",[sessionId,'2026-12-15T12:02:00Z']);
  return {db,evidence,sessionId,query,add,audit,archive,close,cleanup:()=>db.close()};
}

test('ordinary evidence has no Live archive; bound evidence rejects mismatched actor, entity and test identity',async()=>{
  const f=await fixture();try{
    assert.equal(await f.archive({...f.evidence,id:randomUUID()}),null);
    const correct=await f.archive();assert.ok(correct);assert.equal(correct.actorId,'actor-a');
    for(const mismatch of [{uploader_id:'actor-b'},{entity_type:'general'},{entity_id:'wo-b'},{is_test:false}]){
      await assert.rejects(f.archive({...f.evidence,...mismatch}),(e:any)=>e.code==='live_evidence');
    }
  }finally{await f.cleanup();}
});

test('only completed chat/delegation pairs with exact actor, entity, test, source and reply are archived',async()=>{
  const f=await fixture();try{
    const included=await f.add();
    const invalid=[
      {state:'pending'}, {state:'failed'}, {chatState:'pending'}, {actorId:'actor-b'},
      {entityType:'general'}, {entityId:'wo-b'}, {isTest:false},
      {chatMessage:'Different original source'}, {chatReply:'Different answer'}, {noChat:true}
    ];
    for(const mismatch of invalid)await f.add(mismatch);
    const archive=await f.archive();assert.ok(archive);
    assert.deepEqual(archive.responses.map(r=>r.requestId),[included.requestId]);
    assert.equal(archive.responses[0].sourceText,included.sourceText);
    assert.equal(archive.responses[0].reply,included.reply);
    assert.equal(archive.pendingOrUnverifiedResponses,invalid.length);
    assert.equal(archive.historyCoverage,'incomplete');
    assert.equal(archive.heardByEmployee,'unverified');
  }finally{await f.cleanup();}
});

test('chronological original question and subsequent correction are both retained despite reversed insert order',async()=>{
  const f=await fixture();try{
    const correction=await f.add({cutoffMs:3000,sourceText:'Actually, count yesterday, not today.',reply:'Correction: yesterday had 3 matching TikTok orders.'});
    const original=await f.add({cutoffMs:1000,sourceText:'How many matching customer orders today?',reply:'Today had 4 matching TikTok orders.'});
    await f.close();
    const archive=await f.archive();assert.ok(archive);
    assert.deepEqual(archive.responses.map(r=>[r.cutoffMs,r.sourceText,r.reply]),
      [[1000,original.sourceText,original.reply],[3000,correction.sourceText,correction.reply]]);
    assert.equal(archive.historyCoverage,'complete_for_recorded_delegations');
    assert.equal(new Date(archive.startedAt).toISOString(),'2026-12-15T12:00:00.000Z');
    assert.equal(new Date(archive.closedAt).toISOString(),'2026-12-15T12:02:00.000Z');
  }finally{await f.cleanup();}
});

test('matching audited source snapshot retains checked-at and qualifications; unrelated newer audit rows cannot replace it',async()=>{
  const f=await fixture();try{
    const request=await f.add();await f.audit(request.requestId,SOURCE_SNAPSHOT);
    const unrelated={checkedAt:'2099-01-01T00:00:00Z',orders:999,qualifications:['UNRELATED']};
    for(const mismatch of [{actorId:'actor-b'},{entityType:'general'},{entityId:'wo-b'},{action:'other_action'}]){
      await f.audit(request.requestId,unrelated,{createdAt:'2026-12-15T12:01:59Z',...mismatch});
    }
    const archive=await f.archive();assert.ok(archive);
    assert.deepEqual(archive.responses[0].sourceSnapshot,SOURCE_SNAPSHOT);
    assert.equal(archive.responses[0].sourceSnapshot.sourceQueriedAt,CHECKED);
    assert.equal(archive.responses[0].sourceSnapshot.liveMarketplaceCompleteness,'unknown');
    assert.equal(archive.responses[0].sourceSnapshot.syncWatermark,null);
    assert.equal(new Date(archive.responses[0].completedAt).toISOString(),new Date(request.completedAt).toISOString());
  }finally{await f.cleanup();}
});

test('late verified completion and confirmed closure each change the history fingerprint; unchanged history is stable',async()=>{
  const f=await fixture();try{
    await f.add();const late=await f.add({state:'pending',chatState:'pending'});
    const before=await f.archive();assert.ok(before);
    assert.equal((await f.archive())?.fingerprint,before.fingerprint);
    await f.db.query("UPDATE ww_ai_live_delegations SET state='complete' WHERE request_id=$1",[late.requestId]);
    await f.db.query("UPDATE ww_ai_chat_requests SET state='complete',updated_at=$2 WHERE id=$1",[late.requestId,'2026-12-15T12:01:30Z']);
    const completed=await f.archive();assert.ok(completed);
    assert.notEqual(completed.fingerprint,before.fingerprint);assert.equal(completed.responses.length,2);
    assert.equal(completed.pendingOrUnverifiedResponses,0);assert.equal(completed.historyCoverage,'incomplete');
    await f.close();const closed=await f.archive();assert.ok(closed);
    assert.notEqual(closed.fingerprint,completed.fingerprint);
    assert.equal(closed.historyCoverage,'complete_for_recorded_delegations');
  }finally{await f.cleanup();}
});

test('model history is explicitly bounded to the last four completed replies while full archive retains all',async()=>{
  const f=await fixture();try{
    const requests=[];for(let i=0;i<6;i++)requests.push(await f.add());
    await f.audit(requests[4].requestId,SOURCE_SNAPSHOT);await f.close();
    const archive=await f.archive();assert.ok(archive);
    const projected=liveArchiveModelContext(archive);
    assert.equal(archive.responses.length,6);assert.equal(projected.totalCompletedResponses,6);
    assert.equal(projected.responseCoverage,'last_four_completed_responses');
    assert.deepEqual(projected.responses.map(r=>r.requestId),requests.slice(-4).map(r=>r.requestId));
    assert.deepEqual(projected.responses.map(r=>r.reply),requests.slice(-4).map(r=>r.reply));
    assert.equal(projected.heardByEmployee,'unverified');
    assert.deepEqual(projected.responses[2].sourceQualification,{
      source:SOURCE_SNAPSHOT.source,channel:'TikTok',metric:'distinct_orders_created',date:'2026-12-15',
      timeZone:'America/New_York',sourceQueriedAt:CHECKED,sourceCoverage:'complete_for_synced_database_day',
      liveMarketplaceCompleteness:'unknown',syncWatermark:null
    });
    const shorter=liveArchiveModelContext({...archive,responses:archive.responses.slice(0,3)});
    assert.equal(shorter.responseCoverage,'all_completed_responses');assert.equal(shorter.responses.length,3);
  }finally{await f.cleanup();}
});

test('history over the supported delegation limit fails explicitly rather than appearing complete',async()=>{
  const f=await fixture();try{
    for(let i=0;i<21;i++)await f.add();await f.close();
    await assert.rejects(f.archive(),(e:any)=>e.code==='live_limit');
  }finally{await f.cleanup();}
});

test('archival model requests preserve raw speech and separate historical replies/translation; invented backend quantities are cleared',async()=>{
  const f=await fixture();const fetchBefore=globalThis.fetch,keyBefore=process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY='synthetic-test-key-never-used-live';
  try{
    const response=await f.add({sourceText:'How many orders today?',reply:'Historical answer: 4 TikTok orders created December 15. Checked at '+CHECKED+'. Synced-source coverage only.'});
    await f.audit(response.requestId,SOURCE_SNAPSHOT);await f.close();
    const archive=await f.archive();assert.ok(archive);
    const projected=liveArchiveModelContext(archive),original='  ¿Cuántos pedidos hay hoy?\nNo digo que empacamos cuatro.  ';
    const requests:Row[]=[];
    globalThis.fetch=async(url,init)=>{
      assert.equal(String(url),'https://api.openai.com/v1/responses','all outbound requests must be mocked Responses requests');
      assert.equal(init?.method,'POST');
      const body=JSON.parse(String(init?.body));requests.push(body);
      assert.equal(body.store,false);
      const translation=body.text?.format?.name==='wild_wolf_management_english';
      const value=translation?{
        managementTranslation:'How many orders are there today? I am not saying we packed four.',
        summary:'The retained conversation asked about orders; the historical backend reply reported 4 TikTok orders with its original cutoff and limitations.'
      }:{
        language:'mixed',managementTranslation:'Untranslated proposal',summary:'The recorded backend replied 4 orders; this was a historical conversation.',
        employeeReply:'Se conservó la conversación.',quantities:[{value:4,unit:'orders',sourceText:'Historical answer: 4',kind:'finished_units',approximate:false,requiresConfirmation:true}],
        sortoutReasons:[],qualityConcerns:[],positiveFeedback:[],safetyConcern:false
      };
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}],usage:{input_tokens:1,output_tokens:1}});
    };
    const result=await analyzeEvidence({liveConversation:projected},original,[],'es',Date.now()+45000);
    assert.equal(requests.length,2);assert.deepEqual(result.analysis.quantities,[]);
    const analysisInput=JSON.parse(requests[0].input[0].content[0].text);
    assert.equal(analysisInput.originalObservation,original);
    assert.deepEqual(analysisInput.verifiedContext.liveConversation,JSON.parse(JSON.stringify(projected)));
    assert.equal(analysisInput.originalObservation.includes(response.reply),false);
    const translationInput=JSON.parse(requests[1].input[0].content[0].text);
    assert.equal(translationInput.originalObservation,original);
    assert.deepEqual(translationInput.historicalLiveConversation,JSON.parse(JSON.stringify(projected)));
    assert.equal(translationInput.originalObservation.includes(response.reply),false);
    assert.equal(result.analysis.managementTranslation,'How many orders are there today? I am not saying we packed four.');
    assert.equal(projected.responses[0].reply,response.reply);
    assert.equal(archive.responses[0].sourceSnapshot.sourceQueriedAt,CHECKED);
  }finally{globalThis.fetch=fetchBefore;if(keyBefore===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=keyBefore;await f.cleanup();}
});
