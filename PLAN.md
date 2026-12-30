# Parmint — open-source stablecoin infrastructure (3-day build)

Owner: Opuni. License: MIT. Status: testnet / research software.
NOT a licensed stablecoin issuer. No mainnet issuance without legal review,
reserve banking partners, and independent audit.

## What it is
Infrastructure a team needs to run a fiat-backed stablecoin programme:
1. Token contracts (ERC-20, mint/burn roles, freeze, pause) + JS core ledger mirror
2. Payments: payment intents, invoices, idempotent API, signed webhooks, reconciliation
3. Proof of reserves: Merkle sum-tree liabilities + reserve attestation registry
4. Compliance hooks: allow/block lists, limits, screening interface (bring your vendor)

## 3-day plan
- Day 1 (2026-12-30): contracts + core, payments API/SDK skeleton, reserves/compliance, tests, public repo
- Day 2 (2026-12-31): settlement watcher (mock RPC), CLI, demo, docs, examples
- Day 3 (2027-01-01): hardening, property tests, README, v0.1.0 release, announcement draft

## Hard rules
- Testnets only. No real funds, no mainnet deploy, no yield claims.
- No secrets in repo. Keys via env / HSM in production designs.
- Every module ships with tests; CI green before release.
