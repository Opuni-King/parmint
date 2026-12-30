import { createHash } from 'node:crypto';
import { PaymentError, invalid } from './errors.js';

// Stable JSON: object keys sorted recursively, so semantically identical
// request bodies fingerprint identically regardless of key order.
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function fingerprint(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

// In-memory idempotency store. Production deployments should back this with
// a shared store (e.g. Redis/Postgres) with the same semantics:
// - same key + same fingerprint  -> replay the stored result
// - same key + other fingerprint -> conflict error
// - entries expire after ttlMs
export class IdempotencyStore {
  constructor({ ttlMs = 24 * 3600 * 1000, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.entries = new Map();
  }

  #prune() {
    const t = this.now();
    for (const [k, e] of this.entries) if (t - e.createdAt > this.ttlMs) this.entries.delete(k);
  }

  // Returns { value, replayed }. fn runs at most once per key+fingerprint.
  async execute(scope, key, requestBody, fn) {
    if (typeof key !== 'string' || key.length === 0 || key.length > 255) {
      throw invalid('idempotency key must be a string of 1-255 characters');
    }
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
    this.entries.set(storeKey, { fingerprint: fp, promise, createdAt: this.now() });
    try {
      return { value: await promise, replayed: false };
    } catch (err) {
      // Do not pin failures: a retry with the same key may succeed.
      this.entries.delete(storeKey);
      throw err;
    }
  }
}
