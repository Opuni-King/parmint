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

## End-to-end demo

```bash
npm run demo        # or: node examples/demo/demo.js
```

Compliance check → mint → invoice → payment intent → simulated settlement
→ pay → proof of reserves → webhook sign/verify → reconciliation →
frozen-account block, using the real packages, with assertions at every
step. No network, no chain, no real funds. Details:
[`../examples/demo/README.md`](../examples/demo/README.md).

## CLI

```bash
npm run cli -- --help
npm run cli -- demo
npm run cli -- reserves verify --account acct-a:100.00 --account acct-b:250.50 --reserves 400.00 --prove acct-a
npm run cli -- compliance check --account acct-a --amount 500.00 --per-tx 1000.00
```

Invoices, intents, ledger scenario, and webhook verification are also
available; mutating commands accept `--idempotency-key`, and `--json`
gives machine-readable output. Full reference:
[`../apps/cli/README.md`](../apps/cli/README.md).

## Settlement watcher

`SettlementWatcher` in `packages/payments` polls an injected RPC adapter
(a mock in tests) and settles intents after a configurable confirmation
depth, with reorg rollback. Adapter shape and behaviour:
[`../packages/payments/README.md`](../packages/payments/README.md).
