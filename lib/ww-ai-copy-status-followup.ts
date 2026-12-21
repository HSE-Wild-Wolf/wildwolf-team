type Status='unknown'|'pending'|'queued'|'not_accepted';
type SourceKind='typed'|'recorded_voice';
export type OriginalCopyStatusAnswer={reply:string;originalCopyStatus:{
  version:1;status:Status|'clarification'|'unavailable';checkedAt:string;
  originalRequestId?:string;sourceKind?:SourceKind;postagePurchased:false;physicalPrintVerified:false}};
type Input={actorId:string;sessionHash:string;entityType:string;entityId:string;
  currentRequestId:string;askedAt:string;isTest:boolean;language:'en'|'es';deadline:number};
type Row={request_id:unknown;caller_scope:unknown};
type Dependencies={query:(sql:string,args:unknown[])=>Promise<{rows:Row[]}>;
  typed:(body:Record<string,unknown>,deadline:number)=>Promise<Response>;
  voice:(body:Record<string,unknown>,deadline:number)=>Promise<Response>;now?:()=>number};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const statuses=new Set<unknown>(['unknown','pending','queued','not_accepted']);

export function originalCopyStatusQuestion(message:string){
  if(typeof message!=='string')return false;
  const trimmed=message.trim();
  if(trimmed.length>240||/[\x00-\x1f\x7f]/.test(trimmed))return false;
  const value=trimmed.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/^[¿?\s]+/,'').replace(/[?!.]+$/,'').trim().replace(/\s+/g,' ');
  const reference='(?:that|the|my|our|this) (?:shipping )?(?:label|print|copy)(?: request)?';
  return new RegExp('^(?:what happened to '+reference+'|what is the status of '+reference+'|did (?:that|it) print|has '+reference+' printed|is '+reference+' (?:still )?(?:queued|pending))$').test(value)||
    /^(?:que paso con (?:esa|la|mi|esta) (?:solicitud de )?(?:etiqueta|copia|impresion)|(?:ya )?se imprimio(?: (?:esa|la|esta) etiqueta)?)$/.test(value);
}

const sourceQuery=[
  "SELECT g.request_id,(SELECT a.details FROM ww_ai_audit a WHERE a.action='assist_caller_bound'",
  "AND a.actor_id=c.actor_id AND a.entity_id=c.id::text ORDER BY a.created_at ASC,a.id ASC LIMIT 1) AS caller_scope",
  'FROM ww_ai_shipping_copy_authorizations g JOIN ww_ai_chat_requests c ON c.id=g.request_id',
  'WHERE g.actor_id=$1 AND c.actor_id=$1 AND g.session_hash=$2 AND c.entity_type=$3',
  "AND c.entity_id=$4 AND c.is_test=false AND c.id<>$5::uuid AND c.created_at<(SELECT r.created_at FROM ww_ai_audit r",
  "WHERE r.action='voice_request_reserved' AND r.entity_id=$5::text AND r.actor_id=$1",
  "AND r.details->>'sessionHash'=$2 AND r.details->>'entityType'=$3 AND r.details->>'entityId'=$4",
  "AND r.details->>'createdAt'=$6 AND r.details->>'isTest'='false' ORDER BY r.id ASC LIMIT 1)",
  'ORDER BY c.created_at DESC,c.id DESC LIMIT 2'
].join(' ');

function selected(row:Row,input:Input){
  if(!uuid(row.request_id)||!row.caller_scope||typeof row.caller_scope!=='object'||Array.isArray(row.caller_scope))return null;
  const scope=row.caller_scope as Record<string,unknown>;
  if(scope.sessionHash!==input.sessionHash)return null;
  const base={id:row.request_id,entityType:input.entityType,entityId:input.entityId,isTest:false,language:input.language};
  if(scope.mode==='copy_capable'&&!scope.voiceSource)return {id:row.request_id,kind:'typed' as const,body:base,proof:JSON.stringify(scope)};
  if(scope.mode!=='voice_copy_capable'||!scope.voiceSource||typeof scope.voiceSource!=='object'||Array.isArray(scope.voiceSource))return null;
  const voice=scope.voiceSource as Record<string,unknown>;
  if(!uuid(voice.evidenceId))return null;
  return {id:row.request_id,kind:'recorded_voice' as const,proof:JSON.stringify(scope),
    body:{...base,evidenceId:voice.evidenceId,shippingRoute:scope.shippingRoute,shippingOrderId:voice.targetOrderId??null}};
}

// Selection supplies no access. Each port is the existing native original-source
// status loader and applies its own session/source/grant rules.
export async function readOriginalCopyStatus(input:Input,deps:Dependencies):Promise<OriginalCopyStatusAnswer>{
  const clock=deps.now||Date.now,es=input.language==='es';
  function answer(status:OriginalCopyStatusAnswer['originalCopyStatus']['status'],requestId?:string,kind?:SourceKind,reply?:string):OriginalCopyStatusAnswer{
    const checkedAt=new Date().toISOString();
    return {reply:reply?reply+(es?'\n\nEstado consultado: ':'\n\nStatus checked: ')+checkedAt+'.':
      status==='clarification'?(es?'¿Qué solicitud original quieres consultar? Usa su control de estado si aparece.':'Which original request do you mean? Use its existing status control if listed.'):
        es?'No pude verificar el estado de la solicitud original. Esta consulta no volvió a enviarla.':'I could not verify the original request status. It was not submitted again.',
      originalCopyStatus:{version:1,status,checkedAt,...(requestId?{originalRequestId:requestId}:{}),...(kind?{sourceKind:kind}:{}),
        postagePurchased:false,physicalPrintVerified:false}};
  }
  if(input.isTest||!input.actorId||!input.entityId||!['general','work_order'].includes(input.entityType)||
    !uuid(input.currentRequestId)||!/^[a-f0-9]{64}$/.test(input.sessionHash)||
    !Number.isFinite(Date.parse(input.askedAt))||new Date(input.askedAt).toISOString()!==input.askedAt)return answer('clarification');
  const hasTime=()=>Number.isFinite(input.deadline)&&input.deadline-clock()>1500;
  let originalId:string|undefined,kind:SourceKind|undefined;
  try{
    if(!hasTime())return answer('unavailable');
    // Match the proved native reservation binding, then compare DB-created
    // timestamps in one clock domain. Copies begun during ASR and equal ordering
    // cannot become the original while this question is being processed.
    const args=[input.actorId,input.sessionHash,input.entityType,input.entityId,input.currentRequestId,input.askedAt];
    const rows=(await deps.query(sourceQuery,args)).rows;
    if(!hasTime())return answer('unavailable');
    if(rows.length!==1)return answer('clarification');
    if(uuid(rows[0].request_id))originalId=rows[0].request_id;
    const original=selected(rows[0],input);
    if(!original)return answer('unavailable',originalId);
    kind=original.kind;
    const response=await (kind==='typed'?deps.typed:deps.voice)(original.body,Math.min(input.deadline,clock()+25000));
    if(!hasTime()||response.status!==200)return answer('unavailable',originalId,kind);
    const result=await response.json(),copy=result?.shippingCopy;
    if(result?.id!==originalId||typeof result.reply!=='string'||!result.reply.trim()||result.reply.length>12000||
      copy?.requestId!==originalId||!statuses.has(copy.status)||copy.postagePurchased!==false||copy.physicalPrintVerified!==false)
      return answer('unavailable',originalId,kind);
    const after=(await deps.query(sourceQuery,args)).rows;
    const current=after.length===1?selected(after[0],input):null;
    if(!hasTime()||!current||current.id!==original.id||current.kind!==original.kind||current.proof!==original.proof)
      return answer('unavailable',originalId,kind);
    return answer(copy.status as Status,originalId,kind,result.reply);
  }catch{return answer('unavailable',originalId,kind);}
}
