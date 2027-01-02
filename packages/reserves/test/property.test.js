// Property / fuzz-style tests for proof-of-reserves primitives (day 3).
//
// Deterministic seeded RNG (mulberry32), no new dependencies. Properties:
//   - random liability sets: root sum == sum of balances, every inclusion
//     proof verifies against the published root/total, input order and
//     salting do not break determinism
//   - tampered proofs (balance, sibling sum/hash/position, path length,
//     leafIndex, version, salt, expected root/total) never verify
//   - coverage maths is exact (cross-multiplied comparison, floored ratio)
//   - attestations created by the library always validate — including with
//     a stricter-than-100% coverage threshold — and any tampering breaks them
//   - validators report hostile/garbage input instead of throwing

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  buildLiabilitiesTree, verifyProof, checkCoverage,
  createAttestation, validateAttestation, nodeHash, leafHash,
} from '../src/index.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomAccounts(rand, n) {
  const accounts = [];
  for (let i = 0; i < n; i++) {
    const r = rand();
    const balance = r < 0.15 ? 0n
      : r < 0.8 ? BigInt(Math.floor(rand() * 5_000_000))
        : (1n << BigInt(64 + Math.floor(rand() * 128))) + BigInt(Math.floor(rand() * 1000));
    // Mix plain ids with ids containing spaces/unicode/colons (only NUL is banned).
    const accountId = i % 7 === 3 ? `user:${i} é` : `acct-${String(i).padStart(3, '0')}`;
    accounts.push({ accountId, balance });
  }
  return accounts;
}

test('property: random liability trees — root sum, proofs, determinism', () => {
  for (const seed of [3, 17, 4242, 20270101]) {
    const rand = mulberry32(seed);
    for (const n of [0, 1, 2, 3, 4, 5, 7, 8, 9, 16, 17, 31, 33]) {
      const accounts = randomAccounts(rand, n);
      const salted = (seed + n) % 2 === 0;
      const options = salted ? { saltFor: (id) => `salt-${seed}-${id}` } : {};
      const tree = buildLiabilitiesTree(accounts, options);
      const expectedTotal = accounts.reduce((acc, a) => acc + a.balance, 0n);
      const ctx = `seed=${seed} n=${n} salted=${salted}`;

      assert.equal(tree.totalLiabilities, expectedTotal, ctx);
      assert.equal(tree.rootSum, expectedTotal, ctx);
      assert.equal(tree.leafCount, n, ctx);

      // Deterministic regardless of input order.
      const shuffled = [...accounts];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      assert.equal(buildLiabilitiesTree(shuffled, options).rootHash, tree.rootHash, ctx);

      const expectedDepth = n <= 1 ? 0 : Math.ceil(Math.log2(n));
      for (const { accountId, balance } of accounts) {
        const proof = tree.getProof(accountId);
        assert.equal(proof.balance, balance.toString(), ctx);
        assert.equal(proof.siblings.length, expectedDepth, ctx);
        const result = verifyProof(proof, {
          rootHash: tree.rootHash,
          totalLiabilities: tree.totalLiabilities,
        });
        assert.deepEqual(result, { valid: true, errors: [] }, `${ctx} ${accountId}`);
        // Sibling sums must all be non-negative (no hidden negative leaves).
        for (const sibling of proof.siblings) {
          assert.ok(BigInt(sibling.sum) >= 0n, ctx);
        }
      }
      assert.equal(tree.getProof('acct-does-not-exist'), null, ctx);

      // Sensitivity: changing one balance by 1 changes root and total by 1.
      if (n > 0) {
        const tweaked = accounts.map((a, i) => (i === 0 ? { ...a, balance: a.balance + 1n } : a));
        const tweakedTree = buildLiabilitiesTree(tweaked, options);
        assert.notEqual(tweakedTree.rootHash, tree.rootHash, ctx);
        assert.equal(tweakedTree.totalLiabilities, expectedTotal + 1n, ctx);
      }
    }
  }
});

test('property: tampered proofs never verify', () => {
  const rand = mulberry32(99);
  const accounts = randomAccounts(rand, 13);
  const tree = buildLiabilitiesTree(accounts, { saltFor: (id) => `s-${id}` });
  const expected = { rootHash: tree.rootHash, totalLiabilities: tree.totalLiabilities };
  const otherTree = buildLiabilitiesTree(randomAccounts(rand, 13));

  const mutations = [
    ['balance +1', (p) => { p.balance = (BigInt(p.balance) + 1n).toString(); }],
    ['balance -1 / negative', (p) => { p.balance = (BigInt(p.balance) - 1n).toString(); }],
    ['wrong account', (p) => { p.accountId = `${p.accountId}-x`; }],
    ['wrong salt', (p) => { p.salt = 'wrong'; }],
    ['salt removed', (p) => { delete p.salt; }],
    ['sibling sum +1', (p) => { p.siblings[0].sum = (BigInt(p.siblings[0].sum) + 1n).toString(); }],
    ['sibling sum hidden as 0', (p) => { p.siblings[0].sum = '0'; }],
    ['negative sibling sum', (p) => { p.siblings[0].sum = '-100'; }],
    ['sibling hash flipped', (p) => {
      const h = p.siblings[0].hash;
      p.siblings[0].hash = (h[0] === '0' ? '1' : '0') + h.slice(1);
    }],
    ['sibling position flipped', (p) => {
      p.siblings[0].position = p.siblings[0].position === 'left' ? 'right' : 'left';
    }],
    ['truncated path', (p) => { p.siblings = p.siblings.slice(1); }],
    ['extended path', (p) => {
      p.siblings = [...p.siblings, { hash: tree.rootHash, sum: '0', position: 'right' }];
    }],
    ['leafIndex lie', (p) => { p.leafIndex += 1; }],
    ['version lie', (p) => { p.version = 2; }],
    ['root replaced', (p) => { p.rootHash = otherTree.rootHash; }],
    ['total inflated', (p) => { p.totalLiabilities = (BigInt(p.totalLiabilities) + 1n).toString(); }],
    ['total hidden', (p) => { p.totalLiabilities = '0'; }],
  ];

  for (const { accountId } of accounts) {
    const proof = tree.getProof(accountId);
    assert.equal(verifyProof(proof, expected).valid, true, `control ${accountId}`);
    for (const [name, mutate] of mutations) {
      const tampered = structuredClone(proof);
      mutate(tampered);
      // 'sibling sum hidden as 0' is only a tamper if the sum was not already 0.
      if (name === 'sibling sum hidden as 0' && proof.siblings[0].sum === '0') continue;
      assert.equal(
        verifyProof(tampered, expected).valid, false,
        `${accountId}: mutation "${name}" verified`,
      );
    }
    // Correct proof, wrong published expectations.
    assert.equal(verifyProof(proof, { rootHash: otherTree.rootHash }).valid, false);
    assert.equal(
      verifyProof(proof, { totalLiabilities: tree.totalLiabilities + 1n }).valid, false,
    );
  }
});

test('property: coverage maths is exact for random reserves/liabilities', () => {
  const rand = mulberry32(555);
  const big = () => (rand() < 0.2
    ? (1n << BigInt(80 + Math.floor(rand() * 80))) + BigInt(Math.floor(rand() * 1000))
    : BigInt(Math.floor(rand() * 2_000_000)));
  for (let i = 0; i < 3000; i++) {
    const reserves = big();
    const liabilities = rand() < 0.05 ? 0n : big();
    const minRatioBps = [0, 5000, 9999, 10000, 10200, 20000][Math.floor(rand() * 6)];
    const c = checkCoverage({ reserves, liabilities, minRatioBps });
    const ctx = `r=${reserves} l=${liabilities} min=${minRatioBps}`;
    assert.equal(c.surplus - c.shortfall, reserves - liabilities, ctx);
    assert.ok(c.surplus === 0n || c.shortfall === 0n, ctx);
    if (liabilities === 0n) {
      assert.equal(c.covered, true, ctx);
      assert.equal(c.ratioBps, null, ctx);
    } else {
      // Exact comparison, no float rounding at the boundary.
      assert.equal(c.covered, reserves * 10000n >= liabilities * BigInt(minRatioBps), ctx);
      // ratioBps is the floor of the exact ratio.
      assert.ok(c.ratioBps * liabilities <= reserves * 10000n, ctx);
      assert.ok((c.ratioBps + 1n) * liabilities > reserves * 10000n, ctx);
    }
  }
  // Boundary: exactly at the threshold is covered, one unit below is not.
  assert.equal(checkCoverage({ reserves: 1020n, liabilities: 1000n, minRatioBps: 10200 }).covered, true);
  assert.equal(checkCoverage({ reserves: 1019n, liabilities: 1000n, minRatioBps: 10200 }).covered, false);
});

test('property: created attestations always validate; tampering breaks them', () => {
  const rand = mulberry32(2027);
  for (let i = 0; i < 200; i++) {
    const itemCount = Math.floor(rand() * 5);
    const reserves = Array.from({ length: itemCount }, (_, k) => ({
      asset: ['cash', 'tbills', 'mmf'][k % 3],
      amount: BigInt(Math.floor(rand() * 2_000_000)),
      ...(rand() < 0.5 ? { custodian: 'Example Bank' } : {}),
    }));
    const liabilities = BigInt(Math.floor(rand() * 2_000_000));
    const minRatioBps = [9000, 10000, 10200, 10500][Math.floor(rand() * 4)];
    const tree = buildLiabilitiesTree([{ accountId: 'a', balance: liabilities }]);
    const attestation = createAttestation({
      issuer: 'Parmint Test Issuer',
      asOf: '2027-01-01T00:00:00Z',
      reserves,
      liabilitiesRoot: tree.rootHash,
      totalLiabilities: liabilities,
      minRatioBps,
    });
    const ctx = `i=${i} min=${minRatioBps}`;
    // Regression: the threshold must be recorded, or validation at the 100%
    // default rejects attestations created with a buffer requirement.
    assert.equal(attestation.coverage.minRatioBps, String(minRatioBps), ctx);
    assert.deepEqual(validateAttestation(attestation), { valid: true, errors: [] }, ctx);

    const tampers = [
      (a) => { a.coverage.covered = !a.coverage.covered; },
      (a) => { a.issuer = 'Mallory'; },
      (a) => { a.coverage.minRatioBps = '1'; },
      (a) => { a.totalReserves = (BigInt(a.totalReserves) + 1n).toString(); },
      (a) => { a.totalLiabilities = '0'; },
      (a) => { a.liabilitiesRoot = '0'.repeat(64); },
    ];
    if (itemCount > 0) {
      tampers.push((a) => { a.reserves[0].amount = (BigInt(a.reserves[0].amount) + 1n).toString(); });
    }
    for (const tamper of tampers) {
      const copy = structuredClone(attestation);
      tamper(copy);
      assert.equal(validateAttestation(copy).valid, false, ctx);
    }
  }
});

test('attestation without recorded threshold (legacy shape) still validates', () => {
  // Attestations issued before coverage.minRatioBps existed were judged at
  // 100%; their attestationId was computed over contents without the field.
  // Recompute that id here (canonical JSON, sorted keys) to prove the
  // validator accepts the legacy shape and the id format is stable.
  const canonical = (v) => (v === null || typeof v !== 'object'
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(canonical).join(',')}]`
      : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`);
  const tree = buildLiabilitiesTree([{ accountId: 'a', balance: 1000n }]);
  const legacy = {
    version: 1,
    issuer: 'Legacy Issuer',
    asOf: '2026-12-30T00:00:00.000Z',
    currency: 'USD',
    reserves: [{ asset: 'cash', amount: '1100' }],
    totalReserves: '1100',
    liabilitiesRoot: tree.rootHash,
    totalLiabilities: '1000',
    coverage: { covered: true, ratioBps: '11000' },
  };
  legacy.attestationId = createHash('sha256')
    .update(`parmint:attestation:v1\0${canonical(legacy)}`)
    .digest('hex');
  assert.deepEqual(validateAttestation(legacy), { valid: true, errors: [] });
});

test('validators report garbage instead of throwing; primitives reject bad input', () => {
  const rand = mulberry32(13);
  const junk = [
    null, undefined, 0, 42, 'proof', true, [], [1, 2], {}, { accountId: 1 },
    { accountId: 'a', balance: 'x', siblings: [], rootHash: 'zz' },
    { accountId: 'a', balance: '1', siblings: 'nope', rootHash: '0'.repeat(64) },
    { accountId: 'a', balance: '1', siblings: [null, 42, {}], rootHash: '0'.repeat(64) },
    { accountId: 'a\0b', balance: '1', siblings: [], rootHash: '0'.repeat(64) },
    { version: 1, issuer: ['USD'], asOf: 123, currency: ['USD'] },
    { version: 1, issuer: 'X', asOf: 'not-a-date', currency: 'usd', reserves: 'nope' },
  ];
  // Random field soup.
  for (let i = 0; i < 200; i++) {
    const obj = {};
    for (const key of ['accountId', 'balance', 'siblings', 'rootHash', 'version', 'issuer', 'reserves', 'coverage', 'attestationId']) {
      if (rand() < 0.5) obj[key] = [null, 1, 'x', [], {}, 1.5, -1][Math.floor(rand() * 7)];
    }
    junk.push(obj);
  }
  const circular = { version: 1, attestationId: 'a'.repeat(64) };
  circular.self = circular;
  junk.push(circular, { version: 1, attestationId: 'b'.repeat(64), extra: 1n });

  for (const input of junk) {
    const proofResult = verifyProof(input);
    assert.equal(typeof proofResult.valid, 'boolean');
    assert.ok(Array.isArray(proofResult.errors));
    const attestationResult = validateAttestation(input);
    assert.equal(attestationResult.valid, false);
    assert.ok(attestationResult.errors.length > 0);
  }

  // Implausibly deep proof path is refused, not hashed.
  const tree = buildLiabilitiesTree([{ accountId: 'a', balance: 1n }]);
  const deep = {
    ...tree.getProof('a'),
    siblings: Array.from({ length: 300 }, () => ({
      hash: '0'.repeat(64), sum: '0', position: 'right',
    })),
  };
  assert.equal(verifyProof(deep).valid, false);

  // Commitment primitives refuse negative sums and malformed hashes.
  assert.throws(() => nodeHash('0'.repeat(64), '0'.repeat(64), -1n), /negative/);
  assert.throws(() => nodeHash('zz', '0'.repeat(64), 0n), TypeError);
  assert.throws(() => leafHash('a', 1n, 'bad\0salt'), TypeError);

  // Built trees/attestations are deep-frozen against post-hoc rewriting.
  const pair = buildLiabilitiesTree([
    { accountId: 'a', balance: 5n }, { accountId: 'b', balance: 7n },
  ]);
  assert.throws(() => { pair.levels[0][0].hash = '0'.repeat(64); }, TypeError);
  assert.equal(verifyProof(pair.getProof('b'), { rootHash: pair.rootHash }).valid, true);
  const attestation = createAttestation({
    issuer: 'X', asOf: '2027-01-01T00:00:00Z',
    reserves: [{ asset: 'cash', amount: 10n }],
    liabilitiesRoot: pair.rootHash, totalLiabilities: 12n,
  });
  assert.throws(() => { attestation.reserves[0].amount = '999'; }, TypeError);
  assert.throws(() => { attestation.coverage.covered = true; }, TypeError);
  assert.equal(validateAttestation(attestation).valid, true);
});
