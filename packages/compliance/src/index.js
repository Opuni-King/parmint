// @parmint/compliance — compliance hooks for stablecoin infrastructure.
//
// A small, deterministic rules engine: allow/block lists, frozen accounts,
// per-transaction and daily limits, plus a screening-provider interface so a
// real sanctions/AML vendor can be plugged in (bring your own vendor).
//
// This is NOT a compliance programme. It does not perform KYC, sanctions
// screening, transaction monitoring, or regulatory reporting by itself, and
// the bundled stub provider must never be used in production. Operating a
// stablecoin requires licences, banking partners, and counsel — see
// docs/COMPLIANCE.md.

import { createHash, randomUUID } from 'node:crypto';

function sha256Hex(input) {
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
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  throw new TypeError(`${field} must be a bigint, integer string, or safe integer`);
}

/** IDs are compared case-insensitively (EVM addresses, emails, etc.). */
export function normalizeId(id) {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new TypeError('id must be a non-empty string');
  }
  return id.trim().toLowerCase();
}

function toIdSet(list, field) {
  if (list === undefined) return new Set();
  if (!Array.isArray(list) && !(list instanceof Set)) {
    throw new TypeError(`${field} must be an array or Set of ids`);
  }
  return new Set([...list].map(normalizeId));
}

const DECISIONS = ['allow', 'review', 'block'];
function worst(a, b) {
  return DECISIONS.indexOf(a) >= DECISIONS.indexOf(b) ? a : b;
}

/**
 * Screening provider interface (bring your own vendor):
 *
 *   provider = {
 *     name: string,
 *     async screen({ accountId, counterpartyId, amount, direction, metadata })
 *       => { status: 'clear' | 'review' | 'blocked', score?: number,
 *            reasons?: Array<{code: string, message: string}> }
 *   }
 *
 * `amount` is a bigint of smallest units. Providers must not throw for a
 * routine "blocked" result; throwing signals an outage, and the engine
 * fails closed (see `onScreeningError`).
 */

/**
 * Deterministic stub provider for tests and local development ONLY.
 * It screens against two in-memory lists and nothing else — it is not
 * sanctions/AML screening and must never gate real funds.
 */
export function createStubScreeningProvider({ blockedIds = [], reviewIds = [] } = {}) {
  const blocked = toIdSet(blockedIds, 'blockedIds');
  const review = toIdSet(reviewIds, 'reviewIds');
  return {
    name: 'stub-screening-provider-NOT-FOR-PRODUCTION',
    isStub: true,
    async screen({ accountId, counterpartyId }) {
      const ids = [accountId, counterpartyId].filter(Boolean).map(normalizeId);
      if (ids.some((id) => blocked.has(id))) {
        return { status: 'blocked', reasons: [{ code: 'STUB_BLOCKED', message: 'Stub provider block list match' }] };
      }
      if (ids.some((id) => review.has(id))) {
        return { status: 'review', reasons: [{ code: 'STUB_REVIEW', message: 'Stub provider review list match' }] };
      }
      return { status: 'clear', reasons: [] };
    },
  };
}

/**
 * Create a compliance rules engine.
 *
 * @param {object} config
 * @param {string[]} [config.allowList] if non-empty, only these accounts may transact
 * @param {string[]} [config.blockList] accounts/counterparties always blocked
 * @param {string[]} [config.frozenAccounts] accounts frozen (e.g. legal order)
 * @param {{perTx?: bigint|string, daily?: bigint|string}} [config.limits] default limits (smallest units)
 * @param {Object<string,{perTx?: bigint|string, daily?: bigint|string}>} [config.accountLimits] per-account overrides
 * @param {object} [config.screeningProvider] see interface above
 * @param {'block'|'review'} [config.onScreeningError='block'] fail-closed behaviour
 */
export function createComplianceEngine(config = {}) {
  const allowList = toIdSet(config.allowList, 'allowList');
  const blockList = toIdSet(config.blockList, 'blockList');
  const frozen = toIdSet(config.frozenAccounts, 'frozenAccounts');
  const provider = config.screeningProvider ?? null;
  if (provider !== null && typeof provider.screen !== 'function') {
    throw new TypeError('screeningProvider must implement async screen()');
  }
  const onScreeningError = config.onScreeningError ?? 'block';
  if (!['block', 'review'].includes(onScreeningError)) {
    throw new TypeError("onScreeningError must be 'block' or 'review'");
  }

  const parseLimits = (limits, field) => {
    if (!limits) return {};
    const out = {};
    for (const key of ['perTx', 'daily']) {
      if (limits[key] !== undefined) {
        const value = toAmount(limits[key], `${field}.${key}`);
        if (value < 0n) throw new RangeError(`${field}.${key} must not be negative`);
        out[key] = value;
      }
    }
    return out;
  };
  const defaultLimits = parseLimits(config.limits, 'limits');
  const accountLimits = new Map(
    Object.entries(config.accountLimits ?? {}).map(([id, limits]) => [
      normalizeId(id),
      parseLimits(limits, `accountLimits.${id}`),
    ]),
  );

  const engine = {
    // Runtime list management (e.g. freeze on legal order, then unfreeze).
    freeze(accountId) { frozen.add(normalizeId(accountId)); },
    unfreeze(accountId) { frozen.delete(normalizeId(accountId)); },
    isFrozen(accountId) { return frozen.has(normalizeId(accountId)); },
    block(id) { blockList.add(normalizeId(id)); },
    unblock(id) { blockList.delete(normalizeId(id)); },
    allow(id) { allowList.add(normalizeId(id)); },
    setAccountLimits(accountId, limits) {
      accountLimits.set(normalizeId(accountId), parseLimits(limits, 'accountLimits'));
    },

    /**
     * Evaluate a proposed transaction.
     * @param {object} tx
     * @param {string} tx.accountId
     * @param {string} [tx.counterpartyId]
     * @param {bigint|string|number} tx.amount smallest units, must be > 0
     * @param {string} [tx.direction] e.g. 'mint' | 'redeem' | 'transfer'
     * @param {bigint|string|number} [tx.dailyVolumeSoFar] today's settled volume
     * @param {object} [tx.metadata] passed to screening provider; keep PII out
     * @returns {Promise<{decision: 'allow'|'review'|'block',
     *   reasons: Array<{code, message}>, checks: object}>}
     */
    async evaluate(tx) {
      if (!tx || typeof tx !== 'object') throw new TypeError('tx must be an object');
      const accountId = normalizeId(tx.accountId);
      const counterpartyId = tx.counterpartyId ? normalizeId(tx.counterpartyId) : null;
      const amount = toAmount(tx.amount);
      const dailyVolumeSoFar = tx.dailyVolumeSoFar === undefined
        ? 0n
        : toAmount(tx.dailyVolumeSoFar, 'dailyVolumeSoFar');

      let decision = 'allow';
      const reasons = [];
      const add = (level, code, message) => {
        decision = worst(decision, level);
        reasons.push({ code, message });
      };

      if (amount <= 0n) add('block', 'INVALID_AMOUNT', 'Amount must be greater than zero');
      if (frozen.has(accountId)) add('block', 'ACCOUNT_FROZEN', 'Account is frozen');
      if (counterpartyId && frozen.has(counterpartyId)) {
        add('block', 'COUNTERPARTY_FROZEN', 'Counterparty account is frozen');
      }
      if (blockList.has(accountId)) add('block', 'ACCOUNT_BLOCKED', 'Account is on the block list');
      if (counterpartyId && blockList.has(counterpartyId)) {
        add('block', 'COUNTERPARTY_BLOCKED', 'Counterparty is on the block list');
      }
      if (allowList.size > 0 && !allowList.has(accountId)) {
        add('block', 'NOT_ALLOWLISTED', 'Account is not on the allow list');
      }

      const limits = { ...defaultLimits, ...(accountLimits.get(accountId) ?? {}) };
      if (limits.perTx !== undefined && amount > limits.perTx) {
        add('block', 'PER_TX_LIMIT', `Amount exceeds per-transaction limit of ${limits.perTx}`);
      }
      if (limits.daily !== undefined && dailyVolumeSoFar + amount > limits.daily) {
        add('block', 'DAILY_LIMIT', `Amount exceeds daily limit of ${limits.daily}`);
      }

      let screening = null;
      if (provider) {
        try {
          const result = await provider.screen({
            accountId, counterpartyId, amount,
            direction: tx.direction ?? null, metadata: tx.metadata ?? {},
          });
          if (!result || !['clear', 'review', 'blocked'].includes(result.status)) {
            throw new Error('screening provider returned an invalid result');
          }
          screening = { provider: provider.name ?? 'unknown', status: result.status };
          if (result.status === 'blocked') {
            add('block', 'SCREENING_BLOCKED', 'Screening provider blocked this transaction');
          } else if (result.status === 'review') {
            add('review', 'SCREENING_REVIEW', 'Screening provider flagged this transaction for review');
          }
          for (const r of result.reasons ?? []) {
            if (r && typeof r.code === 'string') {
              reasons.push({ code: r.code, message: String(r.message ?? r.code) });
            }
          }
        } catch {
          // Fail closed: an unavailable screening vendor must not silently
          // turn into "allow" for a regulated flow.
          screening = { provider: provider.name ?? 'unknown', status: 'error' };
          add(onScreeningError, 'SCREENING_UNAVAILABLE', 'Screening provider unavailable; failing closed');
        }
      }

      return {
        decision,
        reasons,
        checks: {
          accountId,
          counterpartyId,
          amount: amount.toString(),
          direction: tx.direction ?? null,
          limits: {
            perTx: limits.perTx?.toString() ?? null,
            daily: limits.daily?.toString() ?? null,
          },
          screening,
        },
      };
    },
  };
  return engine;
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

const PII_KEYS = new Set([
  'name', 'firstname', 'lastname', 'email', 'phone', 'address', 'dob',
  'dateofbirth', 'ssn', 'taxid', 'passport', 'nationalid', 'ip', 'ipaddress',
  'seed', 'seedphrase', 'mnemonic', 'privatekey', 'password', 'secret',
]);

function sanitizeMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (PII_KEYS.has(key.toLowerCase().replace(/[^a-z]/g, ''))) continue;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      out[key] = value;
    }
    // Nested objects/arrays are dropped rather than risk leaking PII.
  }
  return out;
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * Build a tamper-evident audit-log entry. No PII by default: the account ID
 * is hashed, known PII metadata keys are stripped, nested metadata dropped.
 * Pass `previousHash` to chain entries (hash-linked log).
 */
export function buildAuditEntry({
  event, accountId, decision, reasons = [], amount, txId,
  timestamp = new Date(), previousHash = null, metadata = {},
} = {}) {
  if (typeof event !== 'string' || !event) throw new TypeError('event is required');
  const ts = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(ts.getTime())) throw new TypeError('timestamp must be a valid date/time');
  if (decision !== undefined && !DECISIONS.includes(decision)) {
    throw new TypeError(`decision must be one of ${DECISIONS.join(', ')}`);
  }
  const entry = {
    id: randomUUID(),
    timestamp: ts.toISOString(),
    event,
    ...(accountId ? { accountIdHash: sha256Hex(`parmint:audit-account:v1\0${normalizeId(accountId)}`) } : {}),
    ...(decision ? { decision } : {}),
    reasons: reasons.map((r) => ({ code: String(r.code), message: String(r.message ?? r.code) })),
    ...(amount !== undefined ? { amount: toAmount(amount).toString() } : {}),
    ...(txId ? { txId: String(txId) } : {}),
    metadata: sanitizeMetadata(metadata),
    previousHash: previousHash ?? null,
  };
  entry.hash = sha256Hex(`parmint:audit-entry:v1\0${canonicalJson(entry)}`);
  return Object.freeze(entry);
}

/** Verify an audit entry's hash, and optionally its chain link. */
export function verifyAuditEntry(entry, expectedPreviousHash) {
  if (!entry || typeof entry !== 'object') return { valid: false, errors: ['entry must be an object'] };
  const errors = [];
  const { hash, ...rest } = entry;
  if (hash !== sha256Hex(`parmint:audit-entry:v1\0${canonicalJson(rest)}`)) {
    errors.push('entry hash does not match contents');
  }
  if (expectedPreviousHash !== undefined && entry.previousHash !== expectedPreviousHash) {
    errors.push('previousHash does not match expected chain link');
  }
  return { valid: errors.length === 0, errors };
}
