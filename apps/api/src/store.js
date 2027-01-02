import { PaymentError } from '../../../packages/payments/src/errors.js';

// In-memory store. TESTNET/RESEARCH ONLY: data is lost on restart and is
// not shared between instances. Production needs a real database behind
// this same interface. Bounded: creating beyond maxEntries fails closed
// with 503 (store_full) rather than growing memory without limit or
// silently evicting someone's unpaid invoice. Updates to existing ids
// (e.g. lazy expiry) always succeed.
export class MemoryStore {
  constructor({ maxEntries = 100_000 } = {}) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new Error('maxEntries must be a positive integer');
    }
    this.maxEntries = maxEntries;
    this.paymentIntents = new Map();
    this.invoices = new Map();
  }
  #save(map, item) {
    if (!map.has(item.id) && map.size >= this.maxEntries) {
      throw new PaymentError('store_full', 'in-memory store is full; use a real database');
    }
    map.set(item.id, item);
    return item;
  }
  saveIntent(intent) { return this.#save(this.paymentIntents, intent); }
  getIntent(id) { return this.paymentIntents.get(id) ?? null; }
  saveInvoice(invoice) { return this.#save(this.invoices, invoice); }
  getInvoice(id) { return this.invoices.get(id) ?? null; }
}
