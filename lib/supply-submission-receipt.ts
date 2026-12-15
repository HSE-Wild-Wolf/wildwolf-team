import type { SupplyReview } from './supply-review';
import { AlertResolution, AlertStatus, BoxSize, Urgency } from './generated/prisma/enums';

export type SupplySubmissionReceipt = Readonly<{
  itemName: string;
  notes: string | null;
  urgency: Urgency | null;
  boxSize: BoxSize | null;
  supplySize: string | null;
  status: AlertStatus;
  resolution: AlertResolution | null;
  createdAt: string;
  resolvedAt: string | null;
}>;
export type SupplySubmissionResult =
  | Readonly<{ kind: 'unsubmitted' | 'test' | 'unavailable' }>
  | Readonly<{ kind: 'submitted'; receipt: SupplySubmissionReceipt }>;

const SELECT = {
  itemName: true, notes: true, urgency: true, boxSize: true, supplySize: true,
  status: true, resolution: true, createdAt: true, resolvedAt: true,
  category: true, reportedById: true, aiChatRequestId: true,
} as const;
export type SupplySubmissionQuery = Readonly<{
  where: Readonly<{ aiChatRequestId: string }>;
  select: typeof SELECT;
}>;
export type SupplySubmissionFinder = (args: SupplySubmissionQuery) => Promise<unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/;
const REVIEW_KEYS = ['id', 'actorId', 'interfaceLanguage', 'isTest', 'originalText', 'itemName', 'notes'];
function dataRecord(value: unknown, keys: readonly string[], exact = false): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
    exact && Reflect.ownKeys(value).length !== keys.length) return null;
  const data: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return null;
    data[key] = descriptor.value;
  }
  return data;
}
function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && value.isWellFormed() && !value.includes('\0');
}
function nullableText(value: unknown, max: number): value is string | null {
  return value === null || text(value, max);
}
function member<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}
function iso(value: unknown): string | null {
  if (!(value instanceof Date) || !Number.isFinite(Date.prototype.getTime.call(value))) return null;
  return Date.prototype.toISOString.call(value);
}

/**
 * Read a receipt only after the caller has loaded the durable SupplyReview and
 * resolved its current active session actor. A UUID alone grants no access.
 * Saved resolution/status describe the recorded marking, not physical stock proof.
 * Null legacy resolution/time remain unknown; never infer RESTOCKED or a date.
 */
export async function loadSupplySubmissionReceipt(
  draft: SupplyReview,
  actorId: string,
  findUnique: SupplySubmissionFinder,
): Promise<SupplySubmissionResult> {
  try {
    const source = dataRecord(draft, REVIEW_KEYS, true);
    if (!source || typeof actorId !== 'string' || !IDENTIFIER.test(actorId) || source.actorId !== actorId ||
      typeof source.id !== 'string' || !UUID.test(source.id) || typeof source.isTest !== 'boolean' ||
      source.interfaceLanguage !== 'en' && source.interfaceLanguage !== 'es' ||
      !text(source.originalText, 12000) || !source.originalText.trim()) return { kind: 'unavailable' };
    const trimmed = source.originalText.trim();
    if (source.itemName !== (trimmed.length <= 200 ? trimmed : '') ||
      source.notes !== (source.originalText.length <= 2000 ? source.originalText : '')) return { kind: 'unavailable' };
    if (source.isTest) return { kind: 'test' };
    const sourceId = source.id;
    const result = await findUnique({ where: { aiChatRequestId: sourceId }, select: SELECT });
    if (result === null) return { kind: 'unsubmitted' };
    const row = dataRecord(result, Object.keys(SELECT));
    if (!row || row.aiChatRequestId !== sourceId || row.reportedById !== actorId || row.category !== 'SUPPLY' ||
      !text(row.itemName, 200) || !row.itemName.trim() || !nullableText(row.notes, 2000) ||
      !nullableText(row.supplySize, 100) ||
      row.urgency !== null && !member(row.urgency, Object.values(Urgency)) ||
      row.boxSize !== null && !member(row.boxSize, Object.values(BoxSize)) ||
      !member(row.status, Object.values(AlertStatus)) ||
      row.resolution !== null && !member(row.resolution, Object.values(AlertResolution))) return { kind: 'unavailable' };
    const createdAt = iso(row.createdAt), resolvedAt = row.resolvedAt === null ? null : iso(row.resolvedAt);
    if (createdAt === null || row.resolvedAt !== null && resolvedAt === null ||
      row.status === 'OPEN' && (row.resolution !== null || resolvedAt !== null)) return { kind: 'unavailable' };
    return Object.freeze({
      kind: 'submitted',
      receipt: Object.freeze({
        itemName: row.itemName, notes: row.notes, urgency: row.urgency,
        boxSize: row.boxSize, supplySize: row.supplySize, status: row.status,
        resolution: row.resolution, createdAt, resolvedAt,
      }),
    });
  } catch {
    return { kind: 'unavailable' };
  }
}
