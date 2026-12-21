import {createHash} from 'node:crypto';
import {operationsBriefDateRequest,operationsBriefDateEvidence,operationsBriefOrderSnapshotSchema,type OrderSnapshot} from './ww-ai-operations-brief';
import type {ResumeCandidate} from './ww-ai-work-resume';

type Kind='cancelled'|'unknown_status'|'includes_cancelled'|'includes_unknown_status'|'fresh';
type Input={requestId:string;actorId:string;sessionHash:string;entityType:string;entityId:string;isTest:boolean;sourceKind:'typed'|'recorded_voice';
  message:string;voiceAskedAt?:string;language:'en'|'es';deadline:number};
type Dependencies={query:(sql:string,args:unknown[])=>Promise<{rows:Record<string,unknown>[]}>,authorizeCurrent:()=>Promise<boolean>;
  authorizeSource:(source:ResumeCandidate)=>Promise<boolean>;now?:()=>number};
export type BriefOrderFollowup={reply:string;orderBriefFollowup:{version:1;source:'retained_native_operations_brief';requestId:string;
  status:'available'|'clarification'|'unavailable';kind:Kind|null;checkedAt:string;sourceBriefRequestId?:string;sourceFollowupRequestId?:string;sourceKind?:'typed'|'recorded_voice';
  orders?:OrderSnapshot;sourceAnswerRecordedAt?:string;reason?:'fresh_request'|'no_compatible_brief'|'source_unverified'|'budget'|'source_unavailable';
  providerQueried:false;modelCalled:false;atomicAcrossRecords:false;newAction:false}};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
function stamp(v:unknown):string|null{const d=v instanceof Date?v:typeof v==='string'?new Date(v):null;return d&&Number.isFinite(d.getTime())?d.toISOString():null;}
const iso=(v:unknown):v is string=>typeof v==='string'&&stamp(v)===v;
const eastern=(value:string)=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
export function briefOrderFollowupQuestion(message:string):Kind|null{
  if(typeof message!=='string')return null;
  const raw=message.trim();if(raw.length>240||/[\x00-\x1f\x7f]/.test(raw))return null;
  let text=raw.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/^[¿?\s]+/,'').replace(/[?!.]+$/,'').trim().replace(/\s+/g,' ');
  const fresh=/(?: (?:for )?(?:today|yesterday|now|currently|right now|hoy|ayer|ahora))$/.test(text);
  if(fresh)text=text.replace(/ (?:for )?(?:today|yesterday|now|currently|right now|hoy|ayer|ahora)$/,'');
  let kind:Kind|null=null;
  if(/^(?:(?:and )?how many (?:orders )?were cancell?ed|(?:y )?cuantos (?:pedidos )?(?:fueron|estaban) cancelados)$/.test(text))kind='cancelled';
  if(/^(?:(?:and )?how many (?:orders )?(?:had|have) no (?:recorded )?status|(?:and )?(?:the ones )?without a (?:recorded )?status|(?:y )?(?:cuantos (?:pedidos )?no (?:tenian|tienen) estado|los que no tienen estado))$/.test(text))kind='unknown_status';
  if(/^(?:(?:does|did) (?:that|it|the total) include (?:cancell?ed orders|cancellations)|(?:eso|el total) incluye pedidos cancelados)$/.test(text))kind='includes_cancelled';
  if(/^(?:(?:does|did) (?:that|it|the total) include orders without a (?:recorded )?status|(?:eso|el total) incluye pedidos sin estado)$/.test(text))kind='includes_unknown_status';
  return kind&&fresh?'fresh':kind;
}
// Select the immediate actor-owned native turn, including pending voice turns
// and incompatible sessions/contexts/tests. An available follow-up can identify
// exactly one original brief; no recursive ancestry lookup or turn skipping.
const nativeTurns=[
 'WITH asked AS (SELECT CASE WHEN $6::text IS NULL THEN (SELECT c.created_at FROM ww_ai_chat_requests c WHERE c.id=$5::uuid AND c.actor_id=$1',
 'AND c.entity_type=$3 AND c.entity_id=$4 AND c.is_test=false) ELSE (SELECT r.created_at FROM ww_ai_audit r',
 "WHERE r.action='voice_request_reserved' AND r.actor_id=$1 AND r.entity_id=$5::text AND r.details->>'sessionHash'=$2",
 "AND r.details->>'entityType'=$3 AND r.details->>'entityId'=$4 AND r.details->>'isTest'='false' AND r.details->>'createdAt'=$6::text ORDER BY r.id ASC LIMIT 1) END AS at),",
 'turns AS (SELECT c.id::text AS request_id,c.actor_id,c.entity_type,c.entity_id,c.is_test,c.message,c.state,c.created_at AS started_at,c.updated_at,',
 'bound.details AS caller_scope FROM ww_ai_chat_requests c LEFT JOIN LATERAL (SELECT a.details FROM ww_ai_audit a',
 "WHERE a.action='assist_caller_bound' AND a.actor_id=c.actor_id AND a.entity_id=c.id::text ORDER BY a.id ASC LIMIT 1) bound ON true",
 "WHERE c.actor_id=$1 AND NOT EXISTS(SELECT 1 FROM ww_ai_audit r WHERE r.action='voice_request_reserved' AND r.actor_id=c.actor_id AND r.entity_id=c.id::text)",
 "UNION ALL SELECT r.entity_id,r.actor_id,r.details->>'entityType',r.details->>'entityId',CASE r.details->>'isTest' WHEN 'true' THEN true WHEN 'false' THEN false ELSE null END,",
 "c.message,coalesce(c.state,'pending'),r.created_at,c.updated_at,bound.details FROM ww_ai_audit r LEFT JOIN ww_ai_chat_requests c ON c.id::text=r.entity_id AND c.actor_id=r.actor_id",
 "LEFT JOIN LATERAL (SELECT a.details FROM ww_ai_audit a WHERE a.action='assist_caller_bound' AND a.actor_id=r.actor_id AND a.entity_id=r.entity_id ORDER BY a.id ASC LIMIT 1) bound ON true",
 "WHERE r.action='voice_request_reserved' AND r.actor_id=$1)"
].join(' ');
const immediateRecent=[
 'recent AS (SELECT t.*,a.at AS cutoff_at FROM turns t CROSS JOIN asked a',
 'WHERE t.request_id<>$5::text AND t.started_at<=a.at ORDER BY t.started_at DESC,t.request_id DESC LIMIT 2)'
].join(' ');
// Both identifiers are explicit: the selected immediate parent and its original
// brief. The parent's native start is the DB-precision completion cutoff.
const originalRecent=[
 'recent AS (SELECT t.*,p.started_at AS cutoff_at FROM turns t JOIN turns p ON p.request_id=$8::text CROSS JOIN asked a',
 'WHERE t.request_id=$7::text AND t.request_id<>p.request_id AND p.started_at<a.at',
 'AND (SELECT count(*) FROM turns own WHERE own.request_id=t.request_id)=1',
 'AND (SELECT count(*) FROM turns own WHERE own.request_id=p.request_id)=1)'
].join(' ');
const nativeProjection=[
 'SELECT t.*,t.started_at<t.cutoff_at AS before_current,(SELECT count(*) FROM recent same WHERE same.started_at=t.started_at)=1 AS unique_start,',
 'saved.answer_mode,saved.snapshot,saved.followup_snapshot,saved.answer_at,usage.status AS usage_status,usage.usage,',
 ' (saved.answer_at>=t.started_at AND t.updated_at>=t.started_at AND saved.answer_at<t.cutoff_at AND t.updated_at<t.cutoff_at) AS answer_before_current,',
 '(saved.answer_at<t.cutoff_at AND t.updated_at<t.cutoff_at AND usage.created_at>=t.started_at AND usage.completed_at>=usage.created_at AND usage.completed_at<=saved.answer_at) AS completed_before_current,',
 'EXISTS(SELECT 1 FROM ww_ai_shipping_copy_authorizations g WHERE g.request_id::text=t.request_id) AS has_copy_grant',
 'FROM recent t LEFT JOIN LATERAL (SELECT a.created_at AS answer_at,a.details->>\'answerMode\' AS answer_mode,',
 "jsonb_build_object('version',a.details->'operationsBrief'->'version','source',a.details->'operationsBrief'->'source','requestId',a.details->'operationsBrief'->'requestId',",
 "'requestedAt',a.details->'operationsBrief'->'requestedAt','checkedAt',a.details->'operationsBrief'->'checkedAt','day',a.details->'operationsBrief'->'day',",
 "'timeZone',a.details->'operationsBrief'->'timeZone','dayAtCompletion',a.details->'operationsBrief'->'dayAtCompletion','dayChangedDuringRead',a.details->'operationsBrief'->'dayChangedDuringRead','dateSelection',a.details->'operationsBrief'->'dateSelection',",
 "'status',a.details->'operationsBrief'->'status','coverage',a.details->'operationsBrief'->'coverage','orders',a.details->'operationsBrief'->'orders',",
 "'ordersUnavailableReason',a.details->'operationsBrief'->'ordersUnavailableReason','atomicAcrossSources',a.details->'operationsBrief'->'atomicAcrossSources',",
 "'workerLivenessVerified',a.details->'operationsBrief'->'workerLivenessVerified','physicalPrintVerified',a.details->'operationsBrief'->'physicalPrintVerified','actionsExecuted',a.details->'operationsBrief'->'actionsExecuted') AS snapshot,",
 "jsonb_build_object('version',a.details->'orderBriefFollowup'->'version','source',a.details->'orderBriefFollowup'->'source','requestId',a.details->'orderBriefFollowup'->'requestId',",
 "'status',a.details->'orderBriefFollowup'->'status','kind',a.details->'orderBriefFollowup'->'kind','checkedAt',a.details->'orderBriefFollowup'->'checkedAt',",
 "'sourceBriefRequestId',a.details->'orderBriefFollowup'->'sourceBriefRequestId','sourceFollowupRequestId',a.details->'orderBriefFollowup'->'sourceFollowupRequestId','sourceKind',a.details->'orderBriefFollowup'->'sourceKind',",
 "'orders',a.details->'orderBriefFollowup'->'orders','sourceAnswerRecordedAt',a.details->'orderBriefFollowup'->'sourceAnswerRecordedAt','reason',a.details->'orderBriefFollowup'->'reason',",
 "'providerQueried',a.details->'orderBriefFollowup'->'providerQueried','modelCalled',a.details->'orderBriefFollowup'->'modelCalled','atomicAcrossRecords',a.details->'orderBriefFollowup'->'atomicAcrossRecords','newAction',a.details->'orderBriefFollowup'->'newAction') AS followup_snapshot",
 "FROM ww_ai_audit a WHERE a.action='employee_assisted' AND a.actor_id=t.actor_id AND a.entity_id=t.request_id AND a.details->>'entityType'=t.entity_type AND a.details->>'entityId'=t.entity_id ORDER BY a.id DESC LIMIT 1) saved ON true",
 "LEFT JOIN LATERAL (SELECT u.status,u.usage,u.created_at,u.completed_at FROM ww_ai_model_usage u WHERE u.actor_id=t.actor_id AND u.entity_id=t.request_id AND u.operation='assist' ORDER BY u.id DESC LIMIT 1) usage ON true",
 'ORDER BY t.started_at DESC,t.request_id DESC'
].join(' ');
const query=nativeTurns+', '+immediateRecent+' '+nativeProjection;
const originalQuery=nativeTurns+', '+originalRecent+' '+nativeProjection;
function nativeSource(row:Record<string,unknown>,input:Input):ResumeCandidate|null{
  if(!uuid(row.request_id)||row.request_id===input.requestId||row.actor_id!==input.actorId||row.entity_type!==input.entityType||row.entity_id!==input.entityId||row.is_test!==false||row.state!=='complete'||
    row.before_current!==true||row.unique_start!==true||row.has_copy_grant!==false||!object(row.caller_scope)||row.caller_scope.sessionHash!==input.sessionHash||
    typeof row.message!=='string'||!stamp(row.started_at)||!stamp(row.updated_at)||!stamp(row.cutoff_at)||!stamp(row.answer_at))return null;
  const scope=row.caller_scope,kind=scope.mode==='copy_capable'&&!scope.voiceSource?'typed':scope.mode==='voice_copy_capable'&&object(scope.voiceSource)?'recorded_voice':null;
  return kind?{requestId:row.request_id,kind,message:row.message,scope}:null;
}
function qualify(row:Record<string,unknown>,input:Input){
  const source=nativeSource(row,input);
  if(!source||row.completed_before_current!==true||!operationsBriefDateRequest(source.message)||row.answer_mode!=='operations_brief'||row.usage_status!=='complete'||!object(row.usage)||
    row.usage.deterministicOperationsBrief!==true||row.usage.modelCalls!==0||!object(row.snapshot))return null;
  const s=row.snapshot;
  if(s.version!==1||s.source!=='supported_wild_wolf_operations'||s.requestId!==row.request_id||!iso(s.requestedAt)||!iso(s.checkedAt)||s.requestedAt>s.checkedAt||
    s.timeZone!=='America/New_York'||s.dayAtCompletion!==eastern(s.checkedAt)||!operationsBriefDateEvidence(source.message,s.requestedAt,stamp(row.started_at)!,s.dateSelection,s.day,s.dayAtCompletion,s.dayChangedDuringRead,source.requestId)||
    !['available','partial'].includes(String(s.status))||s.coverage!=='synced_tiktok_day_and_recent_own_saved_copy_work'||s.ordersUnavailableReason!==null||
    s.atomicAcrossSources!==false||s.workerLivenessVerified!==false||s.physicalPrintVerified!==false||s.actionsExecuted!==false)return null;
  const parsed=operationsBriefOrderSnapshotSchema.safeParse(s.orders);if(!parsed.success)return null;
  const orders=parsed.data,n=orders.counts;
  if(orders.date!==s.day||n.allOrders!==n.notCancelledOrders+n.cancelledOrders+n.unknownStatusOrders)return null;
  return {source,orders,answerAt:stamp(row.answer_at)!,proof:JSON.stringify(row)};
}
function qualifyFollowup(row:Record<string,unknown>,input:Input){
  const source=nativeSource(row,input),s=row.followup_snapshot;
  if(!source||row.answer_before_current!==true||row.answer_mode!=='operations_brief_order_followup'||!object(s))return null;
  const kind=briefOrderFollowupQuestion(source.message);
  if(!kind||kind==='fresh'||s.kind!==kind||s.version!==1||s.source!=='retained_native_operations_brief'||s.requestId!==source.requestId||s.status!=='available'||!iso(s.checkedAt)||
    !uuid(s.sourceBriefRequestId)||s.sourceBriefRequestId===source.requestId||s.sourceBriefRequestId===input.requestId||!['typed','recorded_voice'].includes(String(s.sourceKind))||!iso(s.sourceAnswerRecordedAt)||
    s.reason!=null||s.providerQueried!==false||s.modelCalled!==false||s.atomicAcrossRecords!==false||s.newAction!==false||
    s.sourceFollowupRequestId!=null&&(!uuid(s.sourceFollowupRequestId)||[input.requestId,source.requestId,s.sourceBriefRequestId].includes(s.sourceFollowupRequestId)))return null;
  const parsed=operationsBriefOrderSnapshotSchema.safeParse(s.orders);if(!parsed.success)return null;
  const orders=parsed.data,n=orders.counts;if(n.allOrders!==n.notCancelledOrders+n.cancelledOrders+n.unknownStatusOrders)return null;
  return {source,originalId:s.sourceBriefRequestId,originalKind:s.sourceKind,originalAnswerAt:s.sourceAnswerRecordedAt,orders};
}
function agrees(parent:NonNullable<ReturnType<typeof qualifyFollowup>>,original:NonNullable<ReturnType<typeof qualify>>){
  return parent.originalId===original.source.requestId&&parent.originalKind===original.source.kind&&parent.originalAnswerAt===original.answerAt&&JSON.stringify(parent.orders)===JSON.stringify(original.orders);
}
export async function readBriefOrderFollowup(input:Input,deps:Dependencies):Promise<BriefOrderFollowup>{
  const clock=deps.now||Date.now,kind=briefOrderFollowupQuestion(input.message),es=input.language==='es';
  function answer(status:BriefOrderFollowup['orderBriefFollowup']['status'],reason?:BriefOrderFollowup['orderBriefFollowup']['reason'],value?:NonNullable<ReturnType<typeof qualify>> & {parentId?:string}):BriefOrderFollowup{
    let reply=reason==='fresh_request'?(es?'Para un conteo nuevo o de otra fecha, pide un nuevo resumen de operaciones. No reutilicé un conteo guardado.':'For a fresh count or another date, ask for a new operations brief. I did not reuse a saved count.'):
      es?'No pude verificar un resumen de operaciones inmediatamente anterior en esta conversación. Pide: “Dame mi resumen de operaciones de hoy”.':'I could not verify an immediately preceding operations brief in this conversation. Ask: “Give me my operations brief for today”.';
    if(value){const o=value.orders,n=o.counts,base=(es?'Del resumen guardado para ':'From the saved brief for ')+o.date+' ('+o.timeZone+'): ';
      reply=base+(kind==='cancelled'?(es?n.cancelledOrders+' de '+n.allOrders+' pedidos distintos sincronizados de TikTok estaban registrados como CANCELLED.':n.cancelledOrders+' of '+n.allOrders+' distinct synced TikTok orders were recorded as CANCELLED.'):
        kind==='unknown_status'?(es?n.unknownStatusOrders+' de '+n.allOrders+' pedidos distintos sincronizados de TikTok no tenían estado registrado.':n.unknownStatusOrders+' of '+n.allOrders+' distinct synced TikTok orders had no recorded status.'):
        (es?'Sí. El total guardado de '+n.allOrders+' incluye '+n.cancelledOrders+' cancelados y '+n.unknownStatusOrders+' sin estado registrado.':'Yes. The saved total of '+n.allOrders+' includes '+n.cancelledOrders+' cancelled orders and '+n.unknownStatusOrders+' orders without a recorded status.'))+
        (es?' Fuente: ':' Source: ')+o.source+(es?'. Consultada: ':'. Checked: ')+o.sourceQueriedAt+
        (es?'. Es una instantánea guardada, no un conteo nuevo. Son pedidos creados en esa fecha, no unidades, producción, inventario ni todos los canales. La cobertura actual de TikTok no está verificada.':'. This is a saved snapshot, not a fresh count. These are orders created on that date, not units, production, inventory or all channels. Current marketplace sync completeness is unverified.');
    }
    return {reply,orderBriefFollowup:{version:1,source:'retained_native_operations_brief',requestId:input.requestId,status,kind,checkedAt:new Date(clock()).toISOString(),
      ...(value?{sourceBriefRequestId:value.source.requestId,...(value.parentId?{sourceFollowupRequestId:value.parentId}:{}),sourceKind:value.source.kind,orders:value.orders,sourceAnswerRecordedAt:value.answerAt}:{reason}),providerQueried:false,modelCalled:false,atomicAcrossRecords:false,newAction:false}};
  }
  if(kind==='fresh')return answer('clarification','fresh_request');
  if(!kind||!['typed','recorded_voice'].includes(input.sourceKind)||input.isTest||!input.actorId||!input.entityId||!['general','work_order'].includes(input.entityType)||input.entityType==='general'&&input.entityId!=='warehouse'||
    !uuid(input.requestId)||!/^[a-f0-9]{64}$/.test(input.sessionHash)||input.sourceKind==='recorded_voice'&&!iso(input.voiceAskedAt)||input.sourceKind==='typed'&&input.voiceAskedAt!==undefined)return answer('clarification','no_compatible_brief');
  const result=await qualifiedBrief(input,deps);return result.status==='available'?answer('available',undefined,result.value):answer(result.status,result.reason);
}

function validCurrent(input:Input){
  return ['typed','recorded_voice'].includes(input.sourceKind)&&!input.isTest&&!!input.actorId&&!!input.entityId&&['general','work_order'].includes(input.entityType)&&
    (input.entityType!=='general'||input.entityId==='warehouse')&&uuid(input.requestId)&&/^[a-f0-9]{64}$/.test(input.sessionHash)&&
    (input.sourceKind==='recorded_voice'?iso(input.voiceAskedAt):input.voiceAskedAt===undefined);
}
export async function readOperationsBriefTopic(input:Input,deps:Dependencies){
  const request=operationsBriefDateRequest(input.message);
  if(request?.mode!=='continuation'||!validCurrent(input))return {status:'clarification',reason:'no_compatible_brief'} as const;
  const result=await qualifiedBrief(input,deps);
  return result.status==='available'?{status:'available' as const,proof:result.proof,topic:{sourceBriefRequestId:result.value.source.requestId,...(result.value.parentId?{sourceFollowupRequestId:result.value.parentId}:{})}}:result;
}
async function qualifiedBrief(input:Input,deps:Dependencies){
  const clock=deps.now||Date.now,hasTime=()=>Number.isFinite(input.deadline)&&input.deadline-clock()>1500;
  const allowed=async()=>{if(!hasTime())return false;const value=await deps.authorizeCurrent();return hasTime()&&value;};
  try{
    if(!hasTime())return {status:'unavailable',reason:'budget'} as const;if(!await allowed())return {status:'unavailable',reason:hasTime()?'source_unavailable':'budget'} as const;
    const args=[input.actorId,input.sessionHash,input.entityType,input.entityId,input.requestId,input.voiceAskedAt??null],rows=(await deps.query(query,args)).rows;
    if(!hasTime())return {status:'unavailable',reason:'budget'} as const;if(!rows.length)return {status:'clarification',reason:'no_compatible_brief'} as const;
    let value: (NonNullable<ReturnType<typeof qualify>> & {parentId?:string})|null=qualify(rows[0],input);
    const parent=value?null:qualifyFollowup(rows[0],input);
    if(!value&&!parent)return {status:'clarification',reason:'source_unverified'} as const;
    const retainedAllowed=async(source:ResumeCandidate)=>{const ok=await deps.authorizeSource(source);return hasTime()&&ok;};
    let originals:Record<string,unknown>[]|null=null;
    if(parent){
      if(!await retainedAllowed(parent.source))return {status:hasTime()?'clarification':'unavailable',reason:hasTime()?'source_unverified':'budget'} as const;
      originals=(await deps.query(originalQuery,[...args,parent.originalId,parent.source.requestId])).rows;
      if(!hasTime())return {status:'unavailable',reason:'budget'} as const;
      const original=originals.length===1?qualify(originals[0],input):null;
      if(!original||!agrees(parent,original))return {status:'clarification',reason:'source_unverified'} as const;
      value={...original,parentId:parent.source.requestId};
    }
    if(!value)return {status:'clarification',reason:'source_unverified'} as const;
    if(!await retainedAllowed(value.source))return {status:hasTime()?'clarification':'unavailable',reason:hasTime()?'source_unverified':'budget'} as const;
    const again=(await deps.query(query,args)).rows;if(!hasTime())return {status:'unavailable',reason:'budget'} as const;
    if(!again.length||JSON.stringify(again)!==JSON.stringify(rows))return {status:'clarification',reason:'source_unverified'} as const;
    if(parent){
      const parentAgain=qualifyFollowup(again[0],input);
      if(!parentAgain)return {status:'clarification',reason:'source_unverified'} as const;
      const rootAgain=(await deps.query(originalQuery,[...args,parent.originalId,parent.source.requestId])).rows;
      if(!hasTime())return {status:'unavailable',reason:'budget'} as const;
      const originalAgain=rootAgain.length===1?qualify(rootAgain[0],input):null;
      if(!originalAgain||!agrees(parentAgain,originalAgain)||JSON.stringify(rootAgain)!==JSON.stringify(originals))return {status:'clarification',reason:'source_unverified'} as const;
      if(!await retainedAllowed(parent.source))return {status:hasTime()?'clarification':'unavailable',reason:hasTime()?'source_unverified':'budget'} as const;
    }else if(!qualify(again[0],input))return {status:'clarification',reason:'source_unverified'} as const;
    if(!await retainedAllowed(value.source))return {status:hasTime()?'clarification':'unavailable',reason:hasTime()?'source_unverified':'budget'} as const;
    if(!await allowed())return {status:'unavailable',reason:hasTime()?'source_unavailable':'budget'} as const;
    return {status:'available',value,proof:createHash('sha256').update(JSON.stringify([rows,originals])).digest('hex')} as const;
  }catch{return {status:'unavailable',reason:hasTime()?'source_unavailable':'budget'} as const;}
}
