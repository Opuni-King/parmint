# Getting started

Parmint is testnet/research software: unaudited, not a licensed issuer, no
mainnet, no real funds. This guide gets the code running locally; it does
not deploy anything.

## Requirements

- Node.js ≥ 20
- npm (bundled with Node)

The runtime packages are dependency-free. The one devDependency is the
pinned Solidity compiler (`solc` 0.8.26), used to compile the contracts in
tests and CI.

## Install and check

```bash
npm ci          # exact install from package-lock.json
npm test        # JS package suites + contract compile/ABI tests
npm run compile:contracts                    # compile contracts, report sizes
npm run compile:contracts -- --strict-warnings
npm run check   # tests + strict compile — what CI runs
```

Expected compile result: `Stablecoin` and `ReserveAttestation` compile with
0 errors and 0 warnings. To also write ABI/bytecode JSON artifacts (into the
gitignored `build/contracts/` by default):

```bash
npm run compile:contracts -- --artifacts
```

Artifacts are for local inspection and testnet experimentation only. There
is no deployment script in this repo, deliberately: deployment needs legal
review, reserve banking partners, and an independent audit first.

## What is where

| Path | What it is |
|---|---|
| `contracts/` | ERC-20 token + reserve attestation registry (Solidity, testnet only) |
| `packages/core` | JS ledger mirror of the token rules |
| `packages/payments` | Payment intents, invoices, webhooks, reconciliation |
| `packages/sdk` | Client SDK for the payments API |
| `apps/api` | Idempotent REST API over payments/core |
| `apps/cli` | Dependency-free CLI (`npm run cli -- --help`) |
| `examples/demo` | Self-checking end-to-end demo (`npm run demo`) |
| `packages/reserves` | Merkle sum-tree proof of reserves + attestations |
| `packages/compliance` | Lists, limits, freeze rules, screening interface, audit log |
| `scripts/` | Repo tooling (contract compilation) |
| `docs/` | Architecture, compliance notes, dated research |

The fastest way to see the pieces fit together is `npm run demo`
(compliance → mint → invoice → intent → settle → pay → proof of reserves →
webhook → reconciliation), then `npm run cli -- --help` to drive the same
packages by hand. See [EXAMPLES.md](EXAMPLES.md) for runnable snippets and
[ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit. Release history
is in [../CHANGELOG.md](../CHANGELOG.md); v0.1.0 notes are in
[RELEASE-v0.1.0.md](RELEASE-v0.1.0.md).

## Reading order

1. [../README.md](../README.md) — what Parmint is and is not
2. [ARCHITECTURE.md](ARCHITECTURE.md) — modules, flows, invariants
3. [COMPLIANCE.md](COMPLIANCE.md) — compliance hooks and their limits
4. [../contracts/README.md](../contracts/README.md) — contracts and compile flow
5. [RELEASE-v0.1.0.md](RELEASE-v0.1.0.md) and [../CHANGELOG.md](../CHANGELOG.md) — what shipped, and its limits
6. `docs/research/` — dated, sourced research notes behind design choices
