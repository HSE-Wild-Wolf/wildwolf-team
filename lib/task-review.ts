import { createHash } from "node:crypto";
import { types } from "node:util";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/;

export type TaskReviewActor = Readonly<{
  id: string;
  role: "ADMIN" | "MANAGER";
  active: true;
  preferredLang: "EN" | "ES";
}>;

export type TaskReview = Readonly<{
  version: 1;
  kind: "task_review";
  state: "draft_not_submitted";
  reviewOnly: true;
  creationEnabled: false;
  interfaceLanguage: "en" | "es";
  source: Readonly<{
    chatRequestId: string;
    actorId: string;
    entityType: "general" | "work_order";
    entityId: string;
    createdAt: string;
    originalText: string;
    originalTextSha256: string;
  }>;
  proposed: Readonly<{
    title: null;
    details: null;
    target: null;
    assignedToId: null;
    departmentId: null;
  }>;
}>;

function ensure(value: unknown): asserts value {
  if (!value) throw new TypeError("Invalid Task review source.");
}

function dataRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  ensure(value !== null && typeof value === "object" && !types.isProxy(value));
  ensure(Object.getPrototypeOf(value) === Object.prototype);
  ensure(Reflect.ownKeys(value).length === keys.length);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    ensure(descriptor && Object.hasOwn(descriptor, "value"));
  }
  return value as Record<string, unknown>;
}

export function canonicalTaskReviewId(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

/** Validates an already-authorized server projection; this authenticates nobody. */
export function parseTaskReviewActor(value: unknown): TaskReviewActor | null {
  try {
    const actor = dataRecord(value, ["id", "role", "active", "preferredLang"]);
    ensure(typeof actor.id === "string" && IDENTIFIER.test(actor.id));
    ensure(!/^ww-ai-verification-/i.test(actor.id));
    ensure(actor.active === true && (actor.role === "ADMIN" || actor.role === "MANAGER"));
    ensure(actor.preferredLang === "EN" || actor.preferredLang === "ES");
    return Object.freeze({
      id: actor.id,
      role: actor.role,
      active: true,
      preferredLang: actor.preferredLang,
    });
  } catch {
    return null;
  }
}

function canonicalTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const instant = new Date(value);
  return Number.isFinite(instant.getTime()) && instant.toISOString() === value;
}

/**
 * Pure, Task-only preparation from trusted server projections, never URL/model data.
 * readProjection must supply the FIRST immutable caller binding and authoritative
 * voice/Live existence checks. This module establishes no database or session facts.
 * copy_capable proves only current typed provenance, never Task/printing authority.
 * The exact persisted original is reference data, not present creation consent.
 */
export function buildTaskReview(projection: unknown, authorizedActor: unknown): TaskReview {
  const actor = parseTaskReviewActor(authorizedActor);
  ensure(actor);
  const facts = dataRecord(projection, ["source", "callerBinding", "hasVoiceReservation", "hasLiveDelegation"]);
  const source = dataRecord(facts.source, ["id", "actor_id", "entity_type", "entity_id", "message", "state", "is_test", "created_at"]);
  const requestId = canonicalTaskReviewId(source.id);
  ensure(requestId && source.actor_id === actor.id);
  ensure(source.state === "complete" && source.is_test === false);
  ensure(source.entity_type === "general" || source.entity_type === "work_order");
  ensure(typeof source.entity_id === "string" && IDENTIFIER.test(source.entity_id));
  ensure(typeof source.message === "string" && source.message.length <= 12000 &&
    source.message.trim().length > 0 && source.message.isWellFormed() && !source.message.includes("\0"));
  ensure(canonicalTimestamp(source.created_at));
  const caller = dataRecord(facts.callerBinding, ["requestId", "actorId", "mode", "hasVoiceSource"]);
  ensure(canonicalTaskReviewId(caller.requestId) === requestId && caller.actorId === actor.id);
  ensure(caller.mode === "copy_capable" && caller.hasVoiceSource === false);
  ensure(facts.hasVoiceReservation === false && facts.hasLiveDelegation === false);

  return Object.freeze({
    version: 1,
    kind: "task_review",
    state: "draft_not_submitted",
    reviewOnly: true,
    creationEnabled: false,
    interfaceLanguage: actor.preferredLang === "ES" ? "es" : "en",
    source: Object.freeze({
      chatRequestId: requestId,
      actorId: actor.id,
      entityType: source.entity_type,
      entityId: source.entity_id,
      createdAt: source.created_at,
      originalText: source.message,
      originalTextSha256: createHash("sha256").update(source.message, "utf8").digest("hex"),
    }),
    proposed: Object.freeze({
      title: null,
      details: null,
      target: null,
      assignedToId: null,
      departmentId: null,
    }),
  });
}
