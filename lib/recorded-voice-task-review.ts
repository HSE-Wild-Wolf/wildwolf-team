import { createHash } from "node:crypto";
import { types } from "node:util";
import { canonicalTaskReviewId, parseTaskReviewActor } from "./task-review";

export type RecordedVoiceTaskReview = Readonly<{
  version: 1;
  kind: "recorded_voice_task_review";
  reviewOnly: true;
  creationEnabled: false;
  interfaceLanguage: "en" | "es";
  source: Readonly<{
    chatRequestId: string;
    actorId: string;
    entityType: "general" | "work_order";
    entityId: string;
    createdAt: string;
    transcript: Readonly<{ text: string; sha256: string; retainedAt: string }>;
    originalAudio: Readonly<{ evidenceId: string; sha256: string; mimeType: string; byteLength: number }>;
  }>;
  proposed: Readonly<{
    title: null; details: null; target: null; assignedToId: null; departmentId: null;
  }>;
}>;

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/;
const HASH = /^[a-f0-9]{64}$/;
const AUDIO_MIMES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/x-m4a"];
const COUNT_KEYS = ["reserved", "transcriptionStarted", "transcribed", "assistStarted", "callerBound", "evidenceReservations"];

function ensure(value: unknown): asserts value {
  if (!value) throw new TypeError("Invalid recorded-voice Task review source.");
}
function dataRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  ensure(value !== null && typeof value === "object" && !types.isProxy(value));
  ensure(Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === keys.length);
  const data: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    ensure(descriptor && Object.hasOwn(descriptor, "value"));
    data[key] = descriptor.value;
  }
  return data;
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER.test(value);
}
function hash(value: unknown): value is string {
  return typeof value === "string" && HASH.test(value);
}
function originalText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 12000 && value.trim().length > 0 &&
    value.isWellFormed() && !value.includes("\0");
}
function timestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const instant = new Date(value);
  return Number.isFinite(Date.prototype.getTime.call(instant)) && Date.prototype.toISOString.call(instant) === value;
}

/**
 * Validate an already-authorized minimal server projection as DATA only.
 * Counts/exclusions/session consistency are trusted SQL facts, not authentication
 * established by this helper. No audio bytes are read or rehashed here.
 */
export function buildRecordedVoiceTaskReview(
  projection: unknown,
  authorizedActor: unknown,
): RecordedVoiceTaskReview | null {
  try {
    const actor = parseTaskReviewActor(authorizedActor);
    ensure(actor);
    const facts = dataRecord(projection, ["source", "reservation", "transcriptionStarted", "transcribed",
      "assistStarted", "callerBinding", "evidence", "counts", "checks"]);
    const source = dataRecord(facts.source, ["id", "actor_id", "entity_type", "entity_id", "message", "state", "is_test", "created_at"]);
    const reservation = dataRecord(facts.reservation, ["auditActorId", "version", "requestId", "evidenceId", "actorId",
      "entityType", "entityId", "isTest", "createdAt", "expiresAt"]);
    const started = dataRecord(facts.transcriptionStarted, ["auditActorId", "version", "evidenceId", "bindingHash", "sourceHash", "startedAt"]);
    const transcribed = dataRecord(facts.transcribed, ["auditActorId", "version", "evidenceId", "bindingHash", "message",
      "transcriptHash", "sourceHash", "transcribedAt"]);
    const assist = dataRecord(facts.assistStarted, ["auditActorId", "evidenceId", "sourceHash", "transcriptHash", "expiresAt"]);
    const caller = dataRecord(facts.callerBinding, ["auditActorId", "mode", "voiceSource"]);
    const voice = dataRecord(caller.voiceSource, ["evidenceId", "sourceHash", "transcriptHash"]);
    const evidence = dataRecord(facts.evidence, ["id", "uploader_id", "entity_type", "entity_id", "media_type", "mime_type",
      "byte_length", "sha256", "upload_status", "processing_status", "processing_error", "is_test", "transcript"]);
    const counts = dataRecord(facts.counts, COUNT_KEYS);
    const checks = dataRecord(facts.checks, ["sessionMatches", "hasLiveSession", "hasLiveDelegation", "hasFailure", "hasAbort"]);
    ensure(COUNT_KEYS.every(key => counts[key] === 1));
    ensure(checks.sessionMatches === true && checks.hasLiveSession === false && checks.hasLiveDelegation === false &&
      checks.hasFailure === false && checks.hasAbort === false);

    const requestId = canonicalTaskReviewId(source.id);
    const evidenceId = canonicalTaskReviewId(evidence.id);
    const entityType = source.entity_type, entityId = source.entity_id, text = source.message, createdAt = source.created_at;
    const sourceHash = evidence.sha256, mimeType = evidence.mime_type, byteLength = evidence.byte_length;
    const retainedAt = transcribed.transcribedAt;
    ensure(requestId && source.id === requestId && evidenceId && evidence.id === evidenceId && requestId !== evidenceId);
    ensure(source.actor_id === actor.id && source.state === "complete" && source.is_test === false);
    ensure(entityType === "general" || entityType === "work_order");
    ensure(identifier(entityId) && (entityType !== "general" || entityId === "warehouse"));
    ensure(originalText(text) && timestamp(createdAt) && timestamp(retainedAt));
    ensure(reservation.version === 1 && started.version === 1 && transcribed.version === 1);
    for (const event of [reservation, started, transcribed, assist, caller]) ensure(event.auditActorId === actor.id);
    ensure(reservation.requestId === requestId && reservation.actorId === actor.id && reservation.evidenceId === evidenceId &&
      reservation.entityType === entityType && reservation.entityId === entityId && reservation.isTest === false);
    ensure(timestamp(reservation.createdAt) && timestamp(reservation.expiresAt) && timestamp(started.startedAt));
    ensure(Date.parse(reservation.expiresAt) - Date.parse(reservation.createdAt) === 180000);
    ensure(assist.expiresAt === reservation.expiresAt);
    ensure(evidence.uploader_id === actor.id && evidence.entity_type === entityType && evidence.entity_id === entityId &&
      evidence.is_test === false && evidence.media_type === "audio" && evidence.upload_status === "uploaded" &&
      evidence.processing_status === "complete" && evidence.processing_error === null);
    ensure(typeof mimeType === "string" && AUDIO_MIMES.includes(mimeType));
    ensure(typeof byteLength === "number" && Number.isSafeInteger(byteLength) && byteLength > 0 && byteLength <= 12582912);
    ensure(hash(sourceHash) && hash(started.bindingHash) && transcribed.bindingHash === started.bindingHash);
    ensure(caller.mode === "voice_copy_capable");
    for (const event of [started, transcribed, assist, voice]) {
      ensure(event.evidenceId === evidenceId && event.sourceHash === sourceHash);
    }
    ensure(transcribed.message === text && evidence.transcript === text);
    const transcriptHash = createHash("sha256").update(text, "utf8").digest("hex");
    ensure(transcribed.transcriptHash === transcriptHash && assist.transcriptHash === transcriptHash &&
      voice.transcriptHash === transcriptHash);

    return Object.freeze({
      version: 1,
      kind: "recorded_voice_task_review",
      reviewOnly: true,
      creationEnabled: false,
      interfaceLanguage: actor.preferredLang === "ES" ? "es" : "en",
      source: Object.freeze({
        chatRequestId: requestId, actorId: actor.id, entityType, entityId, createdAt,
        transcript: Object.freeze({ text, sha256: transcriptHash, retainedAt }),
        originalAudio: Object.freeze({ evidenceId, sha256: sourceHash, mimeType, byteLength }),
      }),
      proposed: Object.freeze({ title: null, details: null, target: null, assignedToId: null, departmentId: null }),
    });
  } catch {
    return null;
  }
}
