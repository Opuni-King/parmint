import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
// Relative import so the monorepo runs with zero installs; in a published
// deployment this becomes the "@parmint/payments" package.
import {
  createPaymentIntent, createInvoice, expireIfDue,
  IdempotencyStore, PaymentError,
} from '../../../packages/payments/src/index.js';
import { MemoryStore } from './store.js';

const MAX_BODY_BYTES = 64 * 1024;
const INTENT_FIELDS = new Set(['amount', 'asset', 'chain', 'recipient', 'description', 'reference', 'metadata', 'expiresInSeconds']);
const INVOICE_FIELDS = new Set(['amount', 'asset', 'customer', 'description', 'dueAt', 'metadata']);

function constantTimeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

const sendError = (res, status, code, message) =>
  sendJson(res, status, { error: { code, message } });

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new PaymentError('payload_too_large', 'request body too large');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PaymentError('invalid_json', 'request body must be valid JSON');
  }
}

function rejectUnknownFields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new PaymentError('validation_error', 'request body must be a JSON object');
  }
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw new PaymentError('validation_error', `unknown field: ${key}`);
  }
}

export function createApp({ apiKey, store = new MemoryStore(), idempotency = new IdempotencyStore(), now = () => new Date() } = {}) {
  if (typeof apiKey !== 'string' || apiKey.length < 8) {
    throw new Error('createApp requires an apiKey of at least 8 characters (from env, never hardcoded)');
  }

  const authorized = (req) => {
    const header = req.headers.authorization ?? '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
    const presented = bearer ?? req.headers['x-api-key'];
    return typeof presented === 'string' && constantTimeEqual(presented, apiKey);
  };

  return async function handler(req, res) {
    const requestId = `req_${randomUUID()}`;
    res.setHeader('x-request-id', requestId);
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;

      if (path === '/health') {
        if (req.method !== 'GET') return sendError(res, 405, 'method_not_allowed', 'use GET');
        return sendJson(res, 200, { status: 'ok', service: 'parmint-api', version: '0.1.0', time: now().toISOString() });
      }

      if (!authorized(req)) return sendError(res, 401, 'unauthorized', 'missing or invalid API key');

      if (path === '/v1/payment-intents') {
        if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', 'use POST');
        const body = await readJsonBody(req);
        rejectUnknownFields(body, INTENT_FIELDS);
        const { expiresInSeconds, ...params } = body;
        const create = () => {
          const intent = createPaymentIntent(params, {
            now: now(),
            ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
          });
          store.saveIntent(intent);
          return intent;
        };
        const key = req.headers['idempotency-key'];
        if (key !== undefined) {
          const { value, replayed } = await idempotency.execute('POST /v1/payment-intents', key, body, create);
          return sendJson(res, replayed ? 200 : 201, value, replayed ? { 'idempotent-replayed': 'true' } : {});
        }
        return sendJson(res, 201, create());
      }

      const intentMatch = path.match(/^\/v1\/payment-intents\/([^/]+)$/);
      if (intentMatch) {
        if (req.method !== 'GET') return sendError(res, 405, 'method_not_allowed', 'use GET');
        const stored = store.getIntent(decodeURIComponent(intentMatch[1]));
        if (!stored) return sendError(res, 404, 'not_found', 'payment intent not found');
        const current = expireIfDue(stored, now());
        if (current !== stored) store.saveIntent(current);
        return sendJson(res, 200, current);
      }

      if (path === '/v1/invoices') {
        if (req.method !== 'POST') return sendError(res, 405, 'method_not_allowed', 'use POST');
        const body = await readJsonBody(req);
        rejectUnknownFields(body, INVOICE_FIELDS);
        const create = () => store.saveInvoice(createInvoice(body, { now: now() }));
        const key = req.headers['idempotency-key'];
        if (key !== undefined) {
          const { value, replayed } = await idempotency.execute('POST /v1/invoices', key, body, create);
          return sendJson(res, replayed ? 200 : 201, value, replayed ? { 'idempotent-replayed': 'true' } : {});
        }
        return sendJson(res, 201, create());
      }

      return sendError(res, 404, 'not_found', 'route not found');
    } catch (err) {
      if (err instanceof PaymentError) {
        const status = err.code === 'payload_too_large' ? 413
          : err.code === 'idempotency_conflict' ? 409
          : 400;
        return sendError(res, status, err.code, err.message);
      }
      console.error(`[${requestId}] unhandled error`, err);
      return sendError(res, 500, 'internal_error', 'internal error');
    }
  };
}
