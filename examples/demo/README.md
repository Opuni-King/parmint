# Parmint demo

A self-contained, end-to-end walkthrough of Parmint using the real packages.
**Testnet/research only** — unaudited, no real funds, no network, no secrets
(the webhook secret in the source is a labelled demo value that protects
nothing).

## Run it

From the repo root (Node.js ≥ 20, nothing to install):

```bash
node examples/demo/demo.js
```

Or through the CLI, with optional JSON output:

```bash
node apps/cli/src/cli.js demo
node apps/cli/src/cli.js demo --json
```

## What it does

1. **Compliance check** before minting (limits + frozen list + stub screening
   provider — deterministic test scaffolding, *not* sanctions/AML screening).
2. **Mint** PUSD on the core ledger (`packages/core`, the JS mirror of
   `Stablecoin.sol`) to a customer and a merchant.
3. **Invoice** for 25.50 PUSD (`packages/payments`).
4. **Payment intent** for the same amount, referencing the invoice.
5. **Settle** the intent (simulated — in a real deployment the settlement
   watcher observes the chain), **pay** the invoice with it, and move the
   funds on the ledger.
6. **Proof of reserves** (`packages/reserves`): liabilities sum-tree built
   from ledger balances, coverage check against a stated reserves claim,
   per-account inclusion proof, and a reserve attestation. Note what this
   does *not* prove: that the reserves exist. That needs independent
   attestation/audit of the reserve accounts.
7. **Webhook** sign + verify round-trip (HMAC over `timestamp.rawBody`,
   replay window enforced).
8. **Reconciliation** of the expected payment against an observed transfer.
9. **Compliance block** for a frozen account (expected — fail-closed).

Every step asserts its result and throws if reality disagrees, so the demo
doubles as a smoke test; it is exercised by `apps/cli/test/cli.test.js`.
`runDemo({ log, now })` is exported from `demo.js` and returns a
JSON-serialisable summary.

## Where to go next

- Read `demo.js` top to bottom — it is intentionally linear and commented.
- Try the same flow by hand with the CLI: see `apps/cli/README.md`.
- Architecture and compliance background: `docs/ARCHITECTURE.md`,
  `docs/COMPLIANCE.md`.
