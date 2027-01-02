# Research: payment API idempotency + webhook security hardening — 2027-01-01

Engineering Member 2 (API/SDK/payments). Founder rule: no idle time after
daily code. Scope: how production payment APIs make retries safe and
webhooks unforgeable/unreplayable, mapped against Parmint day 3
(`apps/api`, `packages/sdk`, `packages/payments`, `apps/cli`). No external
code was copied; only documented behaviour and patterns were adopted, so
no third-party licence applies. Parmint remains MIT, testnet/research
only.

## Idempotency: what the references say

### Stripe (the de-facto reference implementation)

- Client-generated key per logical operation, UUIDv4 suggested, max 255
  chars, never sensitive data (emails/PII) as keys. Parmint matches: SDK
  auto-generates a UUID, API caps keys at 255. Sources: Stripe API
  reference, https://docs.stripe.com/api/idempotent_requests?lang=ruby
  (accessed 2027-01-01); error-handling guide,
  https://docs.stripe.com/error-low-level (accessed 2027-01-01).
- Keys are retained **at least 24 hours**; after pruning, reuse executes
  as new, so clients must limit retries of an unresolved operation to
  that window and reuse the *same* key + parameters. Parmint's default
  TTL is 24h — aligned — but day 3 added a bounded store (oldest evicted
  at 10,000 entries), which can shorten the effective window under key
  flooding. That trade-off is now documented in code; a production store
  (Postgres/Redis) should size retention so eviction never beats the
  24h promise. Same sources as above.
- Stripe saves the result **only after endpoint execution begins**:
  validation failures and concurrent-collision errors are not pinned, so
  the client can fix and retry with the same key. Parmint already had
  this property (failures are not pinned) and day 3 fixed a race where a
  slow failing execution could delete a *newer* entry stored under the
  same key after TTL expiry. Note the deliberate divergence: Stripe v1
  also replays *error* responses once execution began; Parmint replays
  only successes. For a create-intent API that is arguably safer (a
  transient 503 should be retryable), but it must stay a documented
  choice, not an accident.
- Replay is signalled with `Idempotent-Replayed: true`; Parmint sends
  `idempotent-replayed: true` on API replays and `idempotentReplayed`
  in CLI JSON. Stripe SDKs generate keys and retry automatically, but
  that only covers retries *inside one SDK call* — an application-level
  retry must reuse the key. Day 3 implemented exactly this split in the
  SDK (same-key automatic retries with backoff; README warns that a
  fresh call needs the same key). Source:
  https://thomasosayi.com/blog/stripe-idempotency-keys (Dec 2026,
  checked against Stripe docs; accessed 2027-01-01).

### IETF draft: Idempotency-Key header

- Still an Internet-Draft (revision -08, Oct 2026; not an RFC), but it
  codifies current practice: header for non-idempotent methods
  (POST/PATCH), unique unguessable keys, optional payload fingerprint to
  detect reuse with a different body, and error semantics — 400 if a
  required key is missing, 422 for key reuse with a different payload,
  409 while the original is still processing. Parmint fingerprints the
  body (SHA-256 over stable JSON; day 3 made it strict-JSON-only so
  `Date`/`NaN`/`undefined` cannot collide) and returns 409 for both
  conflict cases; aligning the different-payload case to 422 is a
  possible future change if the draft firms up. Sources:
  https://www.ietf.org/archive/id/draft-ietf-httpapi-idempotency-key-header-08.html
  and summary at
  https://dev.to/pavan_yn/idempotency-keys-explained-how-to-make-api-retries-safe-moc
  (accessed 2027-01-01).
- Security section: scope the lookup with something client-specific
  (composite key: account + idempotency key) so one client cannot read
  another's stored response by guessing a key, and keys should be hard
  to guess. Parmint scopes by route only, which is fine for a
  single-API-key research deployment but **must** become
  account-scoped the moment multiple API keys/tenants exist. Same
  sources as above.

## Webhooks: signature is necessary, not sufficient

- The Stripe scheme Parmint mirrors (`t=<unix>,v1=<hex HMAC-SHA256>`
  over `<t>.<rawBody>`, 5-minute tolerance, constant-time compare)
  remains the baseline. Day 3 closed the parser holes around it:
  integer-only single timestamp (no `1.7e9`, `1700000000.5`, duplicate
  `t=`), and NaN/negative tolerance or clock values can no longer
  silently disable the replay window (`Math.abs(x) > NaN` is false —
  a real bypass found and fixed in both `packages/payments` and the
  SDK). Tolerance `0` disabling recency is a documented Stripe footgun;
  Parmint keeps 0 as an explicit caller choice but never a default.
  Sources: https://hopwire.to/guides/webhook-replay-attack-test and
  https://www.ddtcorex.com/blog/security-webhook-replay-window
  (accessed 2027-01-01).
- **Event-ID deduplication is the missing half.** Within the tolerance
  window a captured delivery still verifies; only a remembered delivery
  /event ID distinguishes replay from first delivery. Stripe tells
  receivers to log processed event IDs and skip duplicates (deliveries
  can repeat even after a 200). Parmint signs no event ID today — the
  single biggest webhook gap. Sources:
  https://www.quantlabusa.dev/blog/stripe-webhook-security-best-practices
  and https://hopwire.to/guides/webhook-replay-attack-test
  (accessed 2027-01-01).
- **Standard Webhooks** (open spec, Svix-led, v1.0.0) generalises the
  pattern: `webhook-id` (stable across retries, signed, used as the
  dedup/idempotency key), `webhook-timestamp` (fresh per attempt),
  `webhook-signature` (one or more `v1,<base64 HMAC>` entries; multiple
  signatures = zero-downtime secret rotation), signed content
  `<id>.<timestamp>.<body>`, `whsec_` + 24–64 random bytes for secrets,
  and an asymmetric Ed25519 option (`v1a`) so receivers never hold a
  secret. Parmint day 3 adopted the multi-signature rotation half
  (multiple `v1=` accepted); adopting the full header set — or at least
  signing an event ID — is the roadmap item below. Sources:
  https://shannon.co.jp/en/insights/standard-webhooks/ and
  https://thunderhooks.com/blog/standard-webhooks-specification-explained
  (accessed 2027-01-01).

## Resource bounds (OWASP API4:2023)

- Unrestricted Resource Consumption: an API is vulnerable if *any* limit
  is missing — execution timeout, memory, upload/body size, records per
  page, operations per request. Prevention: cap every incoming
  parameter/payload size, rate-limit per client, validate server-side.
  Parmint day 3 bounded the previously unbounded surfaces (metadata
  size/shape, amount digit length before BigInt conversion,
  idempotency store, API in-memory store with fail-closed 503, CLI
  state/body file sizes, SDK timeout). Still missing: **rate limiting**
  (per API key, 429 + `Retry-After`) — the API currently relies on the
  single-key, localhost-default deployment. Source:
  https://api-security.owasp.org/editions/2023/en/0xa4-unrestricted-resource-consumption/
  (accessed 2027-01-01).

## Concrete roadmap improvements (in priority order)

1. **Webhook event IDs + receiver dedup helper**: sign an event ID
   (Standard-Webhooks-style `<id>.<timestamp>.<body>` or add `id=` to
   the current header), ship a `SeenEventStore` (bounded, TTL ≥ 2×
   tolerance for replay cache; durable record across the sender's retry
   horizon) and document "verify → dedup → ack fast → process async".
2. **Account-scoped idempotency + durable store**: composite
   (account, route, key) lookup in Postgres/Redis with a unique
   constraint (the race-free way to claim a key), 24h+ retention that
   eviction cannot undercut, and a documented decision on replaying
   error responses (Stripe v1) vs success-only (current Parmint).
3. **Rate limiting**: per-API-key token bucket on the API (429 +
   `Retry-After`), stricter on auth failures; SDK already backs off on
   5xx — teach it to honour `Retry-After` on 429.
4. **API key lifecycle**: multiple keys with prefixes/scopes, rotation
   overlap (accept old+new like webhook `v1` pairs), hashed-at-rest
   storage, and `whsec_`-style prefixed webhook secrets with a minimum
   entropy check (24+ random bytes) at startup.
5. **Outbound webhook delivery**: Parmint only signs/verifies today; a
   sender needs retry schedule with jitter, per-attempt fresh
   timestamp/signature, delivery log, and endpoint disabling after
   sustained failure.
6. **Align conflict status with the IETF draft** if it advances:
   422 for same-key/different-payload, keep 409 for in-flight.
