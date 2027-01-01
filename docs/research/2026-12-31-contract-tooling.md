# Research: contract tooling, testing, and CI for Parmint

Date: 2026-12-31 · Engineer 3 (contract tooling/docs) · Founder rule: no idle
time after daily code. Scope: solc CI pinning, Foundry vs Hardhat, fuzz and
invariant testing for a stablecoin, EIP-2612/EIP-3009 tooling implications,
static analysis. No code copied. Licences noted where relevant: solc-js is
MIT; Slither is AGPL-3.0 (fine to run as a CI tool, do not vendor its code
into this MIT repo). Parmint remains testnet/research only, unaudited;
compiling is not an audit.

## Applied today (day 2)

- **Pinned compiler in CI.** `solc` 0.8.26 exact (no caret) as the only
  devDependency, `package-lock.json` committed, `npm ci` in CI. The
  standard-JSON compile in `scripts/compile-contracts.js` pins optimiser
  (200 runs) and `evmVersion: cancun` explicitly and uses repo-relative
  source keys, so metadata never embeds a developer's absolute paths.
  CI runs tests plus `--strict-warnings`, so a new compiler warning fails
  the build instead of being scrolled past.
- **Compile/ABI/source tests** in `contracts/test` (node:test, no new
  framework): clean compile, expected function/event/error surface,
  EIP-170 size check, frozen-spender regression guards.
- **Size headroom recorded:** Stablecoin deployed bytecode 4,427 bytes,
  ReserveAttestation 2,236 bytes, vs the 24,576-byte EIP-170 limit. There
  is room for permit/3009 later without proxy/library surgery, but size
  should be asserted in CI (now is) before it becomes a surprise.

## solc pinning and reproducibility

- The Solidity docs recommend the standard-JSON interface for tooling and
  note solc-js is the Emscripten build of the same C++ compiler, with fewer
  CLI features than the native binary — acceptable for a compile check, but
  a future release pipeline should consider the native binary or Docker
  image pinned by exact version tag (docs warn `stable` floats).
  (Solidity docs, "Installing the Solidity Compiler", accessed 2026-12-31:
  https://docs.soliditylang.org/en/v0.8.37/installing-solidity.html ;
  solc-js README via npm, accessed 2026-12-31:
  https://app.unpkg.com/solc@0.8.27/files/README.md)
- Solidity versions follow semver with fast 0.x evolution, and the docs
  advise deploying with the latest release — which is an argument for
  *deliberate, reviewed* compiler upgrades (bump pin + lockfile, re-run
  everything, read the changelog), not floating ranges that change bytecode
  silently between two CI runs of the same commit.
- Absolute paths in source keys leak into contract metadata and break
  reproducibility across machines (solc-js README warning). Repo-relative
  keys, as now used, avoid that; keep it that way if imports are added, and
  add an import callback test at the same time.
- EIP-170 caps deployed code at 24,576 bytes (Spurious Dragon, 2016);
  proposals to raise it are not something to design against until active on
  the target network. (ethereum.org tutorial, accessed 2026-12-31:
  https://ethereum.org/developers/tutorials/downsizing-contracts-to-fight-the-contract-size-limit/)

## Foundry vs Hardhat (decision deferred, criteria set)

The old split — Foundry = Solidity tests + fuzzing, Hardhat = JS/TS tests —
has largely closed: Hardhat 3 supports Foundry-compatible Solidity unit,
fuzz, and invariant tests alongside TypeScript integration tests, with
test profiles for CI (e.g. 10,000 fuzz runs in CI vs 256 locally).
(Hardhat 3 docs, accessed 2026-12-31:
https://www.hardhat.org/docs/guides/testing ,
https://www.hardhat.org/docs/guides/testing/test-profiles ,
https://www.hardhat.org/docs/hardhat3/whats-new )
Foundry's invariant tooling remains the reference implementation: handler
contracts constrain call sequences, ghost variables track cumulative state
(minted/burned sums, per-address deltas), and `invariant_*` properties are
rechecked after every call. (Foundry docs, "Invariant Testing", accessed
2026-12-31: https://www.getfoundry.sh/guides/invariant-testing )
Recent comparisons (Nov–Dec 2026) converge on: contracts-as-product and
deep invariant work → Foundry; full-stack TS repo where contract tests must
share code with the app → Hardhat 3; both now run similar fuzz/invariant
defaults (256 runs, depth 500). (Kodziak, Nov 2026, accessed 2026-12-31:
https://www.kodziak.com/blog/foundry-vs-hardhat-testing/ ; Metlabs,
accessed 2026-12-31: https://metlabs.io/en/blog/hardhat-vs-foundry/ )

Parmint is a JS monorepo with two dependency-free contracts, so either
works. Recommendation for day 3: prototype the invariant suite in Foundry
style (Solidity tests are portable to Hardhat 3 later), but do not add
either toolchain as a repo dependency until Opuni approves the install —
today's compile tests deliberately needed nothing beyond pinned solc.

## Invariant/fuzz properties a stablecoin must hold

From the Foundry handler/ghost-variable pattern, the properties worth
encoding first for `Stablecoin.sol`:

1. `totalSupply == ghost_minted - ghost_burned` after any call sequence.
2. Sum of tracked balances `== totalSupply`; no balance changes except via
   mint/burn/transfer/transferFrom paths.
3. Frozen accounts: balance never decreases or increases while frozen, and
   a frozen spender never moves funds (the day-1 bug class — sequence
   tests catch "approve then freeze then transferFrom", unit tests miss it).
4. Paused: no mint/burn/transfer/approve succeeds; admin freeze/role calls
   still succeed (incident response must work during a pause).
5. Allowance: `transferFrom` never spends more than approved; infinite
   approval is not decremented; allowance only changes via approve/spend.
6. Roles: only owner changes roles/freeze/pause; only minters mint; only
   burners burn, and only from their own balance.
7. ReserveAttestation: history is append-only, `latest()` is the last
   publish, coverage math never overflows into a false "fully backed"
   (fuzz `reserves` near `type(uint256).max / 1e6` — the multiplication in
   `latestCoveragePpm` is the obvious overflow probe; Solidity 0.8 reverts
   on overflow, so the failure mode is a reverting view, still worth a test).

Fuzz single calls for boundary amounts (0, 1, balance, balance+1,
`type(uint256).max`), zero addresses, and self-transfer; prefer `bound()`
over `vm.assume` so runs are not discarded.

## EIP-2612 / EIP-3009 tooling implications

Neither is implemented yet; both change the test matrix more than the code:

- EIP-2612 `permit` (Final): sequential nonces, inclusive deadline, writes
  the same allowance mapping as `approve`. Tests must cover replay (nonce
  reuse), expired deadline, wrong spender/value tampering, `ecrecover`
  returning `address(0)`, signature malleability (low-s), chain-id/domain
  separator recomputation, and frozen owner/spender interaction — a permit
  must not resurrect a frozen spender's power, mirroring today's `approve`
  guard.
- EIP-3009 (still Draft, created 2020-09-28): random `bytes32` nonces,
  strict validity window, no allowance created, `AuthorizationUsed` event,
  and `receiveWithAuthorization` (`msg.sender == to`) to prevent
  front-running contract flows. (EIP-3009 spec, accessed 2026-12-31:
  https://eips.ethereum.org/EIPS/eip-3009 ; Circle, "4 Ways to Authorize
  USDC Smart Contract Interactions", accessed 2026-12-31:
  https://www.circle.com/blog/four-ways-to-authorize-usdc-smart-contract-interactions-with-circle-sdk )
- Tooling: both need EIP-712 typed-data signing in tests (wallet/cheatcode
  signing helpers), fork/replay tests across chain ids, and — if smart
  accounts matter — ERC-1271 `bytes`-signature overloads. Budget the test
  harness work before committing to either feature; the ABI/source tests
  added today will need new expected functions/events at the same time.

## Static analysis

Slither (Trail of Bits) runs 90+ detectors, integrates with GitHub code
scanning via SARIF, and is fast enough for every PR; it is AGPL-3.0, so run
it as an external CI tool, never vendor it. It complements, never replaces,
fuzz/invariant tests and an audit. (Slither README/PyPI 0.11.1, accessed
2026-12-31: https://pypi.org/project/slither-analyzer/0.11.1/ )

## Concrete day-3 improvements (in order)

1. EVM execution tests for both contracts (unit + the invariant list above),
   toolchain choice per the criteria here, install only with approval.
2. Slither in CI as a non-blocking SARIF job first; triage, then fail on
   high-severity findings.
3. Coverage for Solidity once a toolchain lands; keep JS coverage separate.
4. Compiler-upgrade drill: bump solc pin in a branch, diff bytecode sizes
   and ABI, confirm tests still green — proves upgrades are routine.
5. If permit/3009 is approved: implement with the full signature test
   matrix above, including frozen-account interactions, in the same PR.
6. Artifact provenance: record compiler version + source hashes with any
   testnet deployment record (the compile script already emits versioned
   artifacts to `build/contracts/`).
