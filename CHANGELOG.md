# Changelog

All notable changes to Parmint are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
While Parmint is pre-1.0, minor versions may contain breaking changes.

Parmint is **testnet/research software: unaudited, not a licensed issuer, no
mainnet, no real funds** (see README.md). A version entry here never implies
production readiness.

## [Unreleased]

## [0.1.0] - 2027-01-01

First tagged release, built over three days (2026-12-30 to 2027-01-01).
Verify it yourself: `npm ci && npm test && npm run demo`.
Test suite at release: 115 tests, all passing (`npm run check` also compiles both contracts with 0 errors, 0 warnings).

### Added

- **Day 1 (2026-12-30) — core stack**
  - `contracts/Stablecoin.sol`: dependency-free ERC-20 (6 decimals) with
    owner + minter/burner roles, per-account freeze, global pause, custom
    errors, NatSpec. No proxy/upgradeability (rationale in the contract
    header). Testnet only; no deployment script, deliberately.
  - `contracts/ReserveAttestation.sol`: append-only registry where an
    attestor publishes reserves, liabilities, and the Merkle liabilities
    root; anyone can read the latest entry and check coverage.
  - `packages/core`: JavaScript ledger mirror of the token rules —
    accounts, balances, mint/redeem/transfer, freeze/pause semantics,
    integer smallest units (bigint) throughout.
  - `packages/payments`: payment intents (state machine with expiry),
    invoices, idempotency store, HMAC-signed webhooks with replay window,
    and reconciliation of expected payments against observed transfers.
  - `packages/sdk`: server-side client SDK for the payments API, with
    auto-generated idempotency keys and webhook signature verification.
  - `apps/api`: idempotent REST API (`node:http` only, in-memory store,
    API key from the environment, constant-time comparison).
  - `packages/reserves`: Merkle sum-tree over account liabilities with
    per-account inclusion proofs (optional per-account salts), coverage
    checks (reserves ≥ liabilities, configurable buffer), and
    content-addressed reserve attestation objects.
  - `packages/compliance`: allow/block/frozen lists, per-transaction and
    daily limits, a screening-provider interface (bring your own
    sanctions/AML vendor), fail-closed decisions with reason codes, and a
    PII-free, hash-chained audit log. The bundled screening provider is a
    deterministic stub for tests — **not** sanctions or AML screening.
  - Docs (`docs/ARCHITECTURE.md`, `docs/COMPLIANCE.md`, and per-package
    READMEs), MIT licence, and dated research notes under `docs/research/`.
- **Day 2 (2026-12-31) — settlement, CLI, demo, contract CI**
  - Settlement watcher (`packages/payments`): polls an injected RPC adapter
    (a mock in tests — no chain is contacted by default), settles intents
    only after a configurable confirmation depth (default 12), rolls back
    on reorgs before finality, and delivers each transfer at most once
    (`txHash:logIndex` idempotency).
  - `apps/cli`: dependency-free CLI — `demo`, `invoice`, `intent`,
    `reserves verify`, `ledger scenario`, `compliance check`,
    `webhook verify` (secret from environment only), `--json` output,
    optional `--state` file persistence, and idempotency keys on mutating
    commands. Run it with `npm run cli -- --help`.
  - `examples/demo`: self-checking end-to-end demo (compliance → mint →
    invoice → intent → simulated settle → pay → proof of reserves →
    webhook → reconciliation). Run it with `npm run demo`.
  - Contract compilation wired into tests and CI: pinned `solc` 0.8.26,
    compile/ABI/source-regression tests, warnings fail in CI
    (`npm run compile:contracts`, `npm run check`).
  - `docs/GETTING-STARTED.md` and `docs/EXAMPLES.md`.
- **Day 3 (2027-01-01) — hardening and release**
  - Hardening and property/fuzz-style tests for the core ledger and
    proof-of-reserves packages.
  - API/SDK hardening, with examples verified end-to-end.
  - README polish for v0.1.0, this CHANGELOG, and release notes
    (`docs/RELEASE-v0.1.0.md`).
  - Dated research notes for day 3 under `docs/research/`.

### Fixed

- **Frozen-spender hole (2026-12-31):** a frozen account holding a
  pre-existing allowance could still move funds as spender via
  `transferFrom`, and could gain new spending power via `approve`.
  `Stablecoin.sol` now checks the spender in `transferFrom` and blocks
  `approve` for frozen accounts (revoking an allowance with
  `approve(spender, 0)` stays allowed); the `packages/core` JS mirror was
  updated to match, with a regression test.

### Security

- No secrets in the repository; API keys and webhook secrets come from the
  environment. CI holds no secrets, has read-only permissions, and never
  deploys.
- Known posture, stated plainly: **unaudited**. Contract tests compile and
  inspect the Solidity; they do not yet execute it on an EVM. Behavioural
  rules are tested against the `packages/core` JS mirror. Do not deploy to
  mainnet or custody real funds.
