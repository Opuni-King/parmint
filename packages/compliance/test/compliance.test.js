import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createComplianceEngine, createStubScreeningProvider,
  buildAuditEntry, verifyAuditEntry, normalizeId,
} from '../src/index.js';

test('clean transaction is allowed', async () => {
  const engine = createComplianceEngine({ limits: { perTx: 10000n, daily: 50000n } });
  const result = await engine.evaluate({ accountId: 'Acct-1', amount: 5000n, direction: 'mint' });
  assert.equal(result.decision, 'allow');
  assert.deepEqual(result.reasons, []);
  assert.equal(result.checks.accountId, 'acct-1');
});

test('frozen, blocked, and non-allowlisted accounts are blocked', async () => {
  const engine = createComplianceEngine({
    allowList: ['good'],
    blockList: ['bad-actor'],
    frozenAccounts: ['frozen-1'],
  });
  assert.equal((await engine.evaluate({ accountId: 'frozen-1', amount: 1n })).decision, 'block');
  assert.equal((await engine.evaluate({ accountId: 'good', counterpartyId: 'BAD-ACTOR', amount: 1n })).decision, 'block');
  const notListed = await engine.evaluate({ accountId: 'stranger', amount: 1n });
  assert.equal(notListed.decision, 'block');
  assert.equal(notListed.reasons[0].code, 'NOT_ALLOWLISTED');
  // Runtime freeze/unfreeze.
  engine.freeze('good');
  assert.equal(engine.isFrozen('GOOD'), true);
  assert.equal((await engine.evaluate({ accountId: 'good', amount: 1n })).decision, 'block');
  engine.unfreeze('good');
  assert.equal((await engine.evaluate({ accountId: 'good', amount: 1n })).decision, 'allow');
});

test('per-tx and daily limits, with per-account overrides', async () => {
  const engine = createComplianceEngine({
    limits: { perTx: 1000n, daily: 5000n },
    accountLimits: { vip: { perTx: 100000n, daily: 100000n } },
  });
  const over = await engine.evaluate({ accountId: 'a', amount: 1001n });
  assert.equal(over.decision, 'block');
  assert.ok(over.reasons.some((r) => r.code === 'PER_TX_LIMIT'));

  const daily = await engine.evaluate({ accountId: 'a', amount: 1000n, dailyVolumeSoFar: 4500n });
  assert.equal(daily.decision, 'block');
  assert.ok(daily.reasons.some((r) => r.code === 'DAILY_LIMIT'));

  assert.equal((await engine.evaluate({ accountId: 'vip', amount: 50000n })).decision, 'allow');
  // Exactly at the limit is allowed.
  assert.equal((await engine.evaluate({ accountId: 'a', amount: 1000n, dailyVolumeSoFar: 4000n })).decision, 'allow');
  // Zero/negative amounts blocked; floats refused.
  assert.equal((await engine.evaluate({ accountId: 'a', amount: 0n })).decision, 'block');
  await assert.rejects(() => engine.evaluate({ accountId: 'a', amount: 1.5 }), /safe integer/);
});

test('screening provider: blocked, review, and fail-closed on outage', async () => {
  const stub = createStubScreeningProvider({ blockedIds: ['sanctioned'], reviewIds: ['risky'] });
  assert.equal(stub.isStub, true);
  const engine = createComplianceEngine({ screeningProvider: stub });

  assert.equal((await engine.evaluate({ accountId: 'a', counterpartyId: 'sanctioned', amount: 1n })).decision, 'block');
  const review = await engine.evaluate({ accountId: 'risky', amount: 1n });
  assert.equal(review.decision, 'review');
  assert.ok(review.reasons.some((r) => r.code === 'SCREENING_REVIEW'));
  assert.equal((await engine.evaluate({ accountId: 'a', amount: 1n })).decision, 'allow');

  const down = createComplianceEngine({
    screeningProvider: { name: 'down', async screen() { throw new Error('vendor down'); } },
  });
  const failed = await down.evaluate({ accountId: 'a', amount: 1n });
  assert.equal(failed.decision, 'block');
  assert.ok(failed.reasons.some((r) => r.code === 'SCREENING_UNAVAILABLE'));

  const downReview = createComplianceEngine({
    onScreeningError: 'review',
    screeningProvider: { name: 'down', async screen() { return { status: 'bogus' }; } },
  });
  assert.equal((await downReview.evaluate({ accountId: 'a', amount: 1n })).decision, 'review');
});

test('block beats review when multiple rules fire', async () => {
  const engine = createComplianceEngine({
    frozenAccounts: ['frozen-1'],
    screeningProvider: createStubScreeningProvider({ reviewIds: ['frozen-1'] }),
  });
  const result = await engine.evaluate({ accountId: 'frozen-1', amount: 1n });
  assert.equal(result.decision, 'block');
  assert.ok(result.reasons.length >= 2);
});

test('audit entry: no PII, hashed account, tamper-evident chain', () => {
  const entry = buildAuditEntry({
    event: 'compliance.evaluate',
    accountId: 'User@Example.com',
    decision: 'block',
    reasons: [{ code: 'ACCOUNT_FROZEN', message: 'Account is frozen' }],
    amount: 5000n,
    txId: 'tx-123',
    timestamp: '2026-12-30T00:00:00Z',
    metadata: { email: 'user@example.com', name: 'Jane', channel: 'api', nested: { email: 'x@y.z' } },
  });
  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes('user@example.com'));
  assert.ok(!serialized.includes('Jane'));
  assert.equal(entry.metadata.channel, 'api');
  assert.match(entry.accountIdHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(verifyAuditEntry(entry), { valid: true, errors: [] });

  const next = buildAuditEntry({ event: 'compliance.evaluate', decision: 'allow', previousHash: entry.hash });
  assert.equal(verifyAuditEntry(next, entry.hash).valid, true);
  assert.equal(verifyAuditEntry(next, 'wrong').valid, false);

  const tampered = { ...entry, decision: 'allow' };
  assert.equal(verifyAuditEntry(tampered).valid, false);
});

test('normalizeId', () => {
  assert.equal(normalizeId('  0xABC  '), '0xabc');
  assert.throws(() => normalizeId(''), /non-empty/);
  assert.throws(() => normalizeId(42), /non-empty/);
});
