import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import type {Pool} from 'pg';
import {handleAi,installAiTestPool} from '../lib/ww-ai-service';
import {digest} from '../lib/ww-ai-rules';

test('authenticated shipping lookup binds cache, active actor, pre-final audit and archived source without execution',async()=>{
  Object.assign(process.env,{NODE_ENV:'test',SESSION_SECRET:'synthetic-shipping-session',WW_AI_OPS_READ_KEY:'synthetic-ops-read',WW_AI_PROXY_SECRET:'synthetic-proxy',OPENAI_API_KEY:'mock-only'});
  const db=new PGlite(),originalFetch=globalThis.fetch;
  await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,active boolean); CREATE FUNCTION pg_advisory_xact_lock(integer) RETURNS void LANGUAGE SQL AS $$SELECT$$;');
  for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot'])
    await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
  await db.exec(`INSERT INTO "User" VALUES('actor-a','Synthetic A','ADMIN','EN',true),('actor-b','Synthetic B','ADMIN','ES',true)`);
  const query=async(sql:string,args:unknown[]=[])=>{const r=await db.query(sql,args);return {rows:r.rows,rowCount:r.affectedRows||r.rows.length};};
  installAiTestPool({query,connect:async()=>({query,release(){}})} as unknown as Pool);
  const args={channel:'TikTok',orderId:'123456789012345678',tracking:null,printerId:null};
  let sourceReads=0,modelRequests=0,activeRequestId='',deactivate=false,failFinal=false,failSource=false,firstCheckedAt='';
  const source=()=>({version:1,status:'found',errorCode:null,channel:'TikTok',orderId:args.orderId,checkedAt:new Date().toISOString(),source:'synced_tiktok_order',liveMarketplaceCompleteness:'unknown',
    orderStatus:'AWAITING_SHIPMENT',orderStage:'open',tracking:{state:'selected',selected:'1ZSYNTHETIC00000001',candidates:[{tracking:'1ZSYNTHETIC00000001',kind:'primary',provenance:['synced_order']}]},
    document:{state:'primary_cache_candidate_unverified',kind:'primary'},printer:{state:'not_selected',requestedId:null,id:null,name:null,computer:null,driverState:null,computerState:null,aliasResolved:false},
    scope:{resend:'unverified',combinedOrders:'unverified',documentBarcode:'unverified'},readOnly:true,postagePurchased:false,printQueued:false,physicalPrintVerified:false});
  const messageResponse=(reply:string)=>Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:reply}]}],usage:{input_tokens:2,output_tokens:2}});
  globalThis.fetch=async(input,init)=>{
    const url=String(input);
    if(url.startsWith('https://ww-pack-check.vercel.app/api/shipping-preflight?')){
      sourceReads++;assert.equal(init?.method,'GET');assert.equal(init?.cache,'no-store');assert.equal(new URL(url).searchParams.get('orderId'),args.orderId);
      if(failSource)return Response.json({error:'synthetic source unavailable'},{status:503});
      const snapshot=source();firstCheckedAt||=snapshot.checkedAt;return Response.json(snapshot);
    }
    if(url==='https://api.openai.com/v1/responses'){
      modelRequests++;assert.equal(init?.method,'POST');const body=JSON.parse(String(init?.body));assert.equal(body.store,false);
      if(body.text)return messageResponse(JSON.stringify({language:'en',managementTranslation:'Please copy the existing label.',summary:'The conversation retained a historical existing-label lookup.',employeeReply:'Conversation saved.',quantities:[{value:40,unit:'orders',sourceText:'invented backend amount',kind:'finished_units',approximate:false,requiresConfirmation:true}],sortoutReasons:[],qualityConcerns:[],positiveFeedback:[],safetyConcern:false}));
      if(body.tool_choice==='none'){
        const audit=(await db.query<any>("SELECT details FROM ww_ai_audit WHERE action='shipping_preflight_read' AND entity_id=$1",[activeRequestId])).rows;
        assert.ok(audit.length,'source evidence is durable before the final model request');
        assert.ok(body.input.some((i:any)=>i.type==='reasoning'&&i.encrypted_content==='opaque-synthetic'));
        const output=body.input.at(-1);assert.equal(output.type,'function_call_output');assert.equal(output.call_id,'call-synthetic');
        const snapshot=JSON.parse(output.output);assert.equal(snapshot.printQueued,false);assert.equal(snapshot.postagePurchased,false);
        if(failFinal)return Response.json({error:{code:'synthetic_failure'}},{status:503});
        return messageResponse(snapshot.status==='source_unavailable'?'The lookup could not be verified. No print was sent.':'Found the historical label reference. No print was sent.');
      }
      assert.equal(body.parallel_tool_calls,false);assert.equal(body.tools.length,1);
      if(deactivate){deactivate=false;await db.query(`UPDATE "User" SET active=false WHERE id='actor-a'`);}
      return Response.json({status:'completed',output:[{type:'reasoning',id:'rs-synthetic',encrypted_content:'opaque-synthetic',summary:[]},{type:'function_call',status:'completed',name:'get_existing_label_preflight',call_id:'call-synthetic',arguments:JSON.stringify(args)}],usage:{input_tokens:1,output_tokens:1}});
    }
    assert.equal(init?.method,'GET','Ops source calls stay read-only');
    assert.ok(url.includes('/rest/v1/'),'unexpected network target');
    return Response.json([]);
  };
  const call=(op:string,body?:unknown,cookie='')=>handleAi(new Request('http://localhost:3000/api/wild-wolf-ai?op='+op,{method:body===undefined?'GET':'POST',headers:{origin:'http://localhost:3000',cookie,...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)}));
  try{
    const loginA=await call('login',{userId:'actor-a'}),loginB=await call('login',{userId:'actor-b'});
    const cookieA=loginA.headers.get('set-cookie')!.split(';')[0],cookieB=loginB.headers.get('set-cookie')!.split(';')[0];
    const question={id:randomUUID(),entityType:'general',entityId:'warehouse',message:'Please reprint the existing label for TikTok order '+args.orderId,isTest:true};
    activeRequestId=question.id;
    const first=await call('assist',question,cookieA);assert.equal(first.status,200);const firstBody=await first.json();
    assert.match(firstBody.reply,/No print was sent/);assert.equal(sourceReads,1);
    assert.equal(firstBody.shippingPreflights.length,1);assert.equal(firstBody.shippingPreflights[0].result.checkedAt,firstCheckedAt);
    const usage=(await db.query<any>("SELECT usage FROM ww_ai_model_usage WHERE entity_id=$1 AND operation='assist'",[question.id])).rows[0].usage;
    assert.equal(usage.steps.length,2);
    const completeAudit=(await db.query<any>("SELECT details FROM ww_ai_audit WHERE action='employee_assisted' AND entity_id=$1",[question.id])).rows[0].details;
    assert.equal(completeAudit.shippingPreflights[0].result.checkedAt,firstCheckedAt);
    assert.equal(completeAudit.shippingPreflights[0].result.readOnly,true);
    assert.equal(JSON.stringify(completeAudit).includes('opaque-synthetic'),false,'encrypted reasoning is never stored in audit');
    const callsBeforeCache=modelRequests;
    const cached=await call('assist',question,cookieA);assert.equal(cached.status,200);
    assert.deepEqual((await cached.json()).shippingPreflights,firstBody.shippingPreflights);assert.equal(sourceReads,1);assert.equal(modelRequests,callsBeforeCache);
    assert.equal((await call('assist',question,cookieB)).status,409);assert.equal(sourceReads,1);
    assert.equal((await call('assist',{...question,message:question.message+' changed'},cookieA)).status,409);

    const evidenceId=randomUUID(),liveId=randomUUID();
    assert.equal((await call('manifest',{id:evidenceId,entityType:'general',entityId:'warehouse',mediaType:'note',mime:'text/plain',name:'synthetic retained source',bytes:0,sha256:digest(''),note:question.message,isTest:true},cookieA)).status,200);
    await db.query("INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,state,context_snapshot,expires_at,finalization,closed_at) VALUES($1,'actor-a','general','warehouse',$2,true,'en','synthetic','closed','{}',now(),'confirmed',now())",[liveId,evidenceId]);
    await db.query("INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text,state,reply) VALUES($1,'synthetic-shipping',$2,12000,$3,'complete',$4)",[liveId,question.id,question.message,firstBody.reply]);
    const archived=await (await call('process',{id:evidenceId},cookieB)).json();
    assert.deepEqual(archived.analysis.quantities,[]);
    const historical=archived.analysis.liveConversation;
    assert.equal(historical.actorId,'actor-a');assert.equal(historical.responses[0].requestId,question.id);
    assert.equal(historical.responses[0].shippingPreflights[0].result.checkedAt,firstCheckedAt);
    assert.equal(sourceReads,1,'archival processing uses retained preflight evidence, not a fresh lookup');

    deactivate=true;activeRequestId=randomUUID();
    assert.equal((await call('assist',{...question,id:activeRequestId},cookieA)).status,403);
    assert.equal(sourceReads,1,'deactivation during reasoning blocks the source read');
    await db.query(`UPDATE "User" SET active=true WHERE id='actor-a'`);

    failFinal=true;activeRequestId=randomUUID();
    const interruptedId=activeRequestId;
    assert.equal((await call('assist',{...question,id:interruptedId},cookieA)).status,503);assert.equal(sourceReads,2);
    assert.equal((await db.query<any>("SELECT count(*)::int n FROM ww_ai_audit WHERE action='shipping_preflight_read' AND entity_id=$1",[interruptedId])).rows[0].n,1);
    assert.equal((await db.query<any>("SELECT count(*)::int n FROM ww_ai_audit WHERE action='employee_assisted' AND entity_id=$1",[interruptedId])).rows[0].n,0);
    failFinal=false;failSource=true;activeRequestId=randomUUID();
    const unavailable=await call('assist',{...question,id:activeRequestId},cookieA);assert.equal(unavailable.status,200);
    assert.match((await unavailable.json()).reply,/could not be verified/);
    const unavailableAudit=(await db.query<any>("SELECT details FROM ww_ai_audit WHERE action='employee_assisted' AND entity_id=$1",[activeRequestId])).rows[0].details;
    assert.equal(unavailableAudit.shippingPreflights[0].result.status,'source_unavailable');
    assert.equal(unavailableAudit.shippingPreflights[0].result.printQueued,false);
    assert.equal((await db.query<any>('SELECT count(*)::int n FROM ww_ai_sortouts')).rows[0].n,0);
    assert.equal((await db.query<any>('SELECT count(*)::int n FROM ww_ai_outcomes')).rows[0].n,0);
  }finally{globalThis.fetch=originalFetch;await db.close();delete process.env.OPENAI_API_KEY;}
});
