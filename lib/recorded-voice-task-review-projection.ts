import { types } from "node:util";
import { canonicalTaskReviewId, parseTaskReviewActor } from "./task-review";
import { buildRecordedVoiceTaskReview, type RecordedVoiceTaskReview } from "./recorded-voice-task-review";

export const RECORDED_VOICE_TASK_REVIEW_SQL = `
WITH selected_source AS (
  SELECT id, actor_id, entity_type, entity_id, message, state, is_test, created_at
  FROM ww_ai_chat_requests
  WHERE id = $1::uuid AND actor_id = $2::text AND state = 'complete' AND is_test = false
    AND entity_type IN ('general', 'work_order') AND length(entity_id) BETWEEN 1 AND 100
    AND length(message) BETWEEN 1 AND 12000 AND octet_length(message) <= 48000
  LIMIT 1
), events AS (
  SELECT a.id, a.actor_id, a.action, a.created_at, a.details
  FROM ww_ai_audit a JOIN selected_source s ON lower(a.entity_id) = s.id::text
  WHERE a.action IN ('voice_request_reserved', 'voice_request_transcription_started',
    'voice_request_transcribed', 'voice_request_assist_started', 'assist_caller_bound')
), counts AS (
  SELECT count(*) FILTER (WHERE action = 'voice_request_reserved') AS reserved,
    count(*) FILTER (WHERE action = 'voice_request_transcription_started') AS transcription_started,
    count(*) FILTER (WHERE action = 'voice_request_transcribed') AS transcribed,
    count(*) FILTER (WHERE action = 'voice_request_assist_started') AS assist_started,
    count(*) FILTER (WHERE action = 'assist_caller_bound') AS caller_bound
  FROM events
), reserved AS (
  SELECT * FROM events WHERE action = 'voice_request_reserved' ORDER BY created_at, id LIMIT 1
), transcription_started AS (
  SELECT * FROM events WHERE action = 'voice_request_transcription_started' ORDER BY created_at, id LIMIT 1
), transcribed AS (
  SELECT * FROM events WHERE action = 'voice_request_transcribed' ORDER BY created_at, id LIMIT 1
), assist_started AS (
  SELECT * FROM events WHERE action = 'voice_request_assist_started' ORDER BY created_at, id LIMIT 1
), caller_bound AS (
  SELECT * FROM events WHERE action = 'assist_caller_bound' ORDER BY created_at, id LIMIT 1
)
SELECT jsonb_build_object(
  'source', jsonb_build_object(
    'id', s.id::text, 'actor_id', s.actor_id, 'entity_type', s.entity_type, 'entity_id', s.entity_id,
    'message', s.message, 'state', s.state, 'is_test', s.is_test,
    'created_at', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ),
  'reservation', jsonb_build_object(
    'auditActorId', r.actor_id, 'version', r.details->'version', 'requestId', r.details->'requestId',
    'evidenceId', r.details->'evidenceId', 'actorId', r.details->'actorId',
    'entityType', r.details->'entityType', 'entityId', r.details->'entityId', 'isTest', r.details->'isTest',
    'createdAt', r.details->'createdAt', 'expiresAt', r.details->'expiresAt'
  ),
  'transcriptionStarted', jsonb_build_object(
    'auditActorId', st.actor_id, 'version', st.details->'version', 'evidenceId', st.details->'evidenceId',
    'bindingHash', st.details->'bindingHash', 'sourceHash', st.details->'sourceHash', 'startedAt', st.details->'startedAt'
  ),
  'transcribed', jsonb_build_object(
    'auditActorId', t.actor_id, 'version', t.details->'version', 'evidenceId', t.details->'evidenceId',
    'bindingHash', t.details->'bindingHash', 'message', t.details->'message',
    'transcriptHash', t.details->'transcriptHash', 'sourceHash', t.details->'sourceHash', 'transcribedAt', t.details->'transcribedAt'
  ),
  'assistStarted', jsonb_build_object(
    'auditActorId', a.actor_id, 'evidenceId', a.details->'evidenceId', 'sourceHash', a.details->'sourceHash',
    'transcriptHash', a.details->'transcriptHash', 'expiresAt', a.details->'expiresAt'
  ),
  'callerBinding', jsonb_build_object(
    'auditActorId', b.actor_id, 'mode', b.details->'mode',
    'voiceSource', jsonb_build_object(
      'evidenceId', b.details->'voiceSource'->'evidenceId',
      'sourceHash', b.details->'voiceSource'->'sourceHash',
      'transcriptHash', b.details->'voiceSource'->'transcriptHash'
    )
  ),
  'evidence', jsonb_build_object(
    'id', e.id::text, 'uploader_id', e.uploader_id, 'entity_type', e.entity_type, 'entity_id', e.entity_id,
    'media_type', e.media_type, 'mime_type', e.mime_type, 'byte_length', e.byte_length, 'sha256', e.sha256,
    'upload_status', e.upload_status, 'processing_status', e.processing_status,
    'processing_error', e.processing_error, 'is_test', e.is_test, 'transcript', e.transcript
  ),
  'counts', jsonb_build_object(
    'reserved', n.reserved, 'transcriptionStarted', n.transcription_started, 'transcribed', n.transcribed,
    'assistStarted', n.assist_started, 'callerBound', n.caller_bound, 'evidenceReservations', er.n
  ),
  'checks', jsonb_build_object(
    'sessionMatches', x.session_matches, 'hasLiveSession', x.has_live_session,
    'hasLiveDelegation', x.has_live_delegation, 'hasFailure', x.has_failure, 'hasAbort', x.has_abort
  )
) AS projection
FROM selected_source s CROSS JOIN counts n CROSS JOIN reserved r CROSS JOIN transcription_started st
CROSS JOIN transcribed t CROSS JOIN assist_started a CROSS JOIN caller_bound b
JOIN ww_ai_evidence e ON e.id::text = r.details->>'evidenceId'
CROSS JOIN LATERAL (
  SELECT count(*) AS n FROM ww_ai_audit v
  WHERE v.action = 'voice_request_reserved' AND lower(v.details->>'evidenceId') = e.id::text
) er
CROSS JOIN LATERAL (
  SELECT COALESCE(
    jsonb_typeof(r.details->'sessionHash') = 'string'
    AND r.details->>'sessionHash' ~ '^[a-f0-9]{64}$'
    AND jsonb_typeof(b.details->'sessionHash') = 'string'
    AND b.details->>'sessionHash' = r.details->>'sessionHash', false
  ) AS session_matches,
  EXISTS (SELECT 1 FROM ww_ai_live_sessions l WHERE l.evidence_id = e.id) AS has_live_session,
  EXISTS (SELECT 1 FROM ww_ai_live_delegations d WHERE d.request_id = s.id) AS has_live_delegation,
  EXISTS (SELECT 1 FROM ww_ai_audit f WHERE lower(f.entity_id) = s.id::text AND f.action = 'voice_request_failed') AS has_failure,
  EXISTS (SELECT 1 FROM ww_ai_audit f WHERE lower(f.entity_id) = s.id::text AND f.action = 'voice_request_aborted') AS has_abort
) x
WHERE n.reserved = 1 AND n.transcription_started = 1 AND n.transcribed = 1
  AND n.assist_started = 1 AND n.caller_bound = 1 AND er.n = 1
  AND r.actor_id = s.actor_id AND st.actor_id = s.actor_id AND t.actor_id = s.actor_id
  AND a.actor_id = s.actor_id AND b.actor_id = s.actor_id
  AND jsonb_typeof(r.details) = 'object' AND jsonb_typeof(st.details) = 'object'
  AND jsonb_typeof(t.details) = 'object' AND jsonb_typeof(a.details) = 'object' AND jsonb_typeof(b.details) = 'object'
  AND r.details->>'requestId' = s.id::text AND r.details->>'actorId' = s.actor_id
  AND r.details->>'entityType' = s.entity_type AND r.details->>'entityId' = s.entity_id
  AND r.details->'version' = '1'::jsonb AND r.details->'isTest' = 'false'::jsonb
  AND st.details->'version' = '1'::jsonb AND t.details->'version' = '1'::jsonb
  AND st.details->>'bindingHash' ~ '^[a-f0-9]{64}$' AND t.details->>'transcriptHash' ~ '^[a-f0-9]{64}$'
  AND length(r.details->>'createdAt') = 24 AND length(r.details->>'expiresAt') = 24
  AND length(st.details->>'startedAt') = 24 AND length(t.details->>'transcribedAt') = 24
  AND e.uploader_id = s.actor_id AND e.entity_type = s.entity_type AND e.entity_id = s.entity_id
  AND e.is_test = false AND e.media_type = 'audio' AND e.upload_status = 'uploaded'
  AND e.processing_status = 'complete' AND e.processing_error IS NULL
  AND e.mime_type IN ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/x-m4a')
  AND e.byte_length BETWEEN 1 AND 12582912
  AND st.details->>'sourceHash' = e.sha256 AND t.details->>'sourceHash' = e.sha256
  AND a.details->>'sourceHash' = e.sha256 AND b.details->'voiceSource'->>'sourceHash' = e.sha256
  AND st.details->>'evidenceId' = e.id::text AND t.details->>'evidenceId' = e.id::text
  AND a.details->>'evidenceId' = e.id::text AND b.details->'voiceSource'->>'evidenceId' = e.id::text
  AND t.details->>'message' = s.message AND e.transcript = s.message
  AND st.details->>'bindingHash' = t.details->>'bindingHash'
  AND a.details->>'transcriptHash' = t.details->>'transcriptHash'
  AND b.details->'voiceSource'->>'transcriptHash' = t.details->>'transcriptHash'
  AND a.details->>'expiresAt' = r.details->>'expiresAt'
  AND b.details->>'mode' = 'voice_copy_capable' AND jsonb_typeof(b.details->'voiceSource') = 'object'
  AND CASE WHEN jsonb_typeof(b.details->'voiceSource') = 'object'
    THEN (b.details->'voiceSource') - ARRAY['evidenceId', 'sourceHash', 'transcriptHash', 'targetOrderId'] = '{}'::jsonb
    ELSE false END
  AND (NOT (b.details->'voiceSource' ? 'targetOrderId')
    OR b.details->'voiceSource'->'targetOrderId' = 'null'::jsonb
    OR (jsonb_typeof(b.details->'voiceSource'->'targetOrderId') = 'string'
      AND b.details->'voiceSource'->>'targetOrderId' ~ '^[0-9]{15,20}$'))
  AND x.session_matches AND NOT x.has_live_session AND NOT x.has_live_delegation
  AND NOT x.has_failure AND NOT x.has_abort
`;

export type RecordedVoiceTaskReviewDependencies = Readonly<{
  /** Trusted fresh native active manager/admin resolver; auth/redirect errors propagate. */
  requireManager: () => Promise<unknown>;
  /** One fixed read-only statement; normalize driver results to a plain {rows} envelope. */
  query: (sql: string, parameters: readonly [string, string]) => Promise<unknown>;
}>;

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !types.isProxy(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * No default connection/auth, native route or Task action. Authority is resolved
 * freshly before even an invalid ID; session consistency in SQL is DATA only.
 * No audio chunks/provider, source writes, replay, print or Task operation.
 */
export async function loadRecordedVoiceTaskReview(
  requestId: unknown,
  dependencies: RecordedVoiceTaskReviewDependencies,
): Promise<RecordedVoiceTaskReview | null> {
  const authorizedActor = await dependencies.requireManager();
  const actor = parseTaskReviewActor(authorizedActor);
  const id = canonicalTaskReviewId(requestId);
  if (!actor || !id) return null;
  try {
    // Query Promise/thenable protocol is trusted; reflection guards received data.
    const result = await dependencies.query(RECORDED_VOICE_TASK_REVIEW_SQL, Object.freeze([id, actor.id] as const));
    if (!plainRecord(result)) return null;
    const rowsProperty = Object.getOwnPropertyDescriptor(result, "rows");
    if (!rowsProperty || !Object.hasOwn(rowsProperty, "value")) return null;
    const rows: unknown = rowsProperty.value;
    if (rows === null || typeof rows !== "object" || types.isProxy(rows) || !Array.isArray(rows) || rows.length !== 1) return null;
    const first = Object.getOwnPropertyDescriptor(rows, "0");
    if (!first || !Object.hasOwn(first, "value") || !plainRecord(first.value) || Reflect.ownKeys(first.value).length !== 1) return null;
    const field = Object.getOwnPropertyDescriptor(first.value, "projection");
    if (!field || !Object.hasOwn(field, "value")) return null;
    const review = buildRecordedVoiceTaskReview(field.value, actor);
    return review?.source.chatRequestId === id ? review : null;
  } catch {
    return null;
  }
}
