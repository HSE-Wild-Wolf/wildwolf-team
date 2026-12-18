import {randomUUID} from 'node:crypto';
import {ApiError,ensure,text,uuid,digest} from './ww-ai-rules';
import {LIVE_MS,validOffer,liveEvent,createProviderLive,attachLive,closeProviderLive} from './ww-ai-live';
type Actor={id:string;name:string;role:string;preferredLang:string};
type Dependencies={pool:()=>any;transaction:<T>(fn:(c:any)=>Promise<T>)=>Promise<T>;entity:(type:unknown,id:unknown)=>Promise<unknown>;
  audit:(c:any,a:Actor,action:string,id:string,details?:unknown)=>Promise<void>;reserve:(a:Actor,op:string,id:string)=>Promise<unknown>;
  assist:(a:Actor,b:Record<string,unknown>)=>Promise<Response>;schedule:(fn:()=>Promise<void>)=>void;create?:typeof createProviderLive;attach?:typeof attachLive;closeProvider?:typeof closeProviderLive};
export function liveHandlers(d:Dependencies){
  const query=(sql:string,args:unknown[]=[])=>d.pool().query(sql,args);
  async function owned(a:Actor,id:unknown,b:Record<string,unknown>={}){
    ensure(uuid(id),'live_id','Invalid conversation ID');
    const row=(await query('SELECT * FROM ww_ai_live_sessions WHERE id=$1 AND actor_id=$2',[id,a.id])).rows[0];
    ensure(row,'live_missing','Conversation not found / Conversación no encontrada.',404);
    ensure((b.entityType===undefined||b.entityType===row.entity_type)&&(b.entityId===undefined||b.entityId===row.entity_id)&&(b.isTest===undefined||b.isTest===row.is_test),'live_context','Conversation context changed / Cambió el contexto.',409);
    return row;
  }
  async function saveEvent(id:string,raw:unknown,provenance:string){
    const event=liveEvent(raw);if(!event)return;
    const hash=digest(JSON.stringify(event));
    await d.transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['live-events:'+id]);
      const existing=(await c.query('SELECT event_hash FROM ww_ai_live_events WHERE session_id=$1 AND provenance=$2 AND event_id=$3',[id,provenance,event.event_id])).rows[0];
      if(existing){ensure(existing.event_hash===hash,'live_event_conflict','Conflicting conversation event',409);return;}
      const limit=(await c.query('SELECT count(*)::int AS n FROM ww_ai_live_events WHERE session_id=$1',[id])).rows[0];
      ensure(limit.n<2500 || provenance==='provider_sideband'&&event.type==='session.closed','live_limit','Save and start another conversation / Guarda e inicia otra conversación.',413);
      await c.query('INSERT INTO ww_ai_live_events(session_id,event_id,provenance,event_type,event_hash,payload) VALUES($1,$2,$3,$4,$5,$6)',[id,event.event_id,provenance,event.type,hash,JSON.stringify(event)]);
      if(provenance==='provider_sideband' && event.type==='session.closed'){
        await c.query("UPDATE ww_ai_live_sessions SET state='closed',finalization='confirmed',closed_at=now(),usage=$2 WHERE id=$1",[id,JSON.stringify(event.usage)]);
        await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=(SELECT model_usage_id FROM ww_ai_live_sessions WHERE id=$1)",[id,JSON.stringify({voice:event.usage})]);
      }
    });
  }
  async function watch(id:string,providerId:string,duration=LIVE_MS){
    return (d.attach||attachLive)(providerId,{
      event:event=>saveEvent(id,event,'provider_sideband'),
      fault:async()=>{await query("UPDATE ww_ai_live_sessions SET state='uncertain',failure_code='sideband_persistence_failure',close_requested_at=now() WHERE id=$1 AND finalization<>'confirmed'",[id]);},
      heartbeat:async()=>{
        const row=(await query('UPDATE ww_ai_live_sessions SET heartbeat_at=now() WHERE id=$1 RETURNING close_requested_at,state,expires_at',[id])).rows[0];
        return !row || !!row.close_requested_at || row.state==='closed' || row.state==='uncertain' || new Date(row.expires_at).getTime()<=Date.now();
      },
      ended:async(confirmed,reason)=>{
        try{await query("UPDATE ww_ai_live_sessions SET state=CASE WHEN finalization='confirmed' THEN 'closed' ELSE 'uncertain' END,failure_code=CASE WHEN finalization='confirmed' THEN null ELSE $2 END,heartbeat_at=now() WHERE id=$1",[id,confirmed?'final_event_not_persisted':reason]);}catch{/* Database loss must not prevent known-session closure. */}
        if(!confirmed)try{await (d.closeProvider||closeProviderLive)(providerId,event=>saveEvent(id,event,'provider_sideband'));}catch{/* Known ID remains uncertain; never create a replacement automatically. */}
      }
    },duration);
  }
  async function create(a:Actor,b:Record<string,unknown>){
    ensure(['ADMIN','MANAGER','EMPLOYEE'].includes(a.role),'live_role','Active warehouse account required / Se requiere una cuenta activa.',403);
    ensure(uuid(b.id)&&uuid(b.evidenceId)&&validOffer(b.sdp),'live_offer','A valid audio connection offer is required / Se requiere una conexión de audio válida.');
    const type=text(b.entityType,20),entityId=text(b.entityId,100),isTest=b.isTest===true||a.id.startsWith('ww-ai-verification-');
    ensure(!isTest||['ADMIN','MANAGER'].includes(a.role),'test_permission','Manager access required for test conversations',403);
    ensure(!entityId.startsWith('inventory-count:'),'live_context','Use recorded voice for inventory walkthroughs.',400);
    const context=await d.entity(type,entityId),language=b.language==='es'?'es':'en',hash=digest(String(b.sdp));
    const prior=await d.transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['live-create:'+a.id]);
      const existing=(await c.query('SELECT * FROM ww_ai_live_sessions WHERE id=$1',[b.id])).rows[0];
      if(existing){ensure(existing.actor_id===a.id&&existing.entity_type===type&&existing.entity_id===entityId&&existing.evidence_id===b.evidenceId&&existing.is_test===isTest&&existing.language===language&&existing.offer_hash===hash,'live_conflict','Conversation ID already used',409);return existing;}
      const busy=(await c.query("SELECT id FROM ww_ai_live_sessions WHERE actor_id=$1 AND state NOT IN ('closed','failed') LIMIT 1",[a.id])).rows;
      ensure(!busy.length,'live_existing','Finish or reconcile the previous conversation before starting another / Termina la conversación anterior.',409);
      await c.query('SELECT pg_advisory_xact_lock(20261214)');
      const voiceReserved=await c.query("SELECT id FROM ww_ai_audit WHERE action='voice_request_reserved' AND (entity_id=$1 OR details->>'evidenceId'=$2) LIMIT 1",[b.id,b.evidenceId]);
      ensure(!voiceReserved.rows.length,'live_evidence','This recording belongs to an explicit voice request.',409);
      const evidence=(await c.query('SELECT uploader_id,entity_type,entity_id,is_test FROM ww_ai_evidence WHERE id=$1',[b.evidenceId])).rows[0];
      ensure(!evidence || evidence.uploader_id===a.id&&evidence.entity_type===type&&evidence.entity_id===entityId&&evidence.is_test===isTest,'live_evidence','Recording belongs to another context',409);
      await c.query('INSERT INTO ww_ai_live_sessions(id,actor_id,entity_type,entity_id,evidence_id,is_test,language,offer_hash,context_snapshot,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[b.id,a.id,type,entityId,b.evidenceId,isTest,language,hash,JSON.stringify(context),new Date(Date.now()+LIVE_MS).toISOString()]);
      await d.audit(c,a,'live_requested',String(b.id),{entityType:type,entityId,isTest,evidenceId:b.evidenceId,actionsEnabled:[],lifetimePolicy:'best_effort_server_watchdog'});return null;
    });
    const response=(row:any)=>({id:row.id,providerSessionId:row.provider_session_id,sdp:row.answer_sdp,maxDurationMs:LIVE_MS,scope:'read_only_warehouse_conversation',finalization:'unconfirmed'});
    if(prior){ensure(prior.state==='ready'&&new Date(prior.expires_at).getTime()>Date.now()&&Date.now()-new Date(prior.heartbeat_at).getTime()<15000,'processing','Conversation startup is pending or needs reconciliation / El inicio está pendiente.',409);return response(prior);}
    let providerId:string|undefined,control:Awaited<ReturnType<typeof attachLive>>|undefined,providerAttempted=false;
    try{
      const usageId=await d.reserve(a,'live',String(b.id));
      await query('UPDATE ww_ai_live_sessions SET model_usage_id=$2 WHERE id=$1',[b.id,usageId]);providerAttempted=true;
      const provider=await (d.create||createProviderLive)(String(b.sdp),context,language,a.id);providerId=provider.providerSessionId;
      await query('UPDATE ww_ai_live_sessions SET provider_session_id=$2 WHERE id=$1',[b.id,providerId]);
      ensure(/^v=0\r?\n/.test(provider.sdp),'live_answer','Live returned no usable audio connection',503);
      control=await watch(String(b.id),providerId);
      const row=(await query("UPDATE ww_ai_live_sessions SET state='ready',answer_sdp=$2,heartbeat_at=now() WHERE id=$1 AND state='starting' RETURNING *",[b.id,provider.sdp])).rows[0];
      ensure(row,'live_ended','Conversation ended during startup',503);
      const watcher=control;d.schedule(async()=>{await watcher.done;});
      return response(row);
    }catch(error){
      const definitive=!providerAttempted||error instanceof ApiError && ['live_unavailable','ai_not_configured','ai_daily_limit'].includes(error.code);
      try{await query("UPDATE ww_ai_live_sessions SET state=$2,failure_code=$3,provider_session_id=coalesce(provider_session_id,$4),close_requested_at=now() WHERE id=$1 AND finalization<>'confirmed'",[b.id,definitive&&!providerId?'failed':'uncertain',error instanceof ApiError?error.code:'live_start_uncertain',providerId||null]);}catch{/* Still close the known provider session if persistence failed. */}
      if(control){control.close();try{d.schedule(async()=>{await control!.done;});}catch{await control.done;}}
      else if(providerId){try{await (d.closeProvider||closeProviderLive)(providerId,event=>saveEvent(String(b.id),event,'provider_sideband'));}catch{/* Known provider ID retained for reconciliation. */}}
      throw error;
    }
  }
  async function events(a:Actor,b:Record<string,unknown>){
    const row=await owned(a,b.sessionId,b);ensure(Array.isArray(b.events)&&b.events.length<=50,'live_events','Send bounded event batches');
    for(const e of b.events)await saveEvent(row.id,e,'browser_relay');
    return {saved:true,state:row.state,finalization:row.finalization,serverObservationFresh:!!row.heartbeat_at&&Date.now()-new Date(row.heartbeat_at).getTime()<15000};
  }
  async function delegate(a:Actor,b:Record<string,unknown>){
    ensure(['ADMIN','MANAGER','EMPLOYEE'].includes(a.role),'live_role','Active warehouse account required / Se requiere una cuenta activa.',403);
    const row=await owned(a,b.sessionId,b),delegationId=text(b.delegationId,200);
    ensure(!row.is_test||['ADMIN','MANAGER'].includes(a.role),'test_permission','Manager access required for test conversations',403);
    ensure(row.state==='ready'&&new Date(row.expires_at).getTime()>Date.now()&&Date.now()-new Date(row.heartbeat_at).getTime()<15000,'live_inactive','Conversation no longer active / Conversación terminada.',409);
    const bound=await d.transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['live-delegate:'+row.id]);
      const prior=(await c.query('SELECT * FROM ww_ai_live_delegations WHERE session_id=$1 AND delegation_id=$2',[row.id,delegationId])).rows[0];if(prior)return prior;
      const event=(await c.query("SELECT payload FROM ww_ai_live_events WHERE session_id=$1 AND provenance='provider_sideband' AND event_type='session.delegation.created' AND payload->'delegation'->>'id'=$2 ORDER BY ordinal LIMIT 1",[row.id,delegationId])).rows[0]?.payload;
      ensure(event,'processing','Waiting for the server-observed delegation',409);
      const fragments=(await c.query("SELECT payload FROM ww_ai_live_events WHERE session_id=$1 AND provenance='provider_sideband' AND event_type='session.input_transcript.delta' AND (payload->>'end_ms')::int<=$2 ORDER BY ordinal",[row.id,event.offset_ms])).rows;
      const original=fragments.map((f:any)=>f.payload.delta).join('');ensure(original.trim(),'processing','Waiting for the server-observed transcript',409);
      ensure(original.length<=11000,'live_limit','Save and begin a new short conversation / Guarda e inicia otra conversación.',413);
      const n=(await c.query('SELECT count(*)::int AS n FROM ww_ai_live_delegations WHERE session_id=$1',[row.id])).rows[0].n;ensure(n<20,'live_limit','Conversation question limit reached',429);
      const requestId=randomUUID();const source='Live microphone transcript through '+event.offset_ms+'ms (provider sideband). Answer the most recent request or correction in at most 100 spoken words, preserving source/date/status limitations. This is a conversation with a warehouse employee. Reply naturally, ask a short clarifying question if needed, and guide them through the next concrete step. Read and explain only; do not execute business actions. Original speech follows:\n'+original;
      return (await c.query('INSERT INTO ww_ai_live_delegations(session_id,delegation_id,request_id,cutoff_ms,source_text) VALUES($1,$2,$3,$4,$5) RETURNING *',[row.id,delegationId,requestId,event.offset_ms,source])).rows[0];
    });
    if(bound.state==='complete')return {reply:bound.reply,requestId:bound.request_id};
    const result=await d.assist(a,{id:bound.request_id,entityType:row.entity_type,entityId:row.entity_id,message:bound.source_text,isTest:row.is_test,language:row.language});
    if(!result.ok){const error=await result.json();throw new ApiError(result.status,error.code||'live_delegate',error.error||'Question unavailable');}
    const answer=await result.json();await query("UPDATE ww_ai_live_delegations SET state='complete',reply=$3 WHERE session_id=$1 AND delegation_id=$2",[row.id,delegationId,answer.reply]);
    return {reply:answer.reply,requestId:bound.request_id};
  }
  async function close(a:Actor,b:Record<string,unknown>){
    const row=await owned(a,b.sessionId,b);await query("UPDATE ww_ai_live_sessions SET close_requested_at=coalesce(close_requested_at,now()),state=CASE WHEN state='ready' THEN 'closing' ELSE state END WHERE id=$1",[row.id]);
    if(row.finalization!=='confirmed'&&row.provider_session_id&&(!row.heartbeat_at||Date.now()-new Date(row.heartbeat_at).getTime()>8000||row.state==='uncertain'))try{await (d.closeProvider||closeProviderLive)(row.provider_session_id,event=>saveEvent(row.id,event,'provider_sideband'));}catch{/* Return pending, never a false closure confirmation. */}
    return {closeRequested:true,finalization:(await owned(a,row.id)).finalization};
  }
  async function status(a:Actor,id:unknown){const row=await owned(a,id);return {id:row.id,state:row.state,finalization:row.finalization,usage:row.usage,expiresAt:row.expires_at,heartbeatAt:row.heartbeat_at,evidenceId:row.evidence_id};}
  async function openSessions(a:Actor){return {sessions:(await query("SELECT id,state,finalization,evidence_id AS \"evidenceId\",is_test AS \"isTest\",created_at AS \"createdAt\",heartbeat_at AS \"heartbeatAt\" FROM ww_ai_live_sessions WHERE actor_id=$1 AND state NOT IN ('closed','failed') ORDER BY created_at DESC LIMIT 10",[a.id])).rows};}
  return {create,events,delegate,close,status,openSessions};
}

