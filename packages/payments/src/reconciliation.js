import { normalizeAmount } from './amounts.js';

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
  const exp = expected.map((e) => ({ ...e, amount: normalizeAmount(e.amount), matched: false }));
  const obs = observed.map((o) => ({ ...o, amount: normalizeAmount(o.amount), used: false }));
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
