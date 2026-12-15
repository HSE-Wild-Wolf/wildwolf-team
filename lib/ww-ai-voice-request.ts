import {z} from 'zod';
import {createHash} from 'node:crypto';
import {ApiError,ensure,MAX_BYTES,validMedia} from './ww-ai-rules';
import {copyRoute,copyRouteSchema,type CopyRoute} from './ww-ai-copy-action';

const TTL=180000,VERSION=1;
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const uuid=z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i).transform(v=>v.toLowerCase());
const clean=(max:number)=>z.string().min(1).max(max).refine(v=>v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v));
const inputSchema=z.object({requestId:uuid,evidenceId:uuid,actorId:clean(100),sessionHash:z.string().regex(/^[a-f0-9]{64}$/),
 entityType:z.enum(['general','work_order']),entityId:clean(100),route:copyRouteSchema.nullable(),isTest:z.boolean(),dispatchAuthority:z.boolean(),targetOrderId:z.string().regex(/^\d{15,20}$/).nullable().optional()}).strict();
export type VoiceRequestInput=z.input<typeof inputSchema>;
export type VoiceRequestBinding=z.output<typeof inputSchema>&{version:1;createdAt:string;expiresAt:string};
export type VoiceRequestIdentity={requestId:string;actorId:string;sessionHash:string};
export type VoiceRequestState='pending'|'transcribing'|'complete'|'failed'|'cancelled';
export type VoiceRequestRead={binding:VoiceRequestBinding;state:VoiceRequestState;message:string|null;transcriptHash:string|null;sourceHash:string|null};
export type VoiceRequestTranscript=VoiceRequestRead&{state:'complete';message:string;transcriptHash:string;sourceHash:string};
type Database={query:(sql:string,args?:unknown[])=>Promise<{rows:Record<string,any>[]}>};
type Dependencies={database:Database;transaction:<T>(run:(db:Database)=>Promise<T>)=>Promise<T>;
 transcribe:(bytes:Buffer,mime:string,name:string,deadline:number)=>Promise<string>;now?:()=>number};
const identitySchema=z.object({requestId:uuid,actorId:clean(100),sessionHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
function normalize(value:unknown,allowLegacyTarget=false){
 const p=inputSchema.safeParse(value);ensure(p.success,'voice_request_binding','Invalid fresh voice request.',400);
 const v=p.data;
 ensure(!Object.hasOwn(v,'targetOrderId')||v.targetOrderId!==undefined,'voice_request_target','Target order must be explicit or null.',400);
 ensure(!v.dispatchAuthority||typeof v.targetOrderId==='string'||allowLegacyTarget&&!Object.hasOwn(v,'targetOrderId'),'voice_request_target','An independently supplied exact order is required before a voice action can be authorized.',403);
 ensure(v.requestId!==v.evidenceId&&(v.entityType!=='general'||v.entityId==='warehouse'),'voice_request_binding','Invalid fresh voice context.',400);
 ensure(!/^ww-ai-verification-/i.test(v.actorId)||v.isTest,'voice_request_test','Verification recordings must remain test evidence.',403);
 ensure(!v.dispatchAuthority||!v.isTest&&!/^ww-ai-verification-/i.test(v.actorId),'voice_request_test','Test recordings cannot authorize actions.',403);
 return {requestId:v.requestId,evidenceId:v.evidenceId,actorId:v.actorId,sessionHash:v.sessionHash,
  entityType:v.entityType,entityId:v.entityId,route:copyRoute(v.route),isTest:v.isTest,dispatchAuthority:v.dispatchAuthority,...(Object.hasOwn(v,'targetOrderId')?{targetOrderId:v.targetOrderId}:{})};
}
function binding(value:unknown):VoiceRequestBinding{
 ensure(!!value&&typeof value==='object'&&!Array.isArray(value),'voice_request_binding','Invalid saved voice request.',409);
 const raw=value as Record<string,unknown>,{version,createdAt,expiresAt,...input}=raw,v=normalize(input,true);
 ensure(version===VERSION&&typeof createdAt==='string'&&typeof expiresAt==='string'&&
  Number.isFinite(Date.parse(createdAt))&&Date.parse(expiresAt)-Date.parse(createdAt)===TTL,'voice_request_binding','Invalid saved voice request.',409);
 return {version:1,...v,createdAt,expiresAt};
}
const bindingHash=(b:VoiceRequestBinding)=>hash(JSON.stringify(b));
function identity(value:VoiceRequestIdentity){
 const parsed=identitySchema.safeParse(value);ensure(parsed.success,'voice_request_identity','Invalid voice request identity.',400);return parsed.data;
}
function audioContainer(bytes:Buffer,mime:string){
 const start=bytes.subarray(0,16).toString('latin1');
 if(/\/(?:x-)?wav$/.test(mime))return start.startsWith('RIFF')&&start.slice(8,12)==='WAVE';
 if(/\/(?:mp4|x-m4a)$/.test(mime))return start.slice(4,8)==='ftyp';
 if(mime==='audio/webm')return bytes.subarray(0,4).equals(Buffer.from([26,69,223,163]));
 if(mime==='audio/ogg')return start.startsWith('OggS');
 return mime==='audio/mpeg'&&(start.startsWith('ID3')||bytes[0]===255&&(bytes[1]&224)===224);
}
const audioName=(mime:string)=>/mp4|m4a/.test(mime)?'voice.mp4':/wav/.test(mime)?'voice.wav':/mpeg/.test(mime)?'voice.mp3':/ogg/.test(mime)?'voice.ogg':'voice.webm';

// This module records fresh audio/ASR provenance only. It never interprets intent,
// issues a copy grant, calls assist, prints, purchases, or promotes saved evidence.
export function voiceRequests(deps:Dependencies){
 const now=deps.now||Date.now;
 const clock=()=>{const value=now();ensure(Number.isSafeInteger(value)&&value>=0,'voice_request_clock','Voice clock unavailable.',503);return value;};
 async function event(db:Database,b:VoiceRequestBinding,action:string,extra:Record<string,unknown>={}){
  await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',
   [b.actorId,action,b.requestId,JSON.stringify({version:1,evidenceId:b.evidenceId,bindingHash:bindingHash(b),...extra})]);
 }
 async function load(db:Database,id:string){
  const row=(await db.query("SELECT actor_id,details FROM ww_ai_audit WHERE action='voice_request_reserved' AND entity_id=$1 ORDER BY id ASC LIMIT 1",[id])).rows[0];
  ensure(row,'voice_request_missing','Fresh voice request not found.',404);
  const b=binding(row.details);ensure(row.actor_id===b.actorId&&b.requestId===id,'voice_request_binding','Saved voice identity mismatch.',409);return b;
 }
 async function owned(db:Database,value:VoiceRequestIdentity){
  const i=identity(value),b=await load(db,i.requestId);
  ensure(b.actorId===i.actorId&&b.sessionHash===i.sessionHash,'voice_request_owner','This voice request belongs to its original profile and session.',403);return b;
 }
 async function lock(db:Database,b:{requestId:string;evidenceId:string}){
  // Shared with evidence finalization/Live reservation; no lock spans ASR.
  await db.query('SELECT pg_advisory_xact_lock(20261214)');
  for(const key of ['voice-request:'+b.requestId,'voice-evidence:'+b.evidenceId].sort())
   await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[key]);
 }
 async function state(db:Database,b:VoiceRequestBinding):Promise<VoiceRequestRead>{
  const rows=(await db.query("SELECT action,details FROM ww_ai_audit WHERE entity_id=$1 AND actor_id=$2 AND action IN ('voice_request_transcription_started','voice_request_transcribed','voice_request_failed','voice_request_aborted') ORDER BY id ASC",[b.requestId,b.actorId])).rows;
  for(const row of rows)ensure(row.details?.bindingHash===bindingHash(b)&&row.details?.evidenceId===b.evidenceId,'voice_request_binding','Saved voice provenance mismatch.',409);
  const final=rows.find(row=>row.action==='voice_request_transcribed');
  if(final){
   const d=final.details;ensure(typeof d.message==='string'&&d.message.trim()&&d.message.length<=12000&&
    d.transcriptHash===hash(d.message)&&typeof d.sourceHash==='string'&&/^[a-f0-9]{64}$/.test(d.sourceHash),'voice_request_transcript','Saved voice transcript could not be verified.',409);
   return {binding:b,state:'complete',message:d.message,transcriptHash:d.transcriptHash,sourceHash:d.sourceHash};
  }
  const value:VoiceRequestState=rows.some(r=>r.action==='voice_request_aborted')?'cancelled':
   rows.some(r=>r.action==='voice_request_failed')||clock()>=Date.parse(b.expiresAt)?'failed':
   rows.some(r=>r.action==='voice_request_transcription_started')?'transcribing':'pending';
  return {binding:b,state:value,message:null,transcriptHash:null,sourceHash:null};
 }
 async function noLive(db:Database,b:VoiceRequestBinding){
  const live=(await db.query('SELECT id FROM ww_ai_live_sessions WHERE evidence_id=$1 LIMIT 1',[b.evidenceId])).rows;
  const delegation=(await db.query('SELECT request_id FROM ww_ai_live_delegations WHERE request_id=$1 LIMIT 1',[b.requestId])).rows;
  ensure(!live.length&&!delegation.length,'voice_request_live','Live or archived conversations cannot become fresh voice requests.',403);
 }
 async function reserve(value:VoiceRequestInput):Promise<VoiceRequestBinding>{
  const v=normalize(value),at=clock(),b:VoiceRequestBinding={version:1,...v,createdAt:new Date(at).toISOString(),expiresAt:new Date(at+TTL).toISOString()};
  return deps.transaction(async db=>{
   await lock(db,b);
   const previous=(await db.query("SELECT details FROM ww_ai_audit WHERE action='voice_request_reserved' AND entity_id=$1 ORDER BY id ASC LIMIT 1",[b.requestId])).rows[0];
   if(previous){
    const original=binding(previous.details);
    ensure(JSON.stringify(normalize(originalInput(original),true))===JSON.stringify(v),'voice_request_conflict','Voice request ID already belongs to another recording or context.',409);
    const saved=await state(db,original);ensure(!['failed','cancelled'].includes(saved.state),'voice_request_finished','This recording cannot be restarted.',409);return original;
   }
   const reused=(await db.query("SELECT entity_id FROM ww_ai_audit WHERE action='voice_request_reserved' AND details->>'evidenceId'=$1 LIMIT 1",[b.evidenceId])).rows;
   const evidence=(await db.query('SELECT id FROM ww_ai_evidence WHERE id=$1',[b.evidenceId])).rows;
   const chat=(await db.query('SELECT id FROM ww_ai_chat_requests WHERE id=$1',[b.requestId])).rows;
   ensure(!reused.length&&!evidence.length&&!chat.length,'voice_request_reused','Use a new request and a new recording; saved audio cannot authorize a new action.',409);
   await noLive(db,b);
   await db.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4::jsonb)',
    [b.actorId,'voice_request_reserved',b.requestId,JSON.stringify(b)]);
   return b;
  });
 }
 function originalInput(b:VoiceRequestBinding){const {version,createdAt,expiresAt,...value}=b;void version;void createdAt;void expiresAt;return value;}
 async function read(value:VoiceRequestIdentity):Promise<VoiceRequestRead>{const b=await owned(deps.database,value);return state(deps.database,b);}
 async function source(db:Database,b:VoiceRequestBinding){
  await noLive(db,b);
  const e=(await db.query('SELECT id,uploader_id,entity_type,entity_id,media_type,mime_type,byte_length,sha256,upload_status,is_test FROM ww_ai_evidence WHERE id=$1',[b.evidenceId])).rows[0];
  ensure(e&&e.uploader_id===b.actorId&&e.entity_type===b.entityType&&e.entity_id===b.entityId&&e.is_test===b.isTest,
   'voice_request_source','Original recording does not match this profile and context.',403);
  ensure(e.media_type==='audio'&&e.upload_status==='uploaded'&&typeof e.mime_type==='string'&&/^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|x-m4a)$/.test(e.mime_type)&&
   Number.isInteger(e.byte_length)&&e.byte_length>0&&e.byte_length<=MAX_BYTES&&typeof e.sha256==='string'&&/^[a-f0-9]{64}$/.test(e.sha256),
   'voice_request_audio','A finalized original audio recording is required.',409);
  const chunks=(await db.query('SELECT seq,data FROM ww_ai_chunks WHERE evidence_id=$1 ORDER BY seq',[b.evidenceId])).rows;
  ensure(chunks.length>0&&chunks.every((row,i)=>row.seq===i&&row.data instanceof Uint8Array),'voice_request_audio','Original audio is incomplete.',409);
  const bytes=Buffer.concat(chunks.map(row=>Buffer.from(row.data)));
  ensure(bytes.length===e.byte_length&&hash(bytes)===e.sha256&&validMedia('audio',e.mime_type,bytes)&&audioContainer(bytes,e.mime_type),'voice_request_audio','Original audio checksum or format could not be verified.',409);
  return {bytes,mime:e.mime_type as string,sourceHash:e.sha256 as string};
 }
 async function finish(value:VoiceRequestIdentity,deadline:number):Promise<VoiceRequestTranscript>{
  const i=identity(value);
  const started=await deps.transaction(async db=>{
   const b=await owned(db,i);await lock(db,b);
   const saved=await state(db,b);
   if(saved.state==='complete')return {saved};
   ensure(saved.state==='pending','voice_request_finished','This recording is pending reconciliation, expired, failed or cancelled; it will not be transcribed again.',409);
   ensure(Number.isFinite(deadline)&&deadline-clock()>1500,'voice_request_deadline','Voice processing needs more time.',503);
   let original;
   try{original=await source(db,b);}catch(error){await event(db,b,'voice_request_failed',{failedAt:new Date(clock()).toISOString()});return {refusal:error};}
   await event(db,b,'voice_request_transcription_started',{sourceHash:original.sourceHash,startedAt:new Date(clock()).toISOString()});
   return {binding:b,original};
  });
  if(started.saved)return started.saved as VoiceRequestTranscript;
  if(started.refusal)throw started.refusal;
  const b=started.binding!,original=started.original!;
  try{
   const message=await deps.transcribe(original.bytes,original.mime,audioName(original.mime),deadline);
   ensure(typeof message==='string'&&message.trim()&&message.length<=12000,'voice_request_transcript','No complete current voice request was transcribed.',422);
   return await deps.transaction(async db=>{
    await lock(db,b);const current=await state(db,b);
    if(current.state==='complete')return current as VoiceRequestTranscript;
    ensure(current.state==='transcribing'&&clock()<Date.parse(b.expiresAt),'voice_request_finished','This recording expired, failed or was cancelled before its transcript was retained.',409);
    const latest=await source(db,b);ensure(latest.sourceHash===original.sourceHash,'voice_request_source','Original recording changed.',409);
    await db.query('UPDATE ww_ai_evidence SET transcript=$2 WHERE id=$1 AND transcript IS NULL',[b.evidenceId,message]);
    const retained=(await db.query('SELECT transcript FROM ww_ai_evidence WHERE id=$1',[b.evidenceId])).rows[0];
    ensure(retained?.transcript===message,'voice_request_transcript','A different transcript already exists for this recording.',409);
    const completed=await db.query("UPDATE ww_ai_evidence SET processing_status='complete',processing_error=null WHERE id=$1 AND uploader_id=$2 AND sha256=$3 AND transcript=$4 RETURNING id",[b.evidenceId,b.actorId,original.sourceHash,message]);
    ensure(completed.rows.length===1,'voice_request_source','Original recording changed before its transcript was retained.',409);
    const transcriptHash=hash(message);
    await event(db,b,'voice_request_transcribed',{message,transcriptHash,sourceHash:original.sourceHash,transcribedAt:new Date(clock()).toISOString()});
    return {binding:b,state:'complete' as const,message,transcriptHash,sourceHash:original.sourceHash};
   });
  }catch(error){
   // A lost COMMIT acknowledgement must not replace a retained canonical result.
   try{
    const recovered=await deps.transaction(async db=>{
     await lock(db,b);const current=await state(db,b);
     if(current.state==='complete')return current as VoiceRequestTranscript;
     if(current.state!=='cancelled'&&!((await db.query("SELECT id FROM ww_ai_audit WHERE action='voice_request_failed' AND entity_id=$1",[b.requestId])).rows.length))
      await event(db,b,'voice_request_failed',{failedAt:new Date(clock()).toISOString()});
     return null;
    });
    if(recovered)return recovered;
   }catch{}
   if(error instanceof ApiError)throw error;
   throw new ApiError(503,'voice_request_failed','Voice processing was interrupted. The original is retained; this request will not be automatically repeated.');
  }
 }
 async function abort(value:VoiceRequestIdentity):Promise<VoiceRequestRead&{cancelled:boolean}>{
  const i=identity(value);
  return deps.transaction(async db=>{
   const b=await owned(db,i);await lock(db,b);const current=await state(db,b);
   const chat=(await db.query('SELECT id FROM ww_ai_chat_requests WHERE id=$1',[b.requestId])).rows;
   if(current.state==='complete'||chat.length||current.state==='failed')return {...current,cancelled:false};
   if(current.state!=='cancelled')await event(db,b,'voice_request_aborted',{abortedAt:new Date(clock()).toISOString()});
   return {...current,state:'cancelled' as const,cancelled:true};
  });
 }
 return {reserve,read,finish,abort};
}
