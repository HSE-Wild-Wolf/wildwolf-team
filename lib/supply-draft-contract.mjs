import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const VERSION = 1;
const ACTION = 'review-supply-draft';
const INPUT_KEYS = ['chatRequestId', 'actorId', 'entityType', 'entityId', 'originalMessage', 'interfaceLanguage', 'isTest'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,99}$/;

function ensure(condition, message) {
  if (!condition) throw new TypeError(message);
}

function verifiedInput(input) {
  ensure(input !== null && typeof input === 'object' && Object.getPrototypeOf(input) === Object.prototype,
    'Expected a plain verified-source object.');
  ensure(Reflect.ownKeys(input).length === INPUT_KEYS.length && INPUT_KEYS.every(key => Object.hasOwn(input, key)),
    'Unexpected or missing verified-source fields.');
  for (const key of INPUT_KEYS) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    ensure(descriptor && Object.hasOwn(descriptor, 'value'), 'Verified-source fields must be data properties.');
  }
  ensure(typeof input.chatRequestId === 'string' && UUID.test(input.chatRequestId), 'Invalid chat request UUID.');
  ensure(typeof input.actorId === 'string' && IDENTIFIER.test(input.actorId), 'Invalid actor identifier.');
  ensure(input.entityType === 'general' || input.entityType === 'work_order', 'Invalid entity type.');
  ensure(typeof input.entityId === 'string' && IDENTIFIER.test(input.entityId), 'Invalid entity identifier.');
  ensure(typeof input.originalMessage === 'string' && input.originalMessage.length <= 12000 &&
    input.originalMessage.trim().length > 0 && input.originalMessage.isWellFormed() && !input.originalMessage.includes('\0'),
  'Original message must be nonempty, well-formed text of at most 12000 characters.');
  ensure(input.interfaceLanguage === 'en' || input.interfaceLanguage === 'es', 'Invalid interface language.');
  ensure(typeof input.isTest === 'boolean', 'Test context must be an explicit boolean.');
  return {
    chatRequestId: input.chatRequestId.toLowerCase(), actorId: input.actorId,
    entityType: input.entityType, entityId: input.entityId,
    originalMessage: input.originalMessage, interfaceLanguage: input.interfaceLanguage, isTest: input.isTest,
  };
}

function keyFor(source, action) {
  ensure(typeof action === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(action), 'Invalid action name.');
  const identity = ['wild-wolf-supply-draft', VERSION, action, source.chatRequestId,
    source.actorId, source.entityType, source.entityId, source.isTest];
  return 'ww-supply-draft:v1:' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function immutable(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Deterministic deduplication identifier, NOT a handle, credential, or authorization.
 * The action parameter separates preparation/review from any future submission intent.
 */
export function supplyDraftIdempotencyKey(verifiedSource, action = ACTION) {
  return keyFor(verifiedInput(verifiedSource), action);
}

/**
 * Pure preparation only. The caller must load the durable chat request and resolve
 * its active session actor/entity/test status server-side before calling this helper.
 * Name selection is honor-system attribution, not proof of physical identity.
 * originalMessage must be the exact persisted chat message; the existing service
 * trims before saving, so this does not recover the employee's pre-save whitespace.
 * interfaceLanguage is a validated UI/response preference, NOT detected speech or
 * text language. Store that preference with the draft; the chat has no language column.
 *
 * The caller must persist this result against the existing chat request atomically,
 * enforcing idempotency and rejecting changed source data under the same identity.
 * Preserve employee edits separately: retries must never overwrite those edits.
 * This helper authenticates nobody, persists nothing and issues no draft handle.
 */
export function prepareSupplyDraft(verifiedSource) {
  const source = verifiedInput(verifiedSource);
  return immutable({
    version: VERSION,
    kind: 'supply_draft',
    action: ACTION,
    state: 'draft_not_submitted',
    idempotencyKey: keyFor(source, ACTION),
    source: {
      chatRequestId: source.chatRequestId,
      actorId: source.actorId,
      entityType: source.entityType,
      entityId: source.entityId,
      interfaceLanguage: source.interfaceLanguage,
      originalText: source.originalMessage,
    },
    isTest: source.isTest,
    proposed: { itemName: null, quantity: null, quantityUnit: null, urgency: null, size: null },
    unknownFields: ['itemName', 'quantity', 'quantityUnit', 'urgency', 'size'],
  });
}

/**
 * Compare a stored/transported draft against the caller's freshly resolved durable
 * source and stored interface/review context. This validates data equality, NOT the caller's identity
 * or permission. Never obtain verifiedSource from a model or the review request body.
 * Returns a fresh immutable canonical copy; editable form values are a separate layer.
 */
export function validateSupplyDraftForReview(draft, verifiedSource) {
  const expected = prepareSupplyDraft(verifiedSource);
  ensure(isDeepStrictEqual(draft, expected), 'Draft does not match the verified source and review context.');
  return expected;
}