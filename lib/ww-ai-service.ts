import {genericLabelRequest,labelQuestion} from './ww-ai-label-help';
import { randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { after } from 'next/server';
import {isDeepStrictEqual} from 'node:util';
import { liveHandlers } from './ww-ai-live-service';
import { liveEvidenceArchive, liveArchiveModelContext } from './ww-ai-live-evidence';
import { Pool, type PoolClient } from 'pg';
import { ApiError, ensure, text, uuid, digest, MAX_BYTES, CHUNK_BYTES, validMedia, sortoutMeasurement, disposition, byteRange, easternDay } from './ww-ai-rules';
import { workOrder, opsRead } from './ww-ai-source';
import { customerOrderContext, parseExplicitTodayTikTokSku, parseTodayOrderQuestionScope, parseLiteralSkuFollowup, resolveTodaySkuFollowup } from './ww-ai-order-context';
import {readShippingPreflight} from './ww-ai-shipping-context';
import {shippingCopyAuthorizations} from './ww-ai-shipping-copy-service';
import {copyActions,copyRoute,copyReply,readCopyPrinters} from './ww-ai-copy-action';
import {copyIntentCandidate,classifyCurrentCopyRequest,hasExplicitSpokenCopyDestination} from './ww-ai-copy-intent';
import {attendanceReadiness} from './ww-ai-attendance-readiness';
import {personalWeeklyHoursIntent,readPersonalWeeklyHours,personalHoursReply} from './ww-ai-personal-hours';
import {originalCopyStatusQuestion,readOriginalCopyStatus,type OriginalCopyStatusAnswer} from './ww-ai-copy-status-followup';
import {workResumeQuestion,readSavedCopyWork,type SavedWorkResume,type ResumeCandidate} from './ww-ai-work-resume';
import {resumeStatusSelection,readSelectedSavedCopyStatus,readNaturalSavedCopyStatus} from './ww-ai-resume-status';
import {readStatusFollowups} from './ww-ai-followup-resume';
import {operationsBriefDateRequest,readOperationsBrief} from './ww-ai-operations-brief';
import {briefOrderFollowupQuestion,readBriefOrderFollowup,readOperationsBriefTopic} from './ww-ai-brief-order-followup';
import {recordedStatusKind,recordedStatusAnswerMode,enqueueRecordedStatus} from './ww-ai-recorded-status-worker';
import {naturalResumeStatusQuestion,proposeOlderSavedCopy} from './ww-ai-resume-interpretation';
import {readMediaCapacity} from './ww-ai-media-capacity';
import {readDatabaseSize} from './ww-ai-database-size';
import {voiceRequests,type VoiceRequestBinding} from './ww-ai-voice-request';
import { aiConfigured, analyzeEvidence, transcribe, assistEmployee } from './ww-ai-model';
import { isInventorySession, countCandidate, proposedStatus, observedTime } from './ww-ai-counts';

const globalPool = globalThis as unknown as { wwAiPool?: Pool; wwAiStatusScheduler?: (callback:()=>Promise<void>)=>void };
export function installAiTestPool(value:Pool) {
  if(process.env.NODE_ENV!=='test')throw new Error('Test adapter is disabled');
  globalPool.wwAiPool=value;
}
export function installAiStatusTestScheduler(value:((callback:()=>Promise<void>)=>void)|undefined){
  if(process.env.NODE_ENV!=='test')throw new Error('Test adapter is disabled');
  globalPool.wwAiStatusScheduler=value;
}
function pool() {
  return globalPool.wwAiPool ||= new Pool({ connectionString:process.env.DATABASE_URL, max:3,
    connectionTimeoutMillis:10000, idleTimeoutMillis:20000 });
}
const COOKIE = 'ww_ai_session';
const MANAGERS = ['ADMIN','MANAGER'];
type Actor = {id:string; name:string; role:string; preferredLang:string};
const canPushInventory=(u:Pick<Actor,'name'|'role'>)=>MANAGERS.includes(u.role)&&['chris','chris smith','alec townsend'].includes(u.name.trim().toLowerCase());
const safeActor = (u:Actor) => ({id:u.id,name:u.name,role:u.role,language:u.preferredLang,canPushInventory:canPushInventory(u)});
const sameSecret = (a:string,b:string) => !!a && a.length === b.length && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const json = (body:unknown,status=200,extra:Record<string,string>={}) => Response.json(body,{status,
  headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',...extra}});
async function transaction<T>(fn:(c:PoolClient)=>Promise<T>) {
  const c=await pool().connect();
  try { await c.query('BEGIN'); const r=await fn(c); await c.query('COMMIT'); return r; }
  catch(e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
async function audit(c:PoolClient,actor:Actor,action:string,id:string,details:unknown={}) {
  await c.query('INSERT INTO ww_ai_audit(actor_id,action,entity_id,details) VALUES($1,$2,$3,$4)',[actor.id,action,id,JSON.stringify(details)]);
}
function checkOrigin(req:Request) {
  const own = new URL(req.url).origin;
  const origin = req.headers.get('origin');
  const bridge = req.headers.get('x-ww-ai-proxy');
  if (bridge) ensure(sameSecret(bridge,process.env.WW_AI_PROXY_SECRET || ''),'proxy_denied','Access denied / Acceso denegado.',403);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    ensure(origin === own || origin === 'https://wildwolf-ops.vercel.app' && bridge,
      'origin_denied','Open Wild Wolf Ops to continue / Abre Wild Wolf Producción para continuar.',403);
  }
}
async function actor(req:Request):Promise<Actor> {
  const token=(req.headers.get('cookie') || '').split(';').map(v=>v.trim()).find(v=>v.startsWith(COOKIE+'='))?.slice(COOKIE.length+1) || '';
  ensure(/^[a-f0-9]{64}$/.test(token),'sign_in','Select your Warehouse name / Elige tu nombre de Almacén.',401);
  const r=await pool().query('SELECT u.id,u.name,u.role,u."preferredLang" FROM ww_ai_sessions s JOIN "User" u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active',[digest(token)]);
  ensure(r.rows.length,'sign_in','Your session expired. Sign in again / Tu sesión venció. Inicia sesión otra vez.',401);
  return r.rows[0];
}
async function input(req:Request) {
  const length=Number(req.headers.get('content-length') || 0);
  ensure(length<=800000,'request_size','This upload chunk is too large / Este fragmento es demasiado grande.',413);
  const raw=await req.text();
  ensure(Buffer.byteLength(raw)<=800000,'request_size','This upload chunk is too large / Este fragmento es demasiado grande.',413);
  try { const o=JSON.parse(raw); ensure(o && typeof o==='object' && !Array.isArray(o),'request','Invalid request'); return o; }
  catch(e) { if(e instanceof ApiError)throw e; throw new ApiError(400,'request','Invalid request / Solicitud no válida.'); }
}
async function login(req:Request,b:Record<string,unknown>) {
  const userId=text(b.userId??'',100).trim(), name=text(b.name??'',100).trim();
  ensure(userId || name,'sign_in','Select your name / Elige tu nombre.',401);
  const ip=(req.headers.get('x-ww-ai-proxy')?req.headers.get('x-ww-client-ip'):null) || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const salt=process.env.SESSION_SECRET;
  ensure(salt,'configuration','Sign-in temporarily unavailable / Inicio de sesión no disponible.',503);
  const ipHash=digest(salt+':'+ip), subject=digest(salt+':'+(userId||name.toLowerCase()));
  const result=await transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[subject]);
    const count=await c.query("SELECT count(*) FILTER(WHERE subject_hash=$1 AND NOT succeeded)::int as subject, count(*) FILTER(WHERE ip_hash=$2 AND NOT succeeded)::int as ip FROM ww_ai_login_attempts WHERE created_at>now()-interval '15 minutes'",[subject,ipHash]);
    ensure(count.rows[0].subject<5 && count.rows[0].ip<30,'slow_down','Too many attempts. Try in 15 minutes / Demasiados intentos. Intenta en 15 minutos.',429);
    const users=await c.query('SELECT id,name,role,"preferredLang" FROM "User" WHERE active AND '+(userId?'id=$1':'lower(name)=lower($1)'),[userId||name]);
    const user=users.rows.length===1 ? users.rows[0] : null;
    const valid=!!user;
    await c.query('INSERT INTO ww_ai_login_attempts(subject_hash,ip_hash,succeeded) VALUES($1,$2,$3)',[subject,ipHash,valid]);
    if(!valid)return null;
    const token=randomBytes(32).toString('hex');
    await c.query("INSERT INTO ww_ai_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '14 days')",[digest(token),user.id]);
    await audit(c,user,'sign_in',user.id);
    return {token,user};
  });
  ensure(result,'sign_in','Select an active employee profile / Elige un perfil de empleado activo.',401);
  return json({user:safeActor(result.user),aiConfigured:aiConfigured()},200,{'Set-Cookie':`${COOKIE}=${result.token}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=1209600`});
}
async function entity(type:unknown,id:unknown) {
  ensure(type==='work_order' || type==='general','entity','Invalid context / Contexto no válido.');
  const value=text(id,100);
  if(type==='work_order')return workOrder(value);
  if(isInventorySession(type,value))return {id:value,product:'Inventory walkthrough',inventoryCount:true,retrievedAt:new Date().toISOString()};
  ensure(value==='warehouse','entity','Invalid general context / Contexto general no válido.');
  return {id:'warehouse',product:'General warehouse observation',retrievedAt:new Date().toISOString()};
}
async function evidenceRecord(id:unknown) {
  ensure(uuid(id),'id','Invalid evidence ID / ID de evidencia no válido.');
  const r=await pool().query('SELECT e.*,u.name as uploader FROM ww_ai_evidence e JOIN "User" u ON u.id=e.uploader_id WHERE e.id=$1',[id]);
  ensure(r.rows.length,'missing','Evidence not found / Evidencia no encontrada.',404);
  return r.rows[0];
}
async function manifest(a:Actor,b:Record<string,unknown>) {
  ensure(uuid(b.id),'id','Invalid evidence ID');
  ensure(['photo','audio','video','note'].includes(String(b.mediaType)),'media','Invalid media type');
  const length=Number(b.bytes), media=String(b.mediaType), mime=text(b.mime,100).split(';')[0].toLowerCase();
  ensure(Number.isInteger(length) && length>=0 && length<=MAX_BYTES && (media==='note' ? length===0 : length>0),'size','Files may be up to 12 MB / Los archivos pueden ser de hasta 12 MB.');
  ensure(typeof b.sha256==='string' && /^[a-f0-9]{64}$/.test(b.sha256),'hash','Invalid file checksum');
  if(media!=='note')ensure(/^(image\/(jpeg|png|webp|heic|heif)|(audio|video)\/(webm|ogg|mp4|mpeg|wav|x-wav|x-m4a|quicktime))$/.test(mime),'mime','Unsupported file type / Tipo de archivo no compatible.');
  const note=text(b.note ?? ''), name=text(b.name ?? 'recording',200);
  ensure(media!=='note' || note.trim(),'empty','Write a note / Escribe una nota.');
  const baseContext=await entity(b.entityType,b.entityId);
  const ctx=isInventorySession(b.entityType,b.entityId)?{...baseContext,observedAt:observedTime(b.createdAt)}:baseContext;
  const test=b.isTest===true || a.id.startsWith('ww-ai-verification-');
  ensure(!test || MANAGERS.includes(a.role),'test_permission','Only managers can mark test evidence / Solo gerencia puede marcar evidencia de prueba.',403);
  await transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(20261214)');
    const liveReservation=(await c.query('SELECT actor_id,entity_type,entity_id,is_test FROM ww_ai_live_sessions WHERE evidence_id=$1',[b.id])).rows[0];
    ensure(!liveReservation || liveReservation.actor_id===a.id&&liveReservation.entity_type===b.entityType&&liveReservation.entity_id===b.entityId&&liveReservation.is_test===test,'live_evidence','This recording belongs to another conversation context',409);
    const existing=await c.query('SELECT id FROM ww_ai_evidence WHERE id=$1',[b.id]);
    if(!existing.rows.length){
      const usage=await c.query('SELECT ((SELECT coalesce(sum(byte_length),0) FROM ww_ai_evidence)+(SELECT coalesce(sum(octet_length(data)),0) FROM ww_ai_frames))::text AS bytes');
      const budget=Number(process.env.WW_AI_STORAGE_BUDGET_BYTES || 262144000);
      ensure(Number.isFinite(budget) && Number(usage.rows[0].bytes)+length<=budget,'storage_budget','Evidence storage budget reached. Keep the original on this phone and ask a manager / Se alcanzó el límite de evidencia. Conserva el original en este teléfono y avisa a gerencia.',507);
    }
    const inserted=await c.query("INSERT INTO ww_ai_evidence(id,entity_type,entity_id,uploader_id,media_type,mime_type,original_name,byte_length,sha256,note,upload_status,uploaded_at,context_snapshot,is_test) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $11='uploaded' THEN now() ELSE null END,$12,$13) ON CONFLICT(id) DO NOTHING RETURNING id",
      [b.id,b.entityType,b.entityId,a.id,media,mime,name,length,b.sha256,note,media==='note'?'uploaded':'pending',JSON.stringify(ctx),test]);
    if(inserted.rowCount)await audit(c,a,'evidence_created',String(b.id),{mediaType:media,workOrder:b.entityId,isTest:test});
  });
  const saved=await evidenceRecord(b.id);
  ensure(saved.uploader_id===a.id && saved.entity_id===b.entityId && saved.entity_type===b.entityType && saved.sha256===b.sha256 && saved.byte_length===length && saved.mime_type===mime && saved.media_type===media && saved.note===note && saved.is_test===test,'conflict','This evidence ID is already used for another record / Este ID ya pertenece a otro registro.',409);
  const r=await pool().query('SELECT seq FROM ww_ai_chunks WHERE evidence_id=$1 ORDER BY seq',[b.id]);
  return json({id:saved.id,status:saved.upload_status,uploadedChunks:r.rows.map(r=>r.seq)});
}
async function chunk(a:Actor,b:Record<string,unknown>) {
  ensure(uuid(b.id),'id','Invalid evidence ID');
  const seq=Number(b.seq);
  ensure(Number.isInteger(seq) && seq>=0 && seq<24 && typeof b.data==='string' && b.data.length<=699052 && /^[A-Za-z0-9+/]*={0,2}$/.test(b.data),'chunk','Invalid upload chunk / Fragmento no válido.');
  const bytes=Buffer.from(b.data,'base64'), hash=digest(bytes);
  await transaction(async c=>{
    const r=await c.query('SELECT * FROM ww_ai_evidence WHERE id=$1 FOR UPDATE',[b.id]);
    const e=r.rows[0];
    ensure(e && e.uploader_id===a.id,'owner','Only the original uploader can resume this file / Solo quien inició la carga puede reanudarla.',403);
    const size=Math.min(CHUNK_BYTES,e.byte_length-seq*CHUNK_BYTES);
    ensure(size>0 && bytes.length===size,'size','Upload size mismatch / El tamaño de carga no coincide.');
    const existing=await c.query('SELECT sha256 FROM ww_ai_chunks WHERE evidence_id=$1 AND seq=$2',[b.id,seq]);
    if(existing.rows.length){ensure(existing.rows[0].sha256===hash,'conflict','Retry contains different bytes / El reintento contiene datos diferentes.',409);return;}
    ensure(e.upload_status==='pending','complete','File already finalized / Archivo ya finalizado.',409);
    await c.query('INSERT INTO ww_ai_chunks(evidence_id,seq,data,sha256) VALUES($1,$2,$3,$4)',[b.id,seq,bytes,hash]);
  });
  return json({id:b.id,seq,received:true});
}
export async function originalBytes(id:string) {
  const rows=await pool().query('SELECT data FROM ww_ai_chunks WHERE evidence_id=$1 ORDER BY seq',[id]);
  return Buffer.concat(rows.rows.map(r=>r.data));
}
async function finalize(a:Actor,b:Record<string,unknown>) {
  ensure(uuid(b.id),'id','Invalid evidence ID');
  await transaction(async c=>{
    const rows=await c.query('SELECT * FROM ww_ai_evidence WHERE id=$1 FOR UPDATE',[b.id]);
    const e=rows.rows[0]; ensure(e && e.uploader_id===a.id,'owner','Upload not available / Carga no disponible.',403);
    if(e.upload_status==='uploaded')return;
    const chunks=await c.query('SELECT seq,data FROM ww_ai_chunks WHERE evidence_id=$1 ORDER BY seq',[b.id]);
    ensure(chunks.rows.length===Math.ceil(e.byte_length/CHUNK_BYTES) && chunks.rows.every((r,i)=>r.seq===i),'incomplete','Upload is incomplete. Retry available / La carga está incompleta. Puedes reintentar.',409);
    const bytes=Buffer.concat(chunks.rows.map(r=>r.data));
    ensure(bytes.length===e.byte_length && digest(bytes)===e.sha256,'checksum','File verification failed. Original remains on this device / Falló la verificación. El original sigue en este dispositivo.',409);
    ensure(validMedia(e.media_type,e.mime_type,bytes),'file_type','The file content is not a supported media file / El contenido no es un archivo multimedia compatible.');
    await c.query("UPDATE ww_ai_evidence SET upload_status='uploaded',uploaded_at=now() WHERE id=$1",[b.id]);
    await audit(c,a,'evidence_uploaded',String(b.id),{bytes:e.byte_length,sha256:e.sha256});
  });
  return json({id:b.id,status:'uploaded'});
}
async function list(url:URL,a:Actor) {
  const type=url.searchParams.get('entityType') || 'work_order', id=url.searchParams.get('entityId');
  ensure(id,'entity','Select a work order / Selecciona una orden.');
  await entity(type,id);
  const rows=await pool().query('SELECT e.id,e.entity_type,e.entity_id,e.media_type,e.mime_type,e.original_name,e.byte_length,e.note,e.upload_status,e.processing_status,e.transcript,e.detected_language,e.management_translation,e.summary,e.analysis,e.processing_error,e.is_test,e.created_at,e.uploaded_at,u.name as uploader FROM ww_ai_evidence e JOIN "User" u ON e.uploader_id=u.id WHERE e.entity_type=$1 AND e.entity_id=$2 AND (e.upload_status=\'uploaded\' OR e.uploader_id=$3) AND ($4::boolean OR e.uploader_id=$3) ORDER BY e.created_at DESC LIMIT 200',[type,id,a.id,!isInventorySession(type,id)||MANAGERS.includes(a.role)]);
  const sortouts=type==='work_order' ? (await pool().query('SELECT s.*,u.name as actor FROM ww_ai_sortouts s JOIN "User" u ON u.id=s.actor_id WHERE work_order_id=$1 ORDER BY created_at DESC LIMIT 100',[id])).rows:[];
  const outcomes=type==='work_order' ? (await pool().query('SELECT outcome FROM ww_ai_outcomes WHERE work_order_id=$1',[id])).rows:[];
  return json({evidence:rows.rows,sortouts,outcome:outcomes[0]?.outcome || 'pending'});
}
async function media(req:Request,url:URL,a:Actor) {
  const e=await evidenceRecord(url.searchParams.get('id'));
  ensure(!isInventorySession(e.entity_type,e.entity_id)||e.uploader_id===a.id||MANAGERS.includes(a.role),'manager','Inventory evidence belongs to the recorder or management.',403);
  ensure(e.upload_status==='uploaded' && e.media_type!=='note','not_uploaded','File is not fully uploaded / El archivo aún no está cargado.',409);
  await transaction(c=>audit(c,a,'evidence_viewed',e.id));
  const range=byteRange(req.headers.get('range'),e.byte_length);
  ensure(range || e.byte_length<=3*1024*1024,'range_required','Open the original through the evidence viewer / Abre el original desde el visor de evidencia.',400);
  const start=range?.start || 0, end=range?.end ?? e.byte_length-1;
  ensure(end-start+1<=3*1024*1024,'range_size','Request smaller media ranges',416);
  const rows=await pool().query('SELECT seq,data FROM ww_ai_chunks WHERE evidence_id=$1 AND seq BETWEEN $2 AND $3 ORDER BY seq',[e.id,Math.floor(start/CHUNK_BYTES),Math.floor(end/CHUNK_BYTES)]);
  const bytes=Buffer.concat(rows.rows.map(r=>r.data));
  const body=bytes.subarray(start%CHUNK_BYTES,start%CHUNK_BYTES+end-start+1);
  return new Response(req.method==='HEAD'?null:new Uint8Array(body),{status:range?206:200,headers:{
    'Content-Type':e.mime_type,'Content-Length':String(end-start+1),'Accept-Ranges':'bytes',
    ...(range?{'Content-Range':`bytes ${start}-${end}/${e.byte_length}`}:{ }),
    'Content-Disposition':`inline; filename="evidence-${e.id}.${e.media_type==='photo'?'jpg':e.mime_type.split('/')[1]}"`,
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; media-src 'self'; img-src 'self'; sandbox"}});
}
async function sortout(a:Actor,b:Record<string,unknown>) {
  ensure(uuid(b.id),'id','Invalid sort-out ID');
  const wo=text(b.workOrderId,100), context=await workOrder(wo);
  const m=sortoutMeasurement(b.gross,b.tare,b.unit,b.measurementConfirmed);
  const reason=text(b.reason ?? '',1000), note=text(b.note ?? ''), supplier=text(b.supplier ?? '',200), lot=text(b.supplierLot ?? '',200), location=text(b.location ?? '',200);
  const ids=b.evidenceIds || []; ensure(Array.isArray(ids) && ids.length<=50 && ids.every(uuid),'evidence','Invalid evidence links');
  const test=b.isTest===true || a.id.startsWith('ww-ai-verification-'); ensure(!test || MANAGERS.includes(a.role),'test_permission','Only managers may create test records',403);
  const values=[b.id,wo,a.id,supplier,lot,reason,location,m.gross,m.tare,m.net,m.unit,m.confirmed,disposition(reason+' '+note),ids,note,test];
  await transaction(async c=>{
    if(ids.length){const linked=await c.query("SELECT count(*)::int n FROM ww_ai_evidence WHERE id=ANY($1::uuid[]) AND entity_type='work_order' AND entity_id=$2 AND upload_status='uploaded' AND is_test=$3",[ids,wo,test]);ensure(linked.rows[0].n===new Set(ids).size,'evidence_context','Evidence must belong to this work order / La evidencia debe pertenecer a esta orden.');}
    const r=await c.query('INSERT INTO ww_ai_sortouts(id,work_order_id,actor_id,supplier,supplier_lot,reason,location,gross,tare,net,unit,measurement_confirmed,disposition,evidence_ids,note,is_test) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(id) DO NOTHING RETURNING id',values);
    if(r.rowCount){await c.query('UPDATE ww_ai_sortouts SET context_snapshot=$2 WHERE id=$1',[b.id,JSON.stringify(context)]);await audit(c,a,'sortout_recorded',String(b.id),{workOrder:wo,measurementConfirmed:m.confirmed,inventoryPosted:false});if(!test)await c.query("INSERT INTO ww_ai_outcomes(work_order_id,outcome,actor_id) VALUES($1,'recorded',$2) ON CONFLICT(work_order_id) DO UPDATE SET outcome='recorded',actor_id=$2,updated_at=now()",[wo,a.id]);}
    else {const e=(await c.query('SELECT * FROM ww_ai_sortouts WHERE id=$1',[b.id])).rows[0];ensure(e.actor_id===a.id && e.work_order_id===wo && e.reason===reason && e.note===note && e.supplier===supplier && e.supplier_lot===lot && e.location===location && e.is_test===test && e.unit===m.unit && e.measurement_confirmed===m.confirmed && JSON.stringify(e.evidence_ids)===JSON.stringify(ids) && (e.gross===null?m.gross===null:Number(e.gross)===m.gross) && (e.tare===null?m.tare===null:Number(e.tare)===m.tare) && (e.net===null?m.net===null:Number(e.net)===m.net),'conflict','A different record already uses this ID / Este ID ya pertenece a otro registro.',409);}
  });
  return json({id:b.id,measurement:m,disposition:disposition(reason+' '+note),inventoryPosted:false});
}
async function outcome(a:Actor,b:Record<string,unknown>) {
  ensure(!a.id.startsWith('ww-ai-verification-'),'test_outcome','Verification accounts cannot change real reconciliation outcomes',403);
  const wo=text(b.workOrderId,100); await workOrder(wo);
  ensure(['none','pending'].includes(String(b.outcome)),'outcome','Invalid outcome');
  await transaction(async c=>{
    const n=await c.query('SELECT count(*)::int n FROM ww_ai_sortouts WHERE work_order_id=$1 AND NOT is_test',[wo]);
    ensure(b.outcome!=='none' || n.rows[0].n===0,'sortout_exists','Sort-out records already exist. Review them / Ya hay registros de material separado. Revísalos.',409);
    await c.query('INSERT INTO ww_ai_outcomes(work_order_id,outcome,actor_id) VALUES($1,$2,$3) ON CONFLICT(work_order_id) DO UPDATE SET outcome=$2,actor_id=$3,updated_at=now()',[wo,b.outcome,a.id]);
    await audit(c,a,'sortout_outcome',wo,{outcome:b.outcome});
  }); return json({outcome:b.outcome,inventoryPosted:false});
}
async function report(a:Actor,url:URL) {
  ensure(MANAGERS.includes(a.role),'manager','Manager access required / Se requiere acceso de gerencia.',403);
  const day=url.searchParams.get('date') || new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  ensure(/^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)),'date','Invalid date');
  const result=await pool().query("SELECT e.id,e.entity_type,e.entity_id,e.media_type,e.note,e.transcript,e.management_translation,e.summary,e.analysis,e.context_snapshot,e.processing_status,e.created_at,u.name as uploader FROM ww_ai_evidence e JOIN \"User\" u ON u.id=e.uploader_id WHERE (e.created_at AT TIME ZONE 'America/New_York')::date=$1 AND NOT e.is_test AND e.upload_status='uploaded' ORDER BY e.created_at",[day]);
  const so=await pool().query("SELECT s.*,u.name as actor FROM ww_ai_sortouts s JOIN \"User\" u ON u.id=s.actor_id WHERE (s.created_at AT TIME ZONE 'America/New_York')::date=$1 AND NOT s.is_test ORDER BY created_at",[day]);
  const window=easternDay(day);
  const ledger=await opsRead('production_ledger','select=*&created_at=gte.'+window.start+'&created_at=lt.'+window.end+'&order=created_at.asc&limit=1000');
  const ids=[...new Set([...ledger.map((r:{work_order_id?:string})=>r.work_order_id),...result.rows.filter(r=>r.entity_type==='work_order').map(r=>r.entity_id),...so.rows.map(r=>r.work_order_id)].filter(Boolean))].slice(0,100);
  const workOrders=await Promise.all(ids.map(id=>workOrder(String(id))));
  const body={date:day,timeZone:'America/New_York',generatedAt:new Date().toISOString(),evidence:result.rows,sortouts:so.rows,
    productionLedger:ledger,workOrders,sourceCoverage:{productionLedger:ledger.length<1000?'bounded_day':'truncated_at_1000',evidence:'complete_for_day',workOrderDetails:'first_100_referenced'},
    supplierSortoutRates:null,rateNote:'Measured processed weight is not recorded. No sort-out percentage can be calculated.',
    inventoryPosted:false,emailDelivery:'managed_by_scheduled_gmail_delivery'};
  await pool().query('INSERT INTO ww_ai_reports(report_date,report,generated_by) VALUES($1,$2,$3) ON CONFLICT(report_date) DO UPDATE SET report=$2,generated_by=$3,generated_at=now()',[day,JSON.stringify(body),a.id]);
  return json(body);
}
async function sortoutLedger(a:Actor,url:URL) {
  ensure(MANAGERS.includes(a.role),'manager','Manager access required / Se requiere acceso de gerencia.',403);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const from=url.searchParams.get('from') || new Date(Date.parse(today+'T12:00:00Z')-30*86400000).toISOString().slice(0,10),to=url.searchParams.get('to') || today;
  easternDay(from);easternDay(to);ensure(from<=to,'date_range','Choose an ordered date range / Elige un intervalo de fechas válido.');
  const query=text(url.searchParams.get('q') || '',200).trim(),term=query?'%'+query+'%':'';
  const rows=await pool().query(`SELECT s.*,u.name AS actor FROM ww_ai_sortouts s JOIN "User" u ON u.id=s.actor_id
    WHERE NOT s.is_test AND (s.created_at AT TIME ZONE 'America/New_York')::date BETWEEN $1::date AND $2::date
    AND ($3='' OR concat_ws(' ',s.work_order_id,s.context_snapshot->>'workOrderId',s.context_snapshot->>'sku',s.context_snapshot->>'product',s.supplier,s.supplier_lot,s.reason,s.location,s.disposition,s.net::text,s.unit,s.note) ILIKE $3)
    ORDER BY s.created_at DESC LIMIT 201`,[from,to,term]);
  return json({from,to,query,sortouts:rows.rows.slice(0,200),truncated:rows.rows.length>200,inventoryPosted:false});
}
async function frame(a:Actor,b:Record<string,unknown>) {
  const e=await evidenceRecord(b.id);
  ensure(e.uploader_id===a.id && ['video','photo'].includes(e.media_type),'frame_owner','Visual analysis not available / Análisis visual no disponible.',403);
  const seq=Number(b.seq);
  ensure(Number.isInteger(seq) && seq>=0 && seq<=2 && typeof b.data==='string' && b.data.length<=614400 && /^[A-Za-z0-9+/]*={0,2}$/.test(b.data),'frame','Invalid video frame');
  const bytes=Buffer.from(b.data,'base64'),hash=digest(bytes);
  ensure(bytes.length<=460800 && validMedia('photo','image/jpeg',bytes),'frame_type','Unsupported video frame');
  await transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(20261214)');
    const locked=await c.query('SELECT processing_status FROM ww_ai_evidence WHERE id=$1 FOR UPDATE',[e.id]);
    const prior=await c.query('SELECT sha256 FROM ww_ai_frames WHERE evidence_id=$1 AND seq=$2',[e.id,seq]);
    if(prior.rows.length){ensure(prior.rows[0].sha256===hash,'conflict','Frame retry contains different bytes',409);return;}
    ensure(locked.rows[0].processing_status!=='processing','processing','Review is in progress. Retry the additional image / La revisión está en curso. Reintenta la imagen adicional.',409);
    const usage=await c.query('SELECT (SELECT coalesce(sum(byte_length),0) FROM ww_ai_evidence)+(SELECT coalesce(sum(octet_length(data)),0) FROM ww_ai_frames) AS bytes');
    ensure(Number(usage.rows[0].bytes)+bytes.length<=Number(process.env.WW_AI_STORAGE_BUDGET_BYTES || 262144000),'storage_budget','Video is retained. Additional analysis storage is full / El video se conserva. No hay espacio para análisis adicional.',507);
    await c.query('INSERT INTO ww_ai_frames(evidence_id,seq,data,sha256) VALUES($1,$2,$3,$4)',[e.id,seq,bytes,hash]);
    await c.query("UPDATE ww_ai_evidence SET processing_status='pending' WHERE id=$1 AND processing_status='complete'",[e.id]);
  });return json({received:true,id:e.id,seq});
}
async function reserveModelJob(a:Pick<Actor,'id'>,operation:string,id:string) {
  return transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(20261215)');
    const n=await c.query("SELECT count(*)::int AS total,count(*) FILTER(WHERE actor_id=$1)::int AS actor FROM ww_ai_model_usage WHERE created_at>now()-interval '24 hours'",[a.id]);
    ensure(n.rows[0].total<Number(process.env.WW_AI_DAILY_JOB_LIMIT || 1000) && n.rows[0].actor<150,'ai_daily_limit','The daily processing limit was reached. Evidence is saved; ask a manager / Se alcanzó el límite diario. La evidencia está guardada; avisa a gerencia.',429);
    const r=await c.query('INSERT INTO ww_ai_model_usage(actor_id,operation,entity_id) VALUES($1,$2,$3) RETURNING id',[a.id,operation,id]);return r.rows[0].id;
  });
}
// Server-library entry only. Native Task preparation authorizes its source first.
// Reuse the existing global/per-actor reservation and usage ledger unchanged.
export async function runTaskDraftModelJob<T extends {usage:unknown}>(actorId:string,sourceId:string,work:()=>Promise<T>):Promise<T>{
  const job=await reserveModelJob({id:actorId},'task_draft',sourceId);
  try{
    const result=await work();
    await pool().query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify(result.usage||{})]);
    return result;
  }catch(error){
    await pool().query("UPDATE ww_ai_model_usage SET status='failed',completed_at=now() WHERE id=$1",[job]);
    throw error;
  }
}
async function modelContext(type:string,id:string,isTest:boolean) {
  const current=await entity(type,id);
  if(isInventorySession(type,id)){
    const [finished,raw]=await Promise.all([opsRead('skus','select=code,name,container&order=code&limit=1000'),opsRead('raw_materials','select=id,name,unit_type&order=name&limit=1000')]);
    return {current,inventoryCountCatalog:{finished,raw},inventoryPosting:'approval_required',actionsEnabled:[]};
  }
  const [orders,skus,observations]=await Promise.all([
    opsRead('work_orders','select=id,wo_id,type,sku_id,qty,qty_done,status,needby,assign,channel&type=eq.production&status=not.in.(done,cancelled)&order=sort_order.asc,created_at.asc&limit=50'),
    opsRead('skus','select=id,code,name,container&order=code&limit=1000'),
    pool().query("SELECT id,note,transcript,summary,analysis,context_snapshot,created_at FROM ww_ai_evidence WHERE entity_type=$1 AND entity_id=$2 AND upload_status='uploaded' AND is_test=$3 ORDER BY created_at DESC LIMIT 12",[type,id,isTest])
  ]);
  return {current,openWorkOrders:orders.map((w:Record<string,unknown>)=>{
    const s=skus.find((s:{id:string})=>s.id===w.sku_id) || {};
    return {...w,sku:s.code || w.sku_id,product:s.name || null,packaging:s.container || null};
  }),recentEvidence:observations.rows,sourceCoverage:{openWorkOrders:orders.length<50?'open_production_queue':'first_50_production_only',productCatalog:skus.length<1000?'current_read':'first_1000_only'},sourceRetrievedAt:new Date().toISOString(),inventoryPosting:'not_posted_by_assistant',actionsEnabled:[]};
}
async function processEvidence(a:Actor,b:Record<string,unknown>) {
  const e=await evidenceRecord(b.id);
  ensure(e.upload_status==='uploaded','not_uploaded','Wait for upload completion / Espera a que termine la carga.',409);
  ensure(e.uploader_id===a.id || MANAGERS.includes(a.role),'processor','Only the uploader or a manager may retry processing / Solo quien cargó la evidencia o gerencia puede reintentar.',403);
  const voiceReservation=(await pool().query("SELECT entity_id FROM ww_ai_audit WHERE action='voice_request_reserved' AND details->>'evidenceId'=$1 ORDER BY id ASC LIMIT 1",[e.id])).rows[0];
  if(voiceReservation){
    const canonical=(await pool().query("SELECT details FROM ww_ai_audit WHERE action='voice_request_transcribed' AND entity_id=$1 ORDER BY id ASC LIMIT 1",[voiceReservation.entity_id])).rows[0]?.details;
    ensure(canonical&&canonical.sourceHash===e.sha256&&digest(canonical.message)===canonical.transcriptHash,'voice_request_pending','Original recording saved. Its spoken request is pending or cancelled; archive processing cannot execute or restart it.',409);
    return json({id:e.id,analysis:null,transcript:canonical.message,complete:true,inventoryPosted:false});
  }
  let liveArchive=await liveEvidenceArchive((sql,args)=>pool().query(sql,args),e);
  const refreshLiveArchive=!!liveArchive && e.analysis?.liveConversation?.fingerprint!==liveArchive.fingerprint;
  if(e.processing_status==='complete' && !e.processing_error && !refreshLiveArchive)return json({id:e.id,analysis:e.analysis,transcript:e.transcript,complete:true});
  ensure(aiConfigured(),'ai_not_configured','Transcription is not configured. The original is saved / La transcripción no está configurada. El original está guardado.',503);
  const claimed=await pool().query("UPDATE ww_ai_evidence SET processing_status='processing',processing_started_at=now(),processing_error=null WHERE id=$1 AND (processing_status<>'complete' OR processing_error IS NOT NULL OR $2::boolean) AND (processing_status<>'processing' OR processing_started_at<now()-interval '2 minutes') RETURNING id",[e.id,refreshLiveArchive]);
  ensure(claimed.rows.length,'processing','Processing is already in progress / El procesamiento ya está en curso.',409);
  let job:string | number | undefined;
  try{
    job=await reserveModelJob(a,'evidence',e.id);
    const deadline=Date.now()+48000;
    const frames=await pool().query('SELECT data FROM ww_ai_frames WHERE evidence_id=$1 ORDER BY seq',[e.id]);
    const images:string[]=frames.rows.map(r=>'data:image/jpeg;base64,'+r.data.toString('base64'));
    let original=e.transcript || e.note || '', warning:string|null=null;
    if(['audio','video'].includes(e.media_type) && !e.transcript){
      try{
        const name=/mp4|m4a|quicktime/.test(e.mime_type)?'recording.mp4':e.mime_type.includes('wav')?'recording.wav':e.mime_type.includes('mpeg')?'recording.mp3':e.mime_type.includes('ogg')?'recording.ogg':'recording.webm';
        original=await transcribe(await originalBytes(e.id),e.mime_type,name,deadline);
        await pool().query('UPDATE ww_ai_evidence SET transcript=$2 WHERE id=$1 AND transcript IS NULL',[e.id,original]);
      }catch(err){if(e.media_type!=='video' || !images.length)throw err;warning='Audio transcription unavailable; selected video frames analyzed / Audio no transcrito; se analizaron imágenes seleccionadas del video.';}
    }
    if(e.media_type==='photo'){
      if(['image/jpeg','image/png','image/webp'].includes(e.mime_type))images.push('data:'+e.mime_type+';base64,'+(await originalBytes(e.id)).toString('base64'));
      else ensure(images.length,'image_format','The original photo is saved. This image format needs conversion for AI review / La foto original está guardada. Este formato requiere conversión para revisión de IA.',422);
    }
    // Transcription can outlast provider closure; use the latest retained history before summarizing.
    if(liveArchive)liveArchive=await liveEvidenceArchive((sql,args)=>pool().query(sql,args),e);
    const context=liveArchive?{liveConversation:liveArchiveModelContext(liveArchive)}:await modelContext(e.entity_type,e.entity_id,e.is_test);
    const language=b.language==='es'?'es':b.language==='en'?'en':a.preferredLang==='ES'?'es':'en';
    const result=await analyzeEvidence({...context,capturedContext:e.context_snapshot,videoAudioWarning:warning},original,images,language,deadline);
    // Canonical backend history is server-owned metadata, never model-authored original speech.
    if(liveArchive)Object.assign(result.analysis,{liveConversation:liveArchive});
    await transaction(async c=>{
      await c.query("UPDATE ww_ai_evidence SET processing_status='complete',detected_language=$2,management_translation=$3,summary=$4,analysis=$5,processing_error=$6 WHERE id=$1",[e.id,result.analysis.language,result.analysis.managementTranslation,result.analysis.summary,JSON.stringify(result.analysis),warning]);
      await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify(result.usage || {})]);
      await audit(c,a,'evidence_interpreted',e.id,{quantityMentions:result.analysis.quantities.length,inventoryPosted:false,safetyConcern:result.analysis.safetyConcern});
    });
    return json({id:e.id,analysis:result.analysis,transcript:e.media_type==='note'?null:original,reply:result.analysis.employeeReply,inventoryPosted:false});
  }catch(err){
    const code=err instanceof ApiError?err.code:'processing_failed';
    await pool().query("UPDATE ww_ai_evidence SET processing_status='failed',processing_error=$2 WHERE id=$1",[e.id,code]);
    if(job)await pool().query("UPDATE ww_ai_model_usage SET status=$2,completed_at=now() WHERE id=$1",[job,code]);
    throw err;
  }
}
async function chatHistory(a:Actor,url:URL) {
  const type=url.searchParams.get('entityType') || 'general', id=url.searchParams.get('entityId') || 'warehouse';
  await entity(type,id);
  const r=await pool().query("SELECT id,message,reply,state,created_at,is_test FROM ww_ai_chat_requests WHERE actor_id=$1 AND entity_type=$2 AND entity_id=$3 ORDER BY created_at DESC LIMIT 30",[a.id,type,id]);
  return json({messages:r.rows.reverse()});
}
const TYPED_COPY_EXECUTION_ENABLED=true;
const typedCopyDispatchEnabled=()=>TYPED_COPY_EXECUTION_ENABLED&&process.env.WW_AI_TYPED_COPY_DISABLED!=='1';
async function previewCopyIntent(a:Actor,b:Record<string,unknown>,spokenDigits=false){
  ensure(MANAGERS.includes(a.role)&&b.isTest===true,'copy_preview','Manager test preview required.',403);
  ensure(uuid(b.id),'request_id','Invalid preview ID');
  const message=text(b.message,12000);
  ensure(message.trim(),'empty','Supply a preview message.');
  const job=await reserveModelJob(a,'assist',String(b.id));
  try{
    const plan=await classifyCurrentCopyRequest(message,b.language==='es'?'es':'en',Date.now()+40000,{spokenDigits});
    await transaction(async c=>{
      await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({copyIntentPreview:true})]);
      await audit(c,a,'shipping_copy_intent_previewed',String(b.id),{decision:plan.decision,reason:plan.reason,orderId:plan.orderId,isTest:true,executionEnabled:false});
    });
    return json({plan,executionEnabled:false,printQueued:false,postagePurchased:false,physicalPrintVerified:false});
  }catch(e){await pool().query("UPDATE ww_ai_model_usage SET status='failed',completed_at=now() WHERE id=$1",[job]);throw e;}
}
async function typedCopySource(a:Actor,b:Record<string,unknown>,req:Request){
  ensure(uuid(b.id),'request_id','Invalid original request ID');
  ensure(b.isTest===false&&!/^ww-ai-verification-/i.test(a.id),'shipping_copy_source','An original non-test request is required.',403);
  const type=text(b.entityType,20),id=text(b.entityId,100),requestId=String(b.id),language=b.language==='es'?'es':'en';
  const token=(req.headers.get('cookie')||'').match(/(?:^|;\s*)ww_ai_session=([a-f0-9]{64})(?:;|$)/)?.[1]||'';
  const source=(await pool().query(`SELECT c.actor_id,c.entity_type,c.entity_id,c.is_test,c.message,c.state,
    EXISTS(SELECT 1 FROM ww_ai_shipping_copy_authorizations g WHERE g.request_id=c.id AND g.actor_id=c.actor_id) AS has_copy_authorization,
    (SELECT a.details FROM ww_ai_audit a WHERE a.action='assist_caller_bound' AND a.actor_id=c.actor_id AND a.entity_id=c.id::text ORDER BY a.created_at ASC,a.id ASC LIMIT 1) AS caller_scope
    FROM ww_ai_chat_requests c WHERE c.id=$1`,[requestId])).rows[0];
  ensure(source&&source.actor_id===a.id&&source.entity_type===type&&source.entity_id===id&&source.is_test===false&&
    source.caller_scope?.mode==='copy_capable'&&!source.caller_scope.voiceSource&&source.caller_scope.sessionHash===digest(token),
    'caller_conflict','Use the original request, employee and browser session to check its status.',409);
  return {type,id,requestId,language,source,sessionHash:digest(token)};
}
async function verifyTypedCopyReference(a:Actor,b:Record<string,unknown>,req:Request){
  const {requestId,source}=await typedCopySource(a,b,req);
  ensure(text(b.message,12000).trim()===source.message&&JSON.stringify(copyRoute(b.shippingRoute))===JSON.stringify(copyRoute(source.caller_scope.shippingRoute)),
    'caller_conflict','This saved reference does not match its original text and print destination.',409);
  return json({id:requestId,referenceVerified:true,statusControl:source.has_copy_authorization===true||source.state!=='complete'});
}
async function typedCopyStatus(a:Actor,b:Record<string,unknown>,req:Request,statusDeadline?:number){
  const {type,id,requestId,language,sessionHash}=await typedCopySource(a,b,req);
  const actions=copyActions({database:{query:(sql,args)=>pool().query(sql,args)},transaction:run=>transaction(c=>run({query:(sql,args)=>c.query(sql,args)})),secret:()=>process.env.SESSION_SECRET});
  const recovered=await actions.recover(requestId,a.id,sessionHash,language,Math.min(Date.now()+25000,statusDeadline??Infinity));
  if(!recovered)return json({id:requestId,reply:language==='es'?'No se pudo verificar el resultado de la solicitud original. Esta consulta no volvio a enviarla.':'The original request outcome could not be verified. This check did not submit it again.',inventoryPosted:false,shippingPreflights:[],shippingCopy:{version:1,status:'unknown',requestId,orderId:null,station:null,postagePurchased:false,physicalPrintVerified:false,reconciled:true}});
  await transaction(async c=>{
    // This is a receipt update only: preserve the original processing/retry
    // state, timestamps, text, evidence, model usage, grant and dispatch attempt.
    await c.query('UPDATE ww_ai_chat_requests SET reply=$2 WHERE id=$1 AND actor_id=$3',[requestId,recovered.reply,a.id]);
    await audit(c,a,'employee_assisted',requestId,{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],shippingCopy:recovered.shippingCopy,answerMode:'typed_copy_status'});
  });
  return json({id:requestId,...recovered,inventoryPosted:false,shippingPreflights:[]});
}
async function verifyRetainedNativeSource(a:Actor,req:Request,type:string,id:string,candidate:ResumeCandidate,requireCopyGrant:boolean){
  if(candidate.kind==='typed'){
    const source=await typedCopySource(a,{id:candidate.requestId,entityType:type,entityId:id,isTest:false},req);
    return (!requireCopyGrant||source.source.has_copy_authorization===true)&&source.source.message===candidate.message&&
      JSON.stringify(source.source.caller_scope)===JSON.stringify(candidate.scope);
  }
  const original=await recordedVoice(a).read({requestId:candidate.requestId,actorId:a.id,sessionHash:aiSessionHash(req)});
  const source=candidate.scope.voiceSource as Record<string,unknown>;
  return original.binding.entityType===type&&original.binding.entityId===id&&!original.binding.isTest&&original.state==='complete'&&
    original.message===candidate.message&&original.binding.evidenceId===source.evidenceId&&original.sourceHash===source.sourceHash&&
    original.transcriptHash===source.transcriptHash&&(original.binding.targetOrderId??null)===(source.targetOrderId??null)&&
    JSON.stringify(copyRoute(original.binding.route))===JSON.stringify(copyRoute(candidate.scope.shippingRoute));
}
async function actorSavedCopyWork(a:Actor,b:Record<string,unknown>,req:Request,deadline:number,voiceAskedAt?:string){
  const type=text(b.entityType,20),id=text(b.entityId,100),sessionHash=aiSessionHash(req);
  const input={actorId:a.id,sessionHash,entityType:type,entityId:id,currentRequestId:String(b.id),
    isTest:b.isTest===true||/^ww-ai-verification-/i.test(a.id),language:b.language==='es'?'es' as const:'en' as const,deadline,voiceAskedAt};
  const originals=await readSavedCopyWork(input,{
    query:(sql,args)=>pool().query(sql,args),authorize:candidate=>verifyRetainedNativeSource(a,req,type,id,candidate,true)
  });
  const followups=await readStatusFollowups(input,{
    query:(sql,args)=>pool().query(sql,args),
    authorizeQuestion:source=>verifyRetainedNativeSource(a,req,type,id,source,false),
    authorizeOriginal:source=>verifyRetainedNativeSource(a,req,type,id,source,true)
  });
  return {reply:originals.reply+'\n\n'+followups.reply,workResume:{...originals.workResume,statusFollowups:followups.statusFollowups}};
}
async function actorSelectedSavedCopyStatus(a:Actor,b:Record<string,unknown>,req:Request,selection:NonNullable<ReturnType<typeof resumeStatusSelection>>,deadline:number,voiceAskedAt?:string){
  const type=text(b.entityType,20),id=text(b.entityId,100);
  return readSelectedSavedCopyStatus({actorId:a.id,sessionHash:aiSessionHash(req),entityType:type,entityId:id,currentRequestId:String(b.id),
    isTest:b.isTest===true||/^ww-ai-verification-/i.test(a.id),language:b.language==='es'?'es':'en',deadline,selection,voiceAskedAt},{
    query:(sql,args)=>pool().query(sql,args),
    authorizeResume:source=>verifyRetainedNativeSource(a,req,type,id,source,false),
    typed:(body,limit)=>typedCopyStatus(a,body,req,limit),
    voice:(body,limit)=>voiceRequest(a,body,req,'voice-status',limit)
  });
}
async function actorNaturalSavedCopyStatus(a:Actor,b:Record<string,unknown>,req:Request,message:string,deadline:number,voiceAskedAt?:string){
  const type=text(b.entityType,20),id=text(b.entityId,100);
  return readNaturalSavedCopyStatus({actorId:a.id,sessionHash:aiSessionHash(req),entityType:type,entityId:id,currentRequestId:String(b.id),
    isTest:b.isTest===true||/^ww-ai-verification-/i.test(a.id),language:b.language==='es'?'es':'en',deadline,message,voiceAskedAt},{
    query:(sql,args)=>pool().query(sql,args),authorizeResume:source=>verifyRetainedNativeSource(a,req,type,id,source,false),
    authorizeOriginal:source=>verifyRetainedNativeSource(a,req,type,id,source,true),
    typed:(body,limit)=>typedCopyStatus(a,body,req,limit),voice:(body,limit)=>voiceRequest(a,body,req,'voice-status',limit),
    interpret:async(list,limit)=>{
      let job:string|undefined;
      try{
        if(limit-Date.now()<=1500)return null;
        job=await reserveModelJob(a,'saved_copy_reference',String(b.id));
        const result=await proposeOlderSavedCopy(message,b.language==='es'?'es':'en',list,limit);
        await pool().query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({model:result.usage,accepted:result.accepted})]);
        return result.ordinal;
      }catch{
        if(job)await pool().query("UPDATE ww_ai_model_usage SET status='failed',completed_at=now() WHERE id=$1",[job]);
        return null;
      }
    }
  });
}
const VOICE_COPY_EXECUTION_ENABLED=true;
const voiceCopyDispatchEnabled=()=>VOICE_COPY_EXECUTION_ENABLED&&typedCopyDispatchEnabled()&&process.env.WW_AI_VOICE_COPY_DISABLED!=='1';
type VoiceSource={evidenceId:string;sourceHash:string;transcriptHash:string;targetOrderId:string|null};
type CopyCaller={allowShippingCopy:boolean;sessionHash:string;authorizeBrief?:()=>Promise<boolean>;authorizeRetained?:(source:ResumeCandidate)=>Promise<boolean>;voiceAskedAt?:string;voiceSource?:VoiceSource;dispatchAuthority?:boolean;deadline?:number;readPriorCopyStatus?:(deadline:number)=>Promise<OriginalCopyStatusAnswer>;readSavedWork?:(deadline:number)=>Promise<SavedWorkResume>;readSelectedSavedStatus?:(selection:NonNullable<ReturnType<typeof resumeStatusSelection>>,deadline:number)=>Promise<OriginalCopyStatusAnswer>;readNaturalSavedStatus?:(message:string,deadline:number)=>Promise<OriginalCopyStatusAnswer>};
async function assist(a:Actor,b:Record<string,unknown>,caller:CopyCaller={allowShippingCopy:false,sessionHash:''}) {
  ensure(uuid(b.id),'request_id','Invalid question ID');
  const type=text(b.entityType,20),id=text(b.entityId,100),rawMessage=text(b.message,12000),message=caller.voiceSource?rawMessage:rawMessage.trim();
  ensure(message.trim(),'empty','Ask a question / Haz una pregunta.');
  const isTest=b.isTest===true || /^ww-ai-verification-/i.test(a.id);
  ensure(!isTest || MANAGERS.includes(a.role),'test_permission','Manager access required for test questions',403);
  const voice=!!caller.voiceSource;
  const enabled=caller.allowShippingCopy&&!isTest,dispatchEnabled=voice?voiceCopyDispatchEnabled():typedCopyDispatchEnabled(),route=enabled?copyRoute(b.shippingRoute):null;
  const scope={mode:voice?(enabled?'voice_copy_capable':'voice_read_only'):(enabled?'copy_capable':'read_only'),shippingRoute:route,sessionHash:voice||enabled?caller.sessionHash:null,...(voice?{voiceSource:caller.voiceSource}:{})};
  ensure(type==='general'||type==='work_order','entity','Invalid context / Contexto inválido.');
  const claimed=await transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(20261214)');
    if(!caller.voiceSource){
      const reserved=await c.query("SELECT id FROM ww_ai_audit WHERE action='voice_request_reserved' AND entity_id=$1 LIMIT 1",[b.id]);
      ensure(!reserved.rows.length,'voice_source','This question ID belongs to its original spoken request.',409);
    }
    const inserted=await c.query('INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,is_test) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING RETURNING id',[b.id,a.id,type,id,message,isTest]);
    const prior=(await c.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1 FOR UPDATE',[b.id])).rows[0];
    ensure(prior&&prior.actor_id===a.id&&prior.entity_type===type&&prior.entity_id===id&&prior.message===message&&prior.is_test===isTest,'conflict','Question ID already used',409);
    let dispatchAuthority=enabled&&dispatchEnabled&&caller.dispatchAuthority!==false;
    if(inserted.rows.length)await audit(c,a,'assist_caller_bound',String(b.id),{...scope,dispatchAuthority});
    else{
      const saved=(await c.query("SELECT details FROM ww_ai_audit WHERE action='assist_caller_bound' AND actor_id=$1 AND entity_id=$2 ORDER BY created_at ASC LIMIT 1",[a.id,b.id])).rows[0]?.details||{mode:'read_only',shippingRoute:null};
      ensure(saved.mode===scope.mode&&(saved.sessionHash??null)===scope.sessionHash&&JSON.stringify(saved.voiceSource?{evidenceId:saved.voiceSource.evidenceId,sourceHash:saved.voiceSource.sourceHash,transcriptHash:saved.voiceSource.transcriptHash,targetOrderId:saved.voiceSource.targetOrderId??null}:null)===JSON.stringify(caller.voiceSource??null)&&JSON.stringify(copyRoute(saved.shippingRoute))===JSON.stringify(route),'caller_conflict','This request belongs to its original read-only or print destination context. Start a new message / Inicia un mensaje nuevo.',409);
      dispatchAuthority=saved.dispatchAuthority===true;
      if(prior.state==='complete')return {reply:prior.reply,dispatchAuthority,requestedAt:new Date(prior.created_at).toISOString()};
      ensure(prior.state==='failed'||new Date(prior.updated_at).getTime()<Date.now()-120000,'processing','Your question is already processing / Tu pregunta ya se está procesando.',409);
      await c.query("UPDATE ww_ai_chat_requests SET state='pending',updated_at=now() WHERE id=$1",[b.id]);
    }
    return {reply:null,dispatchAuthority,requestedAt:new Date(prior.created_at).toISOString()};
  });
  const deadline=Math.min(Date.now()+45000,caller.deadline??Infinity),language=b.language==='es'?'es':'en';
  let job:string | number | undefined;
  const actions=copyActions({database:{query:(sql,args)=>pool().query(sql,args)},transaction:run=>transaction(c=>run({query:(sql,args)=>c.query(sql,args)})),secret:()=>process.env.SESSION_SECRET});
  async function finishCopy(result:{reply:string;shippingCopy:unknown}){
    await transaction(async c=>{
      await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,result.reply]);
      if(job)await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({currentCopyIntent:true})]);
      await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],shippingCopy:result.shippingCopy});
    });
    return json({...result,inventoryPosted:false,shippingPreflights:[]});
  }
  async function finishVoicePreview(plan:Awaited<ReturnType<typeof classifyCurrentCopyRequest>>){
    const es=language==='es';
    const target=caller.voiceSource?.targetOrderId;
    const needsTarget=plan.decision==='execute'&&(!target||target!==plan.orderId);
    const reply=needsTarget?(es?'Escribe el pedido exacto de TikTok junto al destino de impresión y graba la solicitud de nuevo. El número hablado debe coincidir. No se envió ninguna impresión.':'Enter the exact TikTok order beside the print destination, then record the request again. The spoken number must match. No print was sent.'):
      plan.decision==='clarify'?copyReply('reference_required',null,null,language):
      isTest&&plan.decision==='execute'?(es?'Grabación de prueba entendida: copia existente de TikTok para el pedido '+plan.orderId+'. No se envió ninguna impresión ni se compró franqueo.':'Test recording understood: existing TikTok copy for order '+plan.orderId+'. No print was sent or postage purchased.'):
      es?'La grabación se conserva sin enviar ninguna impresión ni comprar franqueo.':'The recording is retained without sending a print or purchasing postage.';
    const voiceCopyPreview={plan,executionEnabled:false};
    await transaction(async c=>{
      await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,reply]);
      if(job)await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({voiceCopyPreview:true})]);
      await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],voiceCopyPreview});
    });
    return json({reply,inventoryPosted:false,shippingPreflights:[],voiceCopyPreview});
  }
  try{
    if(enabled){
      // Existing authorizations always reconcile by status before any new model,
      // source lookup or dispatch. A failed final reply cannot resend a copy.
      const recovered=await actions.recover(String(b.id),a.id,caller.sessionHash,language,deadline);
      if(recovered)return await finishCopy(recovered);
    }
    if(claimed.reply){
      const saved=(await pool().query("SELECT details FROM ww_ai_audit WHERE action='employee_assisted' AND entity_id=$1 AND actor_id=$2 AND details->>'entityType'=$3 AND details->>'entityId'=$4 ORDER BY created_at DESC LIMIT 1",[b.id,a.id,type,id])).rows[0]?.details;
      return json({reply:claimed.reply,inventoryPosted:false,shippingPreflights:Array.isArray(saved?.shippingPreflights)?saved.shippingPreflights:[],...(saved?.shippingCopy?{shippingCopy:saved.shippingCopy}:{}),...(saved?.voiceCopyPreview?{voiceCopyPreview:saved.voiceCopyPreview}:{}),...(saved?.originalCopyStatus?{originalCopyStatus:saved.originalCopyStatus}:{}),...(saved?.workResume?{workResume:saved.workResume}:{}),...(saved?.operationsBrief?{operationsBrief:saved.operationsBrief}:{}),...(saved?.orderBriefFollowup?{orderBriefFollowup:saved.orderBriefFollowup}:{})});
    }
    const briefDate=operationsBriefDateRequest(message);
    if(caller.readSavedWork&&caller.authorizeBrief&&briefDate){
      await entity(type,id);
      let requestedAt=claimed.requestedAt;
      if(voice){
        const anchors=await pool().query("SELECT r.created_at FROM ww_ai_audit r WHERE r.action='voice_request_reserved' AND r.actor_id=$1 AND r.entity_id=$2 AND r.details->>'sessionHash'=$3 AND r.details->>'entityType'=$4 AND r.details->>'entityId'=$5 AND r.details->>'createdAt'=$6 AND r.details->>'isTest'=$7 ORDER BY r.id ASC LIMIT 2",[a.id,String(b.id),caller.sessionHash,type,id,caller.voiceAskedAt,isTest?'true':'false']);
        ensure(anchors.rows.length===1,'voice_source','The original recorded request time could not be verified.',409);
        requestedAt=new Date(anchors.rows[0].created_at).toISOString();
      }
      const nativeInput={requestId:String(b.id),actorId:a.id,sessionHash:caller.sessionHash,entityType:type,entityId:id,isTest,
        sourceKind:voice?'recorded_voice' as const:'typed' as const,message,voiceAskedAt:caller.voiceAskedAt,language:language as 'en'|'es',deadline};
      const topicDependencies={query:(sql:string,args:unknown[])=>pool().query(sql,args),authorizeCurrent:caller.authorizeBrief,authorizeSource:caller.authorizeRetained!};
      const topic=briefDate.mode==='continuation'&&caller.authorizeRetained?await readOperationsBriefTopic(nativeInput,topicDependencies):null;
      const validTopic=briefDate.mode==='explicit'||topic?.status==='available';
      if(validTopic)job=await reserveModelJob(a,'assist',String(b.id));
      const authorize=async()=>{
        if(!await caller.authorizeBrief!())return false;
        if(briefDate.mode==='explicit')return true;
        if(topic?.status!=='available'||!caller.authorizeRetained)return false;
        const again=await readOperationsBriefTopic(nativeInput,topicDependencies);
        return again.status==='available'&&again.proof===topic.proof;
      };
      const result=await readOperationsBrief({requestId:String(b.id),actorId:a.id,sessionHash:caller.sessionHash,entityType:type,entityId:id,isTest,language,deadline,
        requestedAt,dateRequest:briefDate,...(topic?.status==='available'?{topic:topic.topic}:{})},{
        authorize,readOrders:snapshot=>customerOrderContext('How many TikTok orders today?',snapshot),readSavedWork:caller.readSavedWork
      });
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,result.reply]);
        if(job)await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({deterministicOperationsBrief:true,modelCalls:0})]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],operationsBrief:result.operationsBrief,answerMode:'operations_brief'});
      });
      return json({...result,inventoryPosted:false,shippingPreflights:[]});
    }
    if(caller.authorizeBrief&&caller.authorizeRetained&&briefOrderFollowupQuestion(message)){
      const result=await readBriefOrderFollowup({requestId:String(b.id),actorId:a.id,sessionHash:caller.sessionHash,entityType:type,entityId:id,isTest,
        sourceKind:voice?'recorded_voice':'typed',message,voiceAskedAt:caller.voiceAskedAt,language,deadline},{
        query:(sql,args)=>pool().query(sql,args),authorizeCurrent:caller.authorizeBrief,authorizeSource:caller.authorizeRetained
      });
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,result.reply]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],orderBriefFollowup:result.orderBriefFollowup,answerMode:'operations_brief_order_followup'});
      });
      return json({...result,inventoryPosted:false,shippingPreflights:[]});
    }
    const selection=resumeStatusSelection(message);
    if(caller.readSelectedSavedStatus&&selection){
      const result=await caller.readSelectedSavedStatus(selection,deadline);
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,result.reply]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],originalCopyStatus:result.originalCopyStatus,answerMode:'selected_saved_copy_status'});
      });
      return json({...result,inventoryPosted:false,shippingPreflights:[]});
    }
    if(caller.readNaturalSavedStatus&&naturalResumeStatusQuestion(message)){
      const result=await caller.readNaturalSavedStatus(message,deadline);
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,result.reply]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],originalCopyStatus:result.originalCopyStatus,answerMode:'natural_saved_copy_status'});
      });
      return json({...result,inventoryPosted:false,shippingPreflights:[]});
    }
    if(caller.readSavedWork&&workResumeQuestion(message)){
      const result=await caller.readSavedWork(deadline);
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,result.reply]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],workResume:result.workResume,answerMode:'saved_copy_work_resume'});
      });
      return json({...result,inventoryPosted:false,shippingPreflights:[]});
    }
    if(voice&&caller.readPriorCopyStatus&&originalCopyStatusQuestion(message)){
      const result=await caller.readPriorCopyStatus(deadline);
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,result.reply]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],originalCopyStatus:result.originalCopyStatus,answerMode:'recorded_original_copy_status'});
      });
      return json({...result,inventoryPosted:false,shippingPreflights:[]});
    }
    await entity(type,id);
    if(genericLabelRequest(message)){
      const reply=labelQuestion(language);
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,reply]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],answerMode:'label_clarification'});
      });
      return json({reply,inventoryPosted:false,shippingPreflights:[]});
    }
    if(personalWeeklyHoursIntent(message)){
      const hours=await readPersonalWeeklyHours({actorId:a.id,sessionHash:caller.sessionHash});
      const reply=personalHoursReply(hours,language);
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,reply]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,shippingPreflights:[],answerMode:'personal_weekly_hours',hoursStatus:hours.status,...(hours.status==='unavailable'?{hoursReason:hours.reason}:{})});
      });
      return json({reply,inventoryPosted:false,shippingPreflights:[]});
    }
    job=await reserveModelJob(a,'assist',String(b.id));
    const originalSku=parseExplicitTodayTikTokSku(message),followupTime=new Date();
    let orderFollowup:ReturnType<typeof resolveTodaySkuFollowup>=null;
    if(parseLiteralSkuFollowup(message)!==null){
      const prior=await pool().query<Record<string,unknown>>(`SELECT r.id,r.actor_id,r.entity_type,r.entity_id,r.message,r.is_test,r.state,r.created_at,
        (SELECT current_turn.created_at FROM ww_ai_chat_requests current_turn WHERE current_turn.id=$5) AS current_created_at,
        (SELECT a.details->>'answerMode' FROM ww_ai_audit a WHERE a.action='employee_assisted' AND a.actor_id=r.actor_id AND a.entity_id=r.id::text ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS answer_mode
        FROM ww_ai_chat_requests r WHERE r.actor_id=$1 AND r.entity_type=$2 AND r.entity_id=$3 AND r.is_test=$4 AND r.id<>$5
        ORDER BY r.created_at DESC,r.id DESC LIMIT 2`,[a.id,type,id,isTest,b.id]);
      orderFollowup=resolveTodaySkuFollowup(message,{requestId:String(b.id),actorId:a.id,entityType:type,entityId:id,isTest},prior.rows,followupTime);
    }
    if(orderFollowup?.kind==='expired'){
      const reply=language==='es'
        ? 'La pregunta anterior era para el '+orderFollowup.date+'. Haz la pregunta completa para hoy con el TikTok SKU '+orderFollowup.skuId+'. No se consult\u00f3 ning\u00fan conteo.'
        : 'The earlier question was for '+orderFollowup.date+'. Ask the full question for today with TikTok SKU '+orderFollowup.skuId+'. No count was requested.';
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,reply]);
        await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({deterministicOrderFollowupClarification:true,providerCalls:0})]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,customerOrders:null,shippingPreflights:[],answerMode:'order_followup_clarification',orderFollowup});
      });
      return json({reply,inventoryPosted:false,shippingPreflights:[]});
    }
    const literalSku=orderFollowup?.kind==='count'?{kind:'literal' as const,skuId:orderFollowup.skuId}:originalSku;
    if(literalSku.kind==='literal'){
      const customerOrders=orderFollowup?.kind==='count'?await customerOrderContext('How many orders today for TikTok SKU '+literalSku.skuId+'?',followupTime):await customerOrderContext(message),es=language==='es',sku=literalSku.skuId;
      let reply=es
        ? 'No se pudo verificar el conteo de pedidos sincronizados para el SKU literal de TikTok '+sku+'. No hay un conteo verificado; esto no significa cero.'
        : 'The synced order count for literal TikTok SKU '+sku+' could not be verified. No verified count is available; this is not zero.';
      if(customerOrders?.available&&customerOrders.skuId===sku){
        const p=customerOrders,n=p.counts;
        if(n.allOrders===0){
          reply=es
            ? 'Ningún pedido de cliente sincronizado creado el '+p.date+' ('+p.timeZone+') coincidió con el SKU literal de TikTok '+sku+'. Fuente consultada: '+p.sourceQueriedAt+'. Esto no confirma que exista en el catálogo; no está verificada la cobertura actual de la sincronización. No se proporcionan cantidades de unidades.'
            : 'No synced customer orders created on '+p.date+' ('+p.timeZone+') matched literal TikTok SKU '+sku+'. Source checked at '+p.sourceQueriedAt+'. This does not confirm catalog existence; current marketplace sync completeness is unverified. Unit counts are not supplied.';
        }else{
          reply=es
            ? 'SKU literal de TikTok '+sku+': '+n.allOrders+' pedidos distintos de clientes creados el '+p.date+' ('+p.timeZone+') en la base sincronizada. '+n.notCancelledOrders+' tienen un estado registrado distinto de CANCELLED; '+n.cancelledOrders+' están cancelados y '+n.unknownStatusOrders+' no tienen estado registrado. El total incluye los cancelados y los que no tienen estado registrado. Fuente consultada: '+p.sourceQueriedAt+'. No está verificado que la sincronización incluya todos los pedidos actuales de TikTok. Son pedidos, no unidades.'
            : 'TikTok literal SKU '+sku+': '+n.allOrders+' distinct synced customer orders created on '+p.date+' ('+p.timeZone+'). '+n.notCancelledOrders+' have a recorded status other than CANCELLED; '+n.cancelledOrders+' are cancelled and '+n.unknownStatusOrders+' have no recorded status. The total includes cancelled orders and orders without a recorded status. Source checked at '+p.sourceQueriedAt+'. Current marketplace sync completeness is unverified. These are orders, not units.';
        }
      }
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,reply]);
        await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({deterministicLiteralSku:true,providerCalls:0})]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,customerOrders,shippingPreflights:[],answerMode:'literal_sku_counts',...(orderFollowup?.kind==='count'?{orderFollowup}:{})});
      });
      return json({reply,inventoryPosted:false,shippingPreflights:[]});
    }
    const todayScope=parseTodayOrderQuestionScope(message);
    const todayTotalQuestion=todayScope?.kind==='total';
    if(todayTotalQuestion){
      const customerOrders=await customerOrderContext(message),es=language==='es';
      let reply=es
        ? 'No se pudo verificar el total de pedidos de TikTok sin filtrar por producto en la base sincronizada. No hay un conteo verificado; esto no significa cero.'
        : 'The unfiltered synced TikTok order total could not be verified. No verified count is available; this is not zero.';
      if(customerOrders?.available&&customerOrders.skuId===null){
        const p=customerOrders,n=p.counts;
        if(n.allOrders===0){
          reply=es
            ? 'Total de pedidos de TikTok (sin filtrar por producto): 0 pedidos distintos de clientes creados el '+p.date+' ('+p.timeZone+') en la base sincronizada. El total incluye los pedidos cancelados y sin estado registrado; todos los grupos de estado tienen cero pedidos. Fuente consultada: '+p.sourceQueriedAt+'. No está verificada la cobertura actual de la sincronización. No se proporcionan cantidades de unidades.'
            : 'TikTok order total (no product filter): 0 distinct synced customer orders created on '+p.date+' ('+p.timeZone+'). The total includes cancelled orders and orders without a recorded status; all status buckets are zero. Source checked at '+p.sourceQueriedAt+'. Current marketplace sync completeness is unverified. Unit counts are not supplied.';
        }else{
          reply=es
            ? 'Total de pedidos de TikTok (sin filtrar por producto): '+n.allOrders+' pedidos distintos de clientes creados el '+p.date+' ('+p.timeZone+') en la base sincronizada. '+n.notCancelledOrders+' tienen un estado registrado distinto de CANCELLED; '+n.cancelledOrders+' están cancelados y '+n.unknownStatusOrders+' no tienen estado registrado. El total incluye los cancelados y los que no tienen estado registrado. Fuente consultada: '+p.sourceQueriedAt+'. No está verificado que la sincronización incluya todos los pedidos actuales de TikTok. Son pedidos, no unidades.'
            : 'TikTok order total (no product filter): '+n.allOrders+' distinct synced customer orders created on '+p.date+' ('+p.timeZone+'). '+n.notCancelledOrders+' have a recorded status other than CANCELLED; '+n.cancelledOrders+' are cancelled and '+n.unknownStatusOrders+' have no recorded status. The total includes cancelled orders and orders without a recorded status. Source checked at '+p.sourceQueriedAt+'. Current marketplace sync completeness is unverified. These are orders, not units.';
        }
      }
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,reply]);
        await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({deterministicTodayTotal:true,providerCalls:0})]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,customerOrders,shippingPreflights:[],answerMode:'today_total_counts'});
      });
      return json({reply,inventoryPosted:false,shippingPreflights:[]});
    }
    const opaqueProduct=literalSku.kind==='unfiltered'&&todayScope?.kind==='product'?todayScope.product:null;
    if(typeof opaqueProduct==='string'&&opaqueProduct.length>=1&&opaqueProduct.length<=200&&/\p{L}/u.test(opaqueProduct)&&
      opaqueProduct===opaqueProduct.trim()&&!/[\u0000-\u001f\u007f-\u009f]/.test(opaqueProduct)&&!/[^\S ]/.test(opaqueProduct)&&
      !/  /.test(opaqueProduct)&&!/[?¿]/.test(opaqueProduct)){
      const reply=language==='es'
        ? 'No puedo verificar un conteo por nombre de producto con la fuente actual. Pregunta por un SKU exacto de TikTok, por ejemplo: "¿Cuántos pedidos hay hoy para el TikTok SKU 123?" Sustituye 123 por ese ID de SKU. No hay un conteo verificado para esta solicitud. Puedes responder solo con el ID exacto del SKU de TikTok para continuar esta pregunta.'
        : 'I can’t verify a product-name count from the current source. Ask about one exact TikTok SKU, for example: "How many orders today for TikTok SKU 123?" Replace 123 with that SKU ID. No verified count is available for this request. You can reply with just the exact TikTok SKU ID to continue this question.';
      await transaction(async c=>{
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,reply]);
        await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify({deterministicProductClarification:true,providerCalls:0})]);
        await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,customerOrders:null,shippingPreflights:[],answerMode:'product_name_clarification'});
      });
      return json({reply,inventoryPosted:false,shippingPreflights:[]});
    }
    const copyCandidate=copyIntentCandidate(message)||voice&&!!caller.voiceSource?.targetOrderId;
    if(voice&&(!enabled||!dispatchEnabled||!claimed.dispatchAuthority)&&copyCandidate){
      const plan=await classifyCurrentCopyRequest(message,language,deadline,{spokenDigits:true});
      if(plan.decision!=='none')return await finishVoicePreview(plan);
    }
    if(enabled&&dispatchEnabled&&claimed.dispatchAuthority&&copyCandidate){
      const plan=await classifyCurrentCopyRequest(message,language,deadline,{spokenDigits:voice});
      if(plan.decision==='clarify')return await finishCopy({reply:copyReply('reference_required',null,null,language),shippingCopy:{version:1,status:'reference_required',requestId:b.id,postagePurchased:false,physicalPrintVerified:false}});
      if(plan.decision==='execute'){
        if(voice&&(!caller.voiceSource?.targetOrderId||plan.orderId!==caller.voiceSource.targetOrderId))return await finishCopy({reply:language==='es'?'El pedido hablado no coincide con el pedido elegido antes de grabar. Revisa el número y graba otra solicitud. No se envió ninguna impresión.':'The spoken order does not match the order entered before recording. Check the number and record a new request. No print was sent.',shippingCopy:{version:1,status:'reference_required',requestId:b.id,postagePurchased:false,physicalPrintVerified:false}});
        if(voice&&hasExplicitSpokenCopyDestination(message))return await finishCopy({reply:language==='es'?'Elige el destino de impresión junto al mensaje y graba una nueva solicitud sin indicar un destino en la grabación. No se envió ninguna impresión.':'Choose the print destination beside the message, then record a new request without naming a destination in the recording. No print was sent.',shippingCopy:{version:1,status:'reference_required',requestId:b.id,postagePurchased:false,physicalPrintVerified:false}});
        const result=await actions.execute({requestId:String(b.id),actorId:a.id,entityType:type,entityId:id,sessionHash:caller.sessionHash,route,language,deadline,plan});
        // Deterministic receipt, never a second model's assertion of success.
        return await finishCopy(result);
      }
    }
    const baseContext=await modelContext(type,id,isTest);
    const customerOrders=await customerOrderContext(message);
    const context={...baseContext,...(customerOrders?{customerOrders}:{})};
    const history=await pool().query("SELECT message,reply FROM ww_ai_chat_requests WHERE actor_id=$1 AND entity_type=$2 AND entity_id=$3 AND state='complete' AND is_test=$4 ORDER BY created_at DESC LIMIT 8",[a.id,type,id,isTest]);
    const shippingPreflights:unknown[]=[];
    const result=await assistEmployee(context,message,history.rows.reverse(),language,deadline,{...(voice?{referenceText:message}:{}),shippingPreflight:async args=>{
      const active=await pool().query('SELECT id FROM "User" WHERE id=$1 AND active',[a.id]);
      ensure(active.rows.length,'actor_changed','Your profile changed. Sign in again / Tu perfil cambió. Inicia sesión otra vez.',403);
      const snapshot=await readShippingPreflight(args,deadline);
      await transaction(c=>audit(c,a,'shipping_preflight_read',String(b.id),{entityType:type,entityId:id,arguments:args,result:snapshot,readOnly:true}));
      shippingPreflights.push({arguments:args,result:snapshot});return snapshot;
    }});
    await transaction(async c=>{
      await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[b.id,result.reply]);
      await c.query("UPDATE ww_ai_model_usage SET status='complete',usage=$2,completed_at=now() WHERE id=$1",[job,JSON.stringify(result.usage||{})]);
      await audit(c,a,'employee_assisted',String(b.id),{entityType:type,entityId:id,inventoryPosted:false,customerOrders,shippingPreflights});
    });
    return json({reply:result.reply,inventoryPosted:false,shippingPreflights});
  }catch(err){
    if(voice&&err instanceof ApiError&&err.code==='ai_tool_reference')return await finishCopy({reply:language==='es'?'No pude identificar con claridad el pedido o documento de esta solicitud. Revisa el pedido escrito y vuelve a decir etiqueta o lista de empaque. No se envió ninguna impresión.':'I could not clearly identify the order or document in this request. Check the entered order and say label or packing slip again. No print was sent.',shippingCopy:{version:1,status:'reference_required',requestId:b.id,postagePurchased:false,physicalPrintVerified:false}});
    await pool().query("UPDATE ww_ai_chat_requests SET state='failed',updated_at=now() WHERE id=$1",[b.id]);
    if(job)await pool().query("UPDATE ww_ai_model_usage SET status='failed',completed_at=now() WHERE id=$1",[job]);
    throw err;
  }
}

function aiSessionHash(req:Request){
  const token=(req.headers.get('cookie')||'').match(/(?:^|;\s*)ww_ai_session=([a-f0-9]{64})(?:;|$)/)?.[1]||'';
  return digest(token);
}
function recordedVoice(a:Actor){
  return voiceRequests({
    database:{query:(sql,args)=>pool().query(sql,args)},
    transaction:run=>transaction(c=>run({query:(sql,args)=>c.query(sql,args)})),
    transcribe:async(bytes,mime,name,deadline)=>{
      const job=await reserveModelJob(a,'evidence',name);
      try{
        const original=await transcribe(bytes,mime,name,deadline);
        await pool().query("UPDATE ww_ai_model_usage SET status='complete',completed_at=now() WHERE id=$1",[job]);
        return original;
      }catch(e){await pool().query("UPDATE ww_ai_model_usage SET status='failed',completed_at=now() WHERE id=$1",[job]);throw e;}
    }
  });
}
function voiceTarget(value:unknown):string|null{
  if(value===undefined||value===null)return null;
  ensure(typeof value==='string'&&/^\d{15,20}$/.test(value),'voice_order','Enter one exact TikTok order number for voice printing.',400);
  return value;
}
function sameVoiceInput(b:Record<string,unknown>,saved:VoiceRequestBinding){
  ensure(b.evidenceId===saved.evidenceId&&b.entityType===saved.entityType&&b.entityId===saved.entityId&&b.isTest===saved.isTest&&voiceTarget(b.shippingOrderId)===(saved.targetOrderId??null)&&JSON.stringify(copyRoute(b.shippingRoute))===JSON.stringify(copyRoute(saved.route)),
    'voice_context','This request belongs to its original recording and destination / Esta solicitud pertenece a su grabación y destino originales.',409);
}
async function voiceRequest(a:Actor,b:Record<string,unknown>,req:Request,op:string,statusDeadline?:number):Promise<Response>{
  const identity={requestId:String(b.id),actorId:a.id,sessionHash:aiSessionHash(req)},requests=recordedVoice(a);
  if(op==='voice-reserve'){
    const isTest=b.isTest===true||/^ww-ai-verification-/i.test(a.id);
    ensure(!isTest||MANAGERS.includes(a.role),'test_permission','Manager access required for test recordings.',403);
    const type=text(b.entityType,20),id=text(b.entityId,100);
    ensure(type==='general'||type==='work_order','entity','Invalid voice context.',400);
    ensure(!isInventorySession(type,id),'voice_context','Use the inventory recording workflow for counts.',400);
    await entity(type,id);
    ensure(aiConfigured(),'ai_not_configured','Voice processing is unavailable; use a saved note.',503);
    const targetOrderId=voiceTarget(b.shippingOrderId);
    const saved=await requests.reserve({...identity,evidenceId:String(b.evidenceId),entityType:type,entityId:id,route:copyRoute(b.shippingRoute),targetOrderId,isTest,dispatchAuthority:!isTest&&!!targetOrderId&&voiceCopyDispatchEnabled()});
    return json({id:saved.requestId,evidenceId:saved.evidenceId,expiresAt:saved.expiresAt,executionEnabled:saved.dispatchAuthority},201);
  }
  const before=await requests.read(identity);
  sameVoiceInput(b,before.binding);
  if(op==='voice-cancel'){
    const result=await requests.abort(identity);
    return json({id:b.id,evidenceId:result.binding.evidenceId,status:result.state,cancelled:result.cancelled});
  }
  async function voiceStatus(){
    const before=await requests.read(identity);
    const language=b.language==='es'?'es':'en';
    // An admitted status question has no copy action. Recovery reads its same
    // saved question only, even while ASR is already complete.
    const worker=(await pool().query("SELECT details FROM ww_ai_audit WHERE action='recorded_status_worker_prepared' AND actor_id=$1 AND entity_id=$2 ORDER BY id ASC LIMIT 1",[a.id,b.id])).rows[0]?.details;
    if(worker){
      ensure(worker.sessionHash===identity.sessionHash&&worker.entityType===before.binding.entityType&&worker.entityId===before.binding.entityId&&worker.evidenceId===before.binding.evidenceId&&worker.sourceHash===before.sourceHash&&worker.transcriptHash===before.transcriptHash,
        'voice_status_source','This status belongs to its original recording.',409);
      const chat=(await pool().query("SELECT reply,state FROM ww_ai_chat_requests WHERE id=$1 AND actor_id=$2 AND entity_type=$3 AND entity_id=$4 AND is_test=false",[b.id,a.id,before.binding.entityType,before.binding.entityId])).rows[0];
      const saved=chat?.state==='complete'?(await pool().query("SELECT details FROM ww_ai_audit WHERE action='employee_assisted' AND actor_id=$1 AND entity_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1",[a.id,b.id])).rows[0]?.details:null;
      const complete=chat?.state==='complete'&&saved?.answerMode===recordedStatusAnswerMode[worker.kind as keyof typeof recordedStatusAnswerMode]&&saved?.originalCopyStatus;
      const expired=Date.now()>=Math.min(Number(worker.deadline),Date.parse(String(worker.expiresAt)));
      return json({id:b.id,evidenceId:before.binding.evidenceId,transcript:before.message,status:complete?'complete':chat?.state==='failed'||expired?'failed':'pending',
        transcriptionStatus:before.state,questionPhase:complete?'completed':chat?.state==='failed'?'failed':expired?'expired_unconfirmed':'admitted',recordedQuestionState:chat?.state??'unknown',workerLivenessVerified:false,
        ...(complete?{reply:chat.reply,originalCopyStatus:saved.originalCopyStatus,inventoryPosted:false,shippingPreflights:[]}:{} )});
    }
    const actions=copyActions({database:{query:(sql,args)=>pool().query(sql,args)},transaction:run=>transaction(c=>run({query:(sql,args)=>c.query(sql,args)})),secret:()=>process.env.SESSION_SECRET});
    const recovered=await actions.recover(identity.requestId,a.id,identity.sessionHash,language,Math.min(Date.now()+25000,statusDeadline??Infinity));
    if(recovered)return json({id:b.id,evidenceId:before.binding.evidenceId,...(before.message?{transcript:before.message}:{}),status:'complete',...recovered});
    const chat=(await pool().query("SELECT reply,state FROM ww_ai_chat_requests WHERE id=$1 AND actor_id=$2 AND entity_type=$3 AND entity_id=$4",[b.id,a.id,before.binding.entityType,before.binding.entityId])).rows[0];
    const saved=chat?.state==='complete'?(await pool().query("SELECT details FROM ww_ai_audit WHERE action='employee_assisted' AND actor_id=$1 AND entity_id=$2 ORDER BY created_at DESC LIMIT 1",[a.id,b.id])).rows[0]?.details:null;
    const state=chat?.state==='complete'?'complete':chat?.state==='failed'||before.state==='failed'||!chat&&Date.now()>=Date.parse(before.binding.expiresAt)?'failed':before.state==='cancelled'?'cancelled':'pending';
    return json({id:b.id,evidenceId:before.binding.evidenceId,...(before.message?{transcript:before.message}:{}),status:state,...(chat?.state==='complete'?{reply:chat.reply,shippingPreflights:saved?.shippingPreflights||[],...(saved?.shippingCopy?{shippingCopy:saved.shippingCopy}:{}),...(saved?.voiceCopyPreview?{voiceCopyPreview:saved.voiceCopyPreview}:{}),...(saved?.originalCopyStatus?{originalCopyStatus:saved.originalCopyStatus}:{}),...(saved?.workResume?{workResume:saved.workResume}:{}),...(saved?.operationsBrief?{operationsBrief:saved.operationsBrief}:{}),...(saved?.orderBriefFollowup?{orderBriefFollowup:saved.orderBriefFollowup}:{})}:{})});
  }
  if(op==='voice-status')return await voiceStatus();
  if(op==='voice-copy-preview'){
    ensure(MANAGERS.includes(a.role)&&before.binding.isTest&&before.state==='complete'&&before.message,'voice_preview','A completed manager test recording is required.',403);
    return await previewCopyIntent(a,{...b,message:before.message,isTest:true},true);
  }
  const priorSubmission=await pool().query("SELECT id FROM ww_ai_audit WHERE action='voice_request_assist_started' AND actor_id=$1 AND entity_id=$2 LIMIT 1",[a.id,b.id]);
  if(priorSubmission.rows.length)return await voiceStatus();
  const deadline=Math.min(Date.now()+48000,Date.parse(before.binding.expiresAt));
  const original=await requests.finish(identity,deadline);
  const saved=original.binding;
  const statusKind=b.statusContinuation==='after_response_v1'&&!saved.isTest&&!/^ww-ai-verification-/i.test(a.id)?recordedStatusKind(original.message||''):null;
  const source={evidenceId:saved.evidenceId,sourceHash:original.sourceHash!,transcriptHash:original.transcriptHash!,targetOrderId:saved.targetOrderId??null};
  const workerScope={mode:'voice_copy_capable',shippingRoute:saved.route,sessionHash:identity.sessionHash,voiceSource:source,dispatchAuthority:false};
  const workerDetails={version:1,kind:statusKind,sessionHash:identity.sessionHash,entityType:saved.entityType,entityId:saved.entityId,
    ...source,deadline,expiresAt:saved.expiresAt,language:b.language==='es'?'es':'en'};
  const hasTime=()=>deadline-Date.now()>1500&&Date.now()<Date.parse(saved.expiresAt);
  const claimed=await transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(20261214)');
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['voice-assist:'+saved.requestId]);
    const prior=await c.query("SELECT id FROM ww_ai_audit WHERE action='voice_request_assist_started' AND actor_id=$1 AND entity_id=$2 LIMIT 1",[a.id,saved.requestId]);
    if(prior.rows.length)return false;
    ensure(Date.now()<Date.parse(saved.expiresAt)&&deadline-Date.now()>1500,'voice_request_expired','The spoken request expired. Its original recording is retained.',409);
    if(statusKind){
      const inserted=await c.query('INSERT INTO ww_ai_chat_requests(id,actor_id,entity_type,entity_id,message,is_test) VALUES($1,$2,$3,$4,$5,false) ON CONFLICT(id) DO NOTHING RETURNING id',[saved.requestId,a.id,saved.entityType,saved.entityId,original.message]);
      ensure(inserted.rows.length===1,'voice_status_conflict','This question identity is already in use.',409);
      await audit(c,a,'assist_caller_bound',saved.requestId,workerScope);
      await audit(c,a,'recorded_status_worker_prepared',saved.requestId,workerDetails);
    }
    ensure(hasTime(),'voice_request_expired','The spoken request expired. Its original recording is retained.',409);
    await audit(c,a,'voice_request_assist_started',saved.requestId,{evidenceId:saved.evidenceId,sourceHash:original.sourceHash,transcriptHash:original.transcriptHash,expiresAt:saved.expiresAt});
    return true;
  });
  if(!claimed)return await voiceStatus();
  if(statusKind){
    // Each persisted phase belongs to this same native request. No child job,
    // copy grant, retry, synchronous fallback or replacement ASR is created.
    async function owned(c:PoolClient){
      const chat=(await c.query('SELECT * FROM ww_ai_chat_requests WHERE id=$1 FOR UPDATE',[saved.requestId])).rows[0];
      const phases=(await c.query("SELECT action,details FROM ww_ai_audit WHERE actor_id=$1 AND entity_id=$2 AND action IN ('assist_caller_bound','recorded_status_worker_prepared','recorded_status_worker_scheduled','recorded_status_worker_started','recorded_status_worker_failed') ORDER BY id ASC",[a.id,saved.requestId])).rows;
      const detail=(name:string)=>phases.filter(p=>p.action===name);
      const grants=await c.query('SELECT request_id FROM ww_ai_shipping_copy_authorizations WHERE request_id=$1',[saved.requestId]);
      ensure(chat&&chat.actor_id===a.id&&chat.entity_type===saved.entityType&&chat.entity_id===saved.entityId&&chat.is_test===false&&chat.message===original.message&&
        detail('assist_caller_bound').length===1&&isDeepStrictEqual(detail('assist_caller_bound')[0].details,workerScope)&&
        detail('recorded_status_worker_prepared').length===1&&isDeepStrictEqual(detail('recorded_status_worker_prepared')[0].details,workerDetails)&&!grants.rows.length,
        'voice_status_source','The retained status question changed.',409);
      return {chat,detail};
    }
    const phase=async(name:string)=>transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['voice-status-worker:'+saved.requestId]);
      const record=await owned(c);
      if(record.chat.state!=='pending'||record.detail('recorded_status_worker_failed').length)return false;
      if(name==='recorded_status_worker_scheduled'){
        if(record.detail(name).length||record.detail('recorded_status_worker_started').length)return false;
      }else if(record.detail('recorded_status_worker_scheduled').length!==1||record.detail('recorded_status_worker_started').length)return false;
      ensure(hasTime(),'voice_request_expired','This status question expired.',409);
      await audit(c,a,name,saved.requestId,{version:1,deadline,kind:statusKind});
      ensure(hasTime(),'voice_request_expired','This status question expired.',409);
      return true;
    });
    let currentActor=a;
    const authorize=async()=>{
      currentActor=await actor(req);
      if(!hasTime()||currentActor.id!==a.id||aiSessionHash(req)!==identity.sessionHash)return false;
      const retained=await recordedVoice(currentActor).read(identity);
      if(!hasTime()||retained.state!=='complete'||retained.message!==original.message||!isDeepStrictEqual(retained.binding,saved)||retained.sourceHash!==original.sourceHash||retained.transcriptHash!==original.transcriptHash)return false;
      const valid=await transaction(async c=>{const r=await owned(c);return r.chat.state==='pending'&&r.detail('recorded_status_worker_started').length===1&&!r.detail('recorded_status_worker_failed').length;});
      return hasTime()&&valid;
    };
    const input={id:saved.requestId,entityType:saved.entityType,entityId:saved.entityId,isTest:false,language:workerDetails.language};
    const admitted=await enqueueRecordedStatus(statusKind,deadline,{
      schedule:process.env.NODE_ENV==='test'&&globalPool.wwAiStatusScheduler?globalPool.wwAiStatusScheduler:after,
      scheduled:async()=>{ensure(await phase('recorded_status_worker_scheduled'),'voice_status_admission','Status scheduling was not confirmed.',409);},
      claim:()=>phase('recorded_status_worker_started'),authorize,
      work:async(kind,limit)=>{
        if(kind==='selected')return actorSelectedSavedCopyStatus(currentActor,input,req,resumeStatusSelection(original.message!)!,limit,saved.createdAt);
        if(kind==='natural')return actorNaturalSavedCopyStatus(currentActor,input,req,original.message!,limit,saved.createdAt);
        return readOriginalCopyStatus({actorId:a.id,sessionHash:identity.sessionHash,entityType:saved.entityType,entityId:saved.entityId,currentRequestId:saved.requestId,
          askedAt:saved.createdAt,isTest:false,language:workerDetails.language==='es'?'es':'en',deadline:limit},{query:(sql,args)=>pool().query(sql,args),
          typed:(body,readLimit)=>typedCopyStatus(currentActor,body,req,readLimit),voice:(body,readLimit)=>voiceRequest(currentActor,body,req,'voice-status',readLimit)});
      },
      complete:answer=>transaction(async c=>{
        await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['voice-status-worker:'+saved.requestId]);
        const r=await owned(c);
        ensure(r.chat.state==='pending'&&r.detail('recorded_status_worker_started').length===1&&!r.detail('recorded_status_worker_failed').length&&hasTime(),'voice_status_completion','Status completion could not be confirmed.',409);
        await c.query("UPDATE ww_ai_chat_requests SET reply=$2,state='complete',updated_at=now() WHERE id=$1",[saved.requestId,answer.reply]);
        await audit(c,currentActor,'employee_assisted',saved.requestId,{entityType:saved.entityType,entityId:saved.entityId,inventoryPosted:false,shippingPreflights:[],originalCopyStatus:answer.originalCopyStatus,answerMode:recordedStatusAnswerMode[statusKind]});
        ensure(hasTime(),'voice_request_expired','This status question expired.',409);
      }),
      fail:reason=>transaction(async c=>{
        await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['voice-status-worker:'+saved.requestId]);
        const r=await owned(c);
        if(r.chat.state!=='pending'||r.detail('recorded_status_worker_failed').length)return;
        await c.query("UPDATE ww_ai_chat_requests SET state='failed',updated_at=now() WHERE id=$1",[saved.requestId]);
        await audit(c,a,'recorded_status_worker_failed',saved.requestId,{version:1,reason,deadline,kind:statusKind});
      })
    });
    return json({id:saved.requestId,evidenceId:saved.evidenceId,transcript:original.message,transcriptionStatus:'complete',status:admitted?'pending':'failed',questionPhase:admitted?'admitted':'failed',workerLivenessVerified:false},admitted?202:200);
  }
  const response=await assist(a,{id:saved.requestId,entityType:saved.entityType,entityId:saved.entityId,message:original.message,isTest:saved.isTest,shippingRoute:saved.route,language:b.language},{
    allowShippingCopy:true,sessionHash:identity.sessionHash,voiceAskedAt:saved.createdAt,
    authorizeRetained:source=>verifyRetainedNativeSource(a,req,saved.entityType,saved.entityId,source,false),
    authorizeBrief:async()=>{
      const current=await actor(req);if(current.id!==a.id||aiSessionHash(req)!==identity.sessionHash)return false;
      const retained=await recordedVoice(current).read(identity);
      return retained.state==='complete'&&retained.message===original.message&&retained.sourceHash===original.sourceHash&&retained.transcriptHash===original.transcriptHash&&isDeepStrictEqual(retained.binding,saved);
    },voiceSource:{evidenceId:saved.evidenceId,sourceHash:original.sourceHash!,transcriptHash:original.transcriptHash!,targetOrderId:saved.targetOrderId??null},dispatchAuthority:saved.dispatchAuthority,deadline,
    readSavedWork:limit=>actorSavedCopyWork(a,{id:saved.requestId,entityType:saved.entityType,entityId:saved.entityId,isTest:saved.isTest,language:b.language},req,limit,saved.createdAt),
    readSelectedSavedStatus:(selection,limit)=>actorSelectedSavedCopyStatus(a,{id:saved.requestId,entityType:saved.entityType,entityId:saved.entityId,isTest:saved.isTest,language:b.language},req,selection,limit,saved.createdAt),
    readNaturalSavedStatus:(message,limit)=>actorNaturalSavedCopyStatus(a,{id:saved.requestId,entityType:saved.entityType,entityId:saved.entityId,isTest:saved.isTest,language:b.language},req,message,limit,saved.createdAt),
    readPriorCopyStatus:readDeadline=>readOriginalCopyStatus({actorId:a.id,sessionHash:identity.sessionHash,entityType:saved.entityType,entityId:saved.entityId,
      currentRequestId:saved.requestId,askedAt:saved.createdAt,isTest:saved.isTest,language:b.language==='es'?'es':'en',deadline:readDeadline},{
      query:(sql,args)=>pool().query(sql,args),
      typed:(body,limit)=>typedCopyStatus(a,body,req,limit),
      voice:(body,limit)=>voiceRequest(a,body,req,'voice-status',limit)
    })
  });
  return json({...await response.json(),id:saved.requestId,evidenceId:saved.evidenceId,transcript:original.message,status:'complete'},response.status);
}

function countRows(e:Record<string,any>){
  const candidates=Array.isArray(e.analysis?.inventoryCounts)?e.analysis.inventoryCounts:[];
  return candidates.flatMap((entry:unknown,index:number)=>{
    const parsed=countCandidate.safeParse(entry);if(!parsed.success)return [];
    const c=parsed.data, observed=e.context_snapshot?.observedAt || null;
    return [{countId:e.id+':'+(index+1),sessionId:e.entity_id,observedUtc:observed,kind:c.kind,sourceId:c.sourceId,product:c.spokenProduct,unit:c.unit,quantity:c.quantity,scope:c.scope,location:c.location,evidenceId:e.id,evidenceUrl:'https://wildwolf-ops.vercel.app/?aiInventory='+encodeURIComponent(e.entity_id.slice(16))+'&aiEvidence='+encodeURIComponent(e.id),sourceText:c.sourceText,submittedBy:e.uploader,status:observed?proposedStatus(c):'NEEDS_REVIEW',notes:c.notes,confidence:c.confidence,capturedAtUtc:new Date(e.created_at).toISOString()}];
  });
}
function countTicketSignature(body:string){
  const key=process.env.SESSION_SECRET;
  ensure(key && key.length>=16,'ticket_unavailable','Count review transfer is not configured; original remains saved.',503);
  return createHmac('sha256',key).update('ww-count-review-v1:'+body).digest('base64url');
}
async function issueCountTicket(a:Actor,b:Record<string,unknown>){
  const e=await evidenceRecord(b.id);
  ensure(isInventorySession(e.entity_type,e.entity_id) && !e.is_test && e.upload_status==='uploaded' && e.processing_status==='complete','count_not_ready','Count interpretation is not ready.',409);
  ensure(e.uploader_id===a.id||MANAGERS.includes(a.role),'count_denied','Only the recorder or a manager may transfer these proposals.',403);
  const body=Buffer.from(JSON.stringify({scope:'count-review-only',evidenceId:e.id,actorId:a.id,exp:Date.now()+10*60*1000})).toString('base64url');
  return json({ticket:body+'.'+countTicketSignature(body),expiresInSeconds:600,inventoryPosted:false});
}
async function redeemCountTicket(req:Request){
  const token=(req.headers.get('authorization')||'').match(/^Bearer ([A-Za-z0-9_-]{1,2500}\.[A-Za-z0-9_-]{43})$/)?.[1]||'';
  ensure(token,'ticket_denied','Count transfer authorization required.',401);
  const [body,sig]=token.split('.');
  ensure(sameSecret(sig,countTicketSignature(body)),'ticket_denied','Invalid count transfer authorization.',403);
  let p;try{p=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));}catch{throw new ApiError(403,'ticket_denied','Invalid count transfer authorization.');}
  ensure(p?.scope==='count-review-only' && uuid(p.evidenceId) && typeof p.actorId==='string' && Number.isFinite(p.exp) && p.exp>Date.now() && p.exp<=Date.now()+10*60*1000,'ticket_denied','Expired or invalid transfer authorization.',403);
  const active=await pool().query('SELECT id,role FROM "User" WHERE id=$1 AND active',[p.actorId]);
  ensure(active.rows.length===1,'ticket_denied','Account is no longer active.',403);
  const e=await evidenceRecord(p.evidenceId);
  ensure(isInventorySession(e.entity_type,e.entity_id) && !e.is_test && e.upload_status==='uploaded' && e.processing_status==='complete' && (e.uploader_id===p.actorId||MANAGERS.includes(active.rows[0].role)),'ticket_denied','Evidence is not authorized for transfer.',403);
  return json({records:countRows(e),inventoryPosted:false});
}
async function issueCountPushTicket(a:Actor,b:Record<string,unknown>){
  ensure(canPushInventory(a),'count_push_denied','Only Chris or Alec may push inventory corrections.',403);
  ensure(b.confirmCurrent===true,'count_confirm','Confirm the current finished-goods total.');
  const countId=text(b.countId,100);
  const match=countId.match(/^([0-9a-f-]{36}):([1-9][0-9]*)$/i);
  ensure(match && uuid(match[1]),'count_id','Invalid recorded count.');
  const quantity=b.confirmedQuantity;
  ensure(typeof quantity==='number'&&Number.isSafeInteger(quantity)&&quantity>=0,'count_quantity','Enter a whole finished-pack quantity.');
  const e=await evidenceRecord(match[1]);
  ensure(isInventorySession(e.entity_type,e.entity_id) && !e.is_test && e.upload_status==='uploaded' && e.processing_status==='complete','count_not_ready','Count is not ready.',409);
  const record=countRows(e).find((r:{countId:string})=>r.countId===countId);
  ensure(record && record.kind==='FG' && record.status==='PENDING' && record.scope==='FULL' && record.sourceId,'count_review_required','Resolve the SKU, unit and full count first.',409);
  const at=new Date().toISOString();
  const body=Buffer.from(JSON.stringify({scope:'count-push-only',evidenceId:e.id,countId,actorId:a.id,quantity,confirmedAtUtc:at,exp:Date.now()+2*60*1000})).toString('base64url');
  await transaction(c=>audit(c,a,'count_push_confirmed',countId,{quantity,confirmedAtUtc:at,inventoryPosted:false}));
  return json({ticket:body+'.'+countTicketSignature(body),expiresInSeconds:120,inventoryPosted:false});
}
async function redeemCountPushTicket(req:Request){
  const token=(req.headers.get('authorization')||'').match(/^Bearer ([A-Za-z0-9_-]{1,2500}\.[A-Za-z0-9_-]{43})$/)?.[1]||'';
  ensure(token,'ticket_denied','Count push authorization required.',401);
  const [body,sig]=token.split('.');
  ensure(sameSecret(sig,countTicketSignature(body)),'ticket_denied','Invalid count push authorization.',403);
  let p;try{p=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));}catch{throw new ApiError(403,'ticket_denied','Invalid count push authorization.');}
  ensure(p?.scope==='count-push-only' && uuid(p.evidenceId) && typeof p.actorId==='string' && Number.isFinite(p.exp) && p.exp>Date.now() && p.exp<=Date.now()+2*60*1000 && Number.isSafeInteger(p.quantity) && p.quantity>=0 && typeof p.confirmedAtUtc==='string' && Number.isFinite(Date.parse(p.confirmedAtUtc)),'ticket_denied','Expired or invalid count push authorization.',403);
  const active=await pool().query('SELECT id,name,role FROM "User" WHERE id=$1 AND active',[p.actorId]);
  ensure(active.rows.length===1 && canPushInventory(active.rows[0]),'ticket_denied','Account is not authorized to push inventory.',403);
  const e=await evidenceRecord(p.evidenceId);
  ensure(isInventorySession(e.entity_type,e.entity_id) && !e.is_test && e.upload_status==='uploaded' && e.processing_status==='complete','ticket_denied','Evidence is not authorized for push.',403);
  const record=countRows(e).find((r:{countId:string})=>r.countId===p.countId);
  ensure(record && record.kind==='FG' && record.status==='PENDING' && record.scope==='FULL' && record.sourceId,'count_review_required','Resolve the SKU, unit and full count first.',409);
  return json({record,confirmedQuantity:p.quantity,confirmedAtUtc:p.confirmedAtUtc,confirmedBy:active.rows[0].name,inventoryPosted:false});
}
async function exportInventoryCounts(a:Actor,url:URL){
  ensure(MANAGERS.includes(a.role),'manager','Manager access required / Se requiere acceso de gerencia.',403);
  const since=url.searchParams.get('since')||new Date(Date.now()-30*86400000).toISOString();
  ensure(Number.isFinite(Date.parse(since))&&Date.parse(since)>=Date.now()-90*86400000,'date','Invalid or too old export window');
  const result=await pool().query("SELECT e.id,e.entity_id,e.created_at,e.context_snapshot,e.transcript,e.note,e.processing_status,e.analysis,u.name AS uploader FROM ww_ai_evidence e JOIN \"User\" u ON u.id=e.uploader_id WHERE e.entity_type='general' AND e.entity_id LIKE 'inventory-count:%' AND NOT e.is_test AND e.upload_status='uploaded' AND e.created_at >= $1 ORDER BY e.created_at ASC,e.id ASC LIMIT 501",[since]);
  const records=result.rows.slice(0,500).flatMap(e=>{
    const candidates=Array.isArray(e.analysis?.inventoryCounts)?e.analysis.inventoryCounts:[];
    return candidates.flatMap((entry:unknown,index:number)=>{
      const parsed=countCandidate.safeParse(entry);if(!parsed.success)return [];
      const c=parsed.data;
      const observed=e.context_snapshot?.observedAt || null;
      return [{countId:e.id+':'+(index+1),sessionId:e.entity_id,observedUtc:observed,kind:c.kind,sourceId:c.sourceId,product:c.spokenProduct,unit:c.unit,quantity:c.quantity,scope:c.scope,location:c.location,evidenceId:e.id,evidenceUrl:'https://wildwolf-ops.vercel.app/?aiInventory='+encodeURIComponent(e.entity_id.slice(16))+'&aiEvidence='+encodeURIComponent(e.id),sourceText:c.sourceText,submittedBy:e.uploader,status:observed?proposedStatus(c):'NEEDS_REVIEW',notes:c.notes,confidence:c.confidence,capturedAtUtc:new Date(e.created_at).toISOString()}];
    });
  });
  return json({records,unprocessed:result.rows.slice(0,500).filter(e=>e.processing_status!=='complete'||!Array.isArray(e.analysis?.inventoryCounts)||!e.analysis.inventoryCounts.length).map(e=>({evidenceId:e.id,sessionId:e.entity_id,processingStatus:e.processing_status})),truncated:result.rows.length>500,inventoryPosted:false});
}
const liveVoice=liveHandlers({pool,transaction,entity,audit,reserve:reserveModelJob,assist:(a,b)=>assist(a,b,{allowShippingCopy:false,sessionHash:''}),schedule:after});
export async function handleAi(req:Request) {
  try {
    checkOrigin(req);
    const url=new URL(req.url), op=url.searchParams.get('op') || 'session';
    if(op==='health' && req.method==='GET')return json({release:'ww-ai-live-pilot-1',liveVoicePilot:{scope:'warehouse_read_only',employeeAccess:true,maxConversationMs:120000,serverWatchdog:'best_effort'},typedExistingCopyEnabled:typedCopyDispatchEnabled(),recordedVoiceRequests:true,voiceExistingCopyEnabled:voiceCopyDispatchEnabled(),voiceCopyPreview:true,shippingCopyPreview:true,inventoryCountCapture:true,countReviewTickets:true,countPushTickets:true,ready:!!(process.env.DATABASE_URL && process.env.WW_AI_OPS_READ_KEY && process.env.WW_AI_PROXY_SECRET),inventoryWrites:false,aiConfigured:aiConfigured(),uploadLimit:MAX_BYTES});
    if(op==='people' && req.method==='GET'){const people=await pool().query('SELECT id,name,"preferredLang" FROM "User" WHERE active ORDER BY name,id');return json({people:people.rows,signIn:'name-selection'});}
    if(op==='login' && req.method==='POST')return await login(req,await input(req));
    if(op==='shipping-copy-redeem' && req.method==='GET'){
      const ticket=(req.headers.get('authorization')||'').match(/^Bearer ([A-Za-z0-9_-]{1,5500}\.[A-Za-z0-9_-]{43})$/)?.[1]||'';
      ensure(ticket,'shipping_copy_denied','Copy authorization required.',401);
      const copies=shippingCopyAuthorizations({database:{query:(sql,args)=>pool().query(sql,args)},transaction:run=>transaction(c=>run({query:(sql,args)=>c.query(sql,args)})),secret:()=>process.env.SESSION_SECRET});
      const authorization=await copies.redeem(ticket);
      const source=(await pool().query("SELECT details FROM ww_ai_audit WHERE action='assist_caller_bound' AND actor_id=$1 AND entity_id=$2 ORDER BY created_at ASC LIMIT 1",[authorization.binding.actorId,authorization.binding.requestId])).rows[0]?.details;
      const voice=source?.mode==='voice_copy_capable';
      let voiceAllowed=!voice;
      if(voice){
        const records=(await pool().query("SELECT action,details FROM ww_ai_audit WHERE actor_id=$1 AND entity_id=$2 AND action IN ('voice_request_reserved','voice_request_transcribed','voice_request_assist_started') ORDER BY id ASC",[authorization.binding.actorId,authorization.binding.requestId])).rows;
        const reserved=records.find(r=>r.action==='voice_request_reserved')?.details,canonical=records.find(r=>r.action==='voice_request_transcribed')?.details,started=records.find(r=>r.action==='voice_request_assist_started')?.details;
        voiceAllowed=voiceCopyDispatchEnabled()&&reserved?.dispatchAuthority===true&&reserved?.sessionHash===source.sessionHash&&reserved?.evidenceId===source.voiceSource?.evidenceId&&canonical?.sourceHash===source.voiceSource?.sourceHash&&canonical?.transcriptHash===source.voiceSource?.transcriptHash&&started?.sourceHash===canonical?.sourceHash&&started?.transcriptHash===canonical?.transcriptHash&&reserved?.targetOrderId===authorization.binding.orderId&&source.voiceSource?.targetOrderId===authorization.binding.orderId&&Date.now()<Date.parse(reserved?.expiresAt);
      }
      return json({...authorization,dispatchAllowed:authorization.dispatchAllowed&&typedCopyDispatchEnabled()&&voiceAllowed});
    }
    if(op==='inventory-count-redeem' && req.method==='GET')return await redeemCountTicket(req);
    if(op==='inventory-count-push-redeem' && req.method==='GET')return await redeemCountPushTicket(req);
    if((op==='report'||op==='inventory-counts') && req.method==='GET' && req.headers.has('x-ww-ai-report')){
      ensure(sameSecret(req.headers.get('x-ww-ai-report') || '',process.env.WW_AI_REPORT_SECRET || ''),'report_denied','Report access denied',403);
      const service={id:'ww-ai-report-service',name:'Wild Wolf AI report service',role:'MANAGER',preferredLang:'EN'};
      return op==='inventory-counts'?await exportInventoryCounts(service,url):await report(service,url);
    }
    const a=await actor(req);
    const expectedActor=url.searchParams.get('actorId');
    ensure(!expectedActor || expectedActor===a.id,'actor_changed','The employee changed. Sign in again / Cambió la persona. Inicia sesión otra vez.',403);
    if(op==='live-open-sessions' && req.method==='GET')return json(await liveVoice.openSessions(a));
    if(op==='live-status' && req.method==='GET')return json(await liveVoice.status(a,url.searchParams.get('id')));
    if(op==='session' && req.method==='GET')return json({user:safeActor(a),aiConfigured:aiConfigured(),inventoryWrites:false});
    if(op==='logout' && req.method==='POST') {
      const token=(req.headers.get('cookie') || '').match(/ww_ai_session=([a-f0-9]+)/)?.[1];
      if(token)await pool().query('DELETE FROM ww_ai_sessions WHERE token_hash=$1',[digest(token)]);
      return json({signedOut:true},200,{'Set-Cookie':`${COOKIE}=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0`});
    }
    if(op==='media-capacity' && req.method==='GET'){
      ensure(MANAGERS.includes(a.role),'media_capacity_manager','Manager access required / Se requiere acceso de gerencia.',403);
      return json(await readMediaCapacity({query:sql=>pool().query(sql)},process.env.WW_AI_STORAGE_BUDGET_BYTES));
    }
    if(op==='database-size' && req.method==='GET'){
      ensure(MANAGERS.includes(a.role),'database_size_manager','Manager access required / Se requiere acceso de gerencia.',403);
      const result=await readDatabaseSize({query:sql=>pool().query(sql)});
      return json(result,result.status==='available'?200:503);
    }
    if(op==='attendance-readiness' && req.method==='GET'){
      ensure(MANAGERS.includes(a.role),'attendance_manager','Manager access required / Se requiere acceso de gerencia.',403);
      return json(await attendanceReadiness((sql,args)=>pool().query(sql,args)));
    }
    if(op==='shipping-printers' && req.method==='GET')return json(await readCopyPrinters());
    if(op==='context' && req.method==='GET')return json({context:await entity(url.searchParams.get('entityType') || 'work_order',url.searchParams.get('entityId'))});
    if(op==='workorders' && req.method==='GET')return json({workOrders:await opsRead('work_orders','select=id,wo_id,sku_id,qty,qty_done,status,needby,assign&status=not.in.(done,cancelled)&order=sort_order.asc,created_at.desc&limit=100')});
    if(op==='list' && req.method==='GET')return await list(url,a);
    if(op==='media' && (req.method==='GET'||req.method==='HEAD'))return await media(req,url,a);
    if(op==='report' && req.method==='GET')return await report(a,url);
    if(op==='ledger' && req.method==='GET')return await sortoutLedger(a,url);
    if(op==='inventory-counts' && req.method==='GET')return await exportInventoryCounts(a,url);
    if(op==='chat' && req.method==='GET')return await chatHistory(a,url);
    if(req.method==='POST') {
      const b=await input(req);
      ensure(b.actorId===undefined || b.actorId===a.id,'actor_changed','The employee changed. Sign in again / Cambió la persona. Inicia sesión otra vez.',403);
      if(['voice-reserve','voice-assist','voice-cancel','voice-status','voice-copy-preview'].includes(op))return await voiceRequest(a,b,req,op);
      if(op==='shipping-copy-status-reference')return await verifyTypedCopyReference(a,b,req);
      if(op==='shipping-copy-status')return await typedCopyStatus(a,b,req);
      if(op==='shipping-copy-preview')return await previewCopyIntent(a,b);
      if(op==='inventory-count-ticket')return await issueCountTicket(a,b);
      if(op==='inventory-count-push-ticket')return await issueCountPushTicket(a,b);
      if(op==='live-create')return json(await liveVoice.create(a,b),201);
      if(op==='live-events')return json(await liveVoice.events(a,b));
      if(op==='live-delegate')return json(await liveVoice.delegate(a,b));
      if(op==='live-close')return json(await liveVoice.close(a,b));
      if(op==='manifest')return await manifest(a,b);
      if(op==='chunk')return await chunk(a,b);
      if(op==='finalize')return await finalize(a,b);
      if(op==='sortout')return await sortout(a,b);
      if(op==='outcome')return await outcome(a,b);
      if(op==='frame')return await frame(a,b);
      if(op==='process')return await processEvidence(a,b);
      if(op==='assist'){
        const token=(req.headers.get('cookie')||'').match(/(?:^|;\s*)ww_ai_session=([a-f0-9]{64})(?:;|$)/)?.[1]||'';
        return await assist(a,b,{allowShippingCopy:true,sessionHash:digest(token),authorizeRetained:source=>verifyRetainedNativeSource(a,req,String(b.entityType),String(b.entityId),source,false),authorizeBrief:async()=>{
          const current=await actor(req);if(current.id!==a.id||aiSessionHash(req)!==digest(token))return false;
          const retained=await typedCopySource(current,{...b,isTest:false},req);return retained.source.message===String(b.message).trim();
        },readSavedWork:limit=>actorSavedCopyWork(a,b,req,limit),readSelectedSavedStatus:(selection,limit)=>actorSelectedSavedCopyStatus(a,b,req,selection,limit),readNaturalSavedStatus:(message,limit)=>actorNaturalSavedCopyStatus(a,b,req,message,limit)});
      }
    }
    throw new ApiError(404,'operation','This feature is not available yet / Esta función aún no está disponible.');
  } catch(e) {
    if(e instanceof ApiError)return json({error:e.message,code:e.code},e.status);
    console.error('ww_ai_request_failed',{kind:e instanceof Error?e.name:'unknown'});
    return json({error:'Temporarily unavailable. Your local recording is retained; try again / No disponible por el momento. La grabación local se conserva; reintenta.',code:'service_unavailable'},503);
  }
}
