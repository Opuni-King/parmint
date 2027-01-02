import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export class ParmintApiError extends Error {
  constructor(status, code, message, { requestId = null, cause } = {}) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'ParmintApiError';
    this.status = status; // 0 for network/timeout failures (no response)
    this.code = code;
    this.requestId = requestId;
  }
}

function validateIdempotencyKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 255 || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new Error('idempotencyKey must be a string of 1-255 characters');
  }
  return key;
}

function validateParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('params must be an object');
  }
  // Fail fast on float amounts client-side: amounts are decimal strings,
  // and a JS number has already lost precision before it reaches the API.
  if (params.amount !== undefined && typeof params.amount !== 'string') {
    throw new Error('amount must be a decimal string, never a number');
  }
  return params;
}

const RETRYABLE_STATUSES = new Set([500, 502, 503, 504]);

// Server-side SDK (the API key must never ship to a browser/mobile client).
export class ParmintClient {
  constructor({
    baseUrl, apiKey, fetchImpl = fetch,
    timeoutMs = 30_000, maxRetries = 2, retryDelayMs = 250,
    sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {}) {
    if (typeof baseUrl !== 'string' || baseUrl.length === 0) throw new Error('baseUrl is required');
    let url;
    try {
      url = new URL(baseUrl);
    } catch {
      throw new Error(`baseUrl must be a valid http(s) URL, got: ${baseUrl}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`baseUrl must be http(s), got: ${url.protocol}`);
    }
    if (url.username || url.password) throw new Error('baseUrl must not contain credentials');
    if (typeof apiKey !== 'string' || apiKey.length === 0) {
      throw new Error('apiKey is required (from env, never hardcoded)');
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs must be a positive number');
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > 5) {
      throw new Error('maxRetries must be an integer between 0 and 5');
    }
    if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0) throw new Error('retryDelayMs must be a non-negative number');
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
    this.retryDelayMs = retryDelayMs;
    this.sleep = sleepImpl;
  }

  async #request(method, path, { body, idempotencyKey } = {}) {
    const headers = { authorization: `Bearer ${this.apiKey}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (idempotencyKey !== undefined) headers['idempotency-key'] = validateIdempotencyKey(idempotencyKey);
    // Retries are only safe for GETs and for POSTs carrying an idempotency
    // key (the same key is reused on every attempt, so the server replays
    // instead of duplicating). Network errors, timeouts and 5xx retry with
    // exponential backoff; 4xx never does.
    const retryable = method === 'GET' || idempotencyKey !== undefined;
    const attempts = retryable ? this.maxRetries + 1 : 1;
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await this.sleep(this.retryDelayMs * 2 ** (attempt - 1));
      let res;
      try {
        res = await this.fetch(`${this.baseUrl}${path}`, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        lastError = new ParmintApiError(
          0,
          timedOut ? 'timeout' : 'network_error',
          timedOut ? `request timed out after ${this.timeoutMs}ms` : `network error: ${err?.message ?? err}`,
          { cause: err },
        );
        continue;
      }
      const requestId = res.headers?.get?.('x-request-id') ?? null;
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        lastError = new ParmintApiError(
          res.status,
          data?.error?.code ?? 'unknown_error',
          data?.error?.message ?? `request failed with ${res.status}`,
          { requestId },
        );
        if (RETRYABLE_STATUSES.has(res.status)) continue;
        throw lastError;
      }
      if (data === null || typeof data !== 'object') {
        throw new ParmintApiError(res.status, 'invalid_response', 'API returned a non-JSON response', { requestId });
      }
      return data;
    }
    throw lastError;
  }

  health() {
    return this.#request('GET', '/health');
  }

  // An idempotency key is generated automatically unless one is supplied,
  // and automatic retries reuse it, so a retried request cannot create a
  // duplicate. If you retry at the application level (a fresh call after
  // an error), pass the SAME idempotencyKey you used before — a fresh
  // call with a fresh key is a new payment.
  createPaymentIntent(params, { idempotencyKey = randomUUID() } = {}) {
    return this.#request('POST', '/v1/payment-intents', { body: validateParams(params), idempotencyKey: validateIdempotencyKey(idempotencyKey) });
  }

  getPaymentIntent(id) {
    if (typeof id !== 'string' || id.length === 0 || id.length > 128) {
      throw new Error('payment intent id must be a non-empty string');
    }
    return this.#request('GET', `/v1/payment-intents/${encodeURIComponent(id)}`);
  }

  createInvoice(params, { idempotencyKey = randomUUID() } = {}) {
    return this.#request('POST', '/v1/invoices', { body: validateParams(params), idempotencyKey: validateIdempotencyKey(idempotencyKey) });
  }
}

// Verify an incoming Parmint webhook. Throws on tampering, wrong secret, or
// a timestamp outside the replay tolerance window (default 5 minutes).
// Pass the RAW request body string, not a re-serialized object. Multiple
// v1 signatures are accepted for secret rotation with an overlap window.
export function verifyWebhookSignature(rawBody, header, secret, {
  toleranceSeconds = 300,
  now = Math.floor(Date.now() / 1000),
} = {}) {
  if (typeof secret !== 'string' || secret.length === 0) throw new Error('webhook secret is required');
  if (typeof rawBody !== 'string') throw new Error('rawBody must be the raw request body string');
  // A NaN/negative tolerance or clock must never silently disable the
  // replay window (Math.abs(x) > NaN is false, which would accept any age).
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) {
    throw new Error('toleranceSeconds must be a non-negative number');
  }
  if (!Number.isFinite(now)) throw new Error('now must be unix seconds');
  if (typeof header !== 'string' || header.length === 0) throw new Error('missing signature header');
  if (header.length > 1024) throw new Error('signature header too large');
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 't') {
      if (timestamp !== null || !/^\d{1,15}$/.test(v)) throw new Error('malformed signature header');
      timestamp = Number(v);
    }
    if (k === 'v1' && v) signatures.push(v);
  }
  if (timestamp === null || !Number.isSafeInteger(timestamp) || timestamp <= 0
      || signatures.length === 0 || signatures.length > 8) {
    throw new Error('malformed signature header');
  }
  if (Math.abs(now - timestamp) > toleranceSeconds) {
    throw new Error('webhook timestamp outside replay tolerance window');
  }
  const expected = Buffer.from(createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex'), 'utf8');
  const ok = signatures.some((sig) => {
    const candidate = Buffer.from(sig, 'utf8');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
  if (!ok) throw new Error('webhook signature mismatch');
  return { timestamp };
}
