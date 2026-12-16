import { createHash } from "node:crypto";
import { types } from "node:util";
import { canonicalTaskReviewId } from "./task-review";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/;
const HASH = /^[a-f0-9]{64}$/;
const MIMES = ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/x-m4a"];
function dataRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || types.isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype || Reflect.ownKeys(value).length !== keys.length) return null;
  const data: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value")) return null;
    data[key] = descriptor.value;
  }
  return data;
}
function timestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(Date.prototype.getTime.call(date)) && Date.prototype.toISOString.call(date) === value;
}

/** Strict distinct snapshot DATA only; fresh native provenance authorization is separate. */
export function parseRecordedVoiceTaskSubmissionReference(
  value: unknown,
): Readonly<{ chatRequestId: string; actorId: string }> | null {
  try {
    const review = dataRecord(value, ["version", "kind", "reviewOnly", "creationEnabled", "interfaceLanguage", "source", "proposed"]);
    if (!review || review.version !== 1 || review.kind !== "recorded_voice_task_review" ||
      review.reviewOnly !== true || review.creationEnabled !== false ||
      review.interfaceLanguage !== "en" && review.interfaceLanguage !== "es") return null;
    const source = dataRecord(review.source, ["chatRequestId", "actorId", "entityType", "entityId", "createdAt", "transcript", "originalAudio"]);
    const proposed = dataRecord(review.proposed, ["title", "details", "target", "assignedToId", "departmentId"]);
    if (!source || !proposed || !Object.values(proposed).every(field => field === null)) return null;
    const transcript = dataRecord(source.transcript, ["text", "sha256", "retainedAt"]);
    const audio = dataRecord(source.originalAudio, ["evidenceId", "sha256", "mimeType", "byteLength"]);
    const requestId = canonicalTaskReviewId(source.chatRequestId), evidenceId = canonicalTaskReviewId(audio?.evidenceId);
    if (!transcript || !audio || !requestId || source.chatRequestId !== requestId ||
      !evidenceId || audio.evidenceId !== evidenceId || requestId === evidenceId ||
      typeof source.actorId !== "string" || !IDENTIFIER.test(source.actorId) || /^ww-ai-verification-/i.test(source.actorId) ||
      source.entityType !== "general" && source.entityType !== "work_order" ||
      typeof source.entityId !== "string" || !IDENTIFIER.test(source.entityId) ||
      source.entityType === "general" && source.entityId !== "warehouse" ||
      !timestamp(source.createdAt) || !timestamp(transcript.retainedAt) ||
      typeof transcript.text !== "string" || !transcript.text.trim() || transcript.text.length > 12000 ||
      !transcript.text.isWellFormed() || transcript.text.includes("\0") ||
      typeof transcript.sha256 !== "string" || !HASH.test(transcript.sha256) ||
      createHash("sha256").update(transcript.text, "utf8").digest("hex") !== transcript.sha256 ||
      typeof audio.sha256 !== "string" || !HASH.test(audio.sha256) ||
      typeof audio.mimeType !== "string" || !MIMES.includes(audio.mimeType) ||
      typeof audio.byteLength !== "number" || !Number.isSafeInteger(audio.byteLength) ||
      audio.byteLength <= 0 || audio.byteLength > 12582912) return null;
    return Object.freeze({ chatRequestId: requestId, actorId: source.actorId });
  } catch {
    return null;
  }
}
