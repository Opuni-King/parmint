# @parmint/compliance

Compliance hooks: allow/block lists, frozen accounts, per-transaction and
daily limits, a screening-provider interface (bring your own vendor), and a
PII-free hash-chained audit log.

```js
import { createComplianceEngine, buildAuditEntry } from '@parmint/compliance';

const engine = createComplianceEngine({
  allowList: ['acct-a'],
  limits: { perTx: 1_000_00n, daily: 10_000_00n },
  // screeningProvider: yourVendorAdapter,
});
const { decision, reasons } = await engine.evaluate({
  accountId: 'acct-a', amount: 500_00n, direction: 'mint', dailyVolumeSoFar: 0n,
}); // 'allow' | 'review' | 'block'
```

The bundled stub screening provider is for tests only and must never gate
real funds. This package is not a compliance programme. See
`../../docs/COMPLIANCE.md`. Testnet/research software, unaudited.
