import {createHash} from 'node:crypto';
import {ensure} from './ww-ai-rules';
type Query=(sql:string,args?:unknown[])=>Promise<{rows:any[]}>;
type Evidence={id:string;uploader_id:string;entity_type:string;entity_id:string;is_test:boolean};
export const LIVE_ARCHIVE_VERSION=1;
export async function liveEvidenceArchive(query:Query,e:Evidence){
  const session=(await query('SELECT id,actor_id,entity_type,entity_id,is_test,state,finalization,created_at,closed_at FROM ww_ai_live_sessions WHERE evidence_id=$1',[e.id])).rows[0];
  if(!session)return null;
  ensure(session.actor_id===e.uploader_id&&session.entity_type===e.entity_type&&session.entity_id===e.entity_id&&session.is_test===e.is_test,'live_evidence','Recording conversation context does not match',409);
  const rows=(await query(`SELECT d.delegation_id,d.request_id,d.cutoff_ms,d.source_text,d.state,d.created_at,
    c.id AS verified_request_id,c.reply,c.updated_at AS completed_at,
    (SELECT a.details->'customerOrders' FROM ww_ai_audit a WHERE a.action='employee_assisted'
      AND a.entity_id=d.request_id::text AND a.actor_id=$2 AND a.details->>'entityType'=$3 AND a.details->>'entityId'=$4
      ORDER BY a.created_at DESC LIMIT 1) AS source_snapshot,
    (SELECT a.details->'shippingPreflights' FROM ww_ai_audit a WHERE a.action='employee_assisted'
      AND a.entity_id=d.request_id::text AND a.actor_id=$2 AND a.details->>'entityType'=$3 AND a.details->>'entityId'=$4
      ORDER BY a.created_at DESC LIMIT 1) AS shipping_preflights
    FROM ww_ai_live_delegations d LEFT JOIN ww_ai_chat_requests c ON c.id=d.request_id
      AND c.actor_id=$2 AND c.entity_type=$3 AND c.entity_id=$4 AND c.is_test=$5
      AND c.state='complete' AND c.message=d.source_text AND c.reply=d.reply
    WHERE d.session_id=$1 ORDER BY d.cutoff_ms,d.created_at,d.request_id LIMIT 21`,
    [session.id,e.uploader_id,e.entity_type,e.entity_id,e.is_test])).rows;
  ensure(rows.length<=20,'live_limit','Conversation history requires review',503);
  const responses=rows.filter(r=>r.state==='complete'&&r.verified_request_id&&typeof r.reply==='string').map(r=>({
    delegationId:r.delegation_id,requestId:r.request_id,cutoffMs:r.cutoff_ms,sourceText:r.source_text,
    reply:r.reply,completedAt:r.completed_at,sourceSnapshot:r.source_snapshot??null,shippingPreflights:r.shipping_preflights??[]
  }));
  const snapshot={
    version:LIVE_ARCHIVE_VERSION,kind:'historical_backend_responses' as const,sessionId:session.id,evidenceId:e.id,
    actorId:e.uploader_id,entityType:e.entity_type,entityId:e.entity_id,isTest:e.is_test,
    startedAt:session.created_at,closedAt:session.closed_at,state:session.state,finalization:session.finalization,
    historyCoverage:session.finalization==='confirmed'&&session.state==='closed'&&responses.length===rows.length?'complete_for_recorded_delegations':'incomplete',
    pendingOrUnverifiedResponses:rows.length-responses.length,heardByEmployee:'unverified',responses
  };
  // Include pending states in the cache identity so a late completed answer can refresh an older summary.
  const fingerprint=createHash('sha256').update(JSON.stringify({snapshot,requests:rows.map(r=>({id:r.request_id,state:r.state,verified:!!r.verified_request_id}))})).digest('hex');
  return {...snapshot,fingerprint};
}
export type LiveEvidenceArchive=NonNullable<Awaited<ReturnType<typeof liveEvidenceArchive>>>;
export function liveArchiveModelContext(archive:LiveEvidenceArchive){
  const responses=archive.responses.slice(-4).map(({delegationId,requestId,cutoffMs,sourceText,reply,completedAt,sourceSnapshot:s,shippingPreflights})=>({delegationId,requestId,cutoffMs,sourceText,reply,completedAt,shippingPreflights,
    sourceQualification:s?{source:s.source,channel:s.channel,metric:s.metric,date:s.date,timeZone:s.timeZone,sourceQueriedAt:s.sourceQueriedAt,sourceCoverage:s.sourceCoverage,liveMarketplaceCompleteness:s.liveMarketplaceCompleteness,syncWatermark:s.syncWatermark}:null}));
  return {kind:archive.kind,sessionId:archive.sessionId,state:archive.state,finalization:archive.finalization,
    historyCoverage:archive.historyCoverage,heardByEmployee:archive.heardByEmployee,pendingOrUnverifiedResponses:archive.pendingOrUnverifiedResponses,
    responseCoverage:archive.responses.length>4?'last_four_completed_responses':'all_completed_responses',totalCompletedResponses:archive.responses.length,responses};
}
