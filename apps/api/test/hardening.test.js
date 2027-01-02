import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../src/app.js';
import { MemoryStore } from '../src/store.js';

const API_KEY = 'test-api-key-123';
let server;
let base;

before(async () => {
  server = createServer(createApp({ apiKey: API_KEY, store: new MemoryStore({ maxEntries: 3 }) }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const auth = { authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json' };
const intentBody = { amount: '25.50', asset: 'USDC', chain: 'base', recipient: '0xabc123' };

test('hardening: malformed percent-encoded id is 400, not 500', async () => {
  const res = await fetch(`${base}/v1/payment-intents/%E0%A4%A`, { headers: auth });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'validation_error');
});

test('hardening: bearer scheme is case-insensitive, key still exact', async () => {
  const ok = await fetch(`${base}/v1/payment-intents/pi_missing`,
    { headers: { authorization: `bearer ${API_KEY}` } });
  assert.equal(ok.status, 404);
  const bad = await fetch(`${base}/v1/payment-intents/pi_missing`,
    { headers: { authorization: `Bearer  ${API_KEY}` } });
  assert.equal(bad.status, 401);
});

test('hardening: non-JSON content-type is 415, JSON with charset ok', async () => {
  const plain = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${API_KEY}`, 'content-type': 'text/plain' },
    body: JSON.stringify(intentBody),
  });
  assert.equal(plain.status, 415);
  assert.equal((await plain.json()).error.code, 'unsupported_media_type');
  const charset = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(intentBody),
  });
  assert.equal(charset.status, 201);
});

test('hardening: float amount and oversized metadata rejected', async () => {
  const float = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ ...intentBody, amount: 25.5 }),
  });
  assert.equal(float.status, 400);
  const meta = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ ...intentBody, metadata: { note: 'x'.repeat(501) } }),
  });
  assert.equal(meta.status, 400);
});

test('hardening: oversized body is 413 and server stays up', async () => {
  const big = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ ...intentBody, description: 'x'.repeat(70_000) }),
  });
  assert.equal(big.status, 413);
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test('hardening: bounded store fails closed with 503 when full', async () => {
  // One intent already created above (charset test); cap is 3 per map.
  for (let i = 0; i < 2; i += 1) {
    const res = await fetch(`${base}/v1/payment-intents`, {
      method: 'POST', headers: auth, body: JSON.stringify(intentBody),
    });
    assert.equal(res.status, 201);
  }
  const full = await fetch(`${base}/v1/payment-intents`, {
    method: 'POST', headers: auth, body: JSON.stringify(intentBody),
  });
  assert.equal(full.status, 503);
  assert.equal((await full.json()).error.code, 'store_full');
});
