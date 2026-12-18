import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {liveHandlers} from '../lib/ww-ai-live-service';
import WebSocket,{WebSocketServer} from 'ws';
import {validOffer,liveEvent,createProviderLive,attachLive} from '../lib/ww-ai-live';
import {ApiError} from '../lib/ww-ai-rules';
const offer='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:synthetic\r\n';
const a={id:'a',name:'A',role:'ADMIN',preferredLang:'EN'},b={...a,id:'b'},employee={...a,role:'EMPLOYEE'};
async function fixture(){
  const db=new PGlite();let creations=0,recoveries=0,executions=0,failCreate=false,losePersistence=false,loseWatchPersistence=false,tail=Promise.resolve();
  await db.exec('CREATE TABLE "User"(id text PRIMARY KEY); INSERT INTO "User" VALUES(\'a\'),(\'b\'),(\'ww-ai-verification-manager\'); CREATE TABLE ww_ai_model_usage(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,status text,usage jsonb,completed_at timestamptz); CREATE TABLE ww_ai_evidence(id uuid PRIMARY KEY,uploader_id text,entity_type text,entity_id text,is_test boolean); CREATE FUNCTION pg_advisory_xact_lock(integer) RETURNS void LANGUAGE SQL AS $$SELECT$$;');
  const evidenceSchema=await readFile(new URL('../prisma/migrations/20261214000000_work_order_evidence/migration.sql',import.meta.url),'utf8');
  const auditSchema=evidenceSchema.match(/CREATE TABLE ww_ai_audit \([\s\S]*?\n\);/)?.[0];
  assert.ok(auditSchema,'Actual audit migration schema required for purpose reservations');
  await db.exec(auditSchema);
  await db.exec(await readFile(new URL('../prisma/migrations/20261215110000_live_voice_pilot/migration.sql',import.meta.url),'utf8'));
  const observers=new Map<string,any>(),scheduled:Array<()=>Promise<void>>=[],messages:any[]=[],requests=new Map<string,string>();
  const query=async(sql:string,args:unknown[]=[])=>{if(loseWatchPersistence&&/SET state=CASE WHEN finalization/.test(sql)||losePersistence&&(/SET provider_session_id/.test(sql)||/SET state=\$2/.test(sql)))throw new Error('synthetic database outage');return db.query(sql,args);};
  const deps:any={pool:()=>({query}),transaction:(fn:any)=>{const work=tail.then(async()=>{await db.exec('BEGIN');try{const r=await fn({query});await db.exec('COMMIT');return r;}catch(e){await db.exec('ROLLBACK');throw e;}});tail=work.catch(()=>{});return work;},
    entity:async(type:string,id:string)=>{assert.ok(type==='general'||type==='work_order');return {id,sku:'verified-test-sku'};},audit:async()=>{},
    reserve:async()=>Number((await db.query<any>('INSERT INTO ww_ai_model_usage(status) VALUES(\'started\') RETURNING id')).rows[0].id),
    assist:async(actor:any,input:any)=>{messages.push(input);if(requests.has(input.id))return Response.json({reply:requests.get(input.id)});executions++;requests.set(input.id,'Verified read-only answer');return Response.json({reply:'Verified read-only answer'});},
    schedule:(fn:any)=>scheduled.push(fn),create:async()=>{creations++;if(failCreate)throw new ApiError(503,'live_start_uncertain','synthetic uncertainty');return {providerSessionId:'live.opaque/'+creations,sdp:offer,providerExpiresAt:null};},
    attach:async(providerId:string,observer:any)=>{observers.set(providerId,observer);let resolve!:()=>void;const done=new Promise<void>(r=>{resolve=r;});return {done,close:()=>{void observer.event({type:'session.closed',event_id:'end-'+providerId,reason:'close_requested',usage:{seconds:3}}).then(()=>observer.ended(true,'close_requested')).then(resolve);}};},
    closeProvider:async(providerId:string,onEvent:any)=>{recoveries++;await onEvent({type:'session.closed',event_id:'recovered-'+providerId,reason:'close_requested',usage:{seconds:4}});return true;}};
  const live=liveHandlers(deps),body=()=>({id:randomUUID(),evidenceId:randomUUID(),entityType:'general',entityId:'warehouse',sdp:offer,isTest:true,language:'en'});
  return {db,live,body,observers,scheduled,messages,counts:()=>({creations,recoveries,executions}),fail:()=>{failCreate=true;},loseDb:()=>{losePersistence=true;},loseWatchDb:()=>{loseWatchPersistence=true;},cleanup:()=>db.close()};
}
test('valid audio offer and provider-event normalization preserve source fragments',()=>{
  assert.equal(validOffer(offer),true);assert.equal(validOffer('bad'),false);assert.equal(validOffer(offer+'x'.repeat(64001)),false);
  assert.equal(liveEvent({type:'session.input_audio.append',audio:'ignored'}),null);
  const e={type:'session.input_transcript.delta',event_id:'source.1',delta:' today? ',start_ms:20,end_ms:30};assert.deepEqual(liveEvent({type:'message',message:e}),e);
  assert.throws(()=>liveEvent({...e,end_ms:19}));
});
test('create is actor/context/offer bound and idempotent; test-mode conversations exclude employee',async()=>{
  const f=await fixture();try{const request=f.body(),one=await f.live.create(a,request);assert.equal(one.providerSessionId,'live.opaque/1');assert.equal((await f.live.create(a,request)).id,one.id);assert.equal(f.counts().creations,1);
    await assert.rejects(f.live.create(b,request));await assert.rejects(f.live.create(a,{...request,isTest:false}));await assert.rejects(f.live.create(employee,f.body()));
    await assert.rejects(f.live.create(a,f.body()),(e:any)=>e.code==='live_existing');
  }finally{await f.cleanup();}
});
test('employee can use a real-mode read-only conversation with verified delegation and private ownership',async()=>{
  const f=await fixture();try{const worker={...b,role:'EMPLOYEE',preferredLang:'ES'};
    const session=await f.live.create(worker,{...f.body(),isTest:false,language:'es'});assert.equal(session.scope,'read_only_warehouse_conversation');
    const observer=f.observers.get(session.providerSessionId);
    await observer.event({type:'session.input_transcript.delta',event_id:'worker-1',delta:'Necesito ayuda con mi trabajo',start_ms:0,end_ms:75});
    await observer.event({type:'session.delegation.created',event_id:'worker-d',offset_ms:100,delegation:{id:'worker-task',target:'client'}});
    const answer=await f.live.delegate(worker,{sessionId:session.id,delegationId:'worker-task'});assert.equal(answer.reply,'Verified read-only answer');assert.equal(f.messages[0].language,'es');assert.equal(f.messages[0].isTest,false);assert.match(f.messages[0].message,/Necesito ayuda con mi trabajo/);
    await assert.rejects(f.live.delegate(a,{sessionId:session.id,delegationId:'worker-task'}),(e:any)=>e.code==='live_missing');
    await assert.rejects(f.live.create({...worker,role:'UNKNOWN'},f.body()),(e:any)=>e.code==='live_role');
  }finally{await f.cleanup();}
});
test('only server-observed delegation and fragments can create a frozen backend request',async()=>{
  const f=await fixture();try{const session=await f.live.create(a,f.body()),observer=f.observers.get(session.providerSessionId);
    const first={type:'session.input_transcript.delta',event_id:'i1',delta:'How many orders',start_ms:50,end_ms:80};
    const second={type:'session.input_transcript.delta',event_id:'i2',delta:' today?',start_ms:10,end_ms:40};
    const delegation={type:'session.delegation.created',event_id:'d1',offset_ms:100,delegation:{id:'task.1',target:'client'}};
    await f.live.events(a,{sessionId:session.id,events:[first,second,delegation]});await assert.rejects(f.live.delegate(a,{sessionId:session.id,delegationId:'task.1'}),(e:any)=>e.code==='processing');
    for(const e of [first,second,delegation,first])await observer.event(e);
    const answer=await f.live.delegate(a,{sessionId:session.id,delegationId:'task.1'});assert.equal(answer.reply,'Verified read-only answer');assert.match(f.messages[0].message,/How many orders today\?/,'delivery order retained even with out-of-order timing');
    await observer.event({type:'session.input_transcript.delta',event_id:'late',delta:' correction',start_ms:85,end_ms:95});
    assert.deepEqual(await f.live.delegate(a,{sessionId:session.id,delegationId:'task.1'}),answer);assert.equal(f.counts().executions,1);assert.equal(f.messages.length,1,'canonical request never reassembled from later fragments');
    await assert.rejects(observer.event({...first,delta:'different'}));await assert.rejects(f.live.delegate(b,{sessionId:session.id,delegationId:'task.1'}));await assert.rejects(f.live.delegate(employee,{sessionId:session.id,delegationId:'task.1'}));
  }finally{await f.cleanup();}
});
test('evidence reservations reject another actor/context and verification accounts remain test-tagged',async()=>{
  const f=await fixture();try{const request=f.body();await f.db.query('INSERT INTO ww_ai_evidence VALUES($1,$2,$3,$4,$5)',[request.evidenceId,'b','general','warehouse',true]);await assert.rejects(f.live.create(a,request),(e:any)=>e.code==='live_evidence');
    const v={...a,id:'ww-ai-verification-manager'},s=await f.live.create(v,{...f.body(),isTest:false});const row=(await f.db.query<any>('SELECT is_test FROM ww_ai_live_sessions WHERE id=$1',[s.id])).rows[0];assert.equal(row.is_test,true);
  }finally{await f.cleanup();}
});

test('fresh voice request or evidence reservation rejects Live before model/provider creation',async()=>{
  for(const kind of ['request','evidence']){
    const f=await fixture();
    try{
      const request=f.body();
      await f.db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',
        [a.id,'voice_request_reserved',kind==='request'?request.id:randomUUID(),JSON.stringify({evidenceId:kind==='evidence'?request.evidenceId:randomUUID()})]);
      await assert.rejects(f.live.create(a,request),(error:any)=>error.code==='live_evidence');
      assert.deepEqual(f.counts(),{creations:0,recoveries:0,executions:0});
      assert.equal((await f.db.query('SELECT * FROM ww_ai_model_usage')).rows.length,0);
      assert.equal((await f.db.query('SELECT * FROM ww_ai_live_sessions')).rows.length,0);
    }finally{await f.cleanup();}
  }
});

test('sideband loss and stale close use known-session recovery; final usage is not summed',async()=>{
  const f=await fixture();try{const s=await f.live.create(a,f.body()),observer=f.observers.get(s.providerSessionId);await observer.ended(false,'sideband_lost');assert.equal(f.counts().recoveries,1);assert.equal((await f.live.status(a,s.id)).finalization,'confirmed');
    await observer.event({type:'session.closed',event_id:'repeat-usage',reason:'close_requested',usage:{seconds:4}});assert.deepEqual((await f.live.status(a,s.id)).usage,{seconds:4});
    const second=await f.live.create(a,f.body());await f.db.query("UPDATE ww_ai_live_sessions SET heartbeat_at=now()-interval '30 seconds' WHERE id=$1",[second.id]);
    const close=await f.live.close(a,{sessionId:second.id,providerSessionId:'untrusted-other-session'});assert.equal(close.finalization,'confirmed');assert.equal(f.counts().recoveries,2);assert.equal(f.counts().creations,2);
  }finally{await f.cleanup();}
});
test('database failure after provider creation cannot skip known-session closure',async()=>{
  const f=await fixture();try{f.loseDb();await assert.rejects(f.live.create(a,f.body()));assert.equal(f.counts().creations,1);assert.equal(f.counts().recoveries,1);}finally{await f.cleanup();}
});
test('database failure when a running sideband is lost cannot skip known-session closure',async()=>{
  const f=await fixture();try{const s=await f.live.create(a,f.body());f.loseWatchDb();await f.observers.get(s.providerSessionId).ended(false,'sideband_lost');assert.equal(f.counts().recoveries,1);assert.equal(f.counts().creations,1);}finally{await f.cleanup();}
});
test('a full browser journal cannot consume the trusted finalization event slot',async()=>{
  const f=await fixture();try{const s=await f.live.create(a,f.body());await f.db.query("INSERT INTO ww_ai_live_events(session_id,event_id,provenance,event_type,event_hash,payload) SELECT $1,'browser-'||n,'browser_relay','session.started','fixture','{}'::jsonb FROM generate_series(1,2500) n",[s.id]);
    await f.observers.get(s.providerSessionId).event({type:'session.closed',event_id:'terminal',reason:'close_requested',usage:{seconds:5}});assert.equal((await f.live.status(a,s.id)).finalization,'confirmed');
  }finally{await f.cleanup();}
});
test('ambiguous startup never automatically creates a replacement',async()=>{
  const f=await fixture();try{f.fail();const body=f.body();await assert.rejects(f.live.create(a,body));await assert.rejects(f.live.create(a,body));await assert.rejects(f.live.create(a,f.body()));assert.equal(f.counts().creations,1);}finally{await f.cleanup();}
});
test('provider request stays server-owned and preserves known opaque IDs on invalid SDP',async()=>{
  const old=globalThis.fetch,key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='synthetic-test-key';
  try{globalThis.fetch=async(url,init)=>{assert.equal(String(url),'https://api.openai.com/v1/live/sessions');const p=JSON.parse(String(init?.body));assert.equal(p.session.delegation.type,'client');assert.equal(p.session.store,false);assert.equal(p.session.model,'gpt-live-1.1');assert.equal(p.transport.sdp,offer);return Response.json({session:{id:'opaque.id/1'},transport:{}},{status:201});};
    const result=await createProviderLive(offer,{},'es','actor');assert.equal(result.providerSessionId,'opaque.id/1');assert.equal(result.sdp,'');
  }finally{globalThis.fetch=old;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});
test('actual sideband socket watchdog closes and observes final usage without another session.start',async()=>{
  const server=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise<void>(resolve=>server.once('listening',resolve));
  const events:any[]=[],commands:any[]=[],endings:any[]=[];
  server.on('connection',socket=>{
    socket.send(JSON.stringify({type:'session.input_audio.append',audio:'ignored'}));
    socket.on('message',raw=>{const command=JSON.parse(raw.toString());commands.push(command);if(command.type==='session.close')socket.send(JSON.stringify({type:'session.closed',event_id:'closed',reason:'close_requested',usage:{seconds:1}}));});
  });
  try{
    const port=(server.address() as any).port;
    const control=await attachLive('opaque.id/1',{event:async e=>{events.push(e);},heartbeat:async()=>false,ended:async(...args)=>{endings.push(args);}},40,()=>new WebSocket('ws://127.0.0.1:'+port));
    await control.done;assert.equal(commands.length,1);assert.equal(commands[0].type,'session.close');assert.equal(events.length,1);assert.equal(events[0].type,'session.closed');assert.deepEqual(endings,[[true,'close_requested']]);
  }finally{for(const socket of server.clients)socket.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
