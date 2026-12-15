import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {copyActions,copyRoute,readCopyPrinters} from '../lib/ww-ai-copy-action';
import {verifyShippingCopyTicket} from '../lib/ww-ai-shipping-copy';

const db=new PGlite(),secret='synthetic-copy-action-secret-only',oldFetch=globalThis.fetch;
let unmockedNetwork=0,sequence=0;
globalThis.fetch=async()=>{unmockedNetwork++;throw Error('Unmocked network forbidden');};
after(async()=>{await db.close();globalThis.fetch=oldFetch;assert.equal(unmockedNetwork,0);});
const ready=(async()=>{
  await db.exec('CREATE TABLE "User"(id text PRIMARY KEY,name text,role text,"preferredLang" text,"pinHash" text,active boolean)');
  for(const name of ['20261214000000_work_order_evidence','20261214010000_ai_processing','20261215110000_live_voice_pilot','20261215130000_shipping_copy_authorization']){
    await db.exec(await readFile(new URL('../prisma/migrations/'+name+'/migration.sql',import.meta.url),'utf8'));
  }
})();
const ORDER='1730000000000000001',TRACK='1Z1234567890123456';
const route=()=>({version:1 as const,requestedPrinterId:11,printerId:22,station:'Synthetic Pack Station'});
const printer=()=>({id:22,name:'Synthetic Zebra',computer:'Synthetic Pack Station',driverState:'online',computerState:'connected',formerIds:[11]});
const preflight=()=>({version:1,status:'found',orderId:ORDER,orderStage:'open',
  tracking:{state:'selected',selected:TRACK,candidates:[{tracking:TRACK,kind:'primary'}]},
  printer:{state:'ready',id:22,requestedId:11,computer:'Synthetic Pack Station'}});
const queued=(id:string,changes:Record<string,unknown>={})=>({id,phase:'complete',ok:true,status:200,printStatus:'queued',jobId:876,
  physicalPrintVerified:false,postagePurchased:false,...changes});
async function fixture(options:Record<string,any>={}){
  await ready;
  const requestId=randomUUID(),actorId=options.actorId||'synthetic-action-'+(++sequence),sessionHash=createHash('sha256').update(actorId+requestId).digest('hex');
  await db.query('INSERT INTO "User" VALUES($1,$2,$3,$4,null,true) ON CONFLICT(id) DO NOTHING',[actorId,'Synthetic Action','EMPLOYEE','EN']);
  await db.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[sessionHash,actorId]);
  if(options.source!==false)await db.query('INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,is_test,state) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [requestId,options.sourceActor||actorId,'general','warehouse','Print an existing TikTok label copy for '+ORDER,options.isTest||false,options.sourceState||'pending']);
  const calls={printers:0,preflight:0,posts:0,gets:0,provider:0},events:string[]=[];
  const query=async(sql:string,args:unknown[]=[])=>{events.push(sql);
    if(options.failAttemptAudit&&sql.startsWith('INSERT INTO ww_ai_audit')&&args[1]==='shipping_copy_dispatch_attempt')throw Error('Synthetic attempt audit failure');
    return db.query<Record<string,any>>(sql,args);};
  const database={query};
  const transaction=async<T>(run:(d:typeof database)=>Promise<T>)=>{
    await db.exec('BEGIN');events.push('BEGIN');
    try{const value=await run(database);await db.exec('COMMIT');events.push('COMMIT');return value;}
    catch(error){await db.exec('ROLLBACK');events.push('ROLLBACK');throw error;}
  };
  const actions=copyActions({database,transaction,secret:()=>secret,
    readPrinters:async()=>{calls.printers++;if(options.printersError)throw Error('printer read failed');return {version:1 as const,printers:options.printers??[printer()],physicalRoutingVerified:false as const};},
    readPreflight:async(args)=>{
      calls.preflight++;assert.deepEqual(args,{channel:'TikTok',orderId:ORDER,tracking:null,printerId:11});
      if(options.preflightError)throw Error('preflight failed');
      return options.preflight??preflight();
    },
  });
  const input={requestId,actorId,entityType:'general',entityId:'warehouse',sessionHash,route:route(),language:'en',deadline:Date.now()+45000,
    plan:{document:'label' as const,orderId:ORDER,tracking:null}};
  const counts=async()=>({
    grants:(await db.query('SELECT * FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[requestId])).rows,
    attempts:(await db.query("SELECT * FROM ww_ai_audit WHERE action='shipping_copy_dispatch_attempt' AND entity_id=$1",[requestId])).rows,
  });
  const fetchImpl:typeof fetch=async(url,init)=>{
    if(String(url).startsWith('https://api.openai.com/')){calls.provider++;throw Error('No final model allowed');}
    assert.equal(String(url),'https://ww-pack-check.vercel.app/api/assistant-copy');
    assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'error');assert.equal(init?.body,undefined);
    assert.ok(init?.signal instanceof AbortSignal);
    const ticket=(init?.headers as Record<string,string>).Authorization.replace(/^Bearer /,'');
    const claims=verifyShippingCopyTicket(ticket,secret);
    assert.equal(claims.binding.requestId,requestId);assert.equal(claims.binding.actorId,actorId);
    assert.deepEqual(claims.binding,{version:1,requestId,actorId,entityType:'general',entityId:'warehouse',channel:'TikTok',orderId:ORDER,
      tracking:TRACK,requestedPrinterId:11,printerId:22,station:'Synthetic Pack Station',document:'label',isTest:false});
    if(init?.method==='POST'){
      calls.posts++;events.push('POST');assert.equal(claims.mode,'execute');
      const persisted=await counts();assert.equal(persisted.grants.length,1);assert.equal(persisted.attempts.length,1);
      assert.equal((persisted.grants[0] as any).session_hash,sessionHash);
      assert.deepEqual((persisted.attempts[0] as any).details.binding,claims.binding);
      assert.equal(events.at(-2),'COMMIT','Authorization and dispatch attempt committed before network');
      if(options.post)return options.post(requestId);
    }else{calls.gets++;events.push('GET');assert.equal(init?.method,'GET');assert.equal(claims.mode,'status');if(options.get)return options.get(requestId);}
    return Response.json(queued(requestId));
  };
  return {requestId,actorId,sessionHash,input,actions,calls,events,counts,fetchImpl};
}
async function network<T>(fetchImpl:typeof fetch,run:()=>Promise<T>){
  const saved=globalThis.fetch;globalThis.fetch=fetchImpl;try{return await run();}finally{globalThis.fetch=saved;}
}
const denied=(status:number)=>(e:any)=>e?.status===status;

test('copyRoute strict schema rejects mutable authority, missing/unsafe routing and test/foreign-device destinations',()=>{
  assert.equal(copyRoute(undefined),null);assert.equal(copyRoute(null),null);assert.deepEqual(copyRoute(route()),route());
  for(const change of [{version:2},{requestedPrinterId:'11'},{printerId:0},{printerId:Number.MAX_SAFE_INTEGER+1},
    {station:'SETUP-TEST'},{station:'setup-test'},{station:'Maryjoooo'},{station:' leading'},{station:'bad\nstation'},{command:'print'},{tracking:TRACK}]){
    assert.throws(()=>copyRoute({...route(),...change}),denied(400));
  }
  assert.throws(()=>copyRoute({version:1,printerId:22,station:'Synthetic Pack Station'}),denied(400));
});

test('printer list fixed GET projects safe fields, filters hidden/forbidden devices and invents no default',async()=>{
  let calls=0;
  await network(async(url,init)=>{
    calls++;assert.equal(String(url),'https://ww-pack-check.vercel.app/api/extrabox');
    assert.equal(init?.method,'GET');assert.equal(init?.redirect,'error');assert.equal(init?.cache,'no-store');assert.equal(init?.body,undefined);
    return Response.json({bridge:true,defaultPrinterId:999,allPrinters:[
      {id:22,name:'Synthetic Zebra',computer:'Synthetic Pack Station',state:'online',computerState:'connected',formerIds:[11],secret:'must not project'},
      {id:33,name:'Hidden',computer:'Other',state:'online',computerState:'connected',hidden:true},
      {id:44,name:'Other',computer:'Maryjoooo',state:'online',computerState:'connected'},
    ]});
  },async()=>{
    const got=await readCopyPrinters();assert.deepEqual(got,{version:1,printers:[printer()],physicalRoutingVerified:false});
    assert.equal((got as any).defaultPrinterId,undefined);
  });
  assert.equal(calls,1);
});

test('printer HTTP/partial/malformed/duplicate source fails safely without a fallback printer',async()=>{
  for(const raw of [
    {bridge:false,allPrinters:[]},{bridge:true,allPrinters:[]},{bridge:true,truncated:true,allPrinters:[{id:22,name:'Synthetic Zebra',computer:'Synthetic Pack Station',state:'online',computerState:'connected'}]},
    {bridge:true,allPrinters:[{id:'22',name:'Zebra',computer:'Station',state:'online',computerState:'connected'}]},
    {bridge:true,allPrinters:[{id:22,name:'Zebra',computer:'Station',state:'online',computerState:'connected'},{id:22,name:'Zebra2',computer:'Station',state:'online',computerState:'connected'}]},
  ])await network(async()=>Response.json(raw),async()=>assert.rejects(readCopyPrinters(),denied(503)));
  await network(async()=>new Response('secret error',{status:502}),async()=>assert.rejects(readCopyPrinters(),denied(503)));
  await network(async()=>{throw Error('must not fetch after deadline');},async()=>assert.rejects(readCopyPrinters(Date.now()-1),denied(503)));
});

test('success persists immutable grant and one dispatch attempt before one POST, with no final model',async()=>{
  const f=await fixture();
  await network(f.fetchImpl,async()=>{
    const result=await f.actions.execute(f.input);assert.equal(result.shippingCopy.status,'queued');
    assert.equal(result.shippingCopy.requestId,f.requestId);assert.equal(result.shippingCopy.postagePurchased,false);
    assert.equal(result.shippingCopy.physicalPrintVerified,false);assert.match(result.reply,/accepted in the queue/);
    assert.equal(f.calls.posts,1);assert.equal(f.calls.provider,0);
    const saved=await f.counts();assert.equal(saved.grants.length,1);assert.equal(saved.attempts.length,1);
  });
});

test('same ID retry recovers via status GET before eligibility even with route/source changes',async()=>{
  const f=await fixture();
  await network(f.fetchImpl,async()=>{
    await f.actions.execute(f.input);
    await db.query("UPDATE ww_ai_chat_requests SET state='failed' WHERE id=$1",[f.requestId]);
    const retry=await f.actions.execute({...f.input,route:null,plan:{document:'slip',orderId:'1730000000000000002',tracking:null}});
    assert.equal(retry.shippingCopy.status,'queued');assert.equal((retry.shippingCopy as any).reconciled,true);
    assert.equal(retry.shippingCopy.requestId,f.requestId);assert.equal(f.calls.posts,1);assert.equal(f.calls.gets,1);
    assert.equal(f.calls.printers,1);assert.equal(f.calls.preflight,1);assert.equal(f.calls.provider,0);
  });
});

test('lost POST acknowledgement keeps original authorization and retries GET only',async()=>{
  const f=await fixture({post:()=>{throw Error('synthetic lost acknowledgement');}});
  await network(f.fetchImpl,async()=>{
    const lost=await f.actions.execute(f.input);assert.equal(lost.shippingCopy.status,'unknown');
    const recovered=await f.actions.execute(f.input);assert.equal(recovered.shippingCopy.status,'queued');
    assert.equal(recovered.shippingCopy.requestId,f.requestId);assert.equal(f.calls.posts,1);assert.equal(f.calls.gets,1);
    assert.equal((await f.counts()).attempts.length,1);assert.equal(f.calls.provider,0);
  });
});

test('missing/changed/offline/ambiguous alias route denies before authorization and POST',async()=>{
  const cases=[
    {route:null,expected:'route_required'},
    {route:{...route(),station:'Another Station'},expected:'source_unavailable'},
    {route:{...route(),printerId:99},expected:'source_unavailable'},
    {printers:[{...printer(),driverState:'offline'}],expected:'source_unavailable'},
    {printers:[{...printer(),computerState:'disconnected'}],expected:'source_unavailable'},
    {printers:[printer(),{...printer(),id:33,computer:'Another',formerIds:[11]}],expected:'source_unavailable'},
    {printersError:true,expected:'source_unavailable'},
  ];
  for(const scenario of cases){
    const f=await fixture(scenario);
    await network(f.fetchImpl,async()=>{
      const result=await f.actions.execute({...f.input,...('route'in scenario?{route:scenario.route}: {})});
      assert.equal(result.shippingCopy.status,scenario.expected);
      assert.equal(f.calls.posts,0);assert.equal(f.calls.gets,0);assert.equal((await f.counts()).grants.length,0);
    });
  }
});

test('missing/cancelled/extra/conflicting/unavailable current order cannot create grant or POST',async()=>{
  const base=preflight();
  for(const snapshot of [
    {...base,status:'not_found'},{...base,status:'source_unavailable'},{...base,orderStage:'cancelled'},{...base,orderStage:'unknown'},
    {...base,tracking:{...base.tracking,candidates:[{tracking:TRACK,kind:'extra'}]}},
    {...base,tracking:{state:'conflict',selected:null,candidates:[{tracking:TRACK,kind:'conflict'}]}},
    {...base,printer:{state:'ready',id:999,requestedId:11}},{...base,printer:{state:'offline',id:22,requestedId:11}},
  ]){
    const f=await fixture({preflight:snapshot});
    await network(f.fetchImpl,async()=>{
      const result=await f.actions.execute(f.input);assert.notEqual(result.shippingCopy.status,'queued');
      assert.equal(f.calls.posts,0);assert.equal((await f.counts()).grants.length,0);
    });
  }
  const f=await fixture();
  await network(f.fetchImpl,async()=>{assert.equal((await f.actions.execute({...f.input,plan:{document:null,orderId:null,tracking:null}})).shippingCopy.status,'reference_required');assert.equal(f.calls.posts,0);});
});

test('test/verification/missing original source is denied by factory without grants or POST',async()=>{
  for(const options of [{isTest:true},{actorId:'WW-AI-VERIFICATION-synthetic'},{source:false}]){
    const f=await fixture(options);
    await network(f.fetchImpl,async()=>{
      await assert.rejects(f.actions.execute(f.input));assert.equal(f.calls.posts,0);assert.equal((await f.counts()).grants.length,0);
    });
  }
});

test('authoritative Live delegation cannot be promoted by a later HTTP request',async()=>{
  const f=await fixture(),sessionId=randomUUID();
  await db.query("INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,context_snapshot,expires_at) VALUES($1,$2,'general','warehouse',$3,false,'en','synthetic','{}',now()+interval '1 day')",[sessionId,f.actorId,randomUUID()]);
  await db.query("INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text) VALUES($1,'synthetic',$2,1,'print existing TikTok label')",[sessionId,f.requestId]);
  await network(f.fetchImpl,async()=>{
    await assert.rejects(f.actions.execute(f.input),denied(403));assert.equal(f.calls.printers,0);assert.equal(f.calls.preflight,0);
    assert.equal(f.calls.posts,0);assert.equal((await f.counts()).grants.length,0);
  });
});

test('invalid/wrong-ID/zero-job/HTTP-error receipts stay unknown without final model or automatic resend',async()=>{
  for(const post of [
    ()=>Response.json({ok:true}),()=>new Response('not json'),()=>new Response('x'.repeat(5001)),
    ()=>Response.json(queued(randomUUID())),
    (id:string)=>Response.json(queued(id,{jobId:0})),
    (id:string)=>Response.json(queued(id,{jobId:'0'})),
    (id:string)=>Response.json(queued(id),{status:500}),
    (id:string)=>Response.json(queued(id,{phase:'failed',ok:false,printStatus:'not_accepted',jobId:undefined,status:500}),{status:500}),
    (id:string)=>Response.json(queued(id,{physicalPrintVerified:true})),
  ]){
    const f=await fixture({post});
    await network(f.fetchImpl,async()=>{
      const result=await f.actions.execute(f.input);assert.equal(result.shippingCopy.status,'unknown');
      assert.equal(f.calls.posts,1);assert.equal(f.calls.provider,0);
    });
  }
});

test('a status 404 after a lost POST remains unknown rather than proof original request was never accepted',async()=>{
  const f=await fixture({post:()=>{throw Error('lost');},get:(id:string)=>Response.json({id,phase:'failed',ok:false,status:404,printStatus:'not_accepted',postagePurchased:false,physicalPrintVerified:false},{status:404})});
  await network(f.fetchImpl,async()=>{
    await f.actions.execute(f.input);
    const result=await f.actions.execute(f.input);assert.equal(result.shippingCopy.status,'unknown');
    assert.equal(f.calls.posts,1);assert.equal(f.calls.gets,1);assert.equal(result.shippingCopy.requestId,f.requestId);
  });
});

test('inactive original session cannot issue fresh status authority or POST a replacement',async()=>{
  const f=await fixture();
  await network(f.fetchImpl,async()=>{
    await f.actions.execute(f.input);await db.query('DELETE FROM ww_ai_sessions WHERE token_hash=$1',[f.sessionHash]);
    const result=await f.actions.execute(f.input);assert.equal(result.shippingCopy.status,'unknown');
    assert.equal(f.calls.posts,1);assert.equal(f.calls.gets,0);assert.equal(f.calls.printers,1);
  });
});

test('valid pending, rejected and unknown server outcomes stay distinct without a second POST',async()=>{
  for(const [httpStatus,phase,printStatus,expected] of [
    [202,'working','not_submitted','pending'],
    [409,'failed','not_accepted','not_accepted'],
    [409,'uncertain','unknown','unknown'],
    [202,'printing','unknown','unknown'],
  ] as const){
    const receipt=(id:string)=>Response.json({id,phase,ok:false,status:httpStatus,printStatus,physicalPrintVerified:false,postagePurchased:false},{status:httpStatus});
    const f=await fixture({post:receipt,get:receipt});
    await network(f.fetchImpl,async()=>{
      assert.equal((await f.actions.execute(f.input)).shippingCopy.status,expected);
      assert.equal((await f.actions.execute(f.input)).shippingCopy.status,expected);
      assert.equal(f.calls.posts,1);assert.equal(f.calls.gets,1);assert.equal(f.calls.printers,1);assert.equal(f.calls.provider,0);
    });
  }
});

test('failed dispatch audit cannot send POST and retained grant forces conservative status-only recovery',async()=>{
  const f=await fixture({failAttemptAudit:true,get:(id:string)=>Response.json({id,phase:'failed',ok:false,status:404,printStatus:'not_accepted',physicalPrintVerified:false,postagePurchased:false},{status:404})});
  await network(f.fetchImpl,async()=>{
    await assert.rejects(f.actions.execute(f.input),/Synthetic attempt audit failure/);
    const saved=await f.counts();assert.equal(saved.grants.length,1);assert.equal(saved.attempts.length,0);assert.equal(f.calls.posts,0);
    const retry=await f.actions.execute(f.input);assert.equal(retry.shippingCopy.status,'unknown');
    assert.equal(f.calls.posts,0);assert.equal(f.calls.gets,1);assert.equal(f.calls.printers,1);
  });
});
