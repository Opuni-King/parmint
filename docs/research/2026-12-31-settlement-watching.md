# Settlement watching: confirmations, reorgs, finality, idempotent consumers

- **Date:** 2026-12-31 (Parmint day 2, Engineer 1 — settlement watcher)
- **Scope:** research behind `packages/payments/src/settlement.js`. Testnet/research
  only; nothing here authorises mainnet use. No external code was copied; sources
  were read for design facts only (licences noted where relevant).

## What was built today

`SettlementWatcher`: polls an injected RPC adapter (`getBlockNumber`,
`getTransfers({fromBlock, toBlock})`), matches transfers to payment intents by
reference (with exact amount/asset/recipient agreement) or by exact
amount+asset+recipient, settles only after a configurable confirmation depth
(default 12), rolls back to `watching` with a `reorged` event if a seen transfer
disappears or its block hash changes before finality, deduplicates delivery by
`txHash:logIndex`, chunks block ranges (`maxBlockRange`, default 2000), and
feeds settled transfers into the existing `reconcile()` matcher. 13 new tests
with a mock RPC cover the happy path, depth gating, both reorg shapes,
duplicates, amount mismatch, reconciliation, expiry, and chunking.

## Findings

### 1. Confirmation depth is a policy, not finality

- Ethereum finality is checkpoint-based: 12-second slots, 32-slot epochs, and a
  block is finalized only after two supermajority (≥2/3 stake) checkpoint votes,
  roughly two epochs (~13 minutes). Reverting a finalized block would require
  destroying at least 1/3 of staked ETH. Anything short of that — including
  "12 confirmations" — is a risk threshold, not a guarantee.
  (ethereum.org, Gasper: https://ethereum.org/developers/docs/consensus-mechanisms/pos/gasper/?utm_source=yellow.com — accessed 2026-12-31)
- Industry thresholds vary widely for the same asset/chain, which confirms this
  is policy: Circle credits USDC deposits after 12 confirmations on Ethereum
  (~3 minutes), while other venues wait for full finalization (~65+ blocks);
  Circle's own CCTP standard transfers wait ~65 confirmations on Ethereum/Base/
  Arbitrum. Per-chain (and per-asset) policy tables are the norm.
  (Circle docs, updated 2026-06-23: https://developers.circle.com/wallets/blockchain-confirmations;
  Circle Mint transfer guide, updated 2026-12-17: https://developers.circle.com/circle-mint/howtos/transfer-on-chain;
  comparison read 2026-12-31: https://tomcn.uk/news/2026-11-22-usdc-deposit-confirmations-blockchain-finality-by-chain)
- **Applied today:** default depth 12 (matching Circle's Ethereum deposit
  threshold) but configurable per watcher, and documented as policy.
- **Day 3:** support a `finalized`-tag mode in the RPC adapter interface
  (`getFinalizedBlockNumber()`) so settlement can anchor to protocol finality
  instead of a count, plus a per-chain policy table (L2s: sequencer head ≠ L1
  finality — Base/Arbitrum finality follows Ethereum, ~15–20 min, even though
  blocks arrive sub-second).

### 2. Polling never announces a reorg — you must notice disappearance

- In log subscriptions/filters, a reorged-out log is re-sent with
  `removed: true`. Plain `eth_getLogs` polling has no memory: it answers from
  the current canonical chain, so removed logs simply stop being returned and
  the consumer must detect the disappearance itself. The robust detector is
  block identity (number + hash, ideally parent hash), not block number alone:
  a different hash at a known height means the chain you saw was replaced.
  (Infura eth_getLogs reference: https://docs.infura.io/reference/ethereum/json-rpc-methods/eth_getlogs/;
  guide updated 2026-12-12: https://trinkkripto.io/guides/ethereum-reorgs-removed-logs;
  reorg handling overview, Dec 2026: https://www.toprpc.com/blog/handle-chain-reorgs-in-an-evm-indexer — all accessed 2026-12-31)
- Mature indexers (e.g. Ponder, MIT-licensed — read for design only, no code
  copied) keep a rollback log within a configured `reorgWindow`, roll back to
  the common ancestor, replay the new canonical chain, and *error* rather than
  continue if a reorg crosses the finalized boundary.
  (Ponder docs, updated 2026-11-16: https://ponder.sh/docs/indexing/overview and
  https://github.com/ponder-sh/ponder/blob/main/docs/pages/docs/indexing/overview.mdx — accessed 2026-12-31)
- **Applied today:** every poll re-scans from the earliest unfinalized sighting;
  disappearance or `blockHash` change ⇒ rollback to `watching` + `reorged`
  event; settled transfers are never rolled back.
- **Day 3:** (a) track parent hashes / common-ancestor walk for multi-block
  reorgs instead of per-transfer disappearance; (b) treat a reorg deeper than
  the confirmation depth (i.e. touching a settled intent) as a hard error/alert
  like Ponder's finalized-boundary rule, rather than silently retaining the
  settlement; (c) expose a `removed: true` ingestion path for subscription-based
  adapters.

### 3. Idempotent consumption: stable key, atomic claim, durable store

- At-least-once delivery is the realistic assumption; "exactly once" only exists
  as consumer-side processing. The dedup key must be derived from the event
  itself and stable across redelivery — for chain logs that is naturally
  `txHash:logIndex` (plus chain id in a multi-chain system). Check-then-act
  dedup fails under concurrency; the claim and the side effect must commit
  atomically (inbox table with a unique constraint in the same transaction as
  the business write). An in-memory set forgets on restart, exactly when
  redelivery is likeliest.
  (Azure Architecture Center, idempotent consumer pattern:
  https://learn.microsoft.com/mt-mt/azure/architecture/patterns/idempotent-consumer;
  https://vabs.github.io/2026/06/14/idempotent-consumers-in-event-streams/ — accessed 2026-12-31)
- **Applied today:** in-memory dedup by `txHash:logIndex`; re-delivery and
  re-scans settle at most once; a second *distinct* transfer for a settled
  intent surfaces as a reconciliation `duplicate` instead of double-settling.
- **Day 3:** persistence is the gap — watcher state (cursor, seen/settled keys,
  intent states) must survive restart, with the settled-key claim stored
  atomically alongside the intent transition, and crash recovery that re-scans
  the unfinalized window (Ponder rolls back its whole reorg window on restart).
  Also add chain id to the dedup key before any multi-chain use.

### 4. Log indexing limits shape the adapter

- Hosted RPC providers cap `eth_getLogs` by block range and/or result count
  (e.g. Infura: 10,000 results, 10s query cap; free tiers elsewhere as low as
  5–10 blocks). There is no single standard limit, and a rejected range returns
  an error, not partial results — so chunking (ideally adaptive: halve on
  range errors, grow on success) belongs in the adapter/watcher, and filters
  should be as narrow as possible (token address + Transfer topic + recipient).
  (Infura reference above; provider comparison, 2026-12-22:
  https://www.toprpc.com/blog/eth-getlogs-block-range-limit-by-provider;
  chunking write-up: https://blazed.sh/blog/posts/eth-getlogs-block-range-limit — accessed 2026-12-31)
- **Applied today:** fixed-size chunking via `maxBlockRange` (default 2000).
- **Day 3:** adaptive chunk sizing on range/result-cap errors with bounded
  retries and backoff; document the narrow-filter requirement for real
  adapters; consider `blockHash`-scoped queries (EIP-234) for re-checking a
  specific block during reorg handling.

### 5. Smaller points

- **Expiry vs finality race:** a payment can land before an intent expires but
  reach depth afterwards. Applied today: settle as of block `timestamp` when it
  precedes expiry; otherwise expire. Day 3: decide/document this as explicit
  product policy (some processors use inclusion time, some finality time).
- **Reference/memo matching is fragile on plain ERC-20 transfers** (no memo
  field); production systems use unique deposit addresses or amount-tagging.
  Our reference path suits chains/contracts that carry a reference; the
  amount+recipient path can misattribute when two intents share amount and
  recipient (today: earliest watched wins, deterministically). Day 3: warn or
  require unique references/addresses when ambiguity is possible.
- **Amount exactness:** minor-unit `BigInt` comparison only; float amounts from
  an adapter are rejected outright. Keep this invariant in any real adapter
  (decode `uint256` to decimal string, never via `Number`).

## Day 3 backlog (concrete)

1. `finalized`-tag settlement mode + per-chain confirmation policy table.
2. Parent-hash/common-ancestor reorg walk; hard error on reorg past settled depth.
3. Durable watcher state + atomic settled-key claim + crash-recovery re-scan;
   chain-scoped dedup keys.
4. Adaptive `eth_getLogs` chunking with backoff in a reference EVM adapter
   (testnet only), narrow filters, `removed: true` subscription path.
5. Ambiguity guard for amount-only matching; documented expiry/finality policy.
