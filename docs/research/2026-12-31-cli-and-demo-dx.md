# Research: CLI & demo developer experience — 2026-12-31

Engineering Member 2 (CLI + demo). Founder rule: no idle time after daily code.
Scope: how stablecoin/payment platforms design CLIs, sandboxes/faucets,
webhook testing, and example apps — mapped against what Parmint shipped on
day 2 (`apps/cli`, `examples/demo`). No external code was copied; only
patterns were adopted. Licence note: patterns/ideas are not code, and where
a source's licence matters it is noted below; Parmint remains MIT.

## What the platforms do

### Stripe CLI: the webhook-testing gold standard

- `stripe listen --forward-to localhost:4242/webhook` opens a direct
  connection from the developer's machine to Stripe and forwards events to a
  local handler — no public URL, no tunnel account. It prints a `whsec_`
  signing secret that is stable across restarts of `listen`, so it can live
  in `.env` once. Since CLI 1.51.0 (Sep 2026) forwarding requires an
  explicit event selection (`--events`, `--all-snapshot`, or `--all-thin`);
  the old forward-everything default now errors — a good example of making
  the noisy/dangerous default opt-in. Sources: Stripe CLI reference,
  https://docs.stripe.com/cli (accessed 2026-12-31); walkthrough,
  https://on.dev/blog/test-stripe-webhooks-without-ngrok/ (updated Dec 2026).
- `stripe trigger <event>` creates real test-mode objects to cause the event
  (triggering `payment_intent.succeeded` also fires `payment_intent.created`),
  and `stripe events resend <id>` replays a captured event. Lesson: a CLI
  for a payments API is mostly a *testing instrument* — trigger, listen,
  resend — not just CRUD wrappers. Source: https://docs.stripe.com/cli.
- Sample apps are scaffolded from the CLI itself (`stripe samples create
  accept-a-payment`), which can write test keys into the sample's `.env`
  after `stripe login`. Samples ship `.env.example`, per-language CI, and
  are kept from rotting by scheduled testing. Sources:
  https://github.com/stripe-samples/link (accessed 2026-12-31);
  https://www.studio1hq.com/blog/sample-apps-for-developer-tools (Dec 2026),
  which notes Stripe's accept-a-payment sample is MIT-licensed.

### Circle: sandbox parity, environment-bound keys, faucets

- Sandbox mirrors production endpoints (`api-sandbox.circle.com` vs
  `api.circle.com`); moving to production is: swap base URL, swap keys,
  optionally IP-allowlist, expect longer settlement and real fees. Keys are
  bound to one environment (`TEST_API_KEY:` vs `LIVE_API_KEY:` prefixes), so
  a test key cannot accidentally move real funds. Sandbox grants all
  endpoints, which hides production authorisation/compliance blockers until
  launch — a known trap. Sources (accessed 2026-12-31):
  https://developers.circle.com/circle-mint/references/sandbox-and-testing
  (updated 2026-09-21), https://developers.circle.com/api-reference/keys
  (updated 2026-11-11).
- Faucets are rate-limited drips, not infinite money: Circle's public faucet
  sends 20 testnet USDC per address per chain every 2 hours, no account,
  across ~38 test networks (as read 2026-11-30); it does not send gas
  tokens, so developers still need each network's native faucet. A real
  faucet asks only for an address — anything asking for a seed phrase is a
  scam, and docs should say so. Source:
  https://www.mexc.co/learn/article/usdc-faucet-how-to-get-free-testnet-usdc-across-multiple-networks/1
- Circle's own sample apps carry loud environment warnings: in the onramp
  demo, *removing* the sandbox env vars silently falls back to production
  mainnet endpoints where purchases move real money. That is the anti-pattern
  to avoid: the safe environment must be the default that cannot be lost by
  deleting configuration. Source: circlefin/onramp-kit-demo README via
  GitHub search (accessed 2026-12-31).
- Sample-app shape: a guided linear flow ("create → fund → rebalance →
  unify → pay"), explicitly "a reference architecture you can run, inspect,
  and extend", testnet-only disclaimers in the README. Source:
  https://www.circle.com/blog/build-a-multichain-treasury-system-on-arc
  (accessed 2026-12-31).

### CLI conventions (clig.dev) and idempotency in CLIs

- The Command Line Interface Guidelines: human-readable output by default,
  `--json` for machine-readable output, primary output to stdout and
  messaging to stderr, exit 0 on success and non-zero codes mapped to the
  important failure modes, examples first in help. Source: https://clig.dev/
  (accessed 2026-12-31).
- Idempotency for CLIs: mutating commands should accept
  `--idempotency-key`, report their effect (`created`/`replayed`/`noop`) in
  output so a retry can tell what happened, and offer `--dry-run`. Keys name
  one logical operation, are chosen by the caller (deterministic from the
  operation, not from the clock), and a repeat with the same key + same
  request replays the original result while same key + different request
  conflicts. Sources (accessed 2026-12-31):
  https://cli-agent-spec.github.io/challenges/02-critical-execution-and-reliability/12-critical-idempotency/;
  https://www.python-cli-toolcraft.com/modern-python-cli-frameworks-architecture/designing-cli-interfaces-and-conventions/designing-idempotent-commands/
  (updated 2026-10-02); https://www.spectralcore.com/sqlflow/docs/cli/idempotency-keys-and-ci-cd
- Webhook testing beyond a provider CLI: webhook.site for instant payload
  inspection (no signup, URLs expire), ngrok for tunnelling to localhost
  with request replay, Hookdeck CLI for webhook-specific forwarding/replay
  and a path to a production gateway. Inspector URLs that always return 200
  hide sender retry/backoff behaviour — test against your real handler
  before launch. Sources (accessed 2026-12-31):
  https://webhooks.sh/alternatives/best-webhook-testing-tools;
  https://pinggy.io/blog/best_webhook_testing_tools_for_local_development/

## Applied in Parmint day 2

- `--json` on every command; notes/warnings to stderr so stdout stays
  parseable; documented exit codes (0 ok, 1 error/not-covered/invalid,
  2 usage, 3 compliance review, 4 compliance block) per clig.dev.
- `--idempotency-key` on `invoice create` / `intent create`, mirroring the
  API's semantics: same key + same request replays the original object with
  `"idempotentReplayed": true` in JSON (the effect marker the CLI research
  recommends); same key + different request is a conflict error.
- Secrets never accepted as flags: `webhook verify` reads
  `PARMINT_WEBHOOK_SECRET` from the environment only.
- Safe-by-default environment: there is no live mode to fall into; demo,
  ledger scenario, and simulated settlement are labelled testnet/research
  in output, and state is in-memory unless `--state <file>` is explicit.
- Demo as a guided linear flow with self-assertions (doubles as a smoke
  test), an `examples/` index README, and per-example README — the
  Stripe/Circle sample shape, minus accounts/keys/network.

## Concrete improvements for day 3 (and later)

1. **`parmint webhook trigger` / `listen` (local simulator):** sign and POST
   a fixture event to a local handler URL, and replay a captured event —
   the Stripe CLI pattern, feasible offline against `apps/api`. Include a
   `--print-secret`-style helper that generates a local dev secret into
   `.env` (never committed).
2. **`parmint faucet` (simulated drip):** mint test PUSD into the local
   ledger/state with a per-account rate limit, teaching the faucet mental
   model (address only, never keys) without any network.
3. **`--dry-run` + `effect` field** on all mutating commands, and TTL/pruning
   for idempotency records in the state file (API store already expires at
   24h; CLI state currently keeps records forever).
4. **API mode:** `--api-url` + `PARMINT_API_KEY` env to drive a running
   `apps/api` through `@parmint/sdk`, with the environment (testnet) shown
   in every output header — Circle's environment-bound-key lesson.
5. **`.env.example`** at repo root documenting every env var the CLI/API/SDK
   read, with placeholder values only (Stripe samples pattern).
6. **Shell completions** (`parmint completions bash|zsh`) and `--plain`
   tabular output for `list` commands (clig.dev), plus `NO_COLOR`/TTY
   handling if colour is ever added (currently none — deliberate).
7. **State-file locking** so two concurrent CLI invocations cannot clobber
   each other's writes (atomic rename already prevents torn files; locking
   prevents lost updates).
8. **CI-rot protection for examples:** run `node examples/demo/demo.js` in
   CI on every push (already covered by CLI tests; make it explicit in the
   workflow) — samples that are not executed rot silently.
