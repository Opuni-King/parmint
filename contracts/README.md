# Parmint contracts (testnet / research only)

Unaudited. MIT. No mainnet deployment, no real funds, without legal review,
reserve banking partners, and an independent security audit.

- `Stablecoin.sol` — dependency-free ERC-20, 6 decimals, owner + minter/burner
  roles, freeze/unfreeze, pause, custom errors, NatSpec. No proxy/upgradeability
  (rationale in the contract header): rules holders rely on must not change
  silently; pause is the emergency brake, migration is the fix path.
- `ReserveAttestation.sol` — append-only registry: an attestor publishes
  reserves + liabilities + Merkle liabilities root; anyone can read the latest
  and check `isFullyBacked()` / `latestCoveragePpm()`.

Design notes:
- Burn only from the burner's own balance (redemption treasury flow); no
  burning from arbitrary holder accounts.
- Frozen accounts can neither send nor receive, and cannot be minted to.
- Pause blocks mint/burn/transfer/approve; freeze/unfreeze and role admin
  remain available during a pause for incident response.
- Owner should be a multisig in any real deployment; minter/burner keys in
  HSMs. One-step ownership transfer — verify the address.
- Solidity not compiled in CI yet (no solc in the build env); compile with
  Foundry/Hardhat before any testnet deploy. The JS mirror in
  `packages/core` tests the same ledger rules.
