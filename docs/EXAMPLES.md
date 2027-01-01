# Examples

Runnable examples against the local code. All amounts are integer smallest
units (6 decimals on-chain; cents in the JS examples below) — never floats
near money. Testnet/research only; nothing here touches a network, a chain,
or real funds.

Install first (`npm ci`) so the contract compile tests can run; the package
examples themselves need no dependencies.

## Compile the contracts and inspect the artifacts

```bash
npm run compile:contracts -- --artifacts
cat build/contracts/Stablecoin.json | head -40   # ABI + bytecode (gitignored)
```

## Proof of reserves in ~10 lines

```bash
node --input-type=module -e "
import { buildLiabilitiesTree, verifyProof, checkCoverage } from './packages/reserves/src/index.js';
const tree = buildLiabilitiesTree([
  { accountId: 'acct-a', balance: 10000n },
  { accountId: 'acct-b', balance: 25050n },
]);
console.log('total liabilities:', tree.totalLiabilities.toString());
console.log('root:', tree.rootHash);
const proof = tree.getProof('acct-a');
console.log('proof valid:', verifyProof(proof, { rootHash: tree.rootHash }).valid);
console.log('covered:', checkCoverage({ reserves: 40000n, liabilities: tree.totalLiabilities }).covered);
"
```

A sum-tree proves the liability set was committed consistently; it does not
prove reserves exist or are unencumbered. See
[ARCHITECTURE.md](ARCHITECTURE.md#proof-of-reserves-packagesreserves).

## Compliance check before mint/redeem/transfer

```js
import { createComplianceEngine } from './packages/compliance/src/index.js';

const engine = createComplianceEngine({
  limits: { perTx: 1_000_00n, daily: 10_000_00n }, // $1,000 / $10,000 in cents
  frozenAccounts: ['acct-frozen'],
  // screeningProvider: yourVendorAdapter, // bring your own sanctions/AML vendor
});

const { decision, reasons } = await engine.evaluate({
  accountId: 'acct-a', amount: 500_00n, direction: 'mint', dailyVolumeSoFar: 0n,
});
// decision: 'allow' | 'review' | 'block' — anything but 'allow' stops the flow
```

The bundled screening provider is a deterministic stub for tests, not
sanctions or AML screening. See [COMPLIANCE.md](COMPLIANCE.md).

## Day-2 additions

A settlement watcher (mock RPC feeding reconciliation), a CLI, and a
demo/example app are being added on day 2 (2026-12-31) by the engineering
team. Their runnable examples live with those components (`examples/` and
their READMEs) so the commands always match the shipped code; this page
links them once they land rather than guessing at APIs in advance.
