import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export class ParmintApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ParmintApiError';
    this.status = status;
    this.code = code;
  }
}

// Server-side SDK (the API key must never ship to a browser/mobile client).
export class ParmintClient {
  constructor({ baseUrl, apiKey, fetchImpl = fetch } = {}) {
    if (!baseUrl) throw new Error('baseUrl is required');
    if (!apiKey) throw new Error('apiKey is required (from env, never hardcoded)');
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
  }

  async #request(method, path, { body, idempotencyKey } = {}) {
    const headers = { authorization: `Bearer ${this.apiKey}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    const res = await this.fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ParmintApiError(
        res.status,
        data?.error?.code ?? 'unknown_error',
        data?.error?.message ?? `request failed with ${res.status}`,
      );
    }
    return data;
  }

  health() {
    return this.#request('GET', '/health');
  }

  // An idempotency key is generated automatically unless one is supplied,
  // so safe retries of this call cannot create duplicate intents.
  createPaymentIntent(params, { idempotencyKey = randomUUID() } = {}) {
    return this.#request('POST', '/v1/payment-intents', { body: params, idempotencyKey });
  }

  getPaymentIntent(id) {
    return this.#request('GET', `/v1/payment-intents/${encodeURIComponent(id)}`);
  }

  createInvoice(params, { idempotencyKey = randomUUID() } = {}) {
    return this.#request('POST', '/v1/invoices', { body: params, idempotencyKey });
  }
}

// Verify an incoming Parmint webhook. Throws on tampering, wrong secret, or
// a timestamp outside the replay tolerance window (default 5 minutes).
// Pass the RAW request body string, not a re-serialized object.
export function verifyWebhookSignature(rawBody, header, secret, {
  toleranceSeconds = 300,
  now = Math.floor(Date.now() / 1000),
} = {}) {
  if (!secret) throw new Error('webhook secret is required');
  if (typeof header !== 'string') throw new Error('missing signature header');
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2).map((s) => s?.trim());
    if (k === 't') timestamp = Number(v);
    if (k === 'v1' && v) signatures.push(v);
  }
  if (!Number.isFinite(timestamp) || signatures.length === 0) throw new Error('malformed signature header');
  if (Math.abs(now - timestamp) > toleranceSeconds) throw new Error('webhook timestamp outside replay tolerance window');
  const expected = Buffer.from(createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex'), 'utf8');
  const ok = signatures.some((sig) => {
    const candidate = Buffer.from(sig, 'utf8');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
  if (!ok) throw new Error('webhook signature mismatch');
  return { timestamp };
}
