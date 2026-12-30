import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPaymentIntent, transitionIntent, expireIfDue,
  createInvoice, payInvoice, voidInvoice, isOverdue,
  IdempotencyStore, signWebhook, verifyWebhook, reconcile,
  parseAmount, formatAmount, normalizeAmount,
} from '../src/index.js';

const params = { amount: '25.50', asset: 'USDC', chain: 'base', recipient: '0xabc123' };
const t0 = new Date('2026-12-30T12:00:00Z');

test('amounts: decimal strings only, exact minor units', () => {
  assert.equal(parseAmount('25.50'), 25_500_000n);
  assert.equal(parseAmount('0.000001'), 1n);
  assert.equal(formatAmount(25_500_000n), '25.5');
  assert.equal(normalizeAmount('10.000000'), '10');
  for (const bad of ['-1', '0', '1e3', '1,000', 'abc', '', '1.1234567', 25.5, null]) {
    assert.throws(() => parseAmount(bad), /amount|decimal/, `should reject ${bad}`);
  }
});

test('intent lifecycle: created -> pending -> settled', () => {
  const intent = createPaymentIntent(params, { now: t0 });
  assert.equal(intent.status, 'created');
  assert.equal(intent.amount, '25.5');
  const pending = transitionIntent(intent, 'submit', { now: t0 });
  assert.equal(pending.status, 'pending');
  const settled = transitionIntent(pending, 'settle', { now: t0 });
  assert.equal(settled.status, 'settled');
  assert.ok(settled.settledAt);
  assert.equal(settled.history.length, 3);
  assert.equal(intent.status, 'created'); // input not mutated
});

test('intent: invalid transitions and terminal states throw', () => {
  const intent = createPaymentIntent(params, { now: t0 });
  assert.throws(() => transitionIntent(intent, 'settle'), /cannot apply/);
  const failed = transitionIntent(intent, 'fail', { failureReason: 'card_declined' });
  assert.equal(failed.failureReason, 'card_declined');
  assert.throws(() => transitionIntent(failed, 'submit'), /cannot apply/);
});

test('intent: expiry rules', () => {
  const intent = createPaymentIntent(params, { now: t0, expiresInSeconds: 60 });
  assert.throws(() => transitionIntent(intent, 'expire', { now: t0 }), /not reached/);
  const later = new Date(t0.getTime() + 61_000);
  assert.equal(expireIfDue(intent, later).status, 'expired');
  assert.equal(expireIfDue(intent, t0).status, 'created');
  const pending = transitionIntent(intent, 'submit', { now: t0 });
  assert.throws(() => transitionIntent(pending, 'settle', { now: later }), /expired before settlement/);
});

test('intent: validation rejects bad params', () => {
  for (const bad of [
    { ...params, amount: '-5' },
    { ...params, asset: 'usdc' },
    { ...params, chain: 'Base!' },
    { ...params, recipient: 'has space' },
    { ...params, recipient: '' },
  ]) assert.throws(() => createPaymentIntent(bad), /must|invalid|greater/);
});

test('invoice: pay with settled intent, void, overdue', () => {
  const invoice = createInvoice(
    { amount: '25.5', asset: 'USDC', customer: 'Acme', dueAt: '2026-12-31T00:00:00Z' },
    { now: t0 },
  );
  assert.equal(invoice.status, 'open');
  assert.equal(isOverdue(invoice, new Date('2027-01-02T00:00:00Z')), true);
  const intent = transitionIntent(
    transitionIntent(createPaymentIntent(params, { now: t0 }), 'submit', { now: t0 }),
    'settle', { now: t0 },
  );
  const paid = payInvoice(invoice, intent, { now: t0 });
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paymentIntentId, intent.id);
  assert.throws(() => payInvoice(paid, intent), /cannot pay/);
  assert.throws(() => voidInvoice(paid), /cannot void/);
  const other = createInvoice({ amount: '99', asset: 'USDC', customer: 'Acme' }, { now: t0 });
  assert.throws(() => payInvoice(other, intent), /does not match/);
  assert.equal(voidInvoice(other).status, 'void');
});

test('idempotency: replay, conflict, failure not pinned, ttl', async () => {
  let clock = 1_000;
  const store = new IdempotencyStore({ ttlMs: 1000, now: () => clock });
  let calls = 0;
  const fn = async () => ({ n: ++calls });
  const first = await store.execute('create-intent', 'key-1', { a: 1, b: 2 }, fn);
  const replay = await store.execute('create-intent', 'key-1', { b: 2, a: 1 }, fn);
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.value, first.value);
  assert.equal(calls, 1);
  await assert.rejects(
    store.execute('create-intent', 'key-1', { a: 9 }, fn),
    /different request/,
  );
  await assert.rejects(
    store.execute('create-intent', 'key-2', {}, async () => { throw new Error('boom'); }),
    /boom/,
  );
  const retry = await store.execute('create-intent', 'key-2', {}, fn);
  assert.equal(retry.replayed, false);
  clock += 2000; // past TTL: key-1 may be reused
  const reused = await store.execute('create-intent', 'key-1', { a: 9 }, fn);
  assert.equal(reused.replayed, false);
});

test('webhooks: sign/verify, tamper, replay window, wrong secret', () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ type: 'payment_intent.settled', id: 'pi_1' });
  const { header } = signWebhook(body, secret, { timestamp: 1_700_000_000 });
  assert.deepEqual(verifyWebhook(body, header, secret, { now: 1_700_000_100 }), { timestamp: 1_700_000_000 });
  assert.throws(() => verifyWebhook(body.replace('pi_1', 'pi_2'), header, secret, { now: 1_700_000_100 }), /mismatch/);
  assert.throws(() => verifyWebhook(body, header, 'whsec_other', { now: 1_700_000_100 }), /mismatch/);
  assert.throws(() => verifyWebhook(body, header, secret, { now: 1_700_001_000 }), /replay/);
  assert.throws(() => verifyWebhook(body, 'garbage', secret, { now: 1_700_000_100 }), /malformed/);
  assert.throws(() => verifyWebhook(body, undefined, secret), /missing/);
});

test('reconciliation: reference + amount matches, missing, unexpected, duplicate, mismatch', () => {
  const expected = [
    { id: 'pi_1', amount: '10', asset: 'USDC', recipient: '0xaaa', reference: 'order-1' },
    { id: 'pi_2', amount: '20.5', asset: 'USDC', recipient: '0xbbb' },
    { id: 'pi_3', amount: '7', asset: 'USDC', recipient: '0xccc', reference: 'order-3' },
    { id: 'pi_4', amount: '3', asset: 'USDC', recipient: '0xddd' },
  ];
  const observed = [
    { txHash: '0xtx1', amount: '10.00', asset: 'USDC', recipient: '0xaaa', reference: 'order-1' },
    { txHash: '0xtx2', amount: '20.5', asset: 'USDC', recipient: '0xbbb' },
    { txHash: '0xtx2b', amount: '20.5', asset: 'USDC', recipient: '0xbbb' },
    { txHash: '0xtx3', amount: '6.5', asset: 'USDC', recipient: '0xccc', reference: 'order-3' },
    { txHash: '0xtx9', amount: '100', asset: 'USDC', recipient: '0xzzz' },
  ];
  const report = reconcile(expected, observed);
  assert.deepEqual(report.matched.map((m) => m.expectedId).sort(), ['pi_1', 'pi_2']);
  assert.equal(report.matched.find((m) => m.expectedId === 'pi_1').via, 'reference');
  assert.deepEqual(report.missing, ['pi_4']);
  assert.deepEqual(report.unexpected, ['0xtx9']);
  assert.deepEqual(report.duplicates, ['0xtx2b']);
  assert.equal(report.mismatches.length, 1);
  assert.equal(report.mismatches[0].expectedId, 'pi_3');
  assert.equal(report.summary.balanced, false);

  const clean = reconcile(expected.slice(0, 2), observed.slice(0, 2));
  assert.equal(clean.summary.balanced, true);
});
