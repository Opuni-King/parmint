// In-memory store. TESTNET/RESEARCH ONLY: data is lost on restart and is
// not shared between instances. Production needs a real database behind
// this same interface.
export class MemoryStore {
  constructor() {
    this.paymentIntents = new Map();
    this.invoices = new Map();
  }
  saveIntent(intent) { this.paymentIntents.set(intent.id, intent); return intent; }
  getIntent(id) { return this.paymentIntents.get(id) ?? null; }
  saveInvoice(invoice) { this.invoices.set(invoice.id, invoice); return invoice; }
  getInvoice(id) { return this.invoices.get(id) ?? null; }
}
