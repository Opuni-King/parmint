import { randomUUID } from 'node:crypto';
import { PaymentError, invalid } from './errors.js';
import { normalizeAmount } from './amounts.js';

// Invoice lifecycle: open -> paid | void. An invoice is paid by linking a
// settled payment intent for the same amount/asset.
export function createInvoice(params, { now = new Date(), id = `inv_${randomUUID()}` } = {}) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw invalid('invoice params must be an object');
  const { amount, asset, customer, description, dueAt, metadata } = params;
  const normalizedAmount = normalizeAmount(amount);
  if (typeof asset !== 'string' || !/^[A-Z][A-Z0-9]{1,11}$/.test(asset)) throw invalid('asset must be an uppercase symbol like USDC');
  if (typeof customer !== 'string' || customer.length === 0 || customer.length > 200) throw invalid('customer is required (max 200 chars)');
  if (description !== undefined && (typeof description !== 'string' || description.length > 500)) throw invalid('description too long');
  let due = null;
  if (dueAt !== undefined) {
    const t = Date.parse(dueAt);
    if (Number.isNaN(t)) throw invalid('dueAt must be an ISO 8601 timestamp');
    due = new Date(t).toISOString();
  }
  if (metadata !== undefined && (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata))) throw invalid('metadata must be an object');
  return Object.freeze({
    id,
    object: 'invoice',
    status: 'open',
    amount: normalizedAmount,
    asset,
    customer,
    ...(description !== undefined ? { description } : {}),
    metadata: Object.freeze({ ...(metadata ?? {}) }),
    createdAt: now.toISOString(),
    dueAt: due,
    paidAt: null,
    paymentIntentId: null,
  });
}

export function payInvoice(invoice, intent, { now = new Date() } = {}) {
  if (invoice.status !== 'open') throw new PaymentError('invalid_transition', `cannot pay a ${invoice.status} invoice`);
  if (intent.status !== 'settled') throw new PaymentError('intent_not_settled', 'payment intent is not settled');
  if (intent.amount !== invoice.amount || intent.asset !== invoice.asset) {
    throw new PaymentError('amount_mismatch', 'payment intent amount/asset does not match the invoice');
  }
  return Object.freeze({ ...invoice, status: 'paid', paidAt: now.toISOString(), paymentIntentId: intent.id });
}

export function voidInvoice(invoice) {
  if (invoice.status !== 'open') throw new PaymentError('invalid_transition', `cannot void a ${invoice.status} invoice`);
  return Object.freeze({ ...invoice, status: 'void' });
}

export function isOverdue(invoice, now = new Date()) {
  return invoice.status === 'open' && invoice.dueAt !== null && now.getTime() > Date.parse(invoice.dueAt);
}
