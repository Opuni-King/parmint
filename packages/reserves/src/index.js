// @parmint/reserves — proof of reserves primitives.
//
// Merkle sum-tree over account liabilities: each leaf commits to
// (accountId, balance); each internal node commits to its children's hashes
// AND the sum of balances beneath it. The root therefore commits to both the
// set of accounts and the total liabilities, so a customer can verify their
// balance is included in the total an issuer claims to back with reserves.
//
// Amounts are integer smallest units (bigint). Floats are refused.
//
// Privacy note: an unsalted leaf hash of (accountId, balance) can be brute
// forced by anyone who knows/guesses account IDs and balance ranges. Pass
// `saltFor(accountId)` returning a per-account secret salt; the salt is
// included only in that account's own inclusion proof. See docs.
//
// This is research/testnet software. A sum-tree proves liabilities were
// committed consistently; it does NOT prove reserves exist, are unencumbered,
// or that the liability set is complete. That requires independent audit.

import { createHash } from 'node:crypto';

const LEAF_DOMAIN = 'parmint:leaf:v1';
const NODE_DOMAIN = 'parmint:node:v1';
const EMPTY_DOMAIN = 'parmint:empty-leaf:v1';

export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

/** Coerce bigint | integer string | safe integer number to bigint. */
export function toAmount(value, field = 'amount') {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`${field} must be a safe integer, integer string, or bigint (no floats)`);
    }
    return BigInt(value);
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new TypeError(`${field} must be a bigint, integer string, or safe integer`);
}

function assertAccountId(accountId) {
  if (typeof accountId !== 'string' || accountId.length === 0) {
    throw new TypeError('accountId must be a non-empty string');
  }
  if (accountId.includes('\0')) throw new TypeError('accountId must not contain NUL');
  return accountId;
}

export function leafHash(accountId, balance, salt = '') {
  assertAccountId(accountId);
  const amount = toAmount(balance, 'balance');
  if (amount < 0n) throw new RangeError('balance must not be negative');
  if (typeof salt !== 'string' || salt.includes('\0')) {
    throw new TypeError('salt must be a string without NUL');
  }
  return sha256Hex(`${LEAF_DOMAIN}\0${accountId}\0${amount.toString()}\0${salt}`);
}

const EMPTY_LEAF_HASH = sha256Hex(EMPTY_DOMAIN);

export function nodeHash(leftHash, rightHash, sum) {
  return sha256Hex(`${NODE_DOMAIN}\0${leftHash}\0${rightHash}\0${toAmount(sum, 'sum').toString()}`);
}

function nextPowerOfTwo(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/**
 * Build a Merkle sum-tree.
 * @param {Array<{accountId: string, balance: bigint|string|number}>} accounts
 * @param {{saltFor?: (accountId: string) => string}} [options]
 * @returns tree object with root, totalLiabilities, leaves, levels, getProof()
 */
export function buildLiabilitiesTree(accounts, options = {}) {
  if (!Array.isArray(accounts)) throw new TypeError('accounts must be an array');
  const saltFor = options.saltFor ?? (() => '');
  if (typeof saltFor !== 'function') throw new TypeError('saltFor must be a function');

  const seen = new Set();
  const entries = accounts.map((a) => {
    if (!a || typeof a !== 'object') throw new TypeError('each account must be an object');
    const accountId = assertAccountId(a.accountId);
    if (seen.has(accountId)) throw new Error(`duplicate accountId: ${accountId}`);
    seen.add(accountId);
    const balance = toAmount(a.balance, `balance for ${accountId}`);
    if (balance < 0n) throw new RangeError(`balance for ${accountId} must not be negative`);
    const salt = saltFor(accountId) ?? '';
    return { accountId, balance, salt, hash: leafHash(accountId, balance, salt) };
  });

  // Deterministic order regardless of input order.
  entries.sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0));

  const totalLiabilities = entries.reduce((acc, e) => acc + e.balance, 0n);

  if (entries.length === 0) {
    const root = { hash: EMPTY_LEAF_HASH, sum: 0n };
    return freezeTree({ root, totalLiabilities, leaves: [], levels: [[root]], entries });
  }

  const width = nextPowerOfTwo(entries.length);
  let level = entries.map((e) => ({ hash: e.hash, sum: e.balance }));
  while (level.length < width) level.push({ hash: EMPTY_LEAF_HASH, sum: 0n });

  const levels = [level];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1];
      const sum = left.sum + right.sum;
      next.push({ hash: nodeHash(left.hash, right.hash, sum), sum });
    }
    levels.push(next);
    level = next;
  }

  return freezeTree({ root: level[0], totalLiabilities, leaves: entries, levels, entries });
}

function freezeTree({ root, totalLiabilities, leaves, levels, entries }) {
  const indexByAccount = new Map(entries.map((e, i) => [e.accountId, i]));
  const tree = {
    rootHash: root.hash,
    rootSum: root.sum,
    totalLiabilities,
    leafCount: entries.length,
    levels,
    /** Inclusion proof for one account, or null if not in the tree. */
    getProof(accountId) {
      const idx = indexByAccount.get(accountId);
      if (idx === undefined) return null;
      const entry = entries[idx];
      const siblings = [];
      let pos = idx;
      for (let depth = 0; depth < levels.length - 1; depth++) {
        const lvl = levels[depth];
        const siblingPos = pos % 2 === 0 ? pos + 1 : pos - 1;
        const sibling = lvl[siblingPos];
        siblings.push({
          hash: sibling.hash,
          sum: sibling.sum.toString(),
          position: pos % 2 === 0 ? 'right' : 'left',
        });
        pos = Math.floor(pos / 2);
      }
      return {
        version: 1,
        accountId: entry.accountId,
        balance: entry.balance.toString(),
        ...(entry.salt ? { salt: entry.salt } : {}),
        leafIndex: idx,
        siblings,
        rootHash: root.hash,
        totalLiabilities: totalLiabilities.toString(),
      };
    },
  };
  return Object.freeze(tree);
}

/**
 * Verify an inclusion proof. Returns {valid, errors[]}.
 * If expectedRootHash / expectedTotalLiabilities are supplied (e.g. from a
 * published attestation), the proof must match them — verifying a proof only
 * against the root inside the proof itself proves nothing.
 */
export function verifyProof(proof, expected = {}) {
  const errors = [];
  if (!proof || typeof proof !== 'object') return { valid: false, errors: ['proof must be an object'] };
  try {
    assertAccountId(proof.accountId);
    const balance = toAmount(proof.balance, 'balance');
    if (balance < 0n) errors.push('balance must not be negative');
    if (!Array.isArray(proof.siblings)) errors.push('siblings must be an array');
    if (typeof proof.rootHash !== 'string' || !/^[0-9a-f]{64}$/.test(proof.rootHash)) {
      errors.push('rootHash must be a sha256 hex string');
    }
    if (errors.length) return { valid: false, errors };

    let hash = leafHash(proof.accountId, balance, proof.salt ?? '');
    let sum = balance;
    for (const [i, sibling] of proof.siblings.entries()) {
      if (!sibling || typeof sibling.hash !== 'string' || !/^[0-9a-f]{64}$/.test(sibling.hash)) {
        return { valid: false, errors: [`siblings[${i}].hash must be a sha256 hex string`] };
      }
      const siblingSum = toAmount(sibling.sum, `siblings[${i}].sum`);
      if (siblingSum < 0n) return { valid: false, errors: [`siblings[${i}].sum must not be negative`] };
      const total = sum + siblingSum;
      hash = sibling.position === 'left'
        ? nodeHash(sibling.hash, hash, total)
        : sibling.position === 'right'
          ? nodeHash(hash, sibling.hash, total)
          : null;
      if (hash === null) return { valid: false, errors: [`siblings[${i}].position must be "left" or "right"`] };
      sum = total;
    }

    if (hash !== proof.rootHash) errors.push('recomputed root does not match proof.rootHash');
    if (proof.totalLiabilities !== undefined && toAmount(proof.totalLiabilities) !== sum) {
      errors.push('recomputed total does not match proof.totalLiabilities');
    }
    if (expected.rootHash !== undefined && proof.rootHash !== expected.rootHash) {
      errors.push('proof root does not match expected rootHash');
    }
    if (expected.totalLiabilities !== undefined
        && sum !== toAmount(expected.totalLiabilities, 'expected.totalLiabilities')) {
      errors.push('proof total does not match expected totalLiabilities');
    }
  } catch (err) {
    errors.push(err.message);
  }
  return { valid: errors.length === 0, errors };
}

export const verifyInclusion = verifyProof;

/**
 * Coverage check: do reserves cover liabilities?
 * @returns {{covered: boolean, reserves: bigint, liabilities: bigint,
 *   surplus: bigint, shortfall: bigint, ratioBps: bigint|null}}
 * ratioBps is reserves/liabilities in basis points (10000 = 100%),
 * null when liabilities are zero.
 */
export function checkCoverage({ reserves, liabilities, minRatioBps = 10000 } = {}) {
  const r = toAmount(reserves, 'reserves');
  const l = toAmount(liabilities, 'liabilities');
  const minBps = toAmount(minRatioBps, 'minRatioBps');
  if (r < 0n || l < 0n) throw new RangeError('reserves and liabilities must not be negative');
  if (minBps < 0n) throw new RangeError('minRatioBps must not be negative');
  const ratioBps = l === 0n ? null : (r * 10000n) / l;
  const covered = l === 0n ? true : r * 10000n >= l * minBps;
  return {
    covered,
    reserves: r,
    liabilities: l,
    surplus: r > l ? r - l : 0n,
    shortfall: l > r ? l - r : 0n,
    ratioBps,
    minRatioBps: minBps,
  };
}

// ---------------------------------------------------------------------------
// Attestations
// ---------------------------------------------------------------------------

/** JSON-Schema-style description of an attestation object. */
export const ATTESTATION_SCHEMA = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'ParmintReserveAttestation',
  type: 'object',
  required: ['version', 'issuer', 'asOf', 'currency', 'reserves', 'totalReserves',
    'liabilitiesRoot', 'totalLiabilities', 'coverage'],
  properties: {
    version: { const: 1 },
    issuer: { type: 'string', minLength: 1 },
    asOf: { type: 'string', format: 'date-time' },
    currency: { type: 'string', pattern: '^[A-Z]{3}$' },
    reserves: {
      type: 'array',
      items: {
        type: 'object',
        required: ['asset', 'amount'],
        properties: {
          asset: { type: 'string', minLength: 1 },
          amount: { type: 'string', pattern: '^\\d+$' },
          custodian: { type: 'string' },
          accountRef: { type: 'string' },
        },
      },
    },
    totalReserves: { type: 'string', pattern: '^\\d+$' },
    liabilitiesRoot: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    totalLiabilities: { type: 'string', pattern: '^\\d+$' },
    coverage: {
      type: 'object',
      required: ['covered', 'ratioBps'],
      properties: {
        covered: { type: 'boolean' },
        ratioBps: { type: ['string', 'null'], pattern: '^\\d+$' },
      },
    },
    auditor: { type: 'string' },
    notes: { type: 'string' },
    attestationId: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  },
});

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * Build a reserve attestation: reserve line items + the liabilities root they
 * are claimed to back. Amounts are integer smallest units of `currency`
 * (e.g. cents for USD). This records a claim; it does not verify the claim.
 */
export function createAttestation({
  issuer, asOf, currency = 'USD', reserves, liabilitiesRoot,
  totalLiabilities, auditor, notes, minRatioBps = 10000,
} = {}) {
  if (typeof issuer !== 'string' || !issuer) throw new TypeError('issuer is required');
  const asOfDate = asOf instanceof Date ? asOf : new Date(asOf);
  if (Number.isNaN(asOfDate.getTime())) throw new TypeError('asOf must be a valid date/time');
  if (!/^[A-Z]{3}$/.test(currency)) throw new TypeError('currency must be a 3-letter ISO code');
  if (!Array.isArray(reserves)) throw new TypeError('reserves must be an array');
  if (typeof liabilitiesRoot !== 'string' || !/^[0-9a-f]{64}$/.test(liabilitiesRoot)) {
    throw new TypeError('liabilitiesRoot must be a sha256 hex string');
  }
  const liabilities = toAmount(totalLiabilities, 'totalLiabilities');
  if (liabilities < 0n) throw new RangeError('totalLiabilities must not be negative');

  const items = reserves.map((item, i) => {
    if (!item || typeof item.asset !== 'string' || !item.asset) {
      throw new TypeError(`reserves[${i}].asset is required`);
    }
    const amount = toAmount(item.amount, `reserves[${i}].amount`);
    if (amount < 0n) throw new RangeError(`reserves[${i}].amount must not be negative`);
    return {
      asset: item.asset,
      amount: amount.toString(),
      ...(item.custodian ? { custodian: String(item.custodian) } : {}),
      ...(item.accountRef ? { accountRef: String(item.accountRef) } : {}),
    };
  });
  const totalReserves = items.reduce((acc, i) => acc + BigInt(i.amount), 0n);
  const coverage = checkCoverage({ reserves: totalReserves, liabilities, minRatioBps });

  const attestation = {
    version: 1,
    issuer,
    asOf: asOfDate.toISOString(),
    currency,
    reserves: items,
    totalReserves: totalReserves.toString(),
    liabilitiesRoot,
    totalLiabilities: liabilities.toString(),
    coverage: {
      covered: coverage.covered,
      ratioBps: coverage.ratioBps === null ? null : coverage.ratioBps.toString(),
    },
    ...(auditor ? { auditor: String(auditor) } : {}),
    ...(notes ? { notes: String(notes) } : {}),
  };
  attestation.attestationId = sha256Hex(`parmint:attestation:v1\0${canonicalJson(attestation)}`);
  return Object.freeze(attestation);
}

/** Validate an attestation's shape and internal consistency. */
export function validateAttestation(attestation) {
  const errors = [];
  if (!attestation || typeof attestation !== 'object') {
    return { valid: false, errors: ['attestation must be an object'] };
  }
  const a = attestation;
  if (a.version !== 1) errors.push('version must be 1');
  if (typeof a.issuer !== 'string' || !a.issuer) errors.push('issuer is required');
  if (Number.isNaN(new Date(a.asOf).getTime())) errors.push('asOf must be a valid date/time');
  if (!/^[A-Z]{3}$/.test(a.currency ?? '')) errors.push('currency must be a 3-letter ISO code');
  if (typeof a.liabilitiesRoot !== 'string' || !/^[0-9a-f]{64}$/.test(a.liabilitiesRoot)) {
    errors.push('liabilitiesRoot must be a sha256 hex string');
  }
  try {
    if (!Array.isArray(a.reserves)) throw new TypeError('reserves must be an array');
    const sum = a.reserves.reduce((acc, item, i) => {
      if (!item || typeof item.asset !== 'string' || !item.asset) {
        throw new TypeError(`reserves[${i}].asset is required`);
      }
      const amount = toAmount(item.amount, `reserves[${i}].amount`);
      if (amount < 0n) throw new RangeError(`reserves[${i}].amount must not be negative`);
      return acc + amount;
    }, 0n);
    if (toAmount(a.totalReserves, 'totalReserves') !== sum) {
      errors.push('totalReserves does not equal the sum of reserve items');
    }
    const liabilities = toAmount(a.totalLiabilities, 'totalLiabilities');
    const coverage = checkCoverage({ reserves: sum, liabilities });
    if (a.coverage?.covered !== coverage.covered) errors.push('coverage.covered is inconsistent');
    const ratio = coverage.ratioBps === null ? null : coverage.ratioBps.toString();
    if ((a.coverage?.ratioBps ?? null) !== ratio) errors.push('coverage.ratioBps is inconsistent');
  } catch (err) {
    errors.push(err.message);
  }
  if (a.attestationId !== undefined) {
    const { attestationId, ...rest } = a;
    const expected = sha256Hex(`parmint:attestation:v1\0${canonicalJson(rest)}`);
    if (attestationId !== expected) errors.push('attestationId does not match contents');
  }
  return { valid: errors.length === 0, errors };
}
