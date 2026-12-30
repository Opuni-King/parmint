import { createHmac, timingSafeEqual } from 'node:crypto';
import { PaymentError, invalid } from './errors.js';

// Webhook signing, Stripe-style: header "t=<unix>,v1=<hex hmac-sha256>"
// over the string "<t>.<rawBody>". Verification enforces a replay window
// (default 5 minutes) and compares signatures in constant time.
export const DEFAULT_TOLERANCE_SECONDS = 300;

export function signWebhook(rawBody, secret, { timestamp = Math.floor(Date.now() / 1000) } = {}) {
  if (typeof secret !== 'string' || secret.length === 0) throw invalid('webhook secret is required');
  const body = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return { header: `t=${timestamp},v1=${signature}`, timestamp, signature, body };
}

export function verifyWebhook(rawBody, header, secret, {
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
  now = Math.floor(Date.now() / 1000),
} = {}) {
  if (typeof secret !== 'string' || secret.length === 0) throw invalid('webhook secret is required');
  if (typeof header !== 'string') throw new PaymentError('webhook_verification_failed', 'missing signature header');
  const body = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2).map((s) => s?.trim());
    if (k === 't') timestamp = Number(v);
    if (k === 'v1' && v) signatures.push(v);
  }
  if (!Number.isFinite(timestamp) || signatures.length === 0) {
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
