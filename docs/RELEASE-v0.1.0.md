# Parmint v0.1.0 — release notes (2027-01-01)

> **Testnet/research software. Unaudited. Not a licensed issuer. No
> mainnet, no real funds, no token to buy.** Parmint is MIT-licensed
> infrastructure for *studying and prototyping* how a fiat-backed
> stablecoin programme works — not a stablecoin, and not production-ready.

Parmint v0.1.0 is the result of a three-day build (2026-12-30 to
2027-01-01): the operational plumbing between "we issued a token" and "we
can prove it's backed, freeze what a court tells us to freeze, and
reconcile every cent."

## Highlights

- **Token contracts** (`contracts/`) — dependency-free ERC-20 with
  mint/burn roles, per-account freeze, and global pause
  (`Stablecoin.sol`), plus an append-only reserve attestation registry
  (`ReserveAttestation.sol`). No proxy/upgradeability, no deployment
  script — both deliberate. Both contracts compile clean with pinned
  solc 0.8.26 (0 errors, 0 warnings), enforced in CI.
- **Core ledger** (`packages/core`) — a JavaScript mirror of the token
  rules: accounts, balances, mint/redeem/transfer, freeze/pause, integer
  smallest units everywhere (no floats near money).
- **Payments** (`packages/payments`, `packages/sdk`, `apps/api`) —
  payment intents, invoices, an idempotent REST API, HMAC-signed webhooks
  with replay protection, reconciliation, and a reorg-aware settlement
  watcher over an injected RPC adapter (mock in tests; nothing contacts a
  chain by default).
- **Proof of reserves** (`packages/reserves`) — Merkle sum-tree over
  account liabilities, per-account inclusion proofs, coverage checks, and
  content-addressed attestations.
- **Compliance hooks** (`packages/compliance`) — allow/block/frozen
  lists, limits, a screening-provider interface (bring your own vendor;
  the bundled provider is a labelled test stub), fail-closed decisions,
  and a PII-free hash-chained audit log.
- **CLI + demo** (`apps/cli`, `examples/demo`) — drive the whole loop
  from the terminal, with `--json` output and idempotency keys.
- **Frozen-spender fix** — a frozen account can no longer move funds as
  spender under a pre-existing allowance, nor gain new spending power via
  `approve` (allowance revocation stays allowed). Covered by a regression
  test in both the contract checks and the JS mirror.
- **Day-3 hardening** — property/fuzz-style tests for core/reserves,
  API/SDK hardening with examples verified end-to-end, and full
  README/CHANGELOG/release documentation.

Full detail: [../CHANGELOG.md](../CHANGELOG.md).

## Try it (5 minutes)

Requires Node.js ≥ 20. Runtime packages are dependency-free; the single
devDependency is the pinned Solidity compiler used by the contract tests.

```bash
npm ci                    # exact lockfile install
npm test                  # full suite: JS packages + contract compile/ABI tests
npm run demo              # end-to-end demo, self-checking, no network
npm run cli -- --help     # CLI commands
npm run compile:contracts # compile contracts (0 errors, 0 warnings)
npm run check             # tests + strict compile, as CI runs them
```

115 tests, all passing; both contracts compile with 0 errors, 0 warnings.

`npm run demo` walks the full loop with the real packages: compliance
check → mint → invoice → payment intent → simulated settlement → pay →
proof of reserves (liabilities tree, coverage, inclusion proof,
attestation) → webhook sign/verify → reconciliation → a frozen-account
block. Every step asserts its result, so the demo doubles as a smoke
test. Nothing touches a network, a chain, or real funds.

## Honest limitations

- **Unaudited.** No independent security audit has been performed.
  Contract tests compile and inspect the Solidity (ABI surface, bytecode
  size, source-level regression guards); they do **not** yet execute it on
  an EVM. Behavioural rules are tested against the JS ledger mirror.
- **Testnet/research only.** No mainnet deployment, no real funds, no
  yield claims — ever, for a payment stablecoin.
- **Not a licensed issuer.** Issuing a fiat-backed stablecoin requires
  licences, reserve banking partners, KYC/AML programmes, sanctions
  screening, and independent audits/attestations. None of that is
  included or implied; Parmint is software.
- **Not compliance.** The compliance package is hooks and a rules engine.
  The bundled screening provider is a deterministic stub — it performs no
  sanctions, PEP, adverse-media, or wallet-risk screening.
- **Proof of reserves proves less than it sounds.** A Merkle sum-tree
  proves the liability set was committed consistently and that an account
  is in it. It does not prove reserves exist, are unencumbered, or that
  no liabilities were omitted. That requires independent
  attestation/audit of the reserve accounts themselves.
- **In-memory by default.** The API store and CLI state are local/dev
  grade; there is no persistence layer, auth beyond a single API key, or
  deployment tooling in this release.
- **No signed authorisations yet.** No EIP-2612 `permit` or EIP-3009;
  adding either needs its signature/nonce/deadline test matrix first.

## Suggested next steps / roadmap

1. **EVM-level testing** — unit/fuzz/invariant tests executing the
   contracts, plus static analysis and coverage, before any testnet
   deployment is even discussed.
2. **Independent audit** of contracts and core invariants, with the
   report published in-repo (scope, commit, findings, fixes).
3. **Release/security process** — a `SECURITY.md` with a private
   disclosure channel, signed/tagged releases with checksums, and
   dependency/supply-chain checks in CI.
4. **Attestation format v2** — align the reserve attestation shape with
   emerging regulatory disclosure expectations (reserve composition,
   tenor, custodian) so an operator's monthly reporting maps onto it;
   see `docs/research/2026-12-30-reserves-and-regulation.md`.
5. **Permit / signed authorisations** — evaluate EIP-2612 and EIP-3009
   (and ERC-4337 compatibility) with the full replay/nonce test matrix.
6. **Multi-chain adapters** for the settlement watcher (real
   `eth_getLogs` adapter behind the existing injected-RPC interface,
   finality-tag aware), still testnet-only.
7. **Legal review gate** — before anything beyond research: licensing
   analysis per jurisdiction, reserve banking partners, and counsel
   review of freeze/redemption policy. Software cannot discharge these.

## Licence

MIT © 2026 Opuni. See [../LICENSE](../LICENSE). Provided "as is", without
warranty.
