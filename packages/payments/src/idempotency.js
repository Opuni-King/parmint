import { createHash } from 'node:crypto';
import { PaymentError, invalid } from './errors.js';

// Stable JSON: object keys sorted recursively, so semantically identical
// request bodies fingerprint identically regardless of key order. Only
// strict JSON values are accepted: undefined/functions/symbols/bigints,
// NaN/Infinity, Dates/Maps/class instances and circular structures are
// rejected instead of silently colliding (e.g. {d: new Date()} and {d: {}}
// both used to fingerprint as {"d":{}}).
export function stableStringify(value, seen = new Set()) {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string': return JSON.stringify(value);
    case 'boolean': return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw invalid('request body must contain only finite JSON numbers');
      return JSON.stringify(value);
    case 'object': break;
    default:
      throw invalid('request body must contain only JSON values');
  }
  if (seen.has(value)) throw invalid('request body must not be circular');
  seen.add(value);
  try {
    if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v, seen)).join(',')}]`;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw invalid('request body must contain only plain JSON objects');
    }
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k], seen)}`).join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

export function fingerprint(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

// In-memory idempotency store. Production deployments should back this with
// a shared store (e.g. Redis/Postgres) with the same semantics:
// - same key + same fingerprint  -> replay the stored result
// - same key + other fingerprint -> conflict error
// - entries expire after ttlMs; the map is capped at maxEntries (oldest
//   evicted first) so key flooding cannot grow memory without bound. A
//   replay after eviction/expiry re-executes — size ttlMs/maxEntries so
//   that window comfortably exceeds client retry horizons.
export class IdempotencyStore {
  constructor({ ttlMs = 24 * 3600 * 1000, maxEntries = 10_000, now = () => Date.now() } = {}) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw invalid('ttlMs must be a positive number');
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw invalid('maxEntries must be a positive integer');
    if (typeof now !== 'function') throw invalid('now must be a function');
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
    this.entries = new Map();
  }

  #prune() {
    const t = this.now();
    for (const [k, e] of this.entries) if (t - e.createdAt > this.ttlMs) this.entries.delete(k);
    // Map iteration is insertion-ordered: evict oldest beyond the cap.
    while (this.entries.size > this.maxEntries) {
      this.entries.delete(this.entries.keys().next().value);
    }
  }

  // Returns { value, replayed }. fn runs at most once per key+fingerprint
  // while its entry lives. Concurrent duplicates await the same promise.
  async execute(scope, key, requestBody, fn) {
    if (typeof scope !== 'string' || scope.length === 0 || scope.length > 128) {
      throw invalid('idempotency scope must be a string of 1-128 characters');
    }
    if (typeof key !== 'string' || key.length === 0 || key.length > 255 || /[\u0000-\u001f\u007f]/.test(key)) {
      throw invalid('idempotency key must be a string of 1-255 characters');
    }
    if (typeof fn !== 'function') throw invalid('idempotency execute requires a function');
    this.#prune();
    const storeKey = `${scope}\n${key}`;
    const fp = fingerprint(requestBody ?? null);
    const existing = this.entries.get(storeKey);
    if (existing) {
      if (existing.fingerprint !== fp) {
        throw new PaymentError('idempotency_conflict', 'idempotency key was already used with a different request');
      }
      return { value: await existing.promise, replayed: true };
    }
    const promise = Promise.resolve().then(fn);
    const entry = { fingerprint: fp, promise, createdAt: this.now() };
    this.entries.set(storeKey, entry);
    this.#prune();
    try {
      return { value: await promise, replayed: false };
    } catch (err) {
      // Do not pin failures: a retry with the same key may succeed. Only
      // remove OUR entry — after a TTL prune a newer execution may have
      // stored its own result under this key, which must not be deleted
      // by this stale failure.
      if (this.entries.get(storeKey) === entry) this.entries.delete(storeKey);
      throw err;
    }
  }
}
