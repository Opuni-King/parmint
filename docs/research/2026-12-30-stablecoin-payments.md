# Research: stablecoin payment infrastructure APIs — 2026-12-30

Engineering Member 2 (Payments). Founder rule: no idle time after daily code.
Scope: how Circle / Stripe / Bridge / BVNK design stablecoin payment APIs,
idempotency + webhook best practice, settlement confirmation / reorg handling,
and x402 agent payments — mapped against what Parmint shipped on day 1.

## What the platforms do

### Circle (Stablecoin Payins / Payouts, CPN)
- Payment intent is a first-class object bundling settlement currency, allowed
  chains, and a **deposit address Circle assigns asynchronously** — the create
  response has no address; you get it via webhook or polling. That delay is a
  security choice, not an accident.
- Two intent modes: **continuous** (long-lived address, no fixed amount,
  recurring/treasury; intent stays `active`, reconcile via the `payments`
  resource/webhook) and **transient** (single checkout, fixed amount, moves
  `created → pending → complete | expired | failed | refunded`, with a
  `paid | underpaid | overpaid` context on completion).
- Each settled transfer creates a separate **payment** object (refunds share
  the resource, discriminated by `type`); payment goes `pending → paid`, with
  a webhook at detection and another at settlement. Payload carries
  `transactionHash`, `fromAddresses`, `paymentIntentId`.
- Memo chains (Stellar/XRP/Hedera) add an `addressTag`; funds sent on the
  wrong chain are lost — chain is part of the payment instructions, loudly.
- Idempotency-Key required on mutations; webhooks signed (ECDSA,
  `X-Circle-Signature`, public key endpoint), subscriptions per event type.

### Bridge (Stripe) and BVNK (Mastercard)
- Full-stack: customers, wallets, virtual accounts (fiat in → auto-convert),
  liquidation/deposit addresses, transfers, issuance, cards. The API surface
  is orchestration across fiat rails + chains, not just token transfers.
- Bridge: `Idempotency-Key` **required on all POSTs**, 24h window, changed
  body = idempotency error, reuse after 24h = 422. Webhooks asymmetric-signed
  per endpoint (`X-Webhook-Signature: t=<ms>,v0=<base64>`), reject events
  older than ~10 min; transfer lifecycle events (created, in_review,
  funds_received, payment_submitted, payment_processed, returned); retries
  up to 72h exponential.
- BVNK: HMAC-SHA256 webhooks, retries up to 24h (some sources: up to 100
  attempts, 15-min max delay, 10s timeout); events for virtual-account
  credits, payouts, conversions, settlement; reconciliation reports
  (CSV/PDF/JSON) are a first-class product, not an afterthought.
- Stripe's own stablecoin acceptance settles USDC into the merchant's Stripe
  balance; webhooks mirror fiat (`payment_intent.succeeded` + crypto
  metadata). Lesson: reuse the fiat mental model, add chain fields.

### Idempotency + webhooks (Stripe pattern, industry default)
- Idempotency-Key on every POST; same key + same body replays the original
  response; same key + different body errors. 24h retention is the norm.
- Webhooks: at-least-once, unordered, retried with exponential backoff for
  up to ~3 days (Stripe live mode). Signature = HMAC-SHA256 over
  `<timestamp>.<raw body>`, 5-minute tolerance, verify on raw bytes, never
  re-serialised JSON. Each retry gets a fresh timestamp/signature.
- Receiver contract: verify → store event ID (unique constraint = dedupe) →
  2xx fast → process async; handlers idempotent (set state, don't increment);
  treat the event as a prompt to re-fetch current object state, don't trust
  arrival order. Event IDs / delivery IDs are the dedupe key.
- Secret rotation with overlap window (old + new secret both valid briefly)
  is expected by integrators.

### Settlement confirmation / reorg handling
- Never mark paid on mempool sighting or one unconfirmed block. Stages:
  `detected → confirming (k/N) → confirmed → finalized`, with `reverted /
  orphaned` as a real transition when a reorg drops the block.
- Confirmation policy is per-chain and per-value: e.g. Ethereum ~6 blocks to
  confirm, ~64 blocks (≈2 epochs, protocol finality) to finalize; L2s (Base/
  Optimism) ~2 blocks sequencer confirmation but that is soft finality —
  high-value should wait for L1 settlement; Solana confirmed vs finalized
  commitment levels (32 slots ≈ finalized in one provider's defaults).
- Re-check **block hashes**, not just heights, while counting confirmations;
  a deposit whose block disappears goes back to pending, one whose tx
  vanishes is orphaned and reversed. Provisional events may update internal
  state but must never trigger fulfilment/customer messages.
- Underpaid / overpaid / late / partial are normal states, with an explicit
  tolerance policy decided up front (e.g. filled within 1%).
- Every transition appends to an immutable reconciliation log:
  intent/invoice id, chain id, tx hash, log index, block number + hash,
  token, raw amount, quote snapshot. Periodic reconciliation job re-derives
  state from chain + log.

### x402 / agent payments
- Open protocol (Coinbase-originated, now x402 Foundation / Linux
  Foundation) reviving HTTP 402: server returns `402` + `PAYMENT-REQUIRED`
  header (base64 JSON: scheme, CAIP-2 network, amount in base units, asset
  contract, `payTo`); client retries with `PAYMENT-SIGNATURE`; server (via a
  **facilitator**) verifies (`/verify`, no movement) then settles (`/settle`,
  broadcasts, pays gas) and returns `PAYMENT-RESPONSE` receipt with tx hash.
- `exact` scheme on EVM = **EIP-3009 `transferWithAuthorization`**: payer
  signs an EIP-712 authorization (from/to/value/validAfter/validBefore/
  random 32-byte nonce); anyone can relay it once; payer needs no gas token,
  only the stablecoin; nonce consumed on-chain prevents replay. Permit2 is
  the fallback for tokens without EIP-3009 (costs a one-time `approve`).
  Solana uses partially-signed SPL `TransferChecked`.
- No accounts, no API keys, pay-per-request micropayments — this is the
  agent-commerce rail. Relevance to Parmint: our token contract currently
  lacks EIP-3009/EIP-2612, so Parmint-issued tokens couldn't be spent
  gaslessly or via x402. That's a contract-level gap worth a day-3 decision.

## What Parmint already matches (day 1)
- Payment-intent state machine with expiry enforcement; invoices paid only by
  settled intent with matching amount/asset.
- Idempotency: same key + same request replays, different request conflicts
  (409), failures not pinned, 24h TTL, concurrent duplicates share execution
  — matches Bridge/Stripe semantics.
- Webhooks: HMAC-SHA256 `t=<unix>,v1=<hex>` over `<t>.<body>`, constant-time
  verify, 5-min replay window — the Stripe shape exactly.
- Decimal-string amounts, bigint minor units, no floats; unknown fields
  rejected; API-key auth constant-time; JSON error envelope.
- Reconciliation matcher (reference-first, then amount/asset/recipient;
  matched/mismatch/missing/unexpected/duplicates + balanced flag).

## Gaps, ranked
1. **No settlement watcher** — nothing observes chain transfers and drives
   `pending → settled`; no confirmation counts, no reorg/orphan handling, no
   under/overpaid states. This is the core missing piece (day 2).
2. **No webhook dispatch** — we can sign/verify but never send: no event
   types, delivery IDs, retry/backoff, endpoint registration, secret
   rotation. Integrators can't build on us without it.
3. **Intent model too thin** — no continuous vs transient modes, no deposit
   address assignment (async or otherwise), no `amountPaid` accumulation for
   partial/multiple transfers, no payment objects separate from intents, no
   refunds, no `addressTag`/memo support, recipient is free-form (no address
   validation per chain).
4. **No persistence** — in-memory store; idempotency records and intents die
   on restart (a retry after restart double-creates). Needs a store
   interface with a durable implementation, even if day-2 is file/SQLite.
5. **Token contract lacks EIP-3009 + EIP-2612** — blocks gasless/agent
   payments (x402) for Parmint-issued tokens. (Contracts engineer to assess;
   adding authorization functions expands audit surface — decide explicitly.)
6. **No compliance state in payment flow** — platforms have `in_review` /
   `compliance_review` states and recipient screening/address book; our
   compliance package isn't wired into intents/payouts yet.
7. **No payouts side** — payins only; no registered recipients, no outbound
   transfer lifecycle, no returns. (Scope decision: probably post-v0.1.)
8. **No OpenAPI spec, sandbox simulation, or event replay** — every serious
   provider ships a sandbox that can simulate inbound transfers and webhook
   resend; our mock RPC (day 2) should double as the simulator.

## Concrete day-2 / day-3 changes proposed

### Day 2 — settlement watcher (priority)
Design: `packages/payments/src/watcher.js` + mock RPC, zero deps.
- **Chain adapter interface**: `getHead() → {height, hash}`,
  `getBlock(height) → {hash, parentHash}`, `getTransfers({fromHeight,
  toHeight}) → [{txHash, logIndex, chain, asset, from, to, amountRaw,
  blockHeight, blockHash, reference?}]`. Mock implementation scriptable in
  tests (emit blocks, transfers, reorgs); real JSON-RPC adapter later
  behind the same interface.
- **Confirmation policy per chain** (config, value-tiered):
  `{ ethereum: {confirm: 6, finalize: 64}, base: {confirm: 2, finalize: 64},
  solana: {confirm: 1, finalize: 32}, testnet: {confirm: 1, finalize: 3} }`
  — document that L2 "confirm" is sequencer soft-finality.
- **Observed-transfer ledger**: append-only records keyed by
  `(chain, txHash, logIndex)` — the natural idempotency key; re-observing
  the same transfer is a no-op. Each record: status
  `detected → confirming → confirmed → finalized | orphaned`, block hash
  re-checked every poll; if the canonical hash at that height changes →
  back to `detected`/pending; if tx absent from canonical chain past a
  grace window → `orphaned` + reversal event.
- **Intent matching**: match confirmed transfers to open intents by
  recipient + asset + chain (+ reference/memo if present); accumulate
  `amountPaid`; derive `paid | underpaid | overpaid` with explicit tolerance
  (default exact, configurable bps); only `confirmed` (not `detected`)
  transfers move an intent to settled; late payment after expiry →
  `settled_late` flag for manual refund, never silently accepted.
- **Events out**: watcher emits domain events (`payment.detected`,
  `payment.confirmed`, `payment.finalized`, `payment.orphaned`,
  `intent.settled`, `intent.underpaid`, …) into an outbox; webhook
  dispatcher (below) delivers them. Poll loop with cursor persistence
  (last processed height + hash) so restarts resume, not rescan.
- **Tests**: scripted mock chain — happy path confirm/finalize, reorg before
  confirmation (no settle), reorg after confirmation (orphan + reversal
  event), duplicate observation, under/overpaid, partial payments summing
  to full, wrong-chain/wrong-asset transfer ignored, restart from cursor.

### Day 2 — webhook dispatch
- Event envelope `{id, type, created, data}`; delivery ID header; sign with
  existing HMAC scheme; retry schedule (e.g. 5s, 30s, 5m, 30m, 2h, 8h, 24h)
  with jitter; 2xx = delivered, anything else retry; per-endpoint secret
  with rotation overlap (accept two secrets on verify); delivery log +
  manual resend function. Document receiver contract (dedupe on event ID,
  re-fetch object, don't trust order).

### Day 3 — hardening / model upgrades
- Intent modes (`transient` default; `continuous` with `amountPaid`
  accumulation + payment objects), `GET /v1/payments?paymentIntentId=`,
  address validation per chain on recipient, `addressTag` field.
- Durable store interface + JSON-file/SQLite implementation; idempotency
  records persisted; restart-safety test.
- OpenAPI 3 spec for the API; sandbox simulation endpoint
  (`POST /v1/simulate/transfer`, testnet-only, clearly gated) driving the
  mock watcher end-to-end in the demo.
- Decision doc: add EIP-3009/EIP-2612 to Stablecoin.sol or not (audit
  surface vs x402/gasless readiness); if yes, test vectors from EIP-3009.
- Wire compliance screening into intent creation + settlement
  (`in_review` state, fail-closed) using packages/compliance.

## Sources
- Circle — receive a stablecoin payin: https://developers.circle.com/cpn/stablecoin-payments/howtos/receive-stablecoin-payin
- Circle — how stablecoin payments work: https://developers.circle.com/cpn/stablecoin-payments/concepts/how-stablecoin-payments-work
- Circle — stablecoin payments overview: https://developers.circle.com/cpn/stablecoin-payments
- Circle — payins quickstart: https://developers.circle.com/cpn/managed-payments/quickstarts/receive-stablecoin-payins
- Stablecoin payment APIs compared (Bridge/BVNK/Stripe, Dec 2026): https://www.upshift.finance/blog/stablecoin-payout-apis
- Stablecoin rails data (auth, webhook signing, idempotency per provider): https://data.web3wagmi.com/stablecoin-rails
- Stablecoin webhooks compared (retry/signature/latency): https://eco.com/support/en/articles/15182330-stablecoin-webhooks-and-real-time-event-streaming-provider-integrations
- Bridge vs BVNK (2026): https://polynopsis.com/compare/bridge-vs-bvnk
- Stripe webhook idempotency guide: https://www.innovation-insight.com/blog/stripe-webhooks-idempotency
- Stripe webhook handling for production: https://sswn.dev/guides/stripe-webhooks
- Confirmations / reorg stages (StableOps): https://stableops.dev/en/docs/concepts/confirmations
- Crypto order paid handling — webhooks and reorgs: https://devplace.net/news/6cdab337596a-never-mark-a-crypto-order-paid-twice-confirmations-reorgs-and-out-of-order-webhooks
- x402 agent payments (Celo docs): https://docs.celo.org/build/agents/x402
- How x402 works (Laso): https://docs.laso.finance/guides/how-x402-works
- x402 explained (EIP-3009 exact scheme): https://proofofstock.com/articles/x402-explained-agent-pays-usdc
- EIP-3009 vs EIP-2612 vs Permit2: https://tomcn.uk/news/2026-10-20-eip-3009-vs-eip-2612-vs-permit2-gasless-usdc
