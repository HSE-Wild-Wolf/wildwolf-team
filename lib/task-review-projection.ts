import { types } from "node:util";
import { canonicalTaskReviewId } from "./task-review";

export const TASK_REVIEW_PROJECTION_SQL = `
WITH selected_source AS (
  SELECT id, actor_id, entity_type, entity_id, message, state, is_test, created_at
  FROM ww_ai_chat_requests
  WHERE id = $1::uuid AND actor_id = $2::text
    AND state = 'complete' AND is_test = false
), caller_rows AS (
  SELECT a.id, a.actor_id, a.created_at,
         jsonb_typeof(a.details) AS details_kind,
         jsonb_typeof(a.details->'mode') AS mode_kind,
         a.details->>'mode' AS mode_text,
         a.details ? 'voiceSource' AS has_voice_source
  FROM ww_ai_audit a JOIN selected_source s ON lower(a.entity_id) = s.id::text
  WHERE a.action = 'assist_caller_bound'
), caller_count AS (
  SELECT count(*) AS n FROM caller_rows
), first_caller AS (
  SELECT * FROM caller_rows ORDER BY created_at ASC, id ASC LIMIT 1
), exclusions AS (
  SELECT EXISTS (
    SELECT 1 FROM ww_ai_audit v
    WHERE v.action = 'voice_request_reserved' AND lower(v.entity_id) = s.id::text
  ) AS has_voice_reservation,
  EXISTS (
    SELECT 1 FROM ww_ai_live_delegations d WHERE d.request_id = s.id
  ) AS has_live_delegation
  FROM selected_source s
)
SELECT jsonb_build_object(
  'source', jsonb_build_object(
    'id', s.id::text, 'actor_id', s.actor_id,
    'entity_type', s.entity_type, 'entity_id', s.entity_id,
    'message', s.message, 'state', s.state, 'is_test', s.is_test,
    'created_at', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  ),
  'callerBinding', jsonb_build_object(
    'requestId', s.id::text, 'actorId', b.actor_id,
    'mode', b.mode_text, 'hasVoiceSource', b.has_voice_source
  ),
  'hasVoiceReservation', e.has_voice_reservation,
  'hasLiveDelegation', e.has_live_delegation
) AS projection
FROM selected_source s
CROSS JOIN first_caller b CROSS JOIN caller_count n CROSS JOIN exclusions e
WHERE n.n = 1 AND b.actor_id = s.actor_id
  AND b.details_kind = 'object' AND b.mode_kind = 'string'
  AND b.mode_text = 'copy_capable' AND NOT b.has_voice_source
  AND NOT e.has_voice_reservation AND NOT e.has_live_delegation
`;

export type TaskReviewProjectionDatabase = Readonly<{
  query: (sql: string, parameters: readonly [string, string]) => Promise<unknown>;
}>;

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !types.isProxy(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Injected read-only SQL adapter; no default connection, authentication or route.
 * Compose ONLY behind loadTaskReview's current native-manager authorization.
 * The fixed statement supplies one snapshot, not future creation consent or
 * an append-only audit guarantee. No index/performance claim is made.
 */
export function createTaskReviewProjectionReader(database: TaskReviewProjectionDatabase) {
  return async function readProjection(requestId: string, actorId: string): Promise<unknown> {
    const id = canonicalTaskReviewId(requestId);
    if (!id || id !== requestId ||
      typeof actorId !== "string" || actorId.length === 0 || actorId.length > 100) return null;

    // Query errors intentionally reach loadTaskReview's source-unavailable catch.
    const result = await database.query(TASK_REVIEW_PROJECTION_SQL, [id, actorId]);
    if (!plainRecord(result)) return null;
    const rowsProperty = Object.getOwnPropertyDescriptor(result, "rows");
    if (!rowsProperty || !Object.hasOwn(rowsProperty, "value")) return null;
    const rows: unknown = rowsProperty.value;
    if (rows === null || typeof rows !== "object" || types.isProxy(rows) ||
      !Array.isArray(rows) || rows.length !== 1) return null;
    const firstProperty = Object.getOwnPropertyDescriptor(rows, "0");
    if (!firstProperty || !Object.hasOwn(firstProperty, "value")) return null;
    const row: unknown = firstProperty.value;
    if (!plainRecord(row) || Reflect.ownKeys(row).length !== 1) return null;
    const projectionProperty = Object.getOwnPropertyDescriptor(row, "projection");
    if (!projectionProperty || !Object.hasOwn(projectionProperty, "value") ||
      !plainRecord(projectionProperty.value)) return null;
    // The outer builder validates every nested field before any view is returned.
    return projectionProperty.value;
  };
}
