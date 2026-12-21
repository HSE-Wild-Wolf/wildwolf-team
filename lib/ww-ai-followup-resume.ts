import {resumeStatusSelection} from './ww-ai-resume-status';
import {naturalResumeStatusQuestion} from './ww-ai-resume-interpretation';
import {originalCopyStatusQuestion} from './ww-ai-copy-status-followup';
import type {ResumeCandidate} from './ww-ai-work-resume';

type Kind='typed'|'recorded_voice';
type RecordedStatus='queued'|'pending'|'unknown'|'not_accepted'|'clarification'|'unavailable'|'unverified';
type Row={request_id:unknown;message:unknown;created_at:unknown;updated_at:unknown;state:unknown;started_at:unknown;
  caller_scope:unknown;answer:unknown;answer_at:unknown;model_state:unknown;model_created_at:unknown;model_completed_at:unknown};
type OriginalRow={request_id:unknown;message:unknown;created_at:unknown;caller_scope:unknown};
type Entry={questionRequestId:string;sourceKind:Kind;excerpt:string;questionRecordedAt:string;
  processingState:'pending'|'complete'|'failed'|'unknown';processingRecordedAt:string;
  modelState:'started'|'pending'|'complete'|'failed'|'unknown'|'not_recorded';modelRecordedAt:string|null;
  answerStatus:RecordedStatus;answerRecordedAt:string|null;originalCheckedAt:string|null;
  originalRequestId?:string;originalSourceKind?:Kind};
export type StatusFollowupResume={reply:string;statusFollowups:{version:1;source:'retained_native_status_questions';
  status:'available'|'partial'|'empty'|'unavailable';coverage:'most_recent_two';checkedAt:string;entries:Entry[];
  hasMore:boolean;someSourcesUnavailable:boolean;providerQueried:false;workerLivenessVerified:false;
  physicalPrintVerified:false;atomicAcrossRecords:false}};
type Input={actorId:string;sessionHash:string;entityType:string;entityId:string;currentRequestId:string;isTest:boolean;
  language:'en'|'es';deadline:number;voiceAskedAt?:string};
type Dependencies={query:(sql:string,args:unknown[])=>Promise<{rows:unknown[]}>;
  authorizeQuestion:(source:ResumeCandidate)=>Promise<boolean>;authorizeOriginal:(source:ResumeCandidate)=>Promise<boolean>;now?:()=>number};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const kinds=new Set<unknown>(['typed','recorded_voice']);
const statuses=new Set<unknown>(['queued','pending','unknown','not_accepted','clarification','unavailable']);
const answerModes=new Set<unknown>(['natural_saved_copy_status','selected_saved_copy_status','recorded_original_copy_status']);
function stamp(value:unknown):string|null{
  if(!(value instanceof Date)&&typeof value!=='string')return null;
  const d=value instanceof Date?value:new Date(value);return Number.isFinite(d.getTime())?d.toISOString():null;
}
const iso=(value:unknown):value is string=>typeof value==='string'&&stamp(value)===value;
const questionQuery=[
 'WITH asked AS (SELECT CASE WHEN $6::text IS NULL THEN (SELECT c.created_at FROM ww_ai_chat_requests c',
 'WHERE c.id=$5::uuid AND c.actor_id=$1 AND c.entity_type=$3 AND c.entity_id=$4 AND c.is_test=false)',
 "ELSE (SELECT r.created_at FROM ww_ai_audit r WHERE r.action='voice_request_reserved' AND r.entity_id=$5::text",
 "AND r.actor_id=$1 AND r.details->>'sessionHash'=$2 AND r.details->>'entityType'=$3 AND r.details->>'entityId'=$4",
 "AND r.details->>'createdAt'=$6::text AND r.details->>'isTest'='false' ORDER BY r.id ASC LIMIT 1) END AS at),",
 'questions AS (SELECT c.id AS request_id,c.message,c.created_at,c.updated_at,c.state,',
 "CASE WHEN bound.details->>'mode'='voice_copy_capable' THEN (SELECT min(r.created_at) FROM ww_ai_audit r",
 "WHERE r.action='voice_request_reserved' AND r.actor_id=c.actor_id AND r.entity_id=c.id::text",
 "AND r.details->>'sessionHash'=$2 AND r.details->>'entityType'=c.entity_type AND r.details->>'entityId'=c.entity_id",
 "AND r.details->>'isTest'='false') ELSE c.created_at END AS started_at,",
 'bound.details AS caller_scope,saved.details AS answer,saved.created_at AS answer_at,',
 'usage.status AS model_state,usage.created_at AS model_created_at,usage.completed_at AS model_completed_at',
 'FROM ww_ai_chat_requests c JOIN LATERAL (SELECT a.details FROM ww_ai_audit a',
 "WHERE a.action='assist_caller_bound' AND a.actor_id=c.actor_id AND a.entity_id=c.id::text",
 'ORDER BY a.created_at ASC,a.id ASC LIMIT 1) bound ON true',
 "LEFT JOIN LATERAL (SELECT a.details,a.created_at FROM ww_ai_audit a WHERE a.action='employee_assisted'",
 "AND a.actor_id=c.actor_id AND a.entity_id=c.id::text AND a.details->>'entityType'=c.entity_type",
 "AND a.details->>'entityId'=c.entity_id ORDER BY a.created_at DESC,a.id DESC LIMIT 1) saved ON true",
 'LEFT JOIN LATERAL (SELECT u.id,u.status,u.created_at,u.completed_at FROM ww_ai_model_usage u',
 "WHERE u.actor_id=c.actor_id AND u.entity_id=c.id::text AND u.operation='saved_copy_reference'",
 'ORDER BY u.created_at DESC,u.id DESC LIMIT 1) usage ON true',
 'WHERE c.actor_id=$1 AND c.entity_type=$3 AND c.entity_id=$4 AND c.is_test=false AND c.id<>$5::uuid',
 "AND bound.details->>'sessionHash'=$2 AND NOT EXISTS(SELECT 1 FROM ww_ai_shipping_copy_authorizations g WHERE g.request_id=c.id)",
 "AND (usage.id IS NOT NULL OR saved.details->>'answerMode' IN ('natural_saved_copy_status','selected_saved_copy_status','recorded_original_copy_status')",
 "OR (bound.details->>'mode'='voice_copy_capable' AND EXISTS(SELECT 1 FROM ww_ai_audit p WHERE p.action='recorded_status_worker_prepared'",
 "AND p.actor_id=c.actor_id AND p.entity_id=c.id::text AND p.details->>'sessionHash'=$2 AND p.details->>'entityType'=c.entity_type AND p.details->>'entityId'=c.entity_id))))",
 'SELECT questions.* FROM questions,asked WHERE started_at<asked.at ORDER BY started_at DESC,request_id DESC LIMIT 3'
].join(' ');
const originalQuery=[
 'SELECT g.request_id,c.message,c.created_at,',
 "(SELECT a.details FROM ww_ai_audit a WHERE a.action='assist_caller_bound' AND a.actor_id=c.actor_id",
 'AND a.entity_id=c.id::text ORDER BY a.created_at ASC,a.id ASC LIMIT 1) AS caller_scope',
 'FROM ww_ai_shipping_copy_authorizations g JOIN ww_ai_chat_requests c ON c.id=g.request_id',
 'WHERE g.actor_id=$1 AND c.actor_id=$1 AND g.session_hash=$2 AND c.entity_type=$3 AND c.entity_id=$4',
 'AND c.is_test=false AND c.id=$5::uuid AND c.created_at<$6::timestamptz LIMIT 2'
].join(' ');
function candidate(row:OriginalRow,input:Input):ResumeCandidate|null{
  if(!uuid(row.request_id)||typeof row.message!=='string'||!row.message.trim()||row.message.length>12000||
    !object(row.caller_scope)||row.caller_scope.sessionHash!==input.sessionHash)return null;
  const scope=row.caller_scope;
  if(scope.mode==='copy_capable'&&!scope.voiceSource)return {requestId:row.request_id,kind:'typed',message:row.message,scope};
  if(scope.mode==='voice_copy_capable'&&object(scope.voiceSource)&&uuid(scope.voiceSource.evidenceId))
    return {requestId:row.request_id,kind:'recorded_voice',message:row.message,scope};
  return null;
}
function question(row:Row,input:Input){
  const source=candidate(row,input),started=stamp(row.started_at),updated=stamp(row.updated_at);
  if(!source||!started||!updated||!stamp(row.created_at)||!(naturalResumeStatusQuestion(source.message)||
    resumeStatusSelection(source.message)||source.kind==='recorded_voice'&&originalCopyStatusQuestion(source.message)))return null;
  return {source,started,updated,proof:JSON.stringify({source,createdAt:stamp(row.created_at),started,answer:row.answer,answerAt:stamp(row.answer_at)})};
}
function recordedAnswer(row:Row,source:ResumeCandidate){
  const details=object(row.answer)?row.answer:null,copy=details&&object(details.originalCopyStatus)?details.originalCopyStatus:null;
  if(!details||!answerModes.has(details.answerMode)||!copy||copy.version!==1||!statuses.has(copy.status)||
    !iso(copy.checkedAt)||copy.postagePurchased!==false||copy.physicalPrintVerified!==false||!stamp(row.answer_at))return null;
  if(details.answerMode==='natural_saved_copy_status'&&!naturalResumeStatusQuestion(source.message)||
    details.answerMode==='selected_saved_copy_status'&&!resumeStatusSelection(source.message)||
    details.answerMode==='recorded_original_copy_status'&&(source.kind!=='recorded_voice'||!originalCopyStatusQuestion(source.message)))return null;
  if(copy.resumeRequestId!==undefined&&!uuid(copy.resumeRequestId)||copy.selection!==undefined&&
    (typeof copy.selection!=='number'||![1,2,3].includes(copy.selection)))return null;
  const target=uuid(copy.originalRequestId)&&kinds.has(copy.sourceKind)?{id:copy.originalRequestId,kind:copy.sourceKind as Kind}:null;
  if(!target&&(copy.originalRequestId!==undefined||copy.sourceKind!==undefined))return null;
  if(!target&&!['clarification','unavailable'].includes(String(copy.status)))return null;
  return {status:copy.status as Exclude<RecordedStatus,'unverified'>,checkedAt:copy.checkedAt,recordedAt:stamp(row.answer_at)!,target};
}

export async function readStatusFollowups(input:Input,deps:Dependencies):Promise<StatusFollowupResume>{
  const clock=deps.now||Date.now,es=input.language==='es',hasTime=()=>Number.isFinite(input.deadline)&&input.deadline-clock()>1500;
  function answer(status:StatusFollowupResume['statusFollowups']['status'],entries:Entry[]=[],hasMore=false,withheld=false):StatusFollowupResume{
    const checkedAt=new Date().toISOString(),labels:Record<RecordedStatus,string>=es?
      {queued:'en cola',pending:'pendiente',unknown:'resultado desconocido',not_accepted:'no aceptada',clarification:'necesita aclaración',unavailable:'no disponible',unverified:'sin respuesta verificada'}:
      {queued:'queued',pending:'pending',unknown:'outcome unknown',not_accepted:'not accepted',clarification:'needs clarification',unavailable:'unavailable',unverified:'no verified answer'};
    const states:Record<Entry['processingState'],string>=es?{pending:'pendiente',complete:'completada',failed:'fallida',unknown:'desconocida'}:
      {pending:'pending',complete:'complete',failed:'failed',unknown:'unknown'};
    let reply=es?'Preguntas de estado guardadas:':'Saved status questions:';
    if(!entries.length)reply+=status==='empty'?(es?' no hay registros verificados disponibles aquí.':' no verified records are available here.'):
      es?' no pude verificar estos registros.':' these records could not be verified.';
    else reply+='\n'+entries.map(e=>'• “'+e.excerpt+'” ('+e.questionRecordedAt+'). '+
      (es?'Último estado de solicitud registrado: ':'Last recorded request state: ')+states[e.processingState]+' ('+e.processingRecordedAt+'). '+
      (e.answerStatus==='unverified'?labels.unverified+'.':(es?'Respuesta guardada: ':'Saved answer: ')+labels[e.answerStatus]+' ('+e.answerRecordedAt+'); '+
        (es?'consulta original registrada: ':'recorded original check: ')+e.originalCheckedAt+'.')).join('\n');
    if(withheld)reply+=es?'\nAlgunas fuentes o respuestas guardadas no pudieron verificarse.':'\nSome saved sources or answers could not be verified.';
    if(hasMore)reply+=es?'\nSe muestran hasta dos preguntas recientes; hay registros anteriores.':'\nShowing up to two recent questions; older records exist.';
    reply+=(es?'\nRegistros guardados consultados: ':'\nSaved records read: ')+checkedAt+
      (es?'. La actividad actual y la impresión física están sin verificar. Usa el control de estado de la solicitud original para una nueva consulta.':
        '. Current activity and physical printing are unverified. Use the original request status control for a new check.');
    return {reply,statusFollowups:{version:1,source:'retained_native_status_questions',status,coverage:'most_recent_two',checkedAt,entries,hasMore,
      someSourcesUnavailable:withheld,providerQueried:false,workerLivenessVerified:false,physicalPrintVerified:false,atomicAcrossRecords:false}};
  }
  if(input.isTest||!input.actorId||!input.entityId||!['general','work_order'].includes(input.entityType)||!uuid(input.currentRequestId)||
    !/^[a-f0-9]{64}$/.test(input.sessionHash)||input.voiceAskedAt!==undefined&&!iso(input.voiceAskedAt))return answer('unavailable');
  try{
    if(!hasTime())return answer('unavailable');
    const args=[input.actorId,input.sessionHash,input.entityType,input.entityId,input.currentRequestId,input.voiceAskedAt??null];
    const rows=(await deps.query(questionQuery,args)).rows as Row[];
    if(!hasTime())return answer('unavailable');
    if(!rows.length)return answer('empty');
    const approved:{source:NonNullable<ReturnType<typeof question>>;entry:Entry;original:ResumeCandidate|null;originalCreatedAt:string|null;originalArgs:unknown[]|null}[]=[];
    let withheld=false;
    for(const row of rows.slice(0,2)){
      if(!hasTime())return answer('unavailable');
      const source=question(row,input);if(!source){withheld=true;continue;}
      const authorized=await deps.authorizeQuestion(source.source);
      if(!hasTime())return answer('unavailable');
      if(!authorized){withheld=true;continue;}
      const saved=recordedAnswer(row,source.source);let original:ResumeCandidate|null=null,originalCreatedAt:string|null=null,originalArgs:unknown[]|null=null;
      if(row.answer!=null&&!saved)withheld=true;
      if(saved?.target){
        if(!hasTime())return answer('unavailable');
        originalArgs=[input.actorId,input.sessionHash,input.entityType,input.entityId,saved.target.id,source.started];
        const originals=(await deps.query(originalQuery,originalArgs)).rows as OriginalRow[];
        if(!hasTime())return answer('unavailable');
        const candidateSource=originals.length===1?candidate(originals[0],input):null;
        const allowed=!!candidateSource&&candidateSource.kind===saved.target.kind&&!!stamp(originals[0].created_at)&&await deps.authorizeOriginal(candidateSource);
        if(!hasTime())return answer('unavailable');
        if(allowed&&candidateSource){
          original=candidateSource;originalCreatedAt=stamp(originals[0].created_at);
        }
        else withheld=true;
      }
      if(!hasTime())return answer('unavailable');
      const usable=saved&&(!saved.target||original),rawState=String(row.state),rawModel=String(row.model_state);
      const entry:Entry={questionRequestId:source.source.requestId,sourceKind:source.source.kind,
        excerpt:source.source.message.replace(/\s+/g,' ').trim().slice(0,180)+(source.source.message.replace(/\s+/g,' ').trim().length>180?'…':''),
        questionRecordedAt:source.started,processingState:['pending','complete','failed'].includes(rawState)?rawState as Entry['processingState']:'unknown',
        processingRecordedAt:source.updated,modelState:row.model_state==null?'not_recorded':['started','pending','complete','failed'].includes(rawModel)?rawModel as Entry['modelState']:'unknown',
        modelRecordedAt:stamp(row.model_completed_at)||stamp(row.model_created_at),answerStatus:usable?saved.status:'unverified',
        answerRecordedAt:usable?saved.recordedAt:null,originalCheckedAt:usable?saved.checkedAt:null,
        ...(usable&&saved.target&&original?{originalRequestId:original.requestId,originalSourceKind:original.kind}:{})};
      approved.push({source,entry,original,originalCreatedAt,originalArgs});
    }
    if(!hasTime())return answer('unavailable');
    const after=(await deps.query(questionQuery,args)).rows as Row[];
    if(!hasTime())return answer('unavailable');
    const entries:Entry[]=[];
    for(const item of approved){
      if(!hasTime())return answer('unavailable');
      const row=after.find(r=>r.request_id===item.source.source.requestId),current=row?question(row,input):null;
      if(!current||current.proof!==item.source.proof){withheld=true;continue;}
      const authorized=await deps.authorizeQuestion(current.source);
      if(!hasTime())return answer('unavailable');
      if(!authorized){withheld=true;continue;}
      if(item.original&&item.originalArgs){
        if(!hasTime())return answer('unavailable');
        const rows=(await deps.query(originalQuery,item.originalArgs)).rows as OriginalRow[];
        if(!hasTime())return answer('unavailable');
        const current=rows.length===1?candidate(rows[0],input):null;
        const allowed=!!current&&stamp(rows[0].created_at)===item.originalCreatedAt&&JSON.stringify(current)===JSON.stringify(item.original)&&await deps.authorizeOriginal(current);
        if(!hasTime())return answer('unavailable');
        if(!allowed){
          withheld=true;entries.push({...item.entry,answerStatus:'unverified',answerRecordedAt:null,originalCheckedAt:null,originalRequestId:undefined,originalSourceKind:undefined});continue;
        }
      }
      if(!hasTime())return answer('unavailable');entries.push(item.entry);
    }
    if(!hasTime())return answer('unavailable');
    return answer(!entries.length?'unavailable':withheld?'partial':'available',entries,rows.length>2,withheld);
  }catch{return answer('unavailable');}
}
