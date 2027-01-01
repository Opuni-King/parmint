// Parmint end-to-end demo — testnet/research only, no real funds, no network.
//
// Run from the repo root:  node examples/demo/demo.js
//
// Walks the full loop with the real packages (relative imports, zero
// installs, same convention as apps/api):
//   compliance check -> mint -> invoice -> payment intent -> settle ->
//   pay invoice -> ledger transfer -> proof of reserves -> webhook verify
//   -> reconciliation -> a compliance block (expected).
//
// Every step asserts its own result and throws if reality disagrees, so the
// demo doubles as a smoke test. `runDemo()` is exported for the CLI's
// `parmint demo` command and for tests; running this file directly prints
// the transcript.

import { pathToFileURL } from 'node:url';
import { StablecoinLedger, parseAmount, formatAmount } from '../../packages/core/src/index.js';
import {
  createInvoice, createPaymentIntent, transitionIntent, payInvoice,
  signWebhook, verifyWebhook, reconcile,
} from '../../packages/payments/src/index.js';
import { buildLiabilitiesTree, verifyProof, checkCoverage, createAttestation, validateAttestation }
  from '../../packages/reserves/src/index.js';
import { createComplianceEngine, createStubScreeningProvider }
  from '../../packages/compliance/src/index.js';

export const DEMO_BANNER =
  'Parmint demo — TESTNET / RESEARCH ONLY. Unaudited, no real funds, no network.';

function check(condition, label) {
  if (!condition) throw new Error(`demo check failed: ${label}`);
  return label;
}

/**
 * Run the scenario. `log(line)` receives each transcript line (defaults to
 * console.log). Returns a JSON-serialisable summary.
 */
export async function runDemo({ log = (line) => console.log(line), now = new Date() } = {}) {
  const steps = [];
  const say = (line = '') => { steps.push(line); log(line); };

  say(DEMO_BANNER);
  say('');

  // --- 1. Compliance gate before any mint ---------------------------------
  // Limits are in base units (6 decimals), matching the ledger. The stub
  // screening provider is deterministic test scaffolding, NOT sanctions/AML
  // screening — a real deployment brings its own vendor.
  const compliance = createComplianceEngine({
    limits: { perTx: parseAmount('10000'), daily: parseAmount('50000') },
    frozenAccounts: ['acct-frozen'],
    screeningProvider: createStubScreeningProvider({ blockedIds: ['acct-blocked'] }),
  });
  const mintCheck = await compliance.evaluate({
    accountId: 'acct-customer', amount: parseAmount('100'), direction: 'mint', dailyVolumeSoFar: 0n,
  });
  check(mintCheck.decision === 'allow', 'compliance allows the demo mint');
  say(`1. Compliance check for mint of 100 PUSD to acct-customer: ${mintCheck.decision}`);

  // --- 2. Mint on the core ledger (JS mirror of Stablecoin.sol) -----------
  const ledger = new StablecoinLedger({ owner: 'acct-issuer' });
  ledger.setMinter('acct-issuer', 'acct-issuer', true);
  ledger.mint('acct-issuer', 'acct-customer', parseAmount('100'));
  ledger.mint('acct-issuer', 'acct-merchant', parseAmount('500'));
  say(`2. Minted 100 PUSD to acct-customer and 500 PUSD to acct-merchant; ` +
      `total supply ${formatAmount(ledger.totalSupply)} PUSD`);

  // --- 3. Invoice + payment intent ----------------------------------------
  const invoice = createInvoice(
    { amount: '25.50', asset: 'PUSD', customer: 'Acme Ltd', description: 'Demo invoice' },
    { now },
  );
  say(`3. Invoice ${invoice.id}: ${invoice.amount} ${invoice.asset} for ${invoice.customer} (${invoice.status})`);

  let intent = createPaymentIntent(
    {
      amount: '25.50', asset: 'PUSD', chain: 'base', recipient: 'acct-merchant',
      description: 'Payment for demo invoice', reference: invoice.id,
    },
    { now },
  );
  say(`4. Payment intent ${intent.id}: ${intent.amount} ${intent.asset} -> ${intent.recipient} (${intent.status})`);

  // --- 5. Settle the intent, pay the invoice, move funds on the ledger ----
  // In a real deployment settlement is observed on-chain by the watcher;
  // here we drive the same state machine directly (simulated settlement).
  intent = transitionIntent(intent, 'submit', { now });
  intent = transitionIntent(intent, 'settle', { now });
  const paidInvoice = payInvoice(invoice, intent, { now });
  check(paidInvoice.status === 'paid', 'invoice is paid by the settled intent');
  ledger.transfer('acct-customer', 'acct-merchant', parseAmount('25.50'));
  say(`5. Intent settled (simulated), invoice ${paidInvoice.status}, ledger transfer ` +
      `25.50 PUSD acct-customer -> acct-merchant`);
  say(`   Balances: acct-customer ${formatAmount(ledger.balanceOf('acct-customer'))} PUSD, ` +
      `acct-merchant ${formatAmount(ledger.balanceOf('acct-merchant'))} PUSD`);

  // --- 6. Proof of reserves ------------------------------------------------
  // Liabilities come straight from ledger balances. Reserves are a claim we
  // state explicitly (600.00); the sum-tree proves the liability total is
  // committed consistently — it does not prove the reserves exist.
  const tree = buildLiabilitiesTree(
    ledger.balances().map(({ account, balance }) => ({ accountId: account, balance })),
  );
  const reserves = parseAmount('600');
  const coverage = checkCoverage({ reserves, liabilities: tree.totalLiabilities });
  check(coverage.covered, 'reserves cover liabilities');
  const proof = tree.getProof('acct-merchant');
  const proofResult = verifyProof(proof, { rootHash: tree.rootHash, totalLiabilities: tree.totalLiabilities });
  check(proofResult.valid, 'merchant inclusion proof verifies against the root');
  const attestation = createAttestation({
    issuer: 'Parmint demo issuer (fictional)', asOf: now, currency: 'USD',
    reserves: [{ asset: 'USD cash (demo claim)', amount: reserves, custodian: 'Demo Bank (fictional)' }],
    liabilitiesRoot: tree.rootHash, totalLiabilities: tree.totalLiabilities,
    notes: 'Demo attestation. Testnet/research only; not audited.',
  });
  check(validateAttestation(attestation).valid, 'attestation is internally consistent');
  say(`6. Proof of reserves: liabilities ${formatAmount(tree.totalLiabilities)} PUSD, ` +
      `reserves ${formatAmount(reserves)} (demo claim), covered: ${coverage.covered} ` +
      `(ratio ${coverage.ratioBps} bps)`);
  say(`   Liabilities root ${tree.rootHash.slice(0, 16)}…; acct-merchant inclusion proof valid: ${proofResult.valid}`);
  say(`   Attestation ${attestation.attestationId.slice(0, 16)}… validates: true`);

  // --- 7. Signed webhook round-trip ----------------------------------------
  // Demo secret is printed in source on purpose: it protects nothing. Real
  // secrets come from the environment / a secret manager, never the repo.
  const demoSecret = 'demo-webhook-secret-not-a-real-secret';
  const eventBody = JSON.stringify({ type: 'payment_intent.settled', data: { id: intent.id } });
  const { header } = signWebhook(eventBody, demoSecret, { timestamp: Math.floor(now.getTime() / 1000) });
  const verified = verifyWebhook(eventBody, header, demoSecret, { now: Math.floor(now.getTime() / 1000) });
  say(`7. Webhook signed and verified (t=${verified.timestamp}); tampering or a stale timestamp would throw`);

  // --- 8. Reconciliation ----------------------------------------------------
  const report = reconcile(
    [{ id: intent.id, amount: intent.amount, asset: intent.asset, recipient: intent.recipient, reference: invoice.id }],
    [{ txHash: '0xdemo-tx-hash', amount: '25.50', asset: 'PUSD', recipient: 'acct-merchant', reference: invoice.id }],
  );
  check(report.summary.balanced, 'reconciliation is balanced');
  say(`8. Reconciliation: ${report.summary.matched} matched, balanced: ${report.summary.balanced}`);

  // --- 9. Compliance block (expected) ---------------------------------------
  const blockedCheck = await compliance.evaluate({
    accountId: 'acct-frozen', amount: parseAmount('10'), direction: 'transfer', dailyVolumeSoFar: 0n,
  });
  check(blockedCheck.decision === 'block', 'frozen account is blocked');
  say(`9. Compliance check for frozen acct-frozen: ${blockedCheck.decision} ` +
      `(${blockedCheck.reasons.map((r) => r.code).join(', ')}) — expected`);

  say('');
  say('Demo complete: mint -> invoice -> intent -> settle -> pay -> proof of reserves, all checks passed.');
  say('Reminder: testnet/research software. No mainnet, no real funds, not a licensed issuer.');

  return {
    ok: true,
    banner: DEMO_BANNER,
    invoiceId: paidInvoice.id,
    invoiceStatus: paidInvoice.status,
    intentId: intent.id,
    intentStatus: intent.status,
    totalSupply: formatAmount(ledger.totalSupply),
    balances: Object.fromEntries(
      ledger.balances().map(({ account, balance }) => [account, formatAmount(balance)]),
    ),
    liabilities: formatAmount(tree.totalLiabilities),
    liabilitiesRoot: tree.rootHash,
    reserves: formatAmount(reserves),
    covered: coverage.covered,
    ratioBps: coverage.ratioBps?.toString() ?? null,
    proofValid: proofResult.valid,
    attestationId: attestation.attestationId,
    reconciliationBalanced: report.summary.balanced,
    compliance: { mint: mintCheck.decision, frozen: blockedCheck.decision },
    steps,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  runDemo().catch((err) => {
    console.error(`demo failed: ${err.message}`);
    process.exitCode = 1;
  });
}
