# Research: production stablecoin contracts vs Parmint

Date: 2026-12-30 · Engineering Member 1 (Contracts) · Founder rule: no idle time after daily code
Scope: `contracts/Stablecoin.sol` (day-1) compared with USDC/EURC (Circle FiatToken),
PYUSD/FDUSD patterns, common audit findings, EIP-2612, EIP-3009, ERC-4337 paymasters.
No code copied. Licences noted where implementations are referenced:
Circle `stablecoin-evm` is Apache-2.0; OpenZeppelin Contracts is MIT; Parmint is MIT.
Any future borrowing must keep attribution and licence notices.

## What production contracts actually look like

USDC/EURC (FiatTokenV2_2) is not a plain ERC-20: 24 view / 31 write functions, 17 events,
organised as an issuance + risk-control system. Key features:

- **Five separated roles + proxy admin**: owner (assigns roles), masterMinter
  (configures minters), pauser, blacklister, rescuer — plus a separate proxy
  admin multisig. No single key holds every power.
- **Capped, delegated minting**: `configureMinter(minter, allowance)` gives each
  minter a mint allowance decremented per mint. A leaked minter key's blast
  radius is bounded by its remaining allowance. PYUSD's variant refills a
  per-second rate limit up to a cap.
- **Blacklist = freeze both directions**: a blacklisted address can neither
  send nor receive (checked on sender AND receiver). USDC cannot seize/destroy
  frozen funds in-contract (that historically required a proxy upgrade);
  USDT/PYUSD can (`destroyBlackFunds` / `wipeFrozenAddress`) — a legal/policy
  choice, not a technical default.
- **Pause blocks everything value-moving, including `approve`**.
- **Two signed-authorization systems**: EIP-2612 `permit` (signed allowance,
  sequential nonce) and EIP-3009 `transferWithAuthorization` /
  `receiveWithAuthorization` / `cancelAuthorization` (signed one-time transfer,
  random bytes32 nonce, validity window, no allowance created). Both use
  EIP-712 domains (`DOMAIN_SEPARATOR`, typehashes exposed on-chain).
- **ERC-1271 (v2.2)**: `bytes`-signature overloads so smart-contract wallets
  (ERC-4337 accounts) can authorize permit/3009; Circle explicitly frames this
  as enabling gas paid in USDC/EURC via paymasters. v2.2 also recomputes
  `DOMAIN_SEPARATOR` from current chainId (fork/replay safety) and packs
  blacklist flag + balance into one storage slot (~7% gas saving).
- **`rescueERC20`**: a rescuer role can recover unrelated tokens sent to the
  token contract address by mistake. (Circle's rescuer is currently unset.)
- **Upgradeable proxy**: Circle has upgraded USDC three times; the trade-off is
  that one compromised admin key can replace logic — mitigated by multisig +
  monitoring `Upgraded` events, ideally a timelock.

## EIP-2612 / EIP-3009 security lessons (audit canon)

- `ecrecover` never reverts; it returns `address(0)` on bad signatures. Any
  permit implementation must reject `owner == address(0)` explicitly.
- Signature malleability: enforce low-`s` (OpenZeppelin `ECDSA.recover` does);
  key replay protection on the nonce, never on signature bytes.
- Permit front-running is griefing, not theft: anyone can submit a valid
  permit first, so integrators calling `permit` inside a larger flow must use
  try/catch or the whole transaction reverts (recurring Immunefi/audit finding).
- Deadline must be inside the signed typehash; nonce consumed exactly once.
- EIP-3009's trap: `transferWithAuthorization` can be submitted by anyone, so a
  wrapper contract can be front-run and receive funds without its logic running.
  Use `receiveWithAuthorization` (`msg.sender == to`) from contracts.
- EIP-3009 is still Draft (revived 2025) but is the settlement primitive under
  x402 agent payments and Circle's gasless flows — for a payments-focused
  stablecoin infra project it matters more than its draft status suggests.
- ERC-4337 relevance is mostly *compatibility*, not token features: a paymaster
  (sponsoring or ERC-20) + bundler works with any ERC-20, but permit/3009 +
  ERC-1271 let smart accounts and relayers move the token gaslessly and let
  users pay gas in the stablecoin itself. Permit deadline `type(uint256).max`
  is the community-recommended 4337-compatible pattern.

## Common audit findings for stablecoin/permissioned tokens

1. **Centralisation / privileged roles** — flagged in essentially every audit
   (FDUSD, DRAM, WisdomTree). Mitigations: role separation, multisig owners,
   timelocks, capped minters, public role registry/events.
2. **All roles initially set to one account** (DRAM) — deployment runbook issue.
3. **Frozen-account allowance trap** (WisdomTree M-02): if `approve` reverts
   for frozen accounts, a frozen user cannot *revoke* a dangerous allowance.
4. **Cannot freeze while paused** (WisdomTree M-03) — incident response must
   work during a pause. (Parmint already allows this.)
5. **Ownership renounced / one-step transfer** (FDUSD FDU-1): renouncing bricks
   mint/freeze/pause and the peg; one-step transfer to a wrong address is
   irreversible. Two-step ownership (OpenZeppelin `Ownable2Step`,
   `AccessControlDefaultAdminRules` with delay) is the standard fix.
6. **Mint-cap changes are front-runnable** (DRAM) — cap increases should be
   timelocked or announced.
7. **Access-control escalation via role-admin misconfiguration** (WisdomTree
   C-01) — whoever can grant roles is the real owner; keep that surface tiny.
8. **Frozen addresses causing DoS in composed flows** (PYUSDX) — freeze checks
   must be consistent across transfer/approve/permit/3009 paths or integrators
   break in surprising places.

## What Parmint already matches

- ERC-20 core, 6 decimals, `Transfer` emitted on mint/burn, bool returns,
  infinite-allowance non-decrement, zero-address checks, custom errors.
- Freeze blocks send AND receive AND mint-to (USDC-grade, stricter than USDT).
- Pause blocks transfer/transferFrom/approve/mint/burn; freeze + role admin
  still work while paused (avoids WisdomTree M-03).
- Burn only from burner's own balance (redemption-treasury model; no arbitrary
  seizure — matches USDC's freeze-only stance, deliberately).
- No `renounceOwnership` (avoids FDUSD FDU-1), no proxy (documented trade-off),
  no fee-on-transfer lever, Solidity 0.8 checked arithmetic.
- Events for every admin action; JS core mirror + invariant test
  (`sum(balances) == totalSupply`).

## Gaps, ranked by importance

1. **Single owner holds freeze + pause + role-granting.** Production splits
   pauser / blacklister / masterMinter / owner across keys/multisigs. Ours is
   the exact centralisation finding every audit raises.
2. **Minters are uncapped.** A compromised minter key can mint unbounded
   supply. USDC/PYUSD cap per-minter allowance/rate. This is the highest-value
   single change.
3. **Frozen spender can still spend others' allowances.** `transferFrom`
   checks frozen on `from`/`to` but not `msg.sender`; a frozen account with a
   pre-existing allowance can still move a victim's funds to a third party.
   Also `approve` doesn't check the spender. (Found in this review; needs a
   regression test.)
4. **No signed authorizations**: no EIP-2612 permit, no EIP-3009, no EIP-712
   domain, no ERC-1271. For payments infra (our API/SDK, x402-style agent
   payments, gasless UX, 4337 paymasters) this is the biggest feature gap.
5. **One-step ownership transfer** — typo = permanent loss of admin.
6. **Frozen/paused users cannot revoke allowances** (`approve` reverts) —
   WisdomTree M-02 pattern. Allowing approve-to-zero / decreaseAllowance while
   frozen or paused is safer.
7. **No `increaseAllowance`/`decreaseAllowance`** (approve race mitigation;
   USDC has them).
8. **No batch freeze** (`freezeBatch`, PYUSD) — sanctions-list updates are
   operationally many addresses at once.
9. **No rescue function** for unrelated tokens sent to the contract — minor,
   and itself a privileged power; decide explicitly rather than by omission.
10. **No `version()` / `currency()`** metadata, no on-chain role enumeration —
    integrator/monitoring ergonomics.
11. **Solidity never compiled or contract-tested** (no solc/Foundry in env).
    Logic is mirrored in JS, but the actual artifact is unverified — this caps
    how much any of the above matters until fixed.
12. Gas micro-optimisations (balance+freeze slot packing) — explicitly last;
    readability/auditability wins at our stage.

Deliberate non-gaps (keep, but document as decisions): no seize/wipe of frozen
funds, no upgradeability, no transfer fees, no flash-mint.

## Concrete proposals

### Day 2 (2026-12-31)
- Split roles: `pauser`, `blacklister`, `masterMinter` distinct from `owner`;
  owner only assigns roles. Emit role-change events. Mirror in JS core + tests.
- Per-minter mint allowance: `configureMinter(minter, allowance)`,
  decremented on mint, `minterAllowance()` view. Mirror + tests incl.
  allowance exhaustion.
- Fix frozen-spender hole: check `isFrozen[msg.sender]` in `transferFrom`
  (and decide/document spender check in `approve`); add regression tests in
  JS mirror first, then Solidity.
- Two-step ownership: `transferOwnership` sets `pendingOwner`,
  `acceptOwnership` completes. Mirror + tests.
- Allow allowance revocation while frozen/paused: permit `approve(spender, 0)`
  and add `increaseAllowance`/`decreaseAllowance` with the same carve-out for
  decreases. Document the deviation from USDC and why.
- Get the Solidity compiling: vendor a pinned solc binary or Foundry via an
  approved install path; add at least compile-in-CI. If installs stay blocked,
  state it plainly in the README (already planned) and expand JS-mirror
  property tests (random op sequences vs invariant).

### Day 3 (2027-01-01)
- EIP-712 domain + EIP-2612 `permit` (nonces, deadline in typehash, low-s
  enforcement, zero-owner rejection, `DOMAIN_SEPARATOR` recomputed on chainId
  change) with JS-side typed-data test vectors. This unlocks gasless approvals
  for our payments SDK.
- EIP-3009 `transferWithAuthorization` + `receiveWithAuthorization` +
  `cancelAuthorization` + `authorizationState`, random-nonce replay map,
  strict validity window; document the front-running rule for integrators.
  (If time forces a choice: 3009 over 2612 — payments are our wedge; but
  2612's domain/nonce machinery is shared, so do domain first either way.)
- ERC-1271 `bytes`-signature overloads for permit/3009 (smart-wallet /
  ERC-4337 compatibility), or explicitly defer with rationale in README.
- `freezeBatch`/`unfreezeBatch` with a sane length cap; `version()` returning
  "1"; decide rescue function (recommend: implement behind separate rescuer
  role, cannot rescue the stablecoin itself).
- Fuzz/property pass on JS mirror (supply invariant, freeze/pause matrix,
  allowance accounting) and a `SECURITY.md` listing privileged powers, who
  should hold each key (multisig/HSM), and the no-seize/no-upgrade decisions.

## Sources

- Circle, "4 Ways to Authorize USDC Smart Contract Interactions" — https://www.circle.com/blog/four-ways-to-authorize-usdc-smart-contract-interactions-with-circle-sdk
- Circle, "Announcing USDC v2.2" (ERC-1271, blocklist packing, 4337 permit) — https://www.circle.com/blog/announcing-usdc-v2-2
- FiatTokenV2_2 teardown (roles, capped minters, events) — https://pickful.ai/p-udtv and https://mcp.smarts.md/uc
- USDC vs USDT comparative audit (freeze vs destroy, role topology) — https://github.com/hilleywyn/snake/blob/HEAD/audits/protocols/AUDIT-LARGECAP-STABLES-USDC-USDT.md
- USDC technical reference — https://stablemoney.dev/coins/usdc
- Stablecoin launch roles comparison (USDC vs PYUSD) — http://bitquery.io/blog/how-to-launch-a-stablecoin
- EIP-3009 explained / x402 settlement — https://fetchgate.dev/blog/eip-3009-transfer-with-authorization , https://www.llm4agents.com/blog/eip-3009-gasless-stablecoin-settlement , https://www.blokz.dev/articles/x402-agent-payments-onchain
- EIP-3009 vs EIP-2612 vs Permit2 (EURC support, domain separator, 1271) — https://tomcn.uk/news/2026-10-20-eip-3009-vs-eip-2612-vs-permit2-gasless-usdc
- EIP-2612 security (ecrecover zero, malleability, front-run griefing) — https://nftvenueledger.com/protocols/eip-2612-erc20-permit-deadline-malleability-ecrecover-risks , https://defisec.info/blog/signature-replay-attack , https://reports.immunefi.com/zerolend/29170-sc-medium-dos-by-front-runnable-externall-call
- WisdomTree token standards audit (Oxorio) — https://oxor-io.github.io/public_audits/WisdomTree/WisdomTree-TokenStandards-Report.pdf
- DRAM stablecoin audit (Consensys Diligence) — http://consensys.io/diligence/audits/2023/08/dram-stablecoin/calculum-dram-audit-2023-08.pdf
- FDUSD audit (Quantstamp) — https://cdn.prod.website-files.com/675ab99bf1f7ea944d49a55b/67a6260caa412b49914c9458_Quantstamp%20Audit%20-%20ETH%26BSC%20FDUSD_Final_Report.pdf
- PYUSDX audit (ChainSecurity) — https://docs.m0.org/audits/pyusdx/ChainSecurity-M0_PYUSDX_Audit_Report.pdf
- ERC-4337 paymasters / gasless stablecoin payments — https://docs.pimlico.io/guides/conceptual/gasless-stablecoin-payments , https://www.spark.money/research/stablecoin-gas-fee-abstraction-ux
- OpenZeppelin patterns (ERC20Permit, AccessControl, Ownable2Step; MIT) — https://jumpstartblockchain.com/article/how-do-i-write-a-secure-erc-20-token-with-openzeppelin
