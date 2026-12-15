import { prepareSupplyDraft } from './supply-draft-contract.mjs';

const DESTINATION = '/inventory/new';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Fixed local login continuation only; this function grants no draft access. */
export function canonicalSupplyDestination(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512 || value.includes('#')) return '/';
  const queryIndex = value.indexOf('?');
  const path = queryIndex === -1 ? value : value.slice(0, queryIndex);
  if (path !== DESTINATION) return '/';
  const query = queryIndex === -1 ? '' : value.slice(queryIndex + 1);
  if (query && query.split('&').some(part => !part || !part.includes('='))) return '/';
  // URLSearchParams intentionally decodes/recodes query values, never the path.
  const params = new URLSearchParams(query);
  for (const key of params.keys()) {
    if ((key !== 'aiDraft' && key !== 'lang') || params.getAll(key).length !== 1) return '/';
  }
  const id = params.get('aiDraft');
  const language = params.get('lang');
  if (id !== null && !UUID.test(id)) return '/';
  if (language !== null && language !== 'en' && language !== 'es') return '/';
  const canonical = new URLSearchParams();
  if (id !== null) canonical.set('aiDraft', id.toLowerCase());
  if (language !== null) canonical.set('lang', language);
  const suffix = canonical.toString();
  return DESTINATION + (suffix ? '?' + suffix : '');
}

export type SupplyReview = Readonly<{
  id: string;
  actorId: string;
  interfaceLanguage: 'en' | 'es';
  isTest: boolean;
  originalText: string;
  itemName: string;
  notes: string;
}>;

/**
 * Adapt a server-loaded completed chat row for the existing editable supply form.
 * Caller resolves the current active session and loads the row from durable storage;
 * neither a UUID nor this helper establishes authorization or physical identity.
 * Original text remains untrusted display data and must be escaped by the renderer.
 * No source truncation, inferred classification, DB access or submission occurs.
 */
export function buildSupplyReview(row: unknown, actorId: unknown, interfaceLanguage: unknown): SupplyReview {
  if (!row || typeof row !== 'object' || Object.getPrototypeOf(row) !== Object.prototype) {
    throw new TypeError('Expected a durable chat row.');
  }
  const data = row as Record<string, unknown>;
  for (const key of ['id', 'actor_id', 'state', 'entity_type', 'entity_id', 'message', 'is_test']) {
    const descriptor = Object.getOwnPropertyDescriptor(data, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new TypeError('Incomplete or malformed chat row.');
  }
  if (data.actor_id !== actorId) throw new TypeError('Chat row belongs to a different actor.');
  if (data.state !== 'complete') throw new TypeError('Chat row is not complete.');
  const draft = prepareSupplyDraft({
    chatRequestId: data.id,
    actorId: data.actor_id,
    entityType: data.entity_type,
    entityId: data.entity_id,
    originalMessage: data.message,
    interfaceLanguage,
    isTest: data.is_test,
  });
  const originalText: string = draft.source.originalText;
  const trimmed = originalText.trim();
  return Object.freeze({
    id: draft.source.chatRequestId,
    actorId: draft.source.actorId,
    interfaceLanguage: draft.source.interfaceLanguage,
    isTest: draft.isTest,
    originalText,
    itemName: trimmed.length <= 200 ? trimmed : '',
    notes: originalText.length <= 2000 ? originalText : '',
  });
}