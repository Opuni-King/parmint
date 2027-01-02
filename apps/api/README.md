# @parmint/api

Dependency-free Node 20+ payments API (`node:http` only). In-memory store —
testnet/research only; data does not survive restarts.

Run: `PARMINT_API_KEY=<secret> node src/server.js` (refuses to start without a key).

| Route | Auth | Notes |
|---|---|---|
| `GET /health` | none | status/version/time |
| `POST /v1/payment-intents` | API key | body: `amount` (decimal string), `asset`, `chain`, `recipient`, optional `description`, `reference`, `metadata`, `expiresInSeconds`. Send `Idempotency-Key` for safe retries (replay returns 200 + `idempotent-replayed: true`; same key with a different body is 409). |
| `GET /v1/payment-intents/:id` | API key | lazily expires intents past `expiresAt` |
| `POST /v1/invoices` | API key | body: `amount`, `asset`, `customer`, optional `description`, `dueAt`, `metadata`; idempotency supported |

Auth: `Authorization: Bearer <key>` or `x-api-key`, compared in constant time.
Errors: `{ "error": { "code", "message" } }` with 400/401/404/405/409/413/415/503 as appropriate. POST bodies must be `application/json` (415 otherwise); the bounded in-memory store fails closed with 503 `store_full` instead of growing without limit.
Unknown body fields are rejected. No endpoint accepts keys or seed phrases.
