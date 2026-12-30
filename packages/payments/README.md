# @parmint/payments

Payments core for Parmint (testnet/research software, MIT).

- **Payment intents** — state machine `created → pending → settled | expired | failed`, pure transitions, expiry enforcement.
- **Invoices** — `open → paid | void`, paid only by a settled intent with matching amount/asset.
- **Idempotency** — `IdempotencyStore`: same key + same request replays the stored result; same key + different request conflicts; failures are not pinned; TTL expiry.
- **Webhooks** — HMAC-SHA256 signing (`t=<unix>,v1=<hex>` over `<t>.<body>`), constant-time verification, 5-minute replay window.
- **Reconciliation** — matches expected payments to observed transfers by reference, then by amount/asset/recipient; reports matched, mismatches, missing, unexpected, and duplicates.

Amounts are decimal strings (never floats), default scale 6. No keys, no funds, no network.
