# @parmint/payments

Payments core for Parmint (testnet/research software, MIT).

- **Payment intents** — state machine `created → pending → settled | expired | failed`, pure transitions, expiry enforcement.
- **Invoices** — `open → paid | void`, paid only by a settled intent with matching amount/asset.
- **Idempotency** — `IdempotencyStore`: same key + same request replays the stored result; same key + different request conflicts; failures are not pinned; TTL expiry; bounded size (oldest evicted). Request fingerprints accept strict JSON values only.
- **Webhooks** — HMAC-SHA256 signing (`t=<unix>,v1=<hex>` over `<t>.<body>`), constant-time verification, 5-minute replay window, multiple `v1` signatures for secret rotation. Timestamps must be integer unix seconds.
- **Reconciliation** — matches expected payments to observed transfers by reference, then by amount/asset/recipient (hex recipients case-insensitive); reports matched, mismatches, missing, unexpected, and duplicates.
- **Settlement watcher** — `SettlementWatcher` polls an injected RPC adapter for on-chain transfers and settles intents only after a configurable confirmation depth (default 12), with reorg rollback and idempotent delivery (below).

Amounts are decimal strings (never floats), default scale 6. `metadata` is a flat string map (max 20 keys, values max 500 chars). No keys, no funds, no network.

## Settlement watcher

```js
import { SettlementWatcher } from '@parmint/payments';

const watcher = new SettlementWatcher({
  rpc,                 // injected adapter (see below); a mock in tests
  confirmations: 12,   // depth required before an intent settles (default 12)
  startBlock: 123456,  // first block to scan; set near intent creation on a real chain
  onEvent: (e) => {},  // optional; events also fire on the watcher (EventEmitter)
});
watcher.watch(intent);           // created intents are submitted; re-watch is a no-op
await watcher.pollOnce();        // deterministic single poll (preferred in tests)
watcher.start(12_000);           // or poll on an interval; watcher.stop() to halt
watcher.getState(intent.id);     // { status, intent, transfer, confirmations, ... }
watcher.reconcileReport();       // reconcile() over settled transfers
watcher.reconcileReport({ includeUnsettled: true }); // + duplicates/unexpected
```

The RPC adapter is two async methods; adapters wrap a real chain (e.g.
`eth_getLogs` Transfer logs) and tests inject a mock:

```js
rpc = {
  getBlockNumber: async () => 123460,
  getTransfers: async ({ fromBlock, toBlock }) => [
    { txHash, logIndex, blockNumber, blockHash, amount /* decimal string */,
      asset, recipient, reference?, chain?, from?, timestamp? },
  ],
};
```

Behaviour:

- **Matching** — by `reference` when both sides carry one (amount/asset/recipient must still agree exactly in minor units, otherwise a `mismatch` event fires and nothing settles), otherwise by exact amount + asset + recipient (hex recipients compare case-insensitively). A transfer settles at most one intent: the earliest watched match.
- **States** — per intent: `watching → seen → settled | expired`. Events: `seen`, `confirmation`, `settled`, `reorged`, `expired`, `mismatch`, `poll_error`.
- **Reorgs** — each poll re-scans from the earliest unfinalized sighting. If a seen transfer disappears or its `blockHash` changes before finality, the pending settlement rolls back to `watching`, a `reorged` event fires, and the intent can settle again on the new fork. Settled transfers are final and never rolled back.
- **Idempotency** — transfers are keyed by `txHash:logIndex`; duplicate or re-scanned delivery settles an intent at most once.
- **Expiry** — an intent with no final transfer by `expiresAt` expires. A transfer that landed before expiry (per its `timestamp`) still settles if finality is only observed afterwards.
- **Range chunking** — `getTransfers` is called in chunks of at most `maxBlockRange` blocks (default 2000), since hosted RPC providers cap `eth_getLogs` ranges/results.

Confirmation depth is a policy choice, not a guarantee: 12 is a common
Ethereum default, but true finality on Ethereum is the `finalized` block tag
(~2 epochs). See `docs/research/2026-12-31-settlement-watching.md`.
