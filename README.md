# Parmint

Open-source infrastructure for running a fiat-backed stablecoin programme:
token contracts, a core ledger, payments, proof of reserves, and compliance
hooks — the boring, critical plumbing between "we issued a token" and "we
can prove it's backed, freeze what a court tells us to freeze, and reconcile
every cent."

**Status: v0.1.0 (2027-01-01) — testnet / research software. Unaudited.
Not a licensed issuer. No mainnet, no real funds.**

> ⚠️ **Read this first.** Parmint is unaudited research software. Do not
> deploy it to mainnet, do not custody real funds with it, and do not treat
> anything here as legal, regulatory, or financial advice. See
> [What Parmint is not](#what-parmint-is-not) and
> [Security & legal disclaimer](#security--legal-disclaimer). Release notes:
> [docs/RELEASE-v0.1.0.md](docs/RELEASE-v0.1.0.md) ·
> [CHANGELOG.md](CHANGELOG.md).

## What Parmint is

- **Token contracts** (`contracts/`) — ERC-20 with mint/burn roles, freeze,
  and pause, designed for testnet deployment and audit.
- **Core ledger** (`packages/core`) — a JavaScript mirror of issuance state:
  accounts, balances, mint/redeem/transfer, freeze/pause semantics.
- **Payments** (`packages/payments`, `packages/sdk`, `apps/api`) — payment
  intents, invoices, an idempotent API, signed webhooks, reconciliation, and
  a reorg-aware settlement watcher over an injected RPC adapter (a mock in
  tests; no chain is contacted by default).
- **CLI + demo** (`apps/cli`, `examples/demo`) — a dependency-free CLI and a
  self-checking end-to-end demo of the full loop below.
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
npm test                        # full test suite: JS packages + contract compile/ABI tests
npm run demo                    # end-to-end demo (no network, no real funds)
npm run cli -- --help           # CLI: demo, invoices, intents, reserves, compliance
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

## Repository layout

| Path | What it is |
|---|---|
| `contracts/` | `Stablecoin.sol` (ERC-20, mint/burn roles, freeze, pause) and `ReserveAttestation.sol` (append-only attestation registry). Testnet only; nothing here deploys them. |
| `packages/core` | JS ledger mirror of the token rules (accounts, balances, mint/redeem/transfer, freeze/pause). |
| `packages/payments` | Payment intents, invoices, idempotency, signed webhooks, reconciliation, settlement watcher (injected RPC adapter). |
| `packages/sdk` | Server-side client SDK for the payments API, incl. webhook verification. |
| `packages/reserves` | Merkle sum-tree liabilities, inclusion proofs, coverage checks, reserve attestations. |
| `packages/compliance` | Allow/block/frozen lists, limits, screening-provider interface (stub bundled — not real screening), hash-chained audit log. |
| `apps/api` | Idempotent REST API (`node:http`, in-memory store; `PARMINT_API_KEY` via environment). |
| `apps/cli` | Dependency-free CLI (`npm run cli -- --help`). |
| `examples/demo` | Self-checking end-to-end demo (`npm run demo`). |
| `scripts/` | Repo tooling (pinned-solc contract compilation). |
| `docs/` | Architecture, compliance, getting started, examples, release notes, dated research notes. |
| `PLAN.md` / `CHANGELOG.md` | The 3-day build plan / release history. |

Each package and app has its own README with its exact API and commands.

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

Found a vulnerability? Please do not open a public GitHub issue with
exploit details. Use GitHub's private vulnerability reporting for this
repository if it is available; otherwise contact the maintainer privately
through their GitHub profile. Never include secrets, private keys, or
details touching real funds — there shouldn't be any in this project.

## Roadmap

- [x] Day 1 — contracts + core ledger, payments API/SDK skeleton,
      reserves/compliance packages, tests, public repo
- [x] Day 2 (2026-12-31) — settlement watcher (mock RPC, reorg-aware), CLI,
      demo, examples, docs; contract compilation wired into tests + CI with
      pinned solc 0.8.26 (compile/ABI tests, warnings fail in CI)
- [x] Day 3 (2027-01-01) — hardening, property/fuzz-style tests, docs,
      CHANGELOG, v0.1.0 release notes
- [ ] Later — EVM-level contract tests (unit/fuzz/invariant) and static
      analysis, independent audit, EIP-712 permit / EIP-3009 evaluation,
      multi-chain adapters, formal verification of core invariants. Mainnet
      anything stays gated on legal review, reserve banking partners, and
      audit — see [docs/RELEASE-v0.1.0.md](docs/RELEASE-v0.1.0.md).

## Licence

MIT © 2026 Opuni. See [LICENSE](LICENSE).
