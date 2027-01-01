# @parmint/cli

Dependency-free command-line interface for Parmint (Node.js ≥ 20, ESM).
**Testnet/research only** — unaudited, no real funds, no network by default.

The SDK (`@parmint/sdk`) is an HTTP client for a running `apps/api`, so this
CLI uses the in-process packages directly (`packages/core`, `payments`,
`reserves`, `compliance`) via monorepo-relative imports, the same
zero-install convention as `apps/api`. Nothing to install.

## Run it

From the repo root:

```bash
node apps/cli/src/cli.js --help
node apps/cli/src/cli.js demo

# or, once workspaces are installed/linked, via the bin entry:
parmint demo
```

## Commands

| Command | What it does |
|---|---|
| `parmint demo [--json]` | End-to-end scenario from `examples/demo`: compliance → mint → invoice → intent → settle → pay → proof of reserves → webhook → reconciliation |
| `parmint invoice create\|list\|show\|pay` | Invoices (`create --amount 25.50 --asset PUSD --customer "Acme Ltd"`) |
| `parmint intent create\|list\|show\|settle` | Payment intents; `settle` is a **simulated** settlement (no chain contacted) |
| `parmint reserves verify --account id:100.00 [--account …] --reserves 400.00 [--prove id]` | Liabilities sum-tree, coverage check, optional inclusion proof |
| `parmint ledger scenario` | Mint/transfer/freeze walkthrough on the core ledger |
| `parmint compliance check --account id --amount 500.00 [--per-tx …] [--frozen a,b]` | Rules-engine evaluation (stub screening — not sanctions/AML screening) |
| `parmint webhook verify --body … --signature 't=…,v1=…'` | Verify a signed webhook; secret from `PARMINT_WEBHOOK_SECRET` env only |

Run `parmint <command> --help` for full options.

## State and idempotency

Invoice/intent commands are **in-memory per invocation** unless you pass
`--state <file>`, which persists invoices, intents, and idempotency records
to a JSON file (written atomically, mode `0600`, never containing secrets):

```bash
parmint invoice create --amount 25.50 --asset PUSD --customer "Acme Ltd" \
  --state ./parmint-state.json --idempotency-key invoice-acme-001
parmint invoice list --state ./parmint-state.json
```

Mutating commands accept `--idempotency-key <key>`: same key + same request
replays the original result (JSON output gains `"idempotentReplayed": true`)
instead of creating a duplicate; same key + different request is an error.
This mirrors the API's `Idempotency-Key` semantics so scripts can retry
safely. If you don't supply a key, each invocation creates a new object —
supply one whenever a retry is possible.

## Output and exit codes

Human-readable output by default; `--json` on any command prints JSON to
stdout (notes/warnings always go to stderr, so stdout stays parseable).
Amounts are decimal strings (`25.50`), never floats.

| Exit code | Meaning |
|---|---|
| 0 | Success (compliance: allow; reserves: covered, proof valid) |
| 1 | Runtime/validation error; reserves not covered; webhook invalid |
| 2 | Usage error (unknown command/flag, missing required option) |
| 3 | Compliance: review |
| 4 | Compliance: block |

## Secrets

No command accepts a secret as a flag (flags leak into shell history and
process lists). `webhook verify` reads `PARMINT_WEBHOOK_SECRET` from the
environment. State files contain no secrets; still, treat them as local
development data.

## Tests

```bash
node --test apps/cli/test
```

`run(argv, io)` is exported from `src/cli.js` for embedding/testing; `io`
can inject `stdout`, `stderr`, `env`, and `now`.
