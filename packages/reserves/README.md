# @parmint/reserves

Proof-of-reserves primitives: Merkle sum-tree over account liabilities,
inclusion proofs, coverage checks, and reserve attestations.

```js
import { buildLiabilitiesTree, verifyProof, checkCoverage, createAttestation }
  from '@parmint/reserves';

const tree = buildLiabilitiesTree(
  [{ accountId: 'acct-a', balance: 10000n }, { accountId: 'acct-b', balance: 25050n }],
  { saltFor: (id) => secretSaltFor(id) }, // recommended: privacy
);
const proof = tree.getProof('acct-a');
verifyProof(proof, { rootHash: tree.rootHash, totalLiabilities: tree.totalLiabilities });
// { valid: true, errors: [] }
checkCoverage({ reserves: 40000n, liabilities: tree.totalLiabilities }).covered; // true
```

Amounts are integer smallest units (bigint); floats are refused. A sum-tree
proves liabilities were committed consistently — it does not prove reserves
exist or are unencumbered. See `../../docs/ARCHITECTURE.md`. Testnet/research
software, unaudited.
