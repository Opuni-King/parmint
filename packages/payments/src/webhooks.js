import { createHmac, timingSafeEqual } from 'node:crypto';
import { PaymentError, invalid } from './errors.js';

// Webhook signing, Stripe-style: header "t=<unix>,v1=<hex hmac-sha256>"
// over the string "<t>.<rawBody>". Verification enforces a replay window
// (default 5 minutes) and compares signatures in constant time. Multiple
// v1 signatures are accepted so secrets can be rotated with an overlap
// window (sign with both secrets, verify against either).
export const DEFAULT_TOLERANCE_SECONDS = 300;

const MAX_HEADER_LENGTH = 1024;
const MAX_SIGNATURES = 8;

function requireSecret(secret) {
  if (typeof secret !== 'string' || secret.length === 0) throw invalid('webhook secret is required');
}

function requireBody(rawBody) {
  if (typeof rawBody === 'string') return rawBody;
  // Convenience for signers: objects are JSON-serialized. Verifiers should
  // always pass the RAW body string — re-serializing a parsed object does
  // not reproduce the signed bytes.
  if (rawBody !== null && typeof rawBody === 'object' && !Buffer.isBuffer(rawBody)) {
    try {
      return JSON.stringify(rawBody);
    } catch {
      throw invalid('webhook body must be a raw string or JSON-serializable object');
    }
  }
  throw invalid('webhook body must be a raw string');
}

export function signWebhook(rawBody, secret, { timestamp = Math.floor(Date.now() / 1000) } = {}) {
  requireSecret(secret);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw invalid('webhook timestamp must be a positive integer (unix seconds)');
  }
  const body = requireBody(rawBody);
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return { header: `t=${timestamp},v1=${signature}`, timestamp, signature, body };
}

export function verifyWebhook(rawBody, header, secret, {
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
  now = Math.floor(Date.now() / 1000),
} = {}) {
  requireSecret(secret);
  // A NaN/negative tolerance or clock must never silently disable the
  // replay window (Math.abs(x) > NaN is false, which would accept any age).
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) {
    throw invalid('toleranceSeconds must be a non-negative number');
  }
  if (!Number.isFinite(now)) throw invalid('now must be unix seconds');
  if (typeof header !== 'string' || header.length === 0) {
    throw new PaymentError('webhook_verification_failed', 'missing signature header');
  }
  if (header.length > MAX_HEADER_LENGTH) {
    throw new PaymentError('webhook_verification_failed', 'signature header too large');
  }
  const body = requireBody(rawBody);
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 't') {
      // Exactly one timestamp, digits only: "1e9", "1000.5", "+1000" and a
      // second t= are all malformed, never reinterpreted.
      if (timestamp !== null || !/^\d{1,15}$/.test(v)) {
        throw new PaymentError('webhook_verification_failed', 'malformed signature header');
      }
      timestamp = Number(v);
    }
    if (k === 'v1' && v) signatures.push(v);
  }
  if (timestamp === null || !Number.isSafeInteger(timestamp) || timestamp <= 0
      || signatures.length === 0 || signatures.length > MAX_SIGNATURES) {
    throw new PaymentError('webhook_verification_failed', 'malformed signature header');
  }
  if (Math.abs(now - timestamp) > toleranceSeconds) {
    throw new PaymentError('webhook_verification_failed', 'webhook timestamp outside replay tolerance window');
  }
  const expected = Buffer.from(
    createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex'),
    'utf8',
  );
  const ok = signatures.some((sig) => {
    const candidate = Buffer.from(sig, 'utf8');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
  if (!ok) throw new PaymentError('webhook_verification_failed', 'webhook signature mismatch');
  return { timestamp };
}
