import { randomUUID } from 'node:crypto';
import { PaymentError, invalid } from './errors.js';
import { normalizeAmount } from './amounts.js';
import { validateId, validateMetadata, validateNow, validateOptionalText } from './validation.js';

// Payment intent lifecycle:
//   created -> pending -> settled | expired | failed
//   created -> expired | failed
// Terminal: settled, expired, failed. Transitions are pure: they return a
// new frozen object and never mutate the input.
export const INTENT_STATUSES = ['created', 'pending', 'settled', 'expired', 'failed'];
export const TERMINAL_STATUSES = new Set(['settled', 'expired', 'failed']);

const TRANSITIONS = {
  created: { submit: 'pending', expire: 'expired', fail: 'failed' },
  pending: { settle: 'settled', expire: 'expired', fail: 'failed' },
  settled: {},
  expired: {},
  failed: {},
};

const ASSET_RE = /^[A-Z][A-Z0-9]{1,11}$/;
const CHAIN_RE = /^[a-z][a-z0-9-]{1,31}$/;

export function validatePaymentParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw invalid('payment params must be an object');
  const { amount, asset, chain, recipient, description, metadata, reference } = params;
  const normalizedAmount = normalizeAmount(amount);
  if (typeof asset !== 'string' || !ASSET_RE.test(asset)) throw invalid('asset must be an uppercase symbol like USDC');
  if (typeof chain !== 'string' || !CHAIN_RE.test(chain)) throw invalid('chain must be a lowercase slug like base or ethereum');
  if (typeof recipient !== 'string' || recipient.length < 3 || recipient.length > 128 || /\s/.test(recipient)) {
    throw invalid('recipient must be a non-empty address string without whitespace');
  }
  validateOptionalText(description, 'description', 500);
  validateOptionalText(reference, 'reference', 128, { allowEmpty: false });
  const cleanMetadata = validateMetadata(metadata);
  return { amount: normalizedAmount, asset, chain, recipient, description, reference, metadata: cleanMetadata };
}

export function createPaymentIntent(params, { now = new Date(), id = `pi_${randomUUID()}`, expiresInSeconds = 3600 } = {}) {
  validateNow(now);
  validateId(id);
  const v = validatePaymentParams(params);
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds <= 0 || expiresInSeconds > 7 * 24 * 3600) {
    throw invalid('expiresInSeconds must be an integer between 1 and 604800');
  }
  const createdAt = now.toISOString();
  return Object.freeze({
    id,
    object: 'payment_intent',
    status: 'created',
    amount: v.amount,
    asset: v.asset,
    chain: v.chain,
    recipient: v.recipient,
    ...(v.description !== undefined ? { description: v.description } : {}),
    ...(v.reference !== undefined ? { reference: v.reference } : {}),
    metadata: v.metadata,
    createdAt,
    expiresAt: new Date(now.getTime() + expiresInSeconds * 1000).toISOString(),
    settledAt: null,
    failureReason: null,
    history: Object.freeze([{ status: 'created', at: createdAt }]),
  });
}

export function transitionIntent(intent, event, { now = new Date(), failureReason } = {}) {
  validateNow(now);
  validateOptionalText(failureReason, 'failureReason', 500);
  if (!intent || typeof intent !== 'object' || !INTENT_STATUSES.includes(intent.status)
      || !Array.isArray(intent.history) || Number.isNaN(Date.parse(intent.expiresAt))) {
    throw invalid('intent must be a payment intent created by createPaymentIntent');
  }
  const next = TRANSITIONS[intent.status]?.[event];
  if (!next) {
    throw new PaymentError('invalid_transition', `cannot apply "${event}" to a ${intent.status} payment intent`);
  }
  if (event === 'expire' && now.getTime() < Date.parse(intent.expiresAt)) {
    throw new PaymentError('not_expired', 'payment intent has not reached its expiry time');
  }
  if (event === 'settle' && now.getTime() >= Date.parse(intent.expiresAt)) {
    throw new PaymentError('intent_expired', 'payment intent expired before settlement');
  }
  const at = now.toISOString();
  return Object.freeze({
    ...intent,
    status: next,
    settledAt: next === 'settled' ? at : intent.settledAt,
    failureReason: next === 'failed' ? (failureReason ?? 'failed') : intent.failureReason,
    history: Object.freeze([...intent.history, { status: next, at }]),
  });
}

// Convenience: if a non-terminal intent is past expiry, return its expired
// form; otherwise return it unchanged.
export function expireIfDue(intent, now = new Date()) {
  validateNow(now);
  if (!intent || typeof intent !== 'object' || !INTENT_STATUSES.includes(intent.status)) {
    throw invalid('intent must be a payment intent created by createPaymentIntent');
  }
  if (!TERMINAL_STATUSES.has(intent.status) && now.getTime() >= Date.parse(intent.expiresAt)) {
    return transitionIntent(intent, 'expire', { now });
  }
  return intent;
}
