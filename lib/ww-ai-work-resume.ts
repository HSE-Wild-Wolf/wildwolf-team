type Kind='typed'|'recorded_voice';
type Receipt='queued'|'pending'|'unknown'|'not_accepted'|'unverified';
type Row={request_id:unknown;message:unknown;created_at:unknown;updated_at:unknown;state:unknown;
  caller_scope:unknown;receipt:unknown;receipt_at:unknown};
export type ResumeCandidate={requestId:string;kind:Kind;message:string;scope:Record<string,unknown>};
type Entry={requestId:string;sourceKind:Kind;excerpt:string;requestCreatedAt:string;processingState:string;
  stateRecordedAt:string;receiptStatus:Receipt;receiptRecordedAt:string|null};
export type SavedWorkResume={reply:string;workResume:{version:1;status:'available'|'partial'|'empty'|'unavailable';
  source:'retained_original_copy_requests';coverage:'most_recent_three';checkedAt:string;
  providerQueried:false;physicalPrintVerified:false;atomicAcrossRecords:false;hasMore:boolean;
  someSourcesUnavailable:boolean;entries:Entry[]}};
type Input={actorId:string;sessionHash:string;entityType:string;entityId:string;currentRequestId:string;
  isTest:boolean;language:'en'|'es';deadline:number;voiceAskedAt?:string};
type Dependencies={query:(sql:string,args:unknown[])=>Promise<{rows:Row[]}>;
  authorize:(candidate:ResumeCandidate)=>Promise<boolean>;now?:()=>number};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const receiptStatuses=new Set<unknown>(['queued','pending','unknown','not_accepted']);
const query=[
 'SELECT g.request_id,c.message,c.created_at,c.updated_at,c.state,',
 "(SELECT a.details FROM ww_ai_audit a WHERE a.action='assist_caller_bound' AND a.actor_id=c.actor_id",
 'AND a.entity_id=c.id::text ORDER BY a.created_at ASC,a.id ASC LIMIT 1) AS caller_scope,',
 'saved.details AS receipt,saved.created_at AS receipt_at',
 'FROM ww_ai_shipping_copy_authorizations g JOIN ww_ai_chat_requests c ON c.id=g.request_id',
 "LEFT JOIN LATERAL (SELECT a.details,a.created_at FROM ww_ai_audit a WHERE a.action='employee_assisted'",
 "AND a.actor_id=c.actor_id AND a.entity_id=c.id::text AND a.details->>'entityType'=c.entity_type",
 "AND a.details->>'entityId'=c.entity_id ORDER BY a.created_at DESC,a.id DESC LIMIT 1) saved ON true",
 'WHERE g.actor_id=$1 AND c.actor_id=$1 AND g.session_hash=$2 AND c.entity_type=$3',
 'AND c.entity_id=$4 AND c.is_test=false AND c.id<>$5::uuid AND c.created_at<',
 '(CASE WHEN $6::text IS NULL THEN (SELECT asked.created_at FROM ww_ai_chat_requests asked',
 'WHERE asked.id=$5::uuid AND asked.actor_id=$1 AND asked.entity_type=$3 AND asked.entity_id=$4 AND asked.is_test=false)',
 "ELSE (SELECT r.created_at FROM ww_ai_audit r WHERE r.action='voice_request_reserved' AND r.entity_id=$5::text",
 "AND r.actor_id=$1 AND r.details->>'sessionHash'=$2 AND r.details->>'entityType'=$3 AND r.details->>'entityId'=$4",
 "AND r.details->>'createdAt'=$6::text AND r.details->>'isTest'='false' ORDER BY r.id ASC LIMIT 1) END)",
 'ORDER BY c.created_at DESC,c.id DESC LIMIT 4'
].join(' ');
function candidate(row:Row,input:Input):ResumeCandidate|null{
  if(!uuid(row.request_id)||typeof row.message!=='string'||!row.message.trim()||row.message.length>12000||
    !object(row.caller_scope)||row.caller_scope.sessionHash!==input.sessionHash)return null;
  const scope=row.caller_scope;
  if(scope.mode==='copy_capable'&&!scope.voiceSource)return {requestId:row.request_id,kind:'typed',message:row.message,scope};
  if(scope.mode==='voice_copy_capable'&&object(scope.voiceSource)&&uuid(scope.voiceSource.evidenceId))
    return {requestId:row.request_id,kind:'recorded_voice',message:row.message,scope};
  return null;
}
function stamp(value:unknown):string|null{
  if(!(value instanceof Date)&&typeof value!=='string')return null;
  const date=value instanceof Date?new Date(value.getTime()):new Date(value);return Number.isFinite(date.getTime())?date.toISOString():null;
}
function entry(row:Row,source:ResumeCandidate):Entry|null{
  const created=stamp(row.created_at),updated=stamp(row.updated_at);
  if(!created||!updated)return null;
  const saved=object(row.receipt)&&object(row.receipt.shippingCopy)?row.receipt.shippingCopy:null;
  const recorded=stamp(row.receipt_at),valid=!!saved&&!!recorded&&saved.version===1&&saved.requestId===source.requestId&&
    receiptStatuses.has(saved.status)&&saved.postagePurchased===false&&saved.physicalPrintVerified===false;
  const message=source.message.replace(/\s+/g,' ').trim();
  return {requestId:source.requestId,sourceKind:source.kind,excerpt:message.slice(0,180)+(message.length>180?'…':''),
    requestCreatedAt:created,processingState:['complete','pending','failed'].includes(String(row.state))?String(row.state):'unknown',
    stateRecordedAt:updated,receiptStatus:valid?saved!.status as Receipt:'unverified',receiptRecordedAt:valid?recorded:null};
}
export function workResumeQuestion(message:string){
  if(typeof message!=='string')return false;
  const trimmed=message.trim();if(trimmed.length>240||/[\x00-\x1f\x7f]/.test(trimmed))return false;
  const value=trimmed.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/^[¿?\s]+/,'').replace(/[?!.]+$/,'').trim().replace(/\s+/g,' ');
  return /^(?:where did we leave off|what were we working on|resume my work|donde nos quedamos|en que estabamos trabajando|retoma mi trabajo)$/.test(value);
}
export async function readSavedCopyWork(input:Input,deps:Dependencies):Promise<SavedWorkResume>{
  const clock=deps.now||Date.now,es=input.language==='es',hasTime=()=>Number.isFinite(input.deadline)&&input.deadline-clock()>1500;
  function answer(status:SavedWorkResume['workResume']['status'],entries:Entry[]=[],hasMore=false,withheld=false):SavedWorkResume{
    const checkedAt=new Date().toISOString();
    const labels:Record<Receipt,string>=es?{queued:'en cola',pending:'pendiente',unknown:'resultado desconocido',not_accepted:'no aceptada',unverified:'sin resultado de cola verificado'}:
      {queued:'queued',pending:'pending',unknown:'outcome unknown',not_accepted:'not accepted',unverified:'no verified queue outcome'};
    let reply=status==='unavailable'?(es?'No pude verificar el trabajo guardado en este contexto.':'I could not verify saved work in this context.'):
      status==='empty'?(es?'No hay solicitudes de copia guardadas verificadas disponibles aquí.':'No verified saved label-copy requests are available here.'):
      (es?'Trabajo de copias guardado:':'Saved label-copy work:')+'\n'+entries.map((e,i)=>(i+1)+'. “'+e.excerpt+'”\n'+
        (es?'Solicitud registrada: ':'Request recorded: ')+e.requestCreatedAt+'. '+
        (e.receiptStatus==='unverified'?(es?'Último estado de procesamiento: ':'Last recorded processing state: ')+e.processingState+' ('+e.stateRecordedAt+'); '+labels.unverified+'.':
          (es?'Recibo guardado: ':'Saved receipt: ')+labels[e.receiptStatus]+' ('+e.receiptRecordedAt+').')).join('\n');
    if(withheld)reply+=es?'\nNo pude verificar algunas fuentes guardadas.':'\nSome saved sources could not be verified.';
    if(hasMore)reply+=es?'\nSe muestran hasta tres solicitudes recientes; hay registros anteriores.':'\nShowing up to three recent requests; older records exist.';
    reply+=(es?'\nRegistros guardados consultados: ':'\nSaved records read: ')+checkedAt+
      (es?'. Son resultados registrados, no una nueva consulta de cola o de impresión física. Usa el control de estado de la solicitud original para una actualización.':
        '. These are recorded results, not a fresh queue or paper check. Use the original request status control for an update.');
    return {reply,workResume:{version:1,status,source:'retained_original_copy_requests',coverage:'most_recent_three',checkedAt,
      providerQueried:false,physicalPrintVerified:false,atomicAcrossRecords:false,hasMore,someSourcesUnavailable:withheld,entries}};
  }
  if(input.isTest||!input.actorId||!input.entityId||!['general','work_order'].includes(input.entityType)||!uuid(input.currentRequestId)||
    !/^[a-f0-9]{64}$/.test(input.sessionHash)||input.voiceAskedAt!==undefined&&
    (!Number.isFinite(Date.parse(input.voiceAskedAt))||new Date(input.voiceAskedAt).toISOString()!==input.voiceAskedAt))return answer('unavailable');
  try{
    if(!hasTime())return answer('unavailable');
    const args=[input.actorId,input.sessionHash,input.entityType,input.entityId,input.currentRequestId,input.voiceAskedAt??null];
    const rows=(await deps.query(query,args)).rows;
    if(!hasTime())return answer('unavailable');
    if(!rows.length)return answer('empty');
    const approved:{source:ResumeCandidate;value:Entry}[]=[];let withheld=false;
    for(const row of rows.slice(0,3)){
      const source=candidate(row,input),value=source?entry(row,source):null;
      if(!source||!value){withheld=true;continue;}
      let authorized=false;try{authorized=await deps.authorize(source);}catch{}
      if(!hasTime())return answer('unavailable');
      if(authorized)approved.push({source,value});else withheld=true;
    }
    const after=(await deps.query(query,args)).rows;
    if(!hasTime())return answer('unavailable');
    const entries=approved.flatMap(({source,value})=>{
      const row=after.find(r=>r.request_id===source.requestId),current=row?candidate(row,input):null;
      if(!current||current.kind!==source.kind||current.message!==source.message||JSON.stringify(current.scope)!==JSON.stringify(source.scope)){withheld=true;return [];}
      return [value];
    });
    return answer(!entries.length?'unavailable':withheld?'partial':'available',entries,rows.length>3,withheld);
  }catch{return answer('unavailable');}
}
