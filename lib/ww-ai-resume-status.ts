import {naturalResumeStatusQuestion,naturalResumeStatusBlocked} from './ww-ai-resume-interpretation';
import {workResumeQuestion,type ResumeCandidate} from './ww-ai-work-resume';
import type {OriginalCopyStatusAnswer} from './ww-ai-copy-status-followup';

type Selection={ordinal:1|2|3|null};
export type ResumeStatusPresentation={listRecordedAt:string;listCheckedAt:string;coverage:'most_recent_three';partial:boolean;hasMore:boolean;providerQueried:false;
  entries:{ordinal:1|2|3;excerpt:string;requestRecordedAt:string;recordedReceiptStatus:string;receiptRecordedAt:string|null}[]};
type Row={request_id:unknown;message:unknown;state?:unknown;created_at?:unknown;started_at?:unknown;
  caller_scope:unknown;answer?:unknown;answer_at?:unknown;age_ms?:unknown};
type Input={actorId:string;sessionHash:string;entityType:string;entityId:string;currentRequestId:string;
  isTest:boolean;language:'en'|'es';deadline:number;selection:Selection;voiceAskedAt?:string};
type Dependencies={query:(sql:string,args:unknown[])=>Promise<{rows:Row[]}>;
  authorizeResume:(source:ResumeCandidate)=>Promise<boolean>;authorizeOriginal?:(source:ResumeCandidate)=>Promise<boolean>;
  typed:(body:Record<string,unknown>,deadline:number)=>Promise<Response>;
  voice:(body:Record<string,unknown>,deadline:number)=>Promise<Response>;interpret?:(list:ResumeStatusPresentation,deadline:number)=>Promise<1|2|3|null>;now?:()=>number};
type Answer=OriginalCopyStatusAnswer&{originalCopyStatus:{resumeRequestId?:string;selection?:1|2|3}};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const kinds=new Set(['typed','recorded_voice']),statuses=new Set(['queued','pending','unknown','not_accepted']);
function stamp(v:unknown):string|null{
  if(!(v instanceof Date)&&typeof v!=='string')return null;
  const d=v instanceof Date?v:new Date(v);return Number.isFinite(d.getTime())?d.toISOString():null;
}
const iso=(v:unknown):v is string=>typeof v==='string'&&stamp(v)===v;

export function resumeStatusSelection(message:string):Selection|null{
  if(typeof message!=='string')return null;
  const text=message.trim();if(text.length>240||/[\x00-\x1f\x7f]/.test(text))return null;
  const value=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/^[¿?\s]+/,'').replace(/[?!.]+$/,'').trim().replace(/\s+/g,' ');
  const match=/^(?:check (?:the status of )?(?:the )?|what is the status of (?:the )?)([a-z0-9]+) (?:request|item)$/.exec(value)||
    /^(?:consulta|revisa) (?:el estado de )?(?:la|el) ([a-z0-9]+) (?:solicitud|peticion|elemento)$/.exec(value);
  if(!match)return null;
  const ordinals:Record<string,1|2|3>={first:1,second:2,third:3,primera:1,primero:1,primer:1,segunda:2,segundo:2,tercera:3,tercero:3,tercer:3,'1':1,'2':2,'3':3};
  return {ordinal:ordinals[match[1]]??null};
}

// Include pending native recordings as turns. A pending or unrelated intervening
// turn blocks ordinal reuse, rather than silently reaching past it to an old list.
const latestQuery=[
 'WITH asked AS (SELECT CASE WHEN $6::text IS NULL THEN (SELECT c.created_at FROM ww_ai_chat_requests c',
 'WHERE c.id=$5::uuid AND c.actor_id=$1 AND c.entity_type=$3 AND c.entity_id=$4 AND c.is_test=false)',
 "ELSE (SELECT r.created_at FROM ww_ai_audit r WHERE r.action='voice_request_reserved' AND r.entity_id=$5::text",
 "AND r.actor_id=$1 AND r.details->>'sessionHash'=$2 AND r.details->>'entityType'=$3 AND r.details->>'entityId'=$4",
 "AND r.details->>'createdAt'=$6::text AND r.details->>'isTest'='false' ORDER BY r.id ASC LIMIT 1) END AS at),",
 'turns AS (SELECT c.id::text AS request_id,c.message,c.state,c.created_at,',
 "COALESCE((SELECT min(r.created_at) FROM ww_ai_audit r WHERE r.action='voice_request_reserved' AND r.actor_id=c.actor_id",
 "AND r.entity_id=c.id::text AND r.details->>'entityType'=c.entity_type AND r.details->>'entityId'=c.entity_id",
 "AND r.details->>'isTest'='false'),c.created_at) AS started_at,",
 "(SELECT a.details FROM ww_ai_audit a WHERE a.action='assist_caller_bound' AND a.actor_id=c.actor_id",
 'AND a.entity_id=c.id::text ORDER BY a.created_at ASC,a.id ASC LIMIT 1) AS caller_scope,',
 'saved.details AS answer,saved.created_at AS answer_at FROM ww_ai_chat_requests c',
 "LEFT JOIN LATERAL (SELECT a.details,a.created_at FROM ww_ai_audit a WHERE a.action='employee_assisted'",
 "AND a.actor_id=c.actor_id AND a.entity_id=c.id::text AND a.details->>'entityType'=c.entity_type",
 "AND a.details->>'entityId'=c.entity_id ORDER BY a.created_at DESC,a.id DESC LIMIT 1) saved ON true",
 'WHERE c.actor_id=$1 AND c.entity_type=$3 AND c.entity_id=$4 AND c.is_test=false AND c.id<>$5::uuid',
 'UNION ALL SELECT r.entity_id,NULL,NULL,NULL,r.created_at,NULL,NULL,NULL FROM ww_ai_audit r',
 "WHERE r.action='voice_request_reserved' AND r.actor_id=$1 AND r.details->>'entityType'=$3",
 "AND r.details->>'entityId'=$4 AND r.details->>'isTest'='false' AND r.entity_id<>$5::text",
 'AND NOT EXISTS(SELECT 1 FROM ww_ai_chat_requests c WHERE c.id::text=r.entity_id))',
 'SELECT turns.*,EXTRACT(EPOCH FROM(asked.at-answer_at))*1000 AS age_ms FROM turns,asked',
 'WHERE started_at<asked.at ORDER BY started_at DESC,request_id DESC LIMIT 2'
].join(' ');
const originalQuery=[
 'SELECT g.request_id,c.message,c.created_at,',
 "(SELECT a.details FROM ww_ai_audit a WHERE a.action='assist_caller_bound' AND a.actor_id=c.actor_id",
 'AND a.entity_id=c.id::text ORDER BY a.created_at ASC,a.id ASC LIMIT 1) AS caller_scope',
 'FROM ww_ai_shipping_copy_authorizations g JOIN ww_ai_chat_requests c ON c.id=g.request_id',
 'WHERE g.actor_id=$1 AND c.actor_id=$1 AND g.session_hash=$2 AND c.entity_type=$3 AND c.entity_id=$4',
 'AND c.is_test=false AND c.id=$6::uuid AND c.id<>$5::uuid AND c.created_at<$7::timestamptz LIMIT 2'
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
function sourceForEntry(rows:Row[],input:Input,entry:Record<string,unknown>){
  const source=rows.length===1?candidate(rows[0],input):null;
  const excerpt=source?source.message.replace(/\s+/g,' ').trim():'';
  return source&&source.kind===entry.sourceKind&&stamp(rows[0].created_at)===entry.requestCreatedAt&&
    excerpt.slice(0,180)+(excerpt.length>180?'…':'')===entry.excerpt?source:null;
}
function resume(rows:Row[],input:Input){
  const row=rows[0];if(!row||rows[1]&&stamp(row.started_at)===stamp(rows[1].started_at)||row.state!=='complete'||
    !stamp(row.started_at)||!stamp(row.answer_at)||!Number.isFinite(Number(row.age_ms))||Number(row.age_ms)<=0||Number(row.age_ms)>30*60*1000||
    !object(row.answer)||row.answer.answerMode!=='saved_copy_work_resume'||!object(row.answer.workResume))return null;
  const source=candidate(row,input),snapshot=row.answer.workResume;
  if(!source||!workResumeQuestion(source.message)||snapshot.version!==1||!['available','partial'].includes(String(snapshot.status))||
    snapshot.source!=='retained_original_copy_requests'||snapshot.coverage!=='most_recent_three'||!iso(snapshot.checkedAt)||
    snapshot.providerQueried!==false||snapshot.physicalPrintVerified!==false||snapshot.atomicAcrossRecords!==false||
    typeof snapshot.hasMore!=='boolean'||typeof snapshot.someSourcesUnavailable!=='boolean'||
    !Array.isArray(snapshot.entries)||!snapshot.entries.length||snapshot.entries.length>3)return null;
  const seen=new Set<string>();
  for(const entry of snapshot.entries){
    if(!object(entry)||!uuid(entry.requestId)||seen.has(entry.requestId)||!kinds.has(String(entry.sourceKind))||
      !iso(entry.requestCreatedAt)||typeof entry.excerpt!=='string'||entry.excerpt.length>181)return null;
    seen.add(entry.requestId);
  }
  return {source,snapshot,startedAt:stamp(row.started_at)!,answerAt:stamp(row.answer_at)!,proof:JSON.stringify(row)};
}

export function readSelectedSavedCopyStatus(input:Input,deps:Dependencies):Promise<Answer>{return readSavedCopyStatus(input,deps);}
export function readNaturalSavedCopyStatus(input:Omit<Input,'selection'>&{message:string},deps:Dependencies):Promise<Answer>{
  return readSavedCopyStatus({...input,selection:{ordinal:null},naturalMessage:input.message},deps);
}
function presentation(saved:NonNullable<ReturnType<typeof resume>>):ResumeStatusPresentation|null{
  const entries=saved.snapshot.entries as Record<string,unknown>[];
  if(entries.length!==2)return null;
  const result:ResumeStatusPresentation['entries']=[];
  for(const [i,e] of entries.entries()){
    if(!['queued','pending','unknown','not_accepted','unverified'].includes(String(e.receiptStatus))||
      e.receiptRecordedAt!==null&&!iso(e.receiptRecordedAt))return null;
    result.push({ordinal:(i+1) as 1|2,excerpt:String(e.excerpt),requestRecordedAt:String(e.requestCreatedAt),
      recordedReceiptStatus:String(e.receiptStatus),receiptRecordedAt:e.receiptRecordedAt as string|null});
  }
  if(result[0].requestRecordedAt===result[1].requestRecordedAt)return null;
  return {listRecordedAt:saved.answerAt,listCheckedAt:String(saved.snapshot.checkedAt),coverage:'most_recent_three',
    partial:saved.snapshot.status==='partial'||saved.snapshot.someSourcesUnavailable===true,hasMore:saved.snapshot.hasMore===true,providerQueried:false,entries:result};
}
async function readSavedCopyStatus(input:Input&{naturalMessage?:string},deps:Dependencies):Promise<Answer>{
  const clock=deps.now||Date.now,es=input.language==='es',hasTime=()=>Number.isFinite(input.deadline)&&input.deadline-clock()>1500;
  let ordinal=input.selection.ordinal,resumeId:string|undefined,originalId:string|undefined,kind:'typed'|'recorded_voice'|undefined;
  function answer(status:Answer['originalCopyStatus']['status'],reply?:string):Answer{
    const checkedAt=new Date().toISOString();
    return {reply:reply?reply+(es?'\n\nEstado consultado: ':'\n\nStatus checked: ')+checkedAt+'.':
      status==='clarification'?(es?'¿Cuál solicitud de la lista quieres consultar? Pide de nuevo «¿Dónde nos quedamos?» y elige la primera, segunda o tercera.':
        'Which listed request should I check? Ask Where did we leave off again, then choose the first, second or third.'):
        es?'No pude verificar el estado de la solicitud seleccionada. No se volvió a enviar.':'I could not verify the selected original request status. It was not submitted again.',
      originalCopyStatus:{version:1,status,checkedAt,...(resumeId?{resumeRequestId:resumeId}:{}),
        ...(originalId?{originalRequestId:originalId}:{}),...(kind?{sourceKind:kind}:{}),
        ...(ordinal?{selection:ordinal}:{}),postagePurchased:false,physicalPrintVerified:false}};
  }
  const natural=input.naturalMessage!==undefined;
  if(natural&&(!deps.interpret||!deps.authorizeOriginal||!naturalResumeStatusQuestion(input.naturalMessage!)||naturalResumeStatusBlocked(input.naturalMessage!)))return answer('clarification');
  if(!natural&&!ordinal||input.isTest||!input.actorId||!input.entityId||!['general','work_order'].includes(input.entityType)||
    !uuid(input.currentRequestId)||!/^[a-f0-9]{64}$/.test(input.sessionHash)||input.voiceAskedAt!==undefined&&!iso(input.voiceAskedAt))return answer('clarification');
  try{
    if(!hasTime())return answer('unavailable');
    const args=[input.actorId,input.sessionHash,input.entityType,input.entityId,input.currentRequestId,input.voiceAskedAt??null];
    const saved=resume((await deps.query(latestQuery,args)).rows,input);
    if(!hasTime())return answer('unavailable');
    if(!saved)return answer('clarification');
    if(!await deps.authorizeResume(saved.source)||!hasTime())return answer('unavailable');
    if(natural){
      const list=presentation(saved);
      if(!list)return answer('clarification');
      const contextEntries=saved.snapshot.entries as Record<string,unknown>[],sources:ResumeCandidate[]=[];
      for(const entry of contextEntries){
        if(!hasTime())return answer('unavailable');
        const rows=(await deps.query(originalQuery,[...args.slice(0,5),entry.requestId,saved.startedAt])).rows;
        const source=sourceForEntry(rows,input,entry);
        if(!hasTime()||!source||!await deps.authorizeOriginal!(source)||!hasTime())return answer('unavailable');
        sources.push(source);
      }
      const limit=Math.min(input.deadline-10000,clock()+12000);
      if(limit-clock()<=1500)return answer('clarification');
      ordinal=await deps.interpret!(list,limit);
      if(!hasTime())return answer('unavailable');
      if(typeof ordinal!=='number'||![1,2,3].includes(ordinal))return answer('clarification');
      const rebound=resume((await deps.query(latestQuery,args)).rows,input);
      if(!hasTime()||!rebound||rebound.proof!==saved.proof||!await deps.authorizeResume(rebound.source)||!hasTime())return answer('unavailable');
      for(const [i,entry] of contextEntries.entries()){
        if(!hasTime())return answer('unavailable');
        const rows=(await deps.query(originalQuery,[...args.slice(0,5),entry.requestId,saved.startedAt])).rows;
        const source=sourceForEntry(rows,input,entry);
        if(!hasTime()||!source||JSON.stringify(source)!==JSON.stringify(sources[i])||!await deps.authorizeOriginal!(source)||!hasTime())return answer('unavailable');
      }
    }
    const entry=saved.snapshot.entries as Record<string,unknown>[],selected=ordinal?entry[ordinal-1]:null;
    if(!selected)return answer('clarification');
    resumeId=saved.source.requestId;
    const originalArgs=[...args.slice(0,5),selected.requestId,saved.startedAt];
    const rows=(await deps.query(originalQuery,originalArgs)).rows;
    const original=sourceForEntry(rows,input,selected);
    if(!hasTime()||!original)return answer('unavailable');
    originalId=original.requestId;kind=original.kind;
    const base={id:originalId,entityType:input.entityType,entityId:input.entityId,isTest:false,language:input.language};
    const voice=original.scope.voiceSource as Record<string,unknown>|undefined;
    const body=kind==='typed'?base:{...base,evidenceId:voice!.evidenceId,shippingRoute:original.scope.shippingRoute,shippingOrderId:voice!.targetOrderId??null};
    const response=await(kind==='typed'?deps.typed:deps.voice)(body,Math.min(input.deadline,clock()+25000));
    if(!hasTime()||response.status!==200)return answer('unavailable');
    const result=await response.json(),copy=result?.shippingCopy;
    if(result?.id!==originalId||typeof result.reply!=='string'||!result.reply.trim()||result.reply.length>12000||copy?.version!==1||
      copy.requestId!==originalId||!statuses.has(copy.status)||copy.postagePurchased!==false||copy.physicalPrintVerified!==false)return answer('unavailable');
    const after=resume((await deps.query(latestQuery,args)).rows,input);
    const afterRows=(await deps.query(originalQuery,originalArgs)).rows;
    const current=afterRows.length===1?candidate(afterRows[0],input):null;
    if(!hasTime()||!after||after.proof!==saved.proof||!current||current.kind!==original.kind||current.message!==original.message||
      stamp(afterRows[0].created_at)!==selected.requestCreatedAt||JSON.stringify(current.scope)!==JSON.stringify(original.scope)||
      !await deps.authorizeResume(after.source)||!hasTime())return answer('unavailable');
    return answer(copy.status as 'queued'|'pending'|'unknown'|'not_accepted',result.reply);
  }catch{return answer('unavailable');}
}
