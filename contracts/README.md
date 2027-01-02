# Parmint contracts (testnet / research only)

Unaudited. MIT. No mainnet deployment, no real funds, without legal review,
reserve banking partners, and an independent security audit. Compiling is
not an audit, and nothing in this repo deploys these contracts — deployment
is explicitly out of scope for the 3-day build.

- `Stablecoin.sol` — dependency-free ERC-20, 6 decimals, owner + minter/burner
  roles, freeze/unfreeze, pause, custom errors, NatSpec. No proxy/upgradeability
  (rationale in the contract header): rules holders rely on must not change
  silently; pause is the emergency brake, migration is the fix path.
- `ReserveAttestation.sol` — append-only registry: an attestor publishes
  reserves + liabilities + Merkle liabilities root; anyone can read the latest
  and check `isFullyBacked()` / `latestCoveragePpm()`.

## Compile

The compiler is pinned exactly (`solc` 0.8.26, official npm package) as a
root devDependency, with the optimiser at 200 runs and `evmVersion: cancun`
set explicitly in `scripts/compile-contracts.js`, so local and CI builds use
identical settings.

```bash
npm ci                            # exact lockfile install (Node >= 20)
npm run compile:contracts         # compile + report sizes / ABI entries
npm run compile:contracts -- --strict-warnings   # warnings fail (CI mode)
npm run compile:contracts -- --artifacts         # also write build/contracts/*.json (gitignored)
npm test                          # includes contracts/test compile/ABI tests
npm run check                     # tests + strict compile, as CI runs them
```

Current output (2027-01-01): both contracts compile with 0 errors and
0 warnings. `Stablecoin` is 5,288 bytes creation / 4,477 bytes deployed
bytecode with 45 ABI entries; `ReserveAttestation` is 2,479 / 2,266 bytes
with 20 ABI entries — both far under the EIP-170 deployed-code limit of
24,576 bytes. CI (`.github/workflows/ci.yml`) runs the same checks on every
push and pull request; it holds no secrets and never deploys.

`contracts/test/compile.test.js` asserts clean compilation, the expected
function/event/error surface, bytecode size limits, and source-level
regression guards (including the frozen-spender checks in `approve` and
`transferFrom`). These are compile/ABI/source tests only — they do not
execute the contracts on an EVM. Behavioural rules are mirrored and tested
in `packages/core`; EVM-level unit, fuzz, and invariant tests are planned
next (see `docs/research/2026-12-31-contract-tooling.md`).

## Design notes

- Burn only from the burner's own balance (redemption treasury flow); no
  burning from arbitrary holder accounts.
- Frozen accounts can neither send nor receive, cannot be minted to, cannot
  gain new spending power via `approve`, and cannot move funds as spender
  under a pre-existing allowance (`transferFrom` checks the spender).
  Revoking an allowance (`approve(spender, 0)`) stays allowed. A frozen
  minter also cannot mint (day-3 hardening: the caller is an actor too, the
  same principle as the frozen-spender fix; mirrored in `@parmint/core`).
- `ReserveAttestation.publish` refuses a zero liabilities root, which
  commits to nothing and can only be a mistake. `latestCoveragePpm` reverts
  (checked arithmetic, fail-closed) for reserves above `uint256.max / 1e6`
  rather than returning a wrapped ratio; a 512-bit `mulDiv` from an audited
  library is the planned replacement if dependencies are ever introduced.
- Pause blocks mint/burn/transfer/approve; freeze/unfreeze and role admin
  remain available during a pause for incident response.
- Owner should be a multisig in any real deployment; minter/burner keys in
  HSMs. One-step ownership transfer — verify the address.
- No EIP-2612 `permit` or EIP-3009 signed authorisations yet; adding either
  needs the signature/nonce/deadline test matrix in the research note above,
  not just the functions.
