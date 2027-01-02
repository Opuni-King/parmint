import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPaymentIntent, transitionIntent, createInvoice, payInvoice,
  IdempotencyStore, fingerprint, signWebhook, verifyWebhook, reconcile,
  parseAmount, formatAmount, SettlementWatcher,
} from '../src/index.js';

const params = { amount: '25.50', asset: 'USDC', chain: 'base', recipient: '0xabc123' };
const t0 = new Date('2026-12-30T12:00:00Z');

test('hardening: amounts reject absurd length and bad decimals', () => {
  assert.throws(() => parseAmount('9'.repeat(100)), /too large/);
  assert.throws(() => parseAmount('1', -1), /decimals/);
  assert.throws(() => parseAmount('1', 1.5), /decimals/);
  assert.throws(() => parseAmount('1', 100), /decimals/);
  assert.throws(() => formatAmount(1n, NaN), /decimals/);
  assert.equal(parseAmount('1', 0), 1n);
  assert.equal(formatAmount(1n, 0), '1');
});

test('hardening: metadata is a bounded flat string map', () => {
  const ok = createPaymentIntent({ ...params, metadata: { order: '42' } }, { now: t0 });
  assert.deepEqual(ok.metadata, { order: '42' });
  for (const metadata of [
    { nested: { a: 'b' } },
    { count: 3 },
    { ['x'.repeat(65)]: 'v' },
    { k: 'v'.repeat(501) },
    Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v'])),
    JSON.parse('{"__proto__":{"polluted":1}}'),
  ]) {
    assert.throws(() => createPaymentIntent({ ...params, metadata }, { now: t0 }), /metadata/);
    assert.throws(() => createInvoice(
      { amount: '1', asset: 'USDC', customer: 'A', metadata }, { now: t0 }), /metadata/);
  }
  assert.equal({}.polluted, undefined);
});

test('hardening: invalid now/id/reference/customer/dueAt are validation errors', () => {
  assert.throws(() => createPaymentIntent(params, { now: new Date('nope') }), /valid Date/);
  assert.throws(() => createPaymentIntent(params, { now: t0, id: 'has space' }), /id must/);
  assert.throws(() => createPaymentIntent({ ...params, reference: '' }, { now: t0 }), /reference/);
  assert.throws(() => transitionIntent(null, 'submit', { now: t0 }), /payment intent/);
  const intent = createPaymentIntent(params, { now: t0 });
  assert.throws(() => transitionIntent(intent, 'fail', { now: t0, failureReason: 42 }), /failureReason/);
  assert.throws(() => createInvoice(
    { amount: '1', asset: 'USDC', customer: '   ' }, { now: t0 }), /customer/);
  for (const dueAt of ['Jan 15 2027', '2027-01-15T00:00:00', '2027-02-30', 20270115]) {
    assert.throws(() => createInvoice(
      { amount: '1', asset: 'USDC', customer: 'A', dueAt }, { now: t0 }), /dueAt/, `dueAt ${dueAt}`);
  }
  assert.equal(createInvoice(
    { amount: '1', asset: 'USDC', customer: 'A', dueAt: '2027-01-15' }, { now: t0 }).dueAt,
  '2027-01-15T00:00:00.000Z');
  assert.throws(() => payInvoice(null, intent, { now: t0 }), /invoice/);
  assert.throws(() => payInvoice(
    createInvoice({ amount: '1', asset: 'USDC', customer: 'A' }, { now: t0 }), null, { now: t0 }),
  /payment intent/);
});

test('hardening: webhook NaN tolerance/clock cannot disable replay window', () => {
  const body = '{"type":"x"}';
  const { header } = signWebhook(body, 'whsec_test', { timestamp: 1_700_000_000 });
  assert.throws(() => verifyWebhook(body, header, 'whsec_test',
    { now: 1_800_000_000, toleranceSeconds: NaN }), /toleranceSeconds/);
  assert.throws(() => verifyWebhook(body, header, 'whsec_test',
    { now: NaN }), /now must/);
  assert.throws(() => verifyWebhook(body, header, 'whsec_test',
    { now: 1_700_000_000, toleranceSeconds: -1 }), /toleranceSeconds/);
  // Float / scientific / duplicated timestamps are malformed, never parsed.
  const sig = header.split('v1=')[1];
  for (const bad of [`t=1700000000.5,v1=${sig}`, `t=1.7e9,v1=${sig}`,
    `t=1700000000,t=1700000000,v1=${sig}`, `t=,v1=${sig}`]) {
    assert.throws(() => verifyWebhook(body, bad, 'whsec_test', { now: 1_700_000_000 }),
      /malformed/, bad);
  }
  assert.throws(() => signWebhook(body, 'whsec_test', { timestamp: 1.5 }), /timestamp/);
  assert.throws(() => verifyWebhook(undefined, header, 'whsec_test', { now: 1_700_000_000 }), /body/);
  // Secret rotation: either of two v1 signatures verifies.
  const rotated = signWebhook(body, 'whsec_new', { timestamp: 1_700_000_000 });
  const both = `t=1700000000,v1=${sig},v1=${rotated.signature}`;
  assert.deepEqual(verifyWebhook(body, both, 'whsec_new', { now: 1_700_000_000 }),
    { timestamp: 1_700_000_000 });
});

test('hardening: idempotency fingerprint rejects non-JSON collisions', () => {
  assert.throws(() => fingerprint({ d: new Date(0) }), /plain JSON/);
  assert.throws(() => fingerprint({ a: NaN }), /finite/);
  assert.throws(() => fingerprint({ a: undefined }), /JSON values/);
  assert.throws(() => fingerprint({ a: 1n }), /JSON values/);
  const circular = {}; circular.self = circular;
  assert.throws(() => fingerprint(circular), /circular/);
  assert.notEqual(fingerprint({ a: '1' }), fingerprint({ a: 1 }));
  assert.equal(fingerprint({ b: 2, a: [1, { d: 4, c: 3 }] }),
    fingerprint({ a: [1, { c: 3, d: 4 }], b: 2 }));
});

test('hardening: stale idempotent failure cannot delete a newer entry', async () => {
  let clock = 0;
  const store = new IdempotencyStore({ ttlMs: 1000, now: () => clock });
  let rejectSlow;
  const slow = store.execute('s', 'k', { a: 1 },
    () => new Promise((_, reject) => { rejectSlow = reject; }));
  clock = 2000; // slow entry expires; a fresh execution succeeds under same key
  const fresh = await store.execute('s', 'k', { a: 1 }, async () => ({ ok: 'fresh' }));
  assert.equal(fresh.replayed, false);
  rejectSlow(new Error('slow failed'));
  await assert.rejects(slow, /slow failed/);
  let calls = 0;
  const replay = await store.execute('s', 'k', { a: 1 }, async () => { calls += 1; return {}; });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.value, { ok: 'fresh' });
  assert.equal(calls, 0);
});

test('hardening: idempotency store is bounded and validates config', async () => {
  assert.throws(() => new IdempotencyStore({ ttlMs: NaN }), /ttlMs/);
  assert.throws(() => new IdempotencyStore({ maxEntries: 0 }), /maxEntries/);
  const store = new IdempotencyStore({ maxEntries: 2 });
  await store.execute('s', 'k1', {}, async () => 1);
  await store.execute('s', 'k2', {}, async () => 2);
  await store.execute('s', 'k3', {}, async () => 3);
  assert.ok(store.entries.size <= 2);
  await assert.rejects(store.execute('s', 'bad\nkey', {}, async () => 1), /idempotency key/);
});

test('hardening: reconciliation validates entries and hex case', () => {
  // Missing asset/recipient on both sides used to "match" on undefined.
  assert.throws(() => reconcile([{ id: 'a', amount: '1' }], [{ txHash: 't', amount: '1' }]),
    /asset/);
  assert.throws(() => reconcile('nope', []), /array/);
  assert.throws(() => reconcile(
    [{ id: 'a', amount: '1', asset: 'USDC', recipient: '0xaaa' },
     { id: 'a', amount: '2', asset: 'USDC', recipient: '0xbbb' }], []), /duplicate/);
  const report = reconcile(
    [{ id: 'a', amount: '1', asset: 'USDC', recipient: '0xABC' }],
    [{ txHash: 't', amount: '1.00', asset: 'USDC', recipient: '0xabc' }]);
  assert.equal(report.summary.balanced, true);
});

test('hardening: settlement watcher rejects malformed intents/transfers', async () => {
  const rpc = {
    getBlockNumber: async () => 10,
    getTransfers: async () => [{
      txHash: '0xtx', blockNumber: 10, amount: '25.5', asset: 'USDC',
      recipient: '0xabc123', timestamp: 'not-a-date',
    }],
  };
  const watcher = new SettlementWatcher({ rpc, confirmations: 1 });
  assert.throws(() => watcher.watch({ id: 'pi_x', status: 'bogus' }), /known status/);
  assert.throws(() => watcher.watch({ ...createPaymentIntent(params, { now: t0 }), expiresAt: 'junk' }),
    /expiresAt/);
  watcher.watch(createPaymentIntent(params, { now: t0 }));
  await assert.rejects(watcher.pollOnce(), /timestamp/);
});
