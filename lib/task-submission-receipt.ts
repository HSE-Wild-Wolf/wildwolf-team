import { createHash } from "node:crypto";
import { types } from "node:util";
import { canonicalTaskReviewId } from "./task-review";
import type { TaskReview } from "./task-review";
import type { RecordedVoiceTaskReview } from "./recorded-voice-task-review";
import { parseRecordedVoiceTaskSubmissionReference } from "./recorded-voice-task-submission-reference";

export type TaskSubmissionReview = TaskReview | RecordedVoiceTaskReview;

export type TaskSubmissionReceipt = Readonly<{
  title: string;
  details: string | null;
  assignedToId: string | null;
  departmentId: string | null;
  status: "OPEN" | "DONE";
  createdAt: string;
  completedAt: string | null;
}>;
export type TaskSubmissionResult =
  | Readonly<{ kind: "unsubmitted" | "unavailable" }>
  | Readonly<{ kind: "submitted"; receipt: TaskSubmissionReceipt }>;

export const TASK_SUBMISSION_SELECT = Object.freeze({
  title: true, details: true, assignedToId: true, departmentId: true,
  status: true, createdAt: true, completedAt: true,
  assignedById: true, aiChatRequestId: true,
} as const);
export type TaskSubmissionQuery = Readonly<{
  where: Readonly<{ aiChatRequestId: string }>;
  select: typeof TASK_SUBMISSION_SELECT;
}>;
export const TASK_SUBMISSION_UNAVAILABLE = Object.freeze({ kind: "unavailable" } as const);
export const TASK_SUBMISSION_UNSUBMITTED = Object.freeze({ kind: "unsubmitted" } as const);

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/;
const REVIEW_KEYS = ["version", "kind", "state", "reviewOnly", "creationEnabled", "interfaceLanguage", "source", "proposed"];
const SOURCE_KEYS = ["chatRequestId", "actorId", "entityType", "entityId", "createdAt", "originalText", "originalTextSha256"];
const PROPOSED_KEYS = ["title", "details", "target", "assignedToId", "departmentId"];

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
function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && value.isWellFormed() && !value.includes("\0");
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER.test(value);
}
function canonicalTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const instant = new Date(value);
  return Number.isFinite(Date.prototype.getTime.call(instant)) && Date.prototype.toISOString.call(instant) === value;
}
function dateIso(value: unknown): string | null {
  if (value === null || typeof value !== "object" || types.isProxy(value) || !types.isDate(value) ||
    !Number.isFinite(Date.prototype.getTime.call(value))) return null;
  return Date.prototype.toISOString.call(value);
}

/** Validates a source snapshot as data only; this authenticates nobody. */
export function parseTaskSubmissionReference(
  review: unknown,
): Readonly<{ chatRequestId: string; actorId: string }> | null {
  try {
    const snapshot = dataRecord(review, REVIEW_KEYS);
    if (!snapshot || snapshot.version !== 1 || snapshot.kind !== "task_review" ||
      snapshot.state !== "draft_not_submitted" || snapshot.reviewOnly !== true || snapshot.creationEnabled !== false ||
      snapshot.interfaceLanguage !== "en" && snapshot.interfaceLanguage !== "es") return null;
    const source = dataRecord(snapshot.source, SOURCE_KEYS);
    const proposed = dataRecord(snapshot.proposed, PROPOSED_KEYS);
    if (!source || !proposed || !PROPOSED_KEYS.every((key) => proposed[key] === null) ||
      canonicalTaskReviewId(source.chatRequestId) === null ||
      canonicalTaskReviewId(source.chatRequestId) !== source.chatRequestId ||
      !identifier(source.actorId) || /^ww-ai-verification-/i.test(source.actorId) ||
      source.entityType !== "general" && source.entityType !== "work_order" ||
      !identifier(source.entityId) || !canonicalTimestamp(source.createdAt) ||
      !text(source.originalText, 12000) || !source.originalText.trim() ||
      typeof source.originalTextSha256 !== "string" || !/^[0-9a-f]{64}$/.test(source.originalTextSha256) ||
      createHash("sha256").update(source.originalText, "utf8").digest("hex") !== source.originalTextSha256) return null;
    return Object.freeze({ chatRequestId: source.chatRequestId as string, actorId: source.actorId });
  } catch {
    return null;
  }
}

function parseSubmissionReference(value: unknown): ReturnType<typeof parseTaskSubmissionReference> {
  try {
    if (value === null || typeof value !== "object" || types.isProxy(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) return null;
    const kind = Object.getOwnPropertyDescriptor(value, "kind");
    if (!kind || !Object.hasOwn(kind, "value")) return null;
    if (kind.value === "task_review") return parseTaskSubmissionReference(value);
    if (kind.value === "recorded_voice_task_review") return parseRecordedVoiceTaskSubmissionReference(value);
    return null;
  } catch {
    return null;
  }
}

/**
 * Saved fields only, after native source eligibility. Null means no CURRENT
 * association, never permission to resend. Recorded status/time prove no delivery,
 * physical completion or completer; cleared target IDs prove no historical target.
 */
export function buildTaskSubmissionReceipt(review: TaskSubmissionReview, row: unknown): TaskSubmissionResult {
  try {
    const reference = parseSubmissionReference(review);
    if (!reference) return TASK_SUBMISSION_UNAVAILABLE;
    if (row === null) return TASK_SUBMISSION_UNSUBMITTED;
    const saved = dataRecord(row, Object.keys(TASK_SUBMISSION_SELECT));
    if (!saved || saved.aiChatRequestId !== reference.chatRequestId || saved.assignedById !== reference.actorId ||
      !text(saved.title, 200) || !saved.title.trim() ||
      saved.details !== null && !text(saved.details, 2000) ||
      saved.assignedToId !== null && !identifier(saved.assignedToId) ||
      saved.departmentId !== null && !identifier(saved.departmentId) ||
      saved.assignedToId !== null && saved.departmentId !== null ||
      saved.status !== "OPEN" && saved.status !== "DONE") return TASK_SUBMISSION_UNAVAILABLE;
    const createdAt = dateIso(saved.createdAt);
    const completedAt = saved.completedAt === null ? null : dateIso(saved.completedAt);
    if (createdAt === null || saved.completedAt !== null && completedAt === null ||
      saved.status === "OPEN" && saved.completedAt !== null) return TASK_SUBMISSION_UNAVAILABLE;
    return Object.freeze({
      kind: "submitted",
      receipt: Object.freeze({
        title: saved.title, details: saved.details,
        assignedToId: saved.assignedToId, departmentId: saved.departmentId,
        status: saved.status, createdAt, completedAt,
      }),
    });
  } catch {
    return TASK_SUBMISSION_UNAVAILABLE;
  }
}
