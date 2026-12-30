import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLiabilitiesTree, verifyProof, checkCoverage,
  createAttestation, validateAttestation, leafHash,
} from '../src/index.js';

const accounts = [
  { accountId: 'acct-a', balance: 10000n },
  { accountId: 'acct-b', balance: '25050' },
  { accountId: 'acct-c', balance: 0 },
  { accountId: 'acct-d', balance: 999999n },
  { accountId: 'acct-e', balance: 123n },
];

test('tree total equals sum of balances; root is deterministic', () => {
  const t1 = buildLiabilitiesTree(accounts);
  const t2 = buildLiabilitiesTree([...accounts].reverse());
  assert.equal(t1.totalLiabilities, 1035172n);
  assert.equal(t1.rootSum, t1.totalLiabilities);
  assert.equal(t1.rootHash, t2.rootHash);
  assert.match(t1.rootHash, /^[0-9a-f]{64}$/);
});

test('every account proof verifies against the published root', () => {
  const tree = buildLiabilitiesTree(accounts);
  for (const { accountId } of accounts) {
    const proof = tree.getProof(accountId);
    const result = verifyProof(proof, {
      rootHash: tree.rootHash,
      totalLiabilities: tree.totalLiabilities,
    });
    assert.deepEqual(result, { valid: true, errors: [] }, accountId);
    assert.equal(proof.totalLiabilities, '1035172');
  }
  assert.equal(tree.getProof('acct-unknown'), null);
});

test('single account and empty tree', () => {
  const one = buildLiabilitiesTree([{ accountId: 'only', balance: 42n }]);
  assert.equal(one.totalLiabilities, 42n);
  assert.equal(verifyProof(one.getProof('only'), { rootHash: one.rootHash }).valid, true);

  const empty = buildLiabilitiesTree([]);
  assert.equal(empty.totalLiabilities, 0n);
  assert.equal(empty.getProof('anyone'), null);
});

test('tampered proofs are rejected', () => {
  const tree = buildLiabilitiesTree(accounts);
  const proof = tree.getProof('acct-b');
  const expected = { rootHash: tree.rootHash, totalLiabilities: tree.totalLiabilities };

  // Inflated balance.
  assert.equal(verifyProof({ ...proof, balance: '99999999' }, expected).valid, false);
  // Wrong account.
  assert.equal(verifyProof({ ...proof, accountId: 'acct-a' }, expected).valid, false);
  // Tampered sibling hash.
  const badHash = structuredClone(proof);
  badHash.siblings[0].hash = '0'.repeat(64);
  assert.equal(verifyProof(badHash, expected).valid, false);
  // Tampered sibling sum (hiding liabilities).
  const badSum = structuredClone(proof);
  badSum.siblings[0].sum = '0';
  assert.equal(verifyProof(badSum, expected).valid, false);
  // Flipped sibling position.
  const badPos = structuredClone(proof);
  badPos.siblings[0].position = badPos.siblings[0].position === 'left' ? 'right' : 'left';
  assert.equal(verifyProof(badPos, expected).valid, false);
  // Truncated proof.
  const truncated = structuredClone(proof);
  truncated.siblings = truncated.siblings.slice(1);
  assert.equal(verifyProof(truncated, expected).valid, false);
  // Self-consistent proof from a different (fake) tree must not verify
  // against the real published root.
  const fake = buildLiabilitiesTree([{ accountId: 'acct-b', balance: 25050n }]);
  assert.equal(verifyProof(fake.getProof('acct-b'), expected).valid, false);
  // Garbage inputs.
  assert.equal(verifyProof(null).valid, false);
  assert.equal(verifyProof({ accountId: 'x', balance: '-5', siblings: [], rootHash: 'zz' }).valid, false);
});

test('salted leaves: proof carries salt, wrong salt fails', () => {
  const tree = buildLiabilitiesTree(accounts, { saltFor: (id) => `secret-${id}` });
  const proof = tree.getProof('acct-a');
  assert.equal(proof.salt, 'secret-acct-a');
  assert.equal(verifyProof(proof, { rootHash: tree.rootHash }).valid, true);
  assert.equal(verifyProof({ ...proof, salt: 'wrong' }, { rootHash: tree.rootHash }).valid, false);
  const { salt, ...unsalted } = proof;
  assert.equal(verifyProof(unsalted, { rootHash: tree.rootHash }).valid, false);
  // Salted root differs from unsalted root.
  assert.notEqual(tree.rootHash, buildLiabilitiesTree(accounts).rootHash);
});

test('invalid account sets are refused', () => {
  assert.throws(() => buildLiabilitiesTree([
    { accountId: 'a', balance: 1n }, { accountId: 'a', balance: 2n },
  ]), /duplicate/);
  assert.throws(() => buildLiabilitiesTree([{ accountId: 'a', balance: -1n }]), /negative/);
  assert.throws(() => buildLiabilitiesTree([{ accountId: 'a', balance: 1.5 }]), /safe integer/);
  assert.throws(() => buildLiabilitiesTree([{ accountId: '', balance: 1n }]), /non-empty/);
  assert.throws(() => leafHash('a', -1n), /negative/);
});

test('coverage check', () => {
  assert.deepEqual(
    checkCoverage({ reserves: 1100n, liabilities: 1000n }),
    { covered: true, reserves: 1100n, liabilities: 1000n, surplus: 100n, shortfall: 0n, ratioBps: 11000n, minRatioBps: 10000n },
  );
  const short = checkCoverage({ reserves: '999', liabilities: '1000' });
  assert.equal(short.covered, false);
  assert.equal(short.shortfall, 1n);
  assert.equal(short.ratioBps, 9990n);
  // Buffer requirement: 102% minimum.
  assert.equal(checkCoverage({ reserves: 1010n, liabilities: 1000n, minRatioBps: 10200 }).covered, false);
  assert.equal(checkCoverage({ reserves: 1020n, liabilities: 1000n, minRatioBps: 10200 }).covered, true);
  // Zero liabilities.
  const zero = checkCoverage({ reserves: 0n, liabilities: 0n });
  assert.equal(zero.covered, true);
  assert.equal(zero.ratioBps, null);
});

test('attestation round-trip and tamper detection', () => {
  const tree = buildLiabilitiesTree(accounts);
  const attestation = createAttestation({
    issuer: 'Parmint Test Issuer',
    asOf: '2026-12-30T00:00:00Z',
    currency: 'USD',
    reserves: [
      { asset: 'cash', amount: 1000000n, custodian: 'Example Bank' },
      { asset: 'tbills', amount: '50000' },
    ],
    liabilitiesRoot: tree.rootHash,
    totalLiabilities: tree.totalLiabilities,
    auditor: 'Example LLP',
  });
  assert.equal(attestation.totalReserves, '1050000');
  assert.equal(attestation.coverage.covered, true);
  assert.deepEqual(validateAttestation(attestation), { valid: true, errors: [] });

  // Inflating a reserve line breaks totals and the attestation id.
  const inflated = structuredClone(attestation);
  inflated.reserves[0].amount = '999999999';
  assert.equal(validateAttestation(inflated).valid, false);
  // Lying about coverage.
  const lying = structuredClone(attestation);
  lying.coverage.covered = false;
  assert.equal(validateAttestation(lying).valid, false);
  // Under-reserved attestation is validly formed but reports not covered.
  const short = createAttestation({
    issuer: 'X', asOf: new Date(), reserves: [{ asset: 'cash', amount: 1n }],
    liabilitiesRoot: tree.rootHash, totalLiabilities: tree.totalLiabilities,
  });
  assert.equal(short.coverage.covered, false);
  assert.equal(validateAttestation(short).valid, true);
});
