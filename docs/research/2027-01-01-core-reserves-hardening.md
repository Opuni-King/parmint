# Research: core/reserves hardening, proof-of-reserves pitfalls, invariant testing

Date: 2027-01-01 · Engineer 1 (core, reserves, contracts) · Founder rule: no idle
time after daily code. Scope: what day-3 hardening should check, based on
production stablecoin contracts, proof-of-reserves practice, and property-based
testing for token ledgers. No code copied. Licences noted where implementations
are referenced: Circle `stablecoin-evm` is Apache-2.0; OpenZeppelin Contracts
is MIT; Trail of Bits `crytic/properties` is AGPL-3.0 (read for property ideas
only — do not vendor its code into this MIT repo); Parmint is MIT.
Parmint remains testnet/research only, unaudited; compiling is not an audit,
and a sum-tree is not proof that reserves exist.

## Applied today (day 3)

Each item below was confirmed against the pre-fix code with a probe before
fixing, and is covered by the new seeded property tests
(`packages/core/test/property.test.js`, `packages/reserves/test/property.test.js`):

- **Frozen minter could still mint** (`Stablecoin.sol` + JS mirror). The
  frozen-spender fix established "the caller is an actor too"; mint only
  checked the recipient. Production precedent: USDC's FiatToken `mint` is
  guarded by `notBlacklisted(msg.sender)` *and* `notBlacklisted(_to)`, and a
  blacklisted address "cannot transfer, receive, mint or burn" [1][2].
  Fixed in both contract and mirror, with a source-regression guard in
  `contracts/test/compile.test.js`.
- **JS mirror had no uint256 bound.** `mint(MAX_UINT256 + 1)` succeeded and
  `totalSupply` exceeded what the contract can represent. The mirror now
  refuses amounts above uint256 and cumulative supply overflow
  (`AmountOverflow`), matching checked arithmetic on-chain.
- **Allowance-key collision via NUL.** Allowance keys join `owner\0spender`;
  addresses containing NUL could collide with a different (owner, spender)
  pair and inherit its allowance. Addresses with NUL (and the empty-string
  zero-address analogue as caller/sender) are now refused everywhere.
- **Truthy-string role grant.** `setMinter(owner, x, 'false')` granted the
  role. `enabled` must now be a strict boolean, as Solidity's `bool` would be.
- **Mutable ledger state.** `totalSupply`/`owner`/`paused` were writable
  public fields; external code could rewrite supply behind the ledger's back.
  They are now private with read-only getters, like contract state.
- **Attestation judged against an unrecorded threshold.**
  `createAttestation({minRatioBps: 10200})` produced an attestation that
  `validateAttestation` (defaulting to 100%) then rejected as inconsistent.
  The threshold is now recorded in `coverage.minRatioBps`, covered by the
  `attestationId`, and used by the validator; legacy attestations without the
  field still validate at 100% (tested by recomputing a legacy id).
- **Validators threw on hostile input.** `validateAttestation` threw on
  bigint/circular contents during canonicalisation instead of reporting
  invalid. It now reports; a fuzz test feeds both validators garbage.
- **Shallow freezes.** Tree `levels` and attestation reserve items were
  mutable after their hashes/ids were computed. Both are now deep-frozen.
- **Proof metadata lies.** `verifyProof` ignored `version` and `leafIndex`;
  a proof could claim version 999 or the wrong leaf position and still
  verify. Both are now checked when present, and implausibly deep paths
  (>256 siblings) are refused rather than hashed.
- **`ReserveAttestation.publish` accepted a zero liabilities root**, which
  commits to nothing (even an empty tree has a non-zero domain-separated
  root). Now refused with `ZeroLiabilitiesRoot`.

## Proof of reserves: what a sum-tree does and does not prove

- **Negative-balance smuggling is the canonical attack.** A dishonest
  operator inserts a fake negative-balance account to shrink total
  liabilities; in a sum-tree the negative surfaces in sibling sums on that
  branch, so it is caught only if someone on that branch verifies [3][4].
  Binance added zk-SNARKs to its Merkle PoR precisely because a plain tree
  cannot prove (a) every leaf contributed to the claimed total and (b) no
  account has a negative total net balance [5]. Parmint's builder/verifier
  refuse negative balances and negative sibling sums, which protects honest
  verifiers on the affected branch, but — like every plain sum-tree — it
  cannot prove whole-tree non-negativity or completeness to an outsider.
- **Inclusion ≠ completeness ≠ solvency.** A proof shows one account was
  counted in a committed total. It says nothing about omitted accounts,
  off-tree debts, encumbered/borrowed reserves, or snapshot-window borrowing
  ("bridge loans" around a single-block snapshot) [3][4]. The PCAOB's
  2023-03-08 investor advisory makes the regulatory version of the point:
  proof-of-reserves engagements are not audits and do not address a firm's
  liabilities [4]. Our docs already state this; keep stating it wherever the
  demo prints a coverage ratio.
- **Root sum must be checked against the published total.** A correct tree
  published alongside a smaller liability number inflates the coverage ratio
  while every inclusion proof still passes [4]. `verifyProof` supports
  `expected.totalLiabilities` for exactly this; callers should always pass
  both expected root and expected total from the attestation, never trust
  the copies inside the proof.
- **Privacy leakage is structural.** Sibling sums reveal neighbours' aggregate
  balances, and an attacker with many accounts can map much of the book;
  unsalted leaf hashes of (accountId, balance) are brute-forceable [3].
  Parmint supports per-account salts; a production version should make salts
  mandatory and consider whether sibling sums need range proofs instead.

## Stablecoin contract hardening patterns not yet in Parmint

- **Role separation.** USDC splits owner / masterMinter / pauser /
  blacklister / rescuer so no single key holds every power, and pause does
  not block blacklisting or role changes needed for incident response [1][2].
  Parmint's single owner can do everything (and a frozen owner can still
  administer — deliberate, so freezing the owner cannot brick incident
  response, but it means freeze is not a control on the owner key).
- **Capped minting.** USDC minters have a finite mint allowance decremented
  per mint, bounding a leaked minter key's blast radius [2]. Parmint minters
  are uncapped; a per-minter cap (and/or rate limit) is the single highest-
  value contract change on the roadmap.
- **Two-step ownership.** OpenZeppelin `Ownable2Step` requires the new owner
  to `acceptOwnership`, preventing transfers to incorrect or incapable
  addresses [6]. Parmint's one-step transfer (zero-address check only) can
  brick admin with one typo; documented as a known limitation, fix before
  any real deployment. Same for both contracts.
- **Approve race.** `increaseAllowance`/`decreaseAllowance` exist because
  changing a non-zero allowance with plain `approve` lets a spender spend
  both the old and new amounts [7]. Parmint documents reset-to-zero in
  NatSpec; adding the atomic variants (contract + mirror + tests) is cheap.
- **Tokens sent to the token contract itself** are stuck (no rescue function;
  USDC has a rescuer role for *other* tokens sent to it [1]). Decide
  explicitly: block `to == address(this)` in transfer/mint, or add rescue —
  either is defensible, silence is not.
- **`latestCoveragePpm` overflow.** Reverts (fail-closed) for reserves above
  `uint256.max / 1e6`. The correct fix is a 512-bit `mulDiv` from an audited
  library (OpenZeppelin Math, MIT) if/when dependencies are introduced —
  not a hand-rolled division written without EVM tests.

## Property/invariant testing for ledgers

- The standard token invariants are: sum of balances == totalSupply, no
  negative balances, supply changes only via mint/burn [8][9]. Stateful
  invariant fuzzing (random call sequences, invariants checked after every
  call) finds interaction bugs unit tests miss; Foundry and Echidna are the
  usual EVM tools, and Trail of Bits' `crytic/properties` catalogues 168
  reusable properties including 25 for mintable/burnable/pausable ERC-20s
  [8][9][10].
- Day 3 applies the same idea to the JS mirror without new dependencies:
  seeded random operation sequences (valid and invalid callers/amounts,
  freeze/pause/role churn) asserting conservation, atomicity of failed ops,
  frozen-balance immobility, frozen-spender allowance non-increase, and
  pause behaviour after every step; plus a shadow-model allowance test and
  tamper-fuzzing of Merkle proofs. Seeded RNG keeps failures reproducible;
  coverage counters assert the fuzz actually exercised mint/burn/transferFrom
  rather than vacuously passing (the first version spent most steps paused
  and rarely aligned allowances — the driver now biases towards unpausing
  and spending real allowances).
- Gap: these tests exercise the JS mirror, not the EVM. The contract could
  still diverge from the mirror in ways source-level regression guards don't
  catch. Next step is Foundry invariant tests against the real contracts
  (handler + the same invariant list), as already planned in
  `2026-12-31-contract-tooling.md`.

## Roadmap improvements (concrete, in priority order)

1. Per-minter mint cap/allowance in `Stablecoin.sol` + mirror + property
   test (supply increase per minter ≤ cap between reconfigurations).
2. Two-step ownership transfer in both contracts + mirror.
3. Foundry invariant/fuzz suite for the contracts; port the JS invariant
   list, don't invent a second one.
4. `increaseAllowance`/`decreaseAllowance` (contract + mirror).
5. Decide and implement transfer-to-contract-address policy.
6. Mandatory leaf salts in reserves API (breaking change; do it pre-1.0),
   and document the sibling-sum privacy leakage next to `getProof`.
7. Attestation freshness: `validateAttestation` checks shape/consistency
   only — add an optional `maxAgeMs`/clock check so stale attestations are
   flagged, and reject future-dated `asOf` beyond a small skew.
8. `mulDiv`-based `latestCoveragePpm` if an audited math library is adopted;
   until then keep the fail-closed revert and its NatSpec warning.
9. Unicode-normalisation duplicates in account ids (`é` composed vs
   decomposed are distinct leaves) — normalise (NFC) or document that
   account-id canonicalisation is the caller's job.

## Sources

[1] Freezes, Blacklists & Seizures — USDC/USDT freeze mechanics, role split,
    pause scope, rescuer role.
    https://www.syntaqx.com/books/investing-and-digital-assets/freezes-and-onchain-compliance
[2] Stablecoins on ERC20: How USDC, USDT, and DAI Work — FiatToken mint
    guards (`notBlacklisted(msg.sender)` + recipient), minter allowance.
    https://mudassirkhan.me/blog/stablecoins-erc20-use-cases
[3] Proof of Reserves Verification — negative-balance smuggling, snapshot
    borrowing, non-negativity range proofs.
    https://coin.ponr.org/en/research/basics/proof-of-reserves-merkle-liability-snapshot-verification-guide.html
[4] Exchange Proof Of Reserves Verification — root-sum vs published total,
    PCAOB 2023-03-08 advisory, inclusion ≠ completeness.
    https://skills.himanshujangir.com/skills/exchange-proof-of-reserves-verification/
[5] Binance: How zk-SNARKs Improve Binance's Proof of Reserves System —
    negative fake account shortcoming, whole-tree non-negativity.
    https://www.binance.com/en/square/post/209981
[6] OpenZeppelin Contracts `Ownable2Step.sol` (v5.6.1, MIT).
    https://github.com/OpenZeppelin/openzeppelin-contracts/blob/v5.6.1/contracts/access/Ownable2Step.sol
[7] OpenZeppelin ERC20 `increaseAllowance` rationale (approve race), via
    verified-source mirror of the v4.6.0 code.
    https://bscscan.com/token/0x876cecb73c9ed1b1526f8e35c6a5a51a31bcf341?a=0xcd496420dd63763d766e0e9bc0dc30a3837160ac
[8] Property-Based Testing for Smart Contracts — Fuzzing with Foundry —
    stateful invariant testing, sum-of-balances invariant.
    https://opensoft.asia/blog/deep-evm-19-property-based-testing-fuzzing-foundry
[9] Fuzzing Smart Contracts with Foundry and Echidna: A Practical Guide.
    https://clixo.sh/blog/fuzzing-smart-contracts-foundry-echidna
[10] Trail of Bits `crytic/properties` README (AGPL-3.0; property catalogue).
    https://raw.githubusercontent.com/crytic/properties/main/README.md

Secondary sources [1]–[4] are commercial/educational write-ups of uneven
quality, used for mechanics and pointers; the load-bearing claims (USDC mint
guards, Binance's stated Merkle-tree shortcomings, Ownable2Step behaviour)
trace to [2], [5], and [6] respectively and should be re-verified against
primary sources before any real deployment decision.
