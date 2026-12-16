import "server-only";

import { types } from "node:util";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { sendLocalizedPushToUsers } from "@/lib/push";
import { loadNativeTaskReview } from "./task-review-native";
import { loadNativeRecordedVoiceTaskReview } from "./recorded-voice-task-review-native";
import { parseRecordedVoiceTaskSubmissionReference } from "./recorded-voice-task-submission-reference";
import {
  buildTaskSubmissionReceipt, parseTaskSubmissionReference,
  TASK_SUBMISSION_SELECT, TASK_SUBMISSION_UNAVAILABLE,
} from "./task-submission-receipt";
import type { TaskSubmissionReceipt, TaskSubmissionReview } from "./task-submission-receipt";

export type TaskSourceSubmissionCode =
  | "invalid_input" | "title_required" | "title_too_long" | "details_too_long"
  | "target_required" | "target_conflict" | "person_unavailable" | "department_unavailable";
export type TaskSourceSubmissionResult =
  | typeof TASK_SUBMISSION_UNAVAILABLE
  | Readonly<{ kind: "submitted"; receipt: TaskSubmissionReceipt }>
  | Readonly<{ kind: "invalid"; code: TaskSourceSubmissionCode }>;

type TaskInput = {
  title: string; details: string | null;
  target: "everyone" | "person" | "department";
  assignedToId: string | null; departmentId: string | null;
};
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/;
const INPUT_KEYS = ["title", "details", "target", "assignedToId", "departmentId"];
const invalid = (code: TaskSourceSubmissionCode) => Object.freeze({ kind: "invalid", code } as const);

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
function plainText(value: unknown): value is string {
  return typeof value === "string" && value.isWellFormed() && !value.includes("\0");
}
function parseInput(value: unknown):
  { ok: true; value: TaskInput } | { ok: false; code: TaskSourceSubmissionCode } {
  const input = dataRecord(value, INPUT_KEYS);
  if (!input || !plainText(input.title) ||
    input.details !== null && !plainText(input.details) ||
    input.assignedToId !== null && !plainText(input.assignedToId) ||
    input.departmentId !== null && !plainText(input.departmentId)) return { ok: false, code: "invalid_input" };
  const title = input.title.trim();
  if (!title) return { ok: false, code: "title_required" };
  if (title.length > 200) return { ok: false, code: "title_too_long" };
  const details = input.details === null ? null : input.details.trim();
  if (details !== null && details.length > 2000) return { ok: false, code: "details_too_long" };
  const assignedToId = input.assignedToId === null ? null : input.assignedToId.trim() || null;
  const departmentId = input.departmentId === null ? null : input.departmentId.trim() || null;
  if (assignedToId !== null && !IDENTIFIER.test(assignedToId) ||
    departmentId !== null && !IDENTIFIER.test(departmentId)) return { ok: false, code: "invalid_input" };
  if (assignedToId !== null && departmentId !== null) return { ok: false, code: "target_conflict" };
  const target = input.target;
  if (target !== "everyone" && target !== "person" && target !== "department") return { ok: false, code: "target_required" };
  if (target === "everyone" && (assignedToId !== null || departmentId !== null) ||
    target === "person" && departmentId !== null ||
    target === "department" && assignedToId !== null) return { ok: false, code: "target_conflict" };
  if (target === "person" && assignedToId === null ||
    target === "department" && departmentId === null) return { ok: false, code: "target_required" };
  return { ok: true, value: { title, details, target, assignedToId, departmentId } };
}

function departmentRecipients(value: unknown, actorId: string): string[] {
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype ||
    Reflect.ownKeys(value).length !== value.length + 1) throw new TypeError("Invalid Task recipients.");
  const ids: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    const member = descriptor && Object.hasOwn(descriptor, "value") ? dataRecord(descriptor.value, ["id"]) : null;
    if (!member || typeof member.id !== "string" || !IDENTIFIER.test(member.id) || member.id === actorId) {
      throw new TypeError("Invalid Task recipient.");
    }
    ids.push(member.id);
  }
  if (new Set(ids).size !== ids.length) throw new TypeError("Invalid Task recipients.");
  return ids;
}

/**
 * Explicit initial submission only; each exported entry fixes its native source.
 * Fresh native source authorization precedes saved receipt and edited input.
 * Unique association protects a CURRENT row, not an eternal attempt ledger.
 * Unknown creates reconcile once; callers must offer status-only recovery.
 */
export async function submitNativeTaskSource(
  requestId: unknown,
  editedInput: unknown,
): Promise<TaskSourceSubmissionResult> {
  // Typed provenance remains strict; never fall through to the voice loader.
  const review = await loadNativeTaskReview(requestId);
  const reference = parseTaskSubmissionReference(review);
  if (!review || !reference) return TASK_SUBMISSION_UNAVAILABLE;
  return submitAuthorizedTaskSource(review, reference, editedInput);
}

/** Separate fresh native voice authorization; no typed impersonation or replay. */
export async function submitNativeRecordedVoiceTaskSource(
  requestId: unknown,
  editedInput: unknown,
): Promise<TaskSourceSubmissionResult> {
  const review = await loadNativeRecordedVoiceTaskReview(requestId);
  const reference = parseRecordedVoiceTaskSubmissionReference(review);
  if (!review || !reference) return TASK_SUBMISSION_UNAVAILABLE;
  return submitAuthorizedTaskSource(review, reference, editedInput);
}

// Not an RPC or a raw-reference authorization entry. Both callers above freshly
// resolve their fixed source before this one receipt/create/reconcile/effect body.
async function submitAuthorizedTaskSource(
  review: TaskSubmissionReview,
  reference: Readonly<{ chatRequestId: string; actorId: string }>,
  editedInput: unknown,
): Promise<TaskSourceSubmissionResult> {
  const readReceipt = async () => {
    try {
      const row = await db.task.findUnique({
        where: { aiChatRequestId: reference.chatRequestId },
        select: TASK_SUBMISSION_SELECT,
      });
      return buildTaskSubmissionReceipt(review, row);
    } catch {
      return TASK_SUBMISSION_UNAVAILABLE;
    }
  };
  const reconcile = async (): Promise<TaskSourceSubmissionResult> => {
    const result = await readReceipt();
    return result.kind === "submitted" ? result : TASK_SUBMISSION_UNAVAILABLE;
  };
  const existing = await readReceipt();
  if (existing.kind === "submitted") return existing;
  if (existing.kind !== "unsubmitted") return TASK_SUBMISSION_UNAVAILABLE;

  let parsed: ReturnType<typeof parseInput>;
  try {
    parsed = parseInput(editedInput);
  } catch {
    return invalid("invalid_input");
  }
  if (!parsed.ok) return invalid(parsed.code);
  const input = parsed.value;
  let targetName: string | null = null;
  try {
    if (input.target === "person") {
      const found = await db.user.findUnique({
        where: { id: input.assignedToId! }, select: { id: true, name: true, active: true },
      });
      if (found === null) return invalid("person_unavailable");
      const person = dataRecord(found, ["id", "name", "active"]);
      if (!person || person.id !== input.assignedToId || !plainText(person.name) ||
        typeof person.active !== "boolean") return TASK_SUBMISSION_UNAVAILABLE;
      if (!person.active) return invalid("person_unavailable");
      targetName = person.name;
    } else if (input.target === "department") {
      const found = await db.department.findUnique({
        where: { id: input.departmentId! }, select: { id: true, name: true },
      });
      if (found === null) return invalid("department_unavailable");
      const department = dataRecord(found, ["id", "name"]);
      if (!department || department.id !== input.departmentId || !plainText(department.name)) return TASK_SUBMISSION_UNAVAILABLE;
      targetName = department.name;
    }
  } catch {
    return TASK_SUBMISSION_UNAVAILABLE;
  }

  let created: unknown;
  try {
    created = await db.task.create({
      data: {
        title: input.title, details: input.details,
        assignedToId: input.assignedToId, departmentId: input.departmentId,
        assignedById: reference.actorId, aiChatRequestId: reference.chatRequestId,
      },
      select: TASK_SUBMISSION_SELECT,
    });
  } catch {
    // P2002 or uncertain acknowledgement: the stored winner is the only answer.
    return reconcile();
  }
  const result = buildTaskSubmissionReceipt(review, created);
  if (result.kind !== "submitted" || result.receipt.title !== input.title ||
    result.receipt.details !== input.details || result.receipt.assignedToId !== input.assignedToId ||
    result.receipt.departmentId !== input.departmentId || result.receipt.status !== "OPEN" ||
    result.receipt.completedAt !== null) return reconcile();

  // Only a known insert winner reaches notification. A crash can still lose push;
  // a receipt never claims delivery, and recovery never sends it again.
  try {
    let recipientIds: string[] | "all" = "all";
    if (input.target === "person") recipientIds = [input.assignedToId!];
    else if (input.target === "department") {
      recipientIds = departmentRecipients(await db.user.findMany({
        where: { departmentId: input.departmentId!, active: true, id: { not: reference.actorId } },
        select: { id: true },
      }), reference.actorId);
    }
    await sendLocalizedPushToUsers(recipientIds, {
      EN: { title: targetName ? `New task for ${targetName}` : "New task for everyone", body: input.title, url: "/tasks" },
      ES: { title: targetName ? `Nueva tarea para ${targetName}` : "Nueva tarea para todos", body: input.title, url: "/tasks" },
    });
  } catch {
    // The validated committed row remains authoritative after best-effort effects.
  }
  for (const path of ["/tasks", "/"]) {
    try { revalidatePath(path); } catch { /* Saved outcome survives cache failure. */ }
  }
  return result;
}
