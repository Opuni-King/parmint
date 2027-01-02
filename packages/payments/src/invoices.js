import { randomUUID } from 'node:crypto';
import { PaymentError, invalid } from './errors.js';
import { normalizeAmount } from './amounts.js';
import { validateId, validateMetadata, validateNow, validateOptionalText } from './validation.js';

// Strict ISO 8601: a date, or a datetime with an explicit timezone. Loose
// Date.parse inputs ("Jan 15 2027") and naive datetimes (ambiguous zone)
// are rejected so due dates mean the same thing on every machine.
const DUE_AT_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

// Invoice lifecycle: open -> paid | void. An invoice is paid by linking a
// settled payment intent for the same amount/asset.
export function createInvoice(params, { now = new Date(), id = `inv_${randomUUID()}` } = {}) {
  validateNow(now);
  validateId(id);
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw invalid('invoice params must be an object');
  const { amount, asset, customer, description, dueAt, metadata } = params;
  const normalizedAmount = normalizeAmount(amount);
  if (typeof asset !== 'string' || !/^[A-Z][A-Z0-9]{1,11}$/.test(asset)) throw invalid('asset must be an uppercase symbol like USDC');
  if (typeof customer !== 'string' || customer.trim().length === 0 || customer.length > 200) throw invalid('customer is required (max 200 chars)');
  validateOptionalText(description, 'description', 500);
  let due = null;
  if (dueAt !== undefined) {
    if (typeof dueAt !== 'string' || !DUE_AT_RE.test(dueAt)) {
      throw invalid('dueAt must be an ISO 8601 date or timestamp with timezone');
    }
    const t = Date.parse(dueAt);
    // Date.parse rolls impossible dates over (2027-02-30 -> 2027-03-02);
    // verify the calendar components are real.
    const [y, m, d] = dueAt.slice(0, 10).split('-').map(Number);
    const cal = new Date(Date.UTC(y, m - 1, d));
    if (Number.isNaN(t) || cal.getUTCFullYear() !== y || cal.getUTCMonth() !== m - 1 || cal.getUTCDate() !== d) {
      throw invalid('dueAt must be a real calendar date');
    }
    due = new Date(t).toISOString();
  }
  const cleanMetadata = validateMetadata(metadata);
  return Object.freeze({
    id,
    object: 'invoice',
    status: 'open',
    amount: normalizedAmount,
    asset,
    customer,
    ...(description !== undefined ? { description } : {}),
    metadata: cleanMetadata,
    createdAt: now.toISOString(),
    dueAt: due,
    paidAt: null,
    paymentIntentId: null,
  });
}

export function payInvoice(invoice, intent, { now = new Date() } = {}) {
  validateNow(now);
  if (!invoice || typeof invoice !== 'object' || typeof invoice.status !== 'string') {
    throw invalid('invoice must be an invoice created by createInvoice');
  }
  if (!intent || typeof intent !== 'object' || typeof intent.status !== 'string'
      || typeof intent.amount !== 'string' || typeof intent.asset !== 'string') {
    throw invalid('intent must be a payment intent created by createPaymentIntent');
  }
  validateId(intent.id, 'intent.id');
  if (invoice.status !== 'open') throw new PaymentError('invalid_transition', `cannot pay a ${invoice.status} invoice`);
  if (intent.status !== 'settled') throw new PaymentError('intent_not_settled', 'payment intent is not settled');
  if (intent.amount !== invoice.amount || intent.asset !== invoice.asset) {
    throw new PaymentError('amount_mismatch', 'payment intent amount/asset does not match the invoice');
  }
  return Object.freeze({ ...invoice, status: 'paid', paidAt: now.toISOString(), paymentIntentId: intent.id });
}

export function voidInvoice(invoice) {
  if (!invoice || typeof invoice !== 'object' || typeof invoice.status !== 'string') {
    throw invalid('invoice must be an invoice created by createInvoice');
  }
  if (invoice.status !== 'open') throw new PaymentError('invalid_transition', `cannot void a ${invoice.status} invoice`);
  return Object.freeze({ ...invoice, status: 'void' });
}

export function isOverdue(invoice, now = new Date()) {
  validateNow(now);
  if (!invoice || typeof invoice !== 'object' || typeof invoice.status !== 'string') {
    throw invalid('invoice must be an invoice created by createInvoice');
  }
  return invoice.status === 'open' && invoice.dueAt !== null && now.getTime() > Date.parse(invoice.dueAt);
}
