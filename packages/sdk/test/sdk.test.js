import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ParmintClient, ParmintApiError, verifyWebhookSignature } from '../src/index.js';

const params = { amount: '25.50', asset: 'USDC', chain: 'base', recipient: '0xabc123' };
const jsonResponse = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  json: async () => body,
});
const noSleep = async () => {};

test('sdk: constructor validates baseUrl and apiKey', () => {
  assert.throws(() => new ParmintClient({ baseUrl: 'not a url', apiKey: 'k' }), /baseUrl/);
  assert.throws(() => new ParmintClient({ baseUrl: 'ftp://example.com', apiKey: 'k' }), /http/);
  assert.throws(() => new ParmintClient({ baseUrl: 'https://user:pass@example.com', apiKey: 'k' }),
    /credentials/);
  assert.throws(() => new ParmintClient({ baseUrl: 'https://example.com', apiKey: 42 }), /apiKey/);
  const client = new ParmintClient({ baseUrl: 'https://example.com///', apiKey: 'k' });
  assert.equal(client.baseUrl, 'https://example.com');
});

test('sdk: empty idempotency key and float amount fail fast', () => {
  const client = new ParmintClient({
    baseUrl: 'https://example.com', apiKey: 'k',
    fetchImpl: async () => { throw new Error('must not be called'); },
  });
  assert.throws(() => client.createPaymentIntent(params, { idempotencyKey: '' }),
    /idempotencyKey/);
  assert.throws(() => client.createPaymentIntent(params, { idempotencyKey: null }),
    /idempotencyKey/);
  assert.throws(() => client.createPaymentIntent({ ...params, amount: 25.5 }), /decimal string/);
  assert.throws(() => client.getPaymentIntent(''), /id/);
});

test('sdk: retries reuse the same idempotency key on network error and 503', async () => {
  const seenKeys = [];
  let calls = 0;
  const client = new ParmintClient({
    baseUrl: 'https://example.com', apiKey: 'k', retryDelayMs: 0, sleepImpl: noSleep,
    fetchImpl: async (url, opts) => {
      calls += 1;
      seenKeys.push(opts.headers['idempotency-key']);
      if (calls === 1) throw new TypeError('fetch failed');
      if (calls === 2) return jsonResponse(503, { error: { code: 'store_full', message: 'full' } });
      return jsonResponse(201, { id: 'pi_1', status: 'created' });
    },
  });
  const intent = await client.createPaymentIntent(params, { idempotencyKey: 'order-42' });
  assert.equal(intent.id, 'pi_1');
  assert.deepEqual(seenKeys, ['order-42', 'order-42', 'order-42']);
});

test('sdk: 4xx is not retried and carries request id', async () => {
  let calls = 0;
  const client = new ParmintClient({
    baseUrl: 'https://example.com', apiKey: 'k', sleepImpl: noSleep,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(409,
        { error: { code: 'idempotency_conflict', message: 'different request' } },
        { 'x-request-id': 'req_123' });
    },
  });
  await assert.rejects(client.createPaymentIntent(params), (err) => {
    assert.ok(err instanceof ParmintApiError);
    assert.equal(err.status, 409);
    assert.equal(err.code, 'idempotency_conflict');
    assert.equal(err.requestId, 'req_123');
    return true;
  });
  assert.equal(calls, 1);
});

test('sdk: network failure after retries is a typed error', async () => {
  const client = new ParmintClient({
    baseUrl: 'https://example.com', apiKey: 'k', maxRetries: 1, sleepImpl: noSleep,
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
  });
  await assert.rejects(client.health(), (err) => {
    assert.ok(err instanceof ParmintApiError);
    assert.equal(err.status, 0);
    assert.equal(err.code, 'network_error');
    return true;
  });
});

test('sdk: non-JSON success response is invalid_response', async () => {
  const client = new ParmintClient({
    baseUrl: 'https://example.com', apiKey: 'k',
    fetchImpl: async () => ({
      ok: true, status: 200,
      headers: { get: () => null },
      json: async () => { throw new Error('not json'); },
    }),
  });
  await assert.rejects(client.health(), (err) => err.code === 'invalid_response');
});

test('sdk: webhook verification rejects NaN tolerance and float timestamps', () => {
  const body = '{"type":"x"}';
  const secret = 'whsec_test';
  const t = 1_700_000_000;
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  const header = `t=${t},v1=${sig}`;
  assert.deepEqual(verifyWebhookSignature(body, header, secret, { now: t }), { timestamp: t });
  assert.throws(() => verifyWebhookSignature(body, header, secret,
    { now: t + 999_999, toleranceSeconds: NaN }), /toleranceSeconds/);
  assert.throws(() => verifyWebhookSignature(body, `t=${t}.5,v1=${sig}`, secret, { now: t }),
    /malformed/);
  assert.throws(() => verifyWebhookSignature({ type: 'x' }, header, secret, { now: t }),
    /rawBody/);
  // Rotation: second v1 signature verifies.
  const sig2 = createHmac('sha256', 'whsec_new').update(`${t}.${body}`).digest('hex');
  assert.deepEqual(
    verifyWebhookSignature(body, `t=${t},v1=${sig},v1=${sig2}`, 'whsec_new', { now: t }),
    { timestamp: t });
});
