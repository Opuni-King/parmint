# Parmint

Open-source infrastructure for running a fiat-backed stablecoin programme:
token contracts, a core ledger, payments, proof of reserves, and compliance
hooks — the boring, critical plumbing between "we issued a token" and "we
can prove it's backed, freeze what a court tells us to freeze, and reconcile
every cent."

**Status: testnet / research software. Unaudited. Not a licensed issuer.**

## What Parmint is

- **Token contracts** (`contracts/`) — ERC-20 with mint/burn roles, freeze,
  and pause, designed for testnet deployment and audit.
- **Core ledger** (`packages/core`) — a JavaScript mirror of issuance state:
  accounts, balances, mint/redeem/transfer, freeze/pause semantics.
- **Payments** (`packages/payments`, `packages/sdk`, `apps/api`) — payment
  intents, invoices, an idempotent API, signed webhooks, reconciliation.
- **Proof of reserves** (`packages/reserves`) — a Merkle sum-tree over
  account liabilities with per-account inclusion proofs, coverage checks
  (reserves ≥ liabilities), and a reserve attestation format.
- **Compliance hooks** (`packages/compliance`) — allow/block lists, frozen
  accounts, per-transaction and daily limits, a screening-provider interface
  (bring your own sanctions/AML vendor), and a PII-free, hash-chained audit
  log.

## What Parmint is not

- **Not a stablecoin.** There is no Parmint token, no peg, no yield, and
  nothing to buy.
- **Not a licensed issuer.** Parmint is software. Issuing a fiat-backed
  stablecoin requires licences (in the US, potentially state money-transmitter
  licences and/or a trust charter, and federal requirements that continue to
  evolve), reserve banking partners, KYC/AML programmes, and independent
  audits. None of that is included or implied.
- **Not production-ready.** Contracts and code here are unaudited. Do not
  deploy to mainnet or custody real funds with this code.
- **Not compliance.** The compliance package is hooks and a rules engine.
  The bundled screening provider is a deterministic stub for tests — it is
  not sanctions or AML screening.

## Architecture

```
                 ┌────────────────────────────────────────────┐
   customers ───▶│  apps/api  (idempotent REST API)           │
                 │     │                                      │
                 │     ▼                                      │
                 │  packages/payments ── intents, invoices,   │
                 │     │                 webhooks, reconcile  │
                 │     ▼                                      │
                 │  packages/core ────── ledger mirror        │
                 │     │                 (mint/burn/freeze)   │
                 │     ├──────────────▶ contracts/ (ERC-20)   │
                 │     ▼                                      │
                 │  packages/compliance  lists, limits,       │
                 │                       screening, audit log │
                 │  packages/reserves ── Merkle sum-tree,     │
                 │                       attestations         │
                 └────────────────────────────────────────────┘
```

Design rules: integer smallest units everywhere (no floats near money),
idempotency keys on every mutating API call, fail-closed compliance checks,
no secrets in the repo (keys via environment/HSM in any real deployment),
and every module ships with tests. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/COMPLIANCE.md](docs/COMPLIANCE.md).

## Quickstart

Requires Node.js ≥ 20. Runtime packages are dependency-free; the single
devDependency is the pinned Solidity compiler (`solc` 0.8.26) used by the
contract tests and CI. See [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)
and [docs/EXAMPLES.md](docs/EXAMPLES.md).

```bash
npm ci                          # exact lockfile install
npm test                        # JS suites + contract compile/ABI tests
npm run compile:contracts       # compile contracts (0 errors, 0 warnings)
npm run check                   # tests + strict compile, as CI runs them

# proof of reserves in ~10 lines
node --input-type=module -e "
import { buildLiabilitiesTree, verifyProof, checkCoverage } from './packages/reserves/src/index.js';
const tree = buildLiabilitiesTree([
  { accountId: 'acct-a', balance: 10000n },   // smallest units, e.g. cents
  { accountId: 'acct-b', balance: 25050n },
]);
console.log('total liabilities:', tree.totalLiabilities.toString());
console.log('root:', tree.rootHash);
const proof = tree.getProof('acct-a');
console.log('proof valid:', verifyProof(proof, { rootHash: tree.rootHash }).valid);
console.log('covered:', checkCoverage({ reserves: 40000n, liabilities: tree.totalLiabilities }).covered);
"
```

```js
// compliance check before mint/redeem/transfer
import { createComplianceEngine } from './packages/compliance/src/index.js';

const engine = createComplianceEngine({
  limits: { perTx: 1_000_00n, daily: 10_000_00n }, // $1,000 / $10,000 in cents
  frozenAccounts: ['acct-frozen'],
  // screeningProvider: yourVendorAdapter, // bring your own
});

const { decision, reasons } = await engine.evaluate({
  accountId: 'acct-a', amount: 500_00n, direction: 'mint', dailyVolumeSoFar: 0n,
});
// decision: 'allow' | 'review' | 'block'
```

## Security & legal disclaimer

Parmint is provided "as is" under the MIT licence, without warranty. It is
research and testnet software:

- **Testnets only.** No mainnet issuance, no real funds.
- **Unaudited.** No independent security audit has been performed.
- **No legal advice.** Nothing here is legal, regulatory, or financial
  advice. Stablecoin issuance is regulated in most jurisdictions; get
  counsel before building anything real on this.
- A Merkle sum-tree proves liabilities were committed consistently; it does
  **not** prove reserves exist, are unencumbered, or that the liability set
  is complete. Real proof of reserves requires independent attestation/audit
  of the reserve accounts themselves.

Found a vulnerability? Please open a GitHub issue marked `security` (do not
include secrets or exploit details for anything touching real funds — there
shouldn't be any).

## Roadmap

- [x] Day 1 — contracts + core ledger, payments API/SDK skeleton,
      reserves/compliance packages, tests, public repo
- [x] Day 2 (2026-12-31) — settlement watcher (mock RPC, reorg-aware), CLI,
      demo, examples, docs; contract compilation wired into tests + CI with
      pinned solc 0.8.26 (compile/ABI tests, warnings fail in CI)
- [ ] Day 3 — hardening, property tests, v0.1.0 release
- [ ] Later — EIP-712 permit, multi-chain adapters, reserve attestation
      registry contract, formal verification of core invariants

## Licence

MIT © 2026 Opuni. See [LICENSE](LICENSE).
