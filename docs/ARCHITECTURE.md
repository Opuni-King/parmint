# Parmint architecture

Parmint is a monorepo of small, dependency-light modules that together cover
the operational core of a fiat-backed stablecoin programme. It is
testnet/research software: nothing here is audited, licensed, or ready to
custody real funds.

## Modules

| Path | Responsibility |
|---|---|
| `contracts/` | ERC-20 token with mint/burn roles, per-account freeze, global pause. Testnet only. |
| `packages/core` | JS ledger mirror: accounts, balances, mint/redeem/transfer, freeze/pause. The off-chain source of truth the API and reconciliation read from. |
| `packages/payments` | Payment intents, invoices, webhook signing, reconciliation, and a reorg-aware settlement watcher over an injected RPC adapter. |
| `packages/sdk` | Client SDK for the payments API. |
| `apps/api` | Idempotent REST API over payments/core. Every mutating call requires an idempotency key. |
| `packages/reserves` | Proof of reserves: Merkle sum-tree liabilities, inclusion proofs, coverage checks, attestations. |
| `packages/compliance` | Rules engine (lists, limits, freeze), screening-provider interface, hash-chained audit log. |
| `apps/cli` | Dependency-free CLI over the in-process packages: demo, invoices, intents, reserves, compliance, webhook verification. |
| `examples/demo` | Self-checking end-to-end demo of the full loop (`npm run demo`). |

## Money representation

All amounts are integer smallest units (`bigint` in JS, `uint256` on-chain).
Floats are refused at package boundaries. Decimal formatting is a display
concern handled at the edges, never in ledger math.

## Issuance flow (target design)

1. Customer passes KYC with the operator's vendor (not Parmint) and is added
   to the allow list.
2. Customer wires fiat to the reserve account; the operator confirms receipt.
3. API creates a payment intent (idempotency key required).
4. Compliance engine evaluates the mint: lists, freeze, limits, screening.
   Anything other than `allow` stops the flow (`review` → manual queue).
5. Core ledger mints; the contract mints on-chain; both record the same
   intent ID so reconciliation can match them.
6. Signed webhook notifies the customer system.
7. Periodically, reserves are attested: liability sum-tree root + reserve
   line items are published as an attestation object (see below).

Redemption is the mirror image, with the additional rule that fiat is only
released after the burn is final.

## Proof of reserves (`packages/reserves`)

A Merkle **sum-tree** over account liabilities:

- Leaf: `sha256("parmint:leaf:v1" ‖ accountId ‖ balance ‖ salt?)`
- Internal node: `sha256("parmint:node:v1" ‖ leftHash ‖ rightHash ‖ sum)`,
  where `sum` is the total balance beneath the node.
- The root therefore commits to the account set **and** total liabilities.
- `getProof(accountId)` returns the sibling path; `verifyProof(proof,
  {rootHash, totalLiabilities})` recomputes the root and total. Verifying
  against a root taken from the proof itself proves nothing — always check
  against the root in a published attestation.
- `checkCoverage({reserves, liabilities, minRatioBps})` reports whether
  reserves cover liabilities (default minimum 100%, configurable buffer).
- `createAttestation(...)` bundles reserve line items (asset, amount,
  custodian), the liabilities root, totals, and coverage into a
  content-addressed object (`attestationId` = hash of contents).
  `validateAttestation` checks shape and internal consistency.

**Limits of the proof.** A sum-tree proves the issuer committed to a
consistent liability set and that a given account is in it. It does not prove
reserves exist, are unencumbered, are held where claimed, or that no
liabilities were omitted before the tree was built. Those require
independent audit/attestation of reserve accounts and controls. Parmint
provides the data structures, not the assurance.

**Privacy.** Unsalted leaf hashes can be brute-forced by anyone who can guess
account IDs and balance ranges. `buildLiabilitiesTree(accounts, {saltFor})`
accepts a per-account secret salt; the salt travels only inside that
account's own proof. Production systems should use salts (or a ZK scheme).

## Compliance (`packages/compliance`)

See [COMPLIANCE.md](COMPLIANCE.md). In short: deterministic rules first
(frozen/blocked/allow-list/limits), then the screening provider; decisions
are `allow | review | block` with machine-readable reason codes; screening
outages fail closed; every evaluation can be written to a PII-free,
hash-chained audit log.

## Security invariants

- No secrets in the repo. Signing keys come from environment/HSM in any real
  deployment design; mint authority is a role, separable from admin.
- Freeze and pause are first-class: a stablecoin operator must be able to
  freeze specific accounts (legal orders, sanctions) and pause globally
  (incident response). These powers are also a trust assumption users must
  understand — Parmint is infrastructure for a *centralised, regulated*
  issuer model, not a trustless asset.
- Fail closed: compliance/screening errors block or queue, never allow.
- Idempotency on every mutating API operation; webhooks are signed and
  replay-protected.
- Testnets only until independent audit + legal review. No yield claims,
  ever: reserves backing a payment stablecoin are not an investment product.

## Testing and CI

After `npm ci` (exact lockfile; the only devDependency is the pinned
`solc` 0.8.26 compiler), `npm test` from the repo root runs every package
suite with `node:test`, plus `contracts/test`: compile/ABI/source-regression
tests that compile both Solidity contracts via standard JSON (optimiser 200
runs, `evmVersion: cancun`, pinned in `scripts/compile-contracts.js`) and
assert the public interface, bytecode size limits, and safety guards such as
the frozen-spender checks. `npm run compile:contracts` reports the same
compile standalone; `npm run check` runs tests plus a strict
(warnings-fail) compile. GitHub Actions (`.github/workflows/ci.yml`) runs
`npm ci`, `npm test`, and the strict compile on every push and pull request,
with read-only permissions and no secrets; CI never deploys.

Reserves tests include tampered-proof rejection (inflated balance, altered
sibling hash/sum/position, truncated paths, fake-tree proofs). Compliance
tests cover list/limit/freeze rules, screening outcomes, fail-closed
behaviour, and audit-log PII stripping.

Honest limits: compiling is not an audit, and the contract tests do not yet
execute the Solidity on an EVM — behavioural rules are tested against the
`packages/core` JS mirror. EVM-level unit/fuzz/invariant tests, static
analysis, and coverage are the next hardening step (see
`docs/research/2026-12-31-contract-tooling.md`). Day 2 added the settlement
watcher (injected RPC adapter, mock in tests, reorg-aware), the CLI, and
the demo; day 3 added hardening/property tests and the v0.1.0 release
documentation. See `CHANGELOG.md`.
