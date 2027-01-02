import { normalizeAmount } from './amounts.js';
import { invalid } from './errors.js';

const MAX_ENTRIES = 10_000;
// Hex addresses compare case-insensitively, matching the settlement
// watcher; other recipient strings are exact.
const normalizeRecipient = (r) => (/^0x[0-9a-fA-F]+$/.test(r) ? r.toLowerCase() : r);

function validateEntries(list, field, idField) {
  if (!Array.isArray(list)) throw invalid(`${field} must be an array`);
  if (list.length > MAX_ENTRIES) throw invalid(`${field} must have at most ${MAX_ENTRIES} entries`);
  for (const e of list) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw invalid(`${field} entries must be objects`);
    for (const f of [idField, 'asset', 'recipient']) {
      if (typeof e[f] !== 'string' || e[f].length === 0 || e[f].length > 128 || /\s/.test(e[f])) {
        throw invalid(`${field} entry ${f} must be a non-empty string without whitespace`);
      }
    }
    if (e.reference !== undefined
        && (typeof e.reference !== 'string' || e.reference.length === 0 || e.reference.length > 128)) {
      throw invalid(`${field} entry reference must be a string of 1-128 characters`);
    }
  }
}

// Reconciliation matcher: compare expected payments (from payment intents /
// invoices) against observed on-chain transfers.
//
// expected: [{ id, amount, asset, recipient, reference? }]
// observed: [{ txHash, amount, asset, recipient, reference? }]
//
// Matching, in order:
//  1. exact reference match (amount/asset/recipient must also agree,
//     otherwise it is reported as amount_mismatch rather than matched)
//  2. unique amount+asset+recipient match
// Each observed transfer matches at most one expected payment; extra copies
// of an already-matched transfer are reported as duplicates.
export function reconcile(expected, observed) {
  validateEntries(expected, 'expected', 'id');
  validateEntries(observed, 'observed', 'txHash');
  const seenIds = new Set();
  for (const e of expected) {
    if (seenIds.has(e.id)) throw invalid(`duplicate expected id: ${e.id}`);
    seenIds.add(e.id);
  }
  const exp = expected.map((e) => ({ ...e, amount: normalizeAmount(e.amount), recipient: normalizeRecipient(e.recipient), matched: false }));
  const obs = observed.map((o) => ({ ...o, amount: normalizeAmount(o.amount), recipient: normalizeRecipient(o.recipient), used: false }));
  const matched = [];
  const mismatches = [];

  const agrees = (e, o) => e.amount === o.amount && e.asset === o.asset && e.recipient === o.recipient;

  // Pass 1: reference match.
  for (const e of exp) {
    if (!e.reference) continue;
    const o = obs.find((x) => !x.used && x.reference === e.reference);
    if (!o) continue;
    o.used = true;
    if (agrees(e, o)) {
      e.matched = true;
      matched.push({ expectedId: e.id, txHash: o.txHash, via: 'reference' });
    } else {
      mismatches.push({
        expectedId: e.id,
        txHash: o.txHash,
        expected: { amount: e.amount, asset: e.asset, recipient: e.recipient },
        observed: { amount: o.amount, asset: o.asset, recipient: o.recipient },
      });
      e.matched = true; // accounted for; not "missing"
    }
  }

  // Pass 2: amount+asset+recipient match for the rest.
  for (const e of exp) {
    if (e.matched) continue;
    const o = obs.find((x) => !x.used && agrees(e, x));
    if (o) {
      o.used = true;
      e.matched = true;
      matched.push({ expectedId: e.id, txHash: o.txHash, via: 'amount' });
    }
  }

  const missing = exp.filter((e) => !e.matched).map((e) => e.id);
  const matchedTx = new Set(matched.map((m) => m.txHash));
  const unexpected = [];
  const duplicates = [];
  for (const o of obs) {
    if (o.used) continue;
    // An unused transfer identical to a matched one is likely a duplicate
    // payment (or a replayed observation), worth flagging separately.
    const twin = obs.find((x) => x.used && matchedTx.has(x.txHash) && agrees(
      { amount: x.amount, asset: x.asset, recipient: x.recipient },
      o,
    ));
    if (twin) duplicates.push(o.txHash);
    else unexpected.push(o.txHash);
  }

  return {
    matched,
    mismatches,
    missing,
    unexpected,
    duplicates,
    summary: {
      expected: exp.length,
      observed: obs.length,
      matched: matched.length,
      mismatches: mismatches.length,
      missing: missing.length,
      unexpected: unexpected.length,
      duplicates: duplicates.length,
      balanced: missing.length === 0 && mismatches.length === 0 && unexpected.length === 0 && duplicates.length === 0,
    },
  };
}
