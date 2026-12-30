import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../src/app.js';
import { ParmintClient, ParmintApiError, verifyWebhookSignature } from '../../../packages/sdk/src/index.js';
import { signWebhook } from '../../../packages/payments/src/index.js';

const API_KEY = 'test-api-key-123';
let server;
let base;
let clock = new Date('2026-12-30T12:00:00Z');

before(async () => {
  server = createServer(createApp({ apiKey: API_KEY, now: () => clock }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const auth = { authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json' };
const intentBody = { amount: '25.50', asset: 'USDC', chain: 'base', recipient: '0xabc123' };

test('health is public', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('auth required and constant-time checked', async () => {
  for (const headers of [{}, { authorization: 'Bearer wrong-key-123' }, { 'x-api-key': 'nope-nope' }]) {
    const res = await fetch(`${base}/v1/payment-intents/pi_x`, { headers });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, 'unauthorized');
  }
  const ok = await fetch(`${base}/v1/payment-intents/pi_missing`, { headers: { 'x-api-key': API_KEY } });
  assert.equal(ok.status, 404);
});

test('create + get payment intent', async () => {
  const res = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth, body: JSON.stringify(intentBody),
  });
  assert.equal(res.status, 201);
  const intent = await res.json();
  assert.equal(intent.status, 'created');
  assert.equal(intent.amount, '25.5');
  const got = await fetch(`${base}/v1/payment-intents/${intent.id}`, { headers: auth });
  assert.equal(got.status, 200);
  assert.equal((await got.json()).id, intent.id);
});

test('idempotency: replay returns same intent, conflict is 409', async () => {
  const headers = { ...auth, 'idempotency-key': 'order-42' };
  const first = await fetch(`${base}/v1/payment-intents`, { method: 'POST', headers, body: JSON.stringify(intentBody) });
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  const replay = await fetch(`${base}/v1/payment-intents`, { method: 'POST', headers, body: JSON.stringify(intentBody) });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.equal((await replay.json()).id, firstBody.id);
  const conflict = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers, body: JSON.stringify({ ...intentBody, amount: '99' }),
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, 'idempotency_conflict');
});

test('validation: bad amount, unknown field, invalid JSON', async () => {
  const badAmount = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth, body: JSON.stringify({ ...intentBody, amount: '-1' }),
  });
  assert.equal(badAmount.status, 400);
  const unknown = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth, body: JSON.stringify({ ...intentBody, seedPhrase: 'never' }),
  });
  assert.equal(unknown.status, 400);
  assert.match((await unknown.json()).error.message, /unknown field/);
  const invalidJson = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth, body: '{not json',
  });
  assert.equal(invalidJson.status, 400);
  assert.equal((await invalidJson.json()).error.code, 'invalid_json');
});

test('create invoice', async () => {
  const res = await fetch(`${base}/v1/invoices`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ amount: '100', asset: 'USDC', customer: 'Acme Ltd', dueAt: '2027-01-15T00:00:00Z' }),
  });
  assert.equal(res.status, 201);
  const invoice = await res.json();
  assert.equal(invoice.status, 'open');
  assert.equal(invoice.customer, 'Acme Ltd');
});

test('intent lazily expires on read', async () => {
  const res = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ ...intentBody, expiresInSeconds: 60 }),
  });
  const intent = await res.json();
  clock = new Date(clock.getTime() + 61_000);
  try {
    const got = await fetch(`${base}/v1/payment-intents/${intent.id}`, { headers: auth });
    assert.equal((await got.json()).status, 'expired');
  } finally {
    clock = new Date('2026-12-30T12:00:00Z');
  }
});

test('unknown route 404, wrong method 405', async () => {
  assert.equal((await fetch(`${base}/v1/nope`, { headers: auth })).status, 404);
  assert.equal((await fetch(`${base}/v1/payment-intents`, { method: 'GET', headers: auth })).status, 405);
});

test('SDK: client round-trip, typed errors, webhook verification', async () => {
  const client = new ParmintClient({ baseUrl: base, apiKey: API_KEY });
  assert.equal((await client.health()).status, 'ok');
  const intent = await client.createPaymentIntent(intentBody, { idempotencyKey: 'sdk-1' });
  const replay = await client.createPaymentIntent(intentBody, { idempotencyKey: 'sdk-1' });
  assert.equal(replay.id, intent.id);
  assert.equal((await client.getPaymentIntent(intent.id)).id, intent.id);
  const invoice = await client.createInvoice({ amount: '5', asset: 'USDC', customer: 'Beta' });
  assert.equal(invoice.status, 'open');
  await assert.rejects(client.getPaymentIntent('pi_missing'), (err) => {
    assert.ok(err instanceof ParmintApiError);
    assert.equal(err.status, 404);
    assert.equal(err.code, 'not_found');
    return true;
  });

  const body = JSON.stringify({ type: 'payment_intent.settled', id: intent.id });
  const { header } = signWebhook(body, 'whsec_test');
  assert.ok(verifyWebhookSignature(body, header, 'whsec_test').timestamp > 0);
  assert.throws(() => verifyWebhookSignature(body + ' ', header, 'whsec_test'), /mismatch/);
});
