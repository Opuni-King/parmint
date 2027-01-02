#!/usr/bin/env node
// @parmint/cli — dependency-free ESM CLI (Node >= 20).
//
// TESTNET / RESEARCH ONLY. No network by default, no keys or secrets are
// accepted as flags or stored anywhere. The SDK (@parmint/sdk) is an HTTP
// client for a running apps/api instance, so this CLI deliberately uses the
// in-process packages directly (core / payments / reserves / compliance)
// via monorepo-relative imports — the same zero-install convention as
// apps/api. A future `--api-url` mode can wrap the SDK once there is a
// deployed API to talk to.
//
// State: invoice/intent commands are in-memory per invocation unless
// `--state <file>` is given, in which case invoices, intents, and
// idempotency records persist to that JSON file (never secrets). The demo
// and ledger scenario are always self-contained and persist nothing.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { StablecoinLedger, LedgerError, parseAmount, formatAmount }
  from '../../../packages/core/src/index.js';
import {
  createInvoice, createPaymentIntent, transitionIntent, payInvoice, expireIfDue,
  fingerprint, verifyWebhook, PaymentError,
} from '../../../packages/payments/src/index.js';
import { buildLiabilitiesTree, verifyProof, checkCoverage }
  from '../../../packages/reserves/src/index.js';
import { createComplianceEngine, createStubScreeningProvider }
  from '../../../packages/compliance/src/index.js';
import { runDemo, DEMO_BANNER } from '../../../examples/demo/demo.js';

export const VERSION = '0.1.0';

// Exit codes: 0 ok · 1 runtime/validation error (or reserves not covered,
// webhook invalid) · 2 usage error · 3 compliance review · 4 compliance block.
export const EXIT = { ok: 0, error: 1, usage: 2, review: 3, block: 4 };

class UsageError extends Error {}

const HELP = `parmint ${VERSION} — Parmint CLI (testnet/research only, unaudited, no real funds)

Usage: parmint <command> [options]

Commands:
  demo                        Run the end-to-end scenario (mint -> invoice ->
                              intent -> settle -> proof of reserves)
  invoice create              Create an invoice
  invoice list                List invoices in state
  invoice show <id>           Show one invoice
  invoice pay <id> --intent <intent-id>
                              Pay an open invoice with a settled intent
  intent create               Create a payment intent
  intent list                 List payment intents in state
  intent show <id>            Show one payment intent
  intent settle <id>          Simulate settlement (created -> pending -> settled)
  reserves verify             Build a liabilities sum-tree, check coverage,
                              optionally verify an inclusion proof
  ledger scenario             Mint/transfer/freeze walkthrough on the core ledger
  compliance check            Evaluate a transaction against the rules engine
  webhook verify              Verify a signed webhook (secret from env only)

Global options:
  --json                      Machine-readable JSON output (stdout)
  --state <file>              invoice/intent only: persist invoices/intents/
                              idempotency to a JSON file (default: in-memory)
  --help, -h                  Show this help (or per-command help)
  --version                   Print version

Examples:
  parmint demo
  parmint invoice create --amount 25.50 --asset PUSD --customer "Acme Ltd" --state ./parmint-state.json
  parmint intent create --amount 25.50 --asset PUSD --chain base --recipient acct-merchant --state ./parmint-state.json
  parmint reserves verify --account acct-a:100.00 --account acct-b:250.50 --reserves 400.00 --prove acct-a
  parmint compliance check --account acct-a --amount 500.00 --per-tx 1000.00
  PARMINT_WEBHOOK_SECRET=... parmint webhook verify --body '{"type":"x"}' --signature 't=...,v1=...'

Notes:
  Amounts are decimal strings (e.g. 25.50), never floats. Mutating commands
  accept --idempotency-key <key>: same key + same request replays the
  original result instead of creating a duplicate; same key + different
  request is an error. Secrets are never accepted as flags.
  Run "parmint <command> --help" for command options.
`;

const COMMAND_HELP = {
  demo: `Usage: parmint demo [--json]
Runs the self-contained end-to-end scenario from examples/demo. Persists nothing.`,
  invoice: `Usage: parmint invoice <create|list|show|pay> [options]
  create --amount <decimal> --asset <PUSD> --customer <name>
         [--description <text>] [--due-at <ISO timestamp>] [--idempotency-key <key>]
  list
  show <id>
  pay <id> --intent <intent-id> [--idempotency-key <key>]
Add --state <file> to persist across invocations, --json for JSON output.`,
  intent: `Usage: parmint intent <create|list|show|settle> [options]
  create --amount <decimal> --asset <PUSD> --chain <slug> --recipient <address>
         [--description <text>] [--reference <ref>] [--expires-in-seconds <n>]
         [--idempotency-key <key>]
  list
  show <id>
  settle <id> [--idempotency-key <key>]
                 Simulated settlement for testnet/research; no chain is contacted.
Add --state <file> to persist across invocations, --json for JSON output.`,
  reserves: `Usage: parmint reserves verify --account <id:decimal> [--account ...]
         --reserves <decimal> [--prove <account-id>] [--json]
Amounts are decimal strings converted to 6-decimal base units. Exit code is
0 only if reserves cover liabilities (and the proof verifies, if requested).
A sum-tree proves liabilities were committed consistently; it does not prove
reserves exist — that needs independent attestation/audit.`,
  ledger: `Usage: parmint ledger scenario [--json]
Mint, transfer, freeze, and a rejected frozen transfer on the core ledger
(JS mirror of Stablecoin.sol). Self-contained; persists nothing.`,
  compliance: `Usage: parmint compliance check --account <id> --amount <decimal>
         [--counterparty <id>] [--direction mint|redeem|transfer]
         [--per-tx <decimal>] [--daily-limit <decimal>] [--daily-volume <decimal>]
         [--frozen <id,id,...>] [--block <id,id,...>] [--json]
Exit codes: 0 allow, 3 review, 4 block. Uses the stub screening provider —
deterministic test scaffolding, NOT sanctions/AML screening.`,
  webhook: `Usage: parmint webhook verify (--body <raw> | --body-file <file>)
         --signature 't=<unix>,v1=<hex>' [--tolerance-seconds <n>] [--json]
The secret is read from PARMINT_WEBHOOK_SECRET only (never a flag, so it
stays out of shell history and process lists). Pass the RAW body bytes.`,
};

// ---------------------------------------------------------------- arg parse

const BOOLEAN_FLAGS = new Set(['json', 'help', 'version']);
const REPEATABLE_FLAGS = new Set(['account']);

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (arg === '-h') { flags.help = true; i += 1; continue; }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (!name) throw new UsageError(`malformed flag: ${arg}`);
      if (BOOLEAN_FLAGS.has(name)) {
        if (eq !== -1) throw new UsageError(`--${name} does not take a value`);
        flags[name] = true; i += 1; continue;
      }
      const value = eq !== -1 ? arg.slice(eq + 1) : argv[i + 1];
      if (value === undefined || (eq === -1 && value.startsWith('--'))) {
        throw new UsageError(`--${name} requires a value`);
      }
      i += eq === -1 ? 2 : 1;
      if (REPEATABLE_FLAGS.has(name)) (flags[name] ??= []).push(value);
      else if (name in flags) throw new UsageError(`--${name} given more than once`);
      else flags[name] = value;
      continue;
    }
    positional.push(arg);
    i += 1;
  }
  return { positional, flags };
}

function requireFlags(flags, names, usage) {
  for (const name of names) {
    if (flags[name] === undefined) throw new UsageError(`missing required --${name}\n${usage}`);
  }
}

function rejectUnknownFlags(flags, allowed, usage) {
  for (const name of Object.keys(flags)) {
    if (!allowed.has(name)) throw new UsageError(`unknown option --${name}\n${usage}`);
  }
}

function rejectExtra(positional, usage, max = 0) {
  if (positional.length > max) {
    throw new UsageError(`unexpected argument: ${positional[max]}\n${usage}`);
  }
}

const GLOBAL_FLAGS = ['json', 'help', 'version'];
const allowed = (...names) => new Set([...GLOBAL_FLAGS, ...names]);

// -------------------------------------------------------------------- state

function emptyState() {
  return { version: 1, invoices: [], intents: [], idempotency: {} };
}

function loadState(statePath) {
  if (!statePath) return emptyState();
  const path = resolve(statePath);
  if (!existsSync(path)) return emptyState();
  if (statSync(path).size > 10 * 1024 * 1024) {
    throw new Error(`state file ${path} is too large (max 10 MiB)`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`state file ${path} is not valid JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1
      || !Array.isArray(parsed.invoices) || !Array.isArray(parsed.intents)
      || typeof parsed.idempotency !== 'object' || parsed.idempotency === null) {
    throw new Error(`state file ${path} has an unrecognised shape (expected version 1)`);
  }
  const isRecord = (x) => x && typeof x === 'object' && !Array.isArray(x)
    && typeof x.id === 'string' && typeof x.status === 'string'
    && typeof x.amount === 'string' && typeof x.asset === 'string';
  const ids = new Set();
  for (const record of [...parsed.invoices, ...parsed.intents]) {
    if (!isRecord(record) || ids.has(record.id)) {
      throw new Error(`state file ${path} has an unrecognised shape (expected version 1)`);
    }
    ids.add(record.id);
  }
  for (const entry of Object.values(parsed.idempotency)) {
    if (!entry || typeof entry !== 'object' || typeof entry.fingerprint !== 'string'
        || !entry.result || typeof entry.result !== 'object') {
      throw new Error(`state file ${path} has an unrecognised shape (expected version 1)`);
    }
  }
  return parsed;
}

function saveState(statePath, state) {
  if (!statePath) return;
  const path = resolve(statePath);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${randomUUID()}`;
  try {
    // 'wx': never follow a pre-planted symlink at the temp path.
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path); // atomic replace; a crash never leaves half a file
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* temp may not exist */ }
    throw err;
  }
}

// Idempotent create: same key + same request replays the stored result;
// same key + different request conflicts (mirrors apps/api semantics).
function idempotentCreate(state, scope, key, request, create) {
  if (key === undefined) return { value: create(), replayed: false };
  if (typeof key !== 'string' || key.length === 0 || key.length > 255) {
    throw new UsageError('--idempotency-key must be 1-255 characters');
  }
  const storeKey = `${scope}\n${key}`;
  const fp = fingerprint(request);
  const existing = state.idempotency[storeKey];
  if (existing) {
    if (existing.fingerprint !== fp) {
      throw new PaymentError(
        'idempotency_conflict',
        `idempotency key "${key}" was already used with a different request`,
      );
    }
    return { value: existing.result, replayed: true };
  }
  const value = create();
  state.idempotency[storeKey] = { fingerprint: fp, result: value };
  return { value, replayed: false };
}

// ------------------------------------------------------------------- output

function makeIo(io) {
  return {
    out: io.stdout ?? ((s) => process.stdout.write(s)),
    err: io.stderr ?? ((s) => process.stderr.write(s)),
    env: io.env ?? process.env,
    now: io.now ?? (() => new Date()),
  };
}

function emit(io, json, value, humanLines) {
  if (json) io.out(`${JSON.stringify(value, null, 2)}\n`);
  else for (const line of [].concat(humanLines)) io.out(`${line}\n`);
}

function stateNote(io, flags) {
  if (!flags.state) {
    io.err('note: in-memory state only — pass --state <file> to persist across commands\n');
  }
}

function describeInvoice(inv) {
  return [
    `invoice ${inv.id}`,
    `  status:   ${inv.status}`,
    `  amount:   ${inv.amount} ${inv.asset}`,
    `  customer: ${inv.customer}`,
    ...(inv.description ? [`  description: ${inv.description}`] : []),
    `  created:  ${inv.createdAt}${inv.dueAt ? `  due: ${inv.dueAt}` : ''}`,
    ...(inv.paidAt ? [`  paid:     ${inv.paidAt} via ${inv.paymentIntentId}`] : []),
  ];
}

function describeIntent(intent) {
  return [
    `payment intent ${intent.id}`,
    `  status:    ${intent.status}`,
    `  amount:    ${intent.amount} ${intent.asset} on ${intent.chain}`,
    `  recipient: ${intent.recipient}`,
    ...(intent.reference ? [`  reference: ${intent.reference}`] : []),
    `  created:   ${intent.createdAt}  expires: ${intent.expiresAt}`,
    ...(intent.settledAt ? [`  settled:   ${intent.settledAt} (simulated)`] : []),
  ];
}

// ----------------------------------------------------------------- commands

async function cmdDemo(io, positional, flags) {
  rejectExtra(positional, COMMAND_HELP.demo);
  rejectUnknownFlags(flags, allowed(), COMMAND_HELP.demo);
  if (flags.json) {
    const summary = await runDemo({ log: () => {}, now: io.now() });
    const { steps, ...rest } = summary;
    io.out(`${JSON.stringify(rest, null, 2)}\n`);
  } else {
    await runDemo({ log: (line) => io.out(`${line}\n`), now: io.now() });
  }
  return EXIT.ok;
}

function cmdInvoice(io, sub, positional, flags) {
  const usage = COMMAND_HELP.invoice;
  const state = loadState(flags.state);
  const now = io.now();

  if (sub === 'create') {
    rejectUnknownFlags(flags, allowed('state', 'amount', 'asset', 'customer', 'description', 'due-at', 'idempotency-key'), usage);
    rejectExtra(positional, usage);
    requireFlags(flags, ['amount', 'asset', 'customer'], usage);
    const params = {
      amount: flags.amount, asset: flags.asset, customer: flags.customer,
      ...(flags.description !== undefined ? { description: flags.description } : {}),
      ...(flags['due-at'] !== undefined ? { dueAt: flags['due-at'] } : {}),
    };
    const { value: invoice, replayed } = idempotentCreate(
      state, 'invoice create', flags['idempotency-key'], params,
      () => createInvoice(params, { now }),
    );
    if (!replayed) state.invoices.push(invoice);
    saveState(flags.state, state);
    if (replayed) io.err('note: idempotent replay — original invoice returned, nothing created\n');
    emit(io, flags.json,
      replayed ? { ...invoice, idempotentReplayed: true } : invoice,
      describeInvoice(invoice));
    stateNote(io, flags);
    return EXIT.ok;
  }

  if (sub === 'list') {
    rejectUnknownFlags(flags, allowed('state'), usage);
    rejectExtra(positional, usage);
    emit(io, flags.json, state.invoices,
      state.invoices.length
        ? state.invoices.flatMap((inv) => describeInvoice(inv))
        : ['no invoices in state']);
    stateNote(io, flags);
    return EXIT.ok;
  }

  if (sub === 'show' || sub === 'pay') {
    rejectUnknownFlags(flags,
      sub === 'pay' ? allowed('state', 'intent', 'idempotency-key') : allowed('state'), usage);
    rejectExtra(positional, usage, 1);
    const [id] = positional;
    if (!id) throw new UsageError(`invoice ${sub} requires an invoice id\n${usage}`);
    const idx = state.invoices.findIndex((inv) => inv.id === id);
    if (idx === -1) throw new Error(`invoice not found: ${id}`);
    if (sub === 'show') {
      emit(io, flags.json, state.invoices[idx], describeInvoice(state.invoices[idx]));
      return EXIT.ok;
    }
    requireFlags(flags, ['intent'], usage);
    const intent = state.intents.find((i) => i.id === flags.intent);
    if (!intent) throw new Error(`payment intent not found: ${flags.intent}`);
    const { value: paid, replayed } = idempotentCreate(
      state, 'invoice pay', flags['idempotency-key'],
      { invoiceId: id, intentId: flags.intent },
      () => {
        const result = payInvoice(state.invoices[idx], intent, { now });
        state.invoices[idx] = result;
        return result;
      },
    );
    saveState(flags.state, state);
    if (replayed) io.err('note: idempotent replay — original payment returned, nothing changed\n');
    emit(io, flags.json,
      replayed ? { ...paid, idempotentReplayed: true } : paid,
      describeInvoice(paid));
    stateNote(io, flags);
    return EXIT.ok;
  }

  throw new UsageError(`unknown invoice subcommand: ${sub ?? '(none)'}\n${usage}`);
}

function cmdIntent(io, sub, positional, flags) {
  const usage = COMMAND_HELP.intent;
  const state = loadState(flags.state);
  const now = io.now();

  if (sub === 'create') {
    rejectUnknownFlags(flags,
      allowed('state', 'amount', 'asset', 'chain', 'recipient', 'description', 'reference',
        'expires-in-seconds', 'idempotency-key'), usage);
    rejectExtra(positional, usage);
    requireFlags(flags, ['amount', 'asset', 'chain', 'recipient'], usage);
    const params = {
      amount: flags.amount, asset: flags.asset, chain: flags.chain, recipient: flags.recipient,
      ...(flags.description !== undefined ? { description: flags.description } : {}),
      ...(flags.reference !== undefined ? { reference: flags.reference } : {}),
    };
    let expiresInSeconds;
    if (flags['expires-in-seconds'] !== undefined) {
      expiresInSeconds = Number(flags['expires-in-seconds']);
      if (!Number.isInteger(expiresInSeconds)) {
        throw new UsageError('--expires-in-seconds must be an integer');
      }
    }
    const { value: intent, replayed } = idempotentCreate(
      state, 'intent create', flags['idempotency-key'],
      { ...params, ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}) },
      () => createPaymentIntent(params, {
        now, ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
      }),
    );
    if (!replayed) state.intents.push(intent);
    saveState(flags.state, state);
    if (replayed) io.err('note: idempotent replay — original intent returned, nothing created\n');
    emit(io, flags.json,
      replayed ? { ...intent, idempotentReplayed: true } : intent,
      describeIntent(intent));
    stateNote(io, flags);
    return EXIT.ok;
  }

  if (sub === 'list') {
    rejectUnknownFlags(flags, allowed('state'), usage);
    rejectExtra(positional, usage);
    state.intents = state.intents.map((i) => expireIfDue(i, now));
    emit(io, flags.json, state.intents,
      state.intents.length
        ? state.intents.flatMap((i) => describeIntent(i))
        : ['no payment intents in state']);
    stateNote(io, flags);
    return EXIT.ok;
  }

  if (sub === 'show' || sub === 'settle') {
    rejectUnknownFlags(flags,
      sub === 'settle' ? allowed('state', 'idempotency-key') : allowed('state'), usage);
    rejectExtra(positional, usage, 1);
    const [id] = positional;
    if (!id) throw new UsageError(`intent ${sub} requires an intent id\n${usage}`);
    const idx = state.intents.findIndex((i) => i.id === id);
    if (idx === -1) throw new Error(`payment intent not found: ${id}`);
    if (sub === 'settle') {
      const { value: intent, replayed } = idempotentCreate(
        state, 'intent settle', flags['idempotency-key'], { intentId: id },
        () => {
          // Simulated settlement: drive the real state machine, contact no chain.
          let current = expireIfDue(state.intents[idx], now);
          if (current.status === 'created') current = transitionIntent(current, 'submit', { now });
          current = transitionIntent(current, 'settle', { now });
          state.intents[idx] = current;
          return current;
        },
      );
      saveState(flags.state, state);
      io.err(replayed
        ? 'note: idempotent replay — original settlement returned, nothing changed\n'
        : 'note: simulated settlement (testnet/research) — no chain was contacted\n');
      emit(io, flags.json,
        replayed ? { ...intent, idempotentReplayed: true } : intent,
        describeIntent(intent));
      stateNote(io, flags);
      return EXIT.ok;
    }
    const intent = expireIfDue(state.intents[idx], now);
    state.intents[idx] = intent;
    saveState(flags.state, state);
    emit(io, flags.json, intent, describeIntent(intent));
    if (sub === 'settle') stateNote(io, flags);
    return EXIT.ok;
  }

  throw new UsageError(`unknown intent subcommand: ${sub ?? '(none)'}\n${usage}`);
}

function cmdReserves(io, sub, positional, flags) {
  const usage = COMMAND_HELP.reserves;
  if (sub !== 'verify') throw new UsageError(`unknown reserves subcommand: ${sub ?? '(none)'}\n${usage}`);
  rejectUnknownFlags(flags, allowed('account', 'reserves', 'prove'), usage);
  rejectExtra(positional, usage);
  requireFlags(flags, ['account', 'reserves'], usage);

  const accounts = flags.account.map((spec) => {
    const sep = spec.lastIndexOf(':');
    if (sep <= 0) throw new UsageError(`--account must be <id:decimal>, got: ${spec}`);
    return { accountId: spec.slice(0, sep), balance: parseAmount(spec.slice(sep + 1)) };
  });
  const tree = buildLiabilitiesTree(accounts);
  const reserves = parseAmount(flags.reserves);
  const coverage = checkCoverage({ reserves, liabilities: tree.totalLiabilities });

  let proof = null;
  let proofValid = null;
  if (flags.prove !== undefined) {
    proof = tree.getProof(flags.prove);
    if (!proof) throw new Error(`account not in liabilities tree: ${flags.prove}`);
    proofValid = verifyProof(proof, {
      rootHash: tree.rootHash, totalLiabilities: tree.totalLiabilities,
    }).valid;
  }

  const result = {
    liabilitiesRoot: tree.rootHash,
    accountCount: tree.leafCount,
    totalLiabilities: formatAmount(tree.totalLiabilities),
    totalLiabilitiesBaseUnits: tree.totalLiabilities.toString(),
    reserves: formatAmount(reserves),
    covered: coverage.covered,
    ratioBps: coverage.ratioBps?.toString() ?? null,
    surplus: formatAmount(coverage.surplus),
    shortfall: formatAmount(coverage.shortfall),
    ...(proof ? { proof, proofValid } : {}),
  };
  emit(io, flags.json, result, [
    `liabilities root:  ${result.liabilitiesRoot}`,
    `accounts:          ${result.accountCount}`,
    `total liabilities: ${result.totalLiabilities}`,
    `reserves (claim):  ${result.reserves}`,
    `covered:           ${result.covered} (ratio ${result.ratioBps ?? 'n/a'} bps, ` +
      `surplus ${result.surplus}, shortfall ${result.shortfall})`,
    ...(proof ? [`inclusion proof for ${flags.prove}: valid=${proofValid}`] : []),
    'note: a sum-tree commits liabilities consistently; it does not prove reserves exist.',
  ]);
  return coverage.covered && proofValid !== false ? EXIT.ok : EXIT.error;
}

function cmdLedger(io, sub, positional, flags) {
  const usage = COMMAND_HELP.ledger;
  if (sub !== 'scenario') throw new UsageError(`unknown ledger subcommand: ${sub ?? '(none)'}\n${usage}`);
  rejectUnknownFlags(flags, allowed(), usage);
  rejectExtra(positional, usage);

  const ledger = new StablecoinLedger({ owner: 'acct-issuer' });
  ledger.setMinter('acct-issuer', 'acct-issuer', true);
  ledger.mint('acct-issuer', 'acct-alice', parseAmount('1000'));
  ledger.transfer('acct-alice', 'acct-bob', parseAmount('125.25'));
  ledger.freeze('acct-issuer', 'acct-bob');
  let frozenTransferError = null;
  try {
    ledger.transfer('acct-bob', 'acct-alice', parseAmount('1'));
  } catch (err) {
    if (!(err instanceof LedgerError)) throw err;
    frozenTransferError = err.code;
  }
  const balances = Object.fromEntries(
    ledger.balances().map(({ account, balance }) => [account, formatAmount(balance)]),
  );
  const result = {
    symbol: ledger.symbol, decimals: ledger.decimals,
    totalSupply: formatAmount(ledger.totalSupply), balances,
    frozen: ['acct-bob'], frozenTransferError,
    events: ledger.events().map((e) => e.type),
  };
  emit(io, flags.json, result, [
    `${DEMO_BANNER}`,
    `minted 1000 ${ledger.symbol} to acct-alice; transferred 125.25 to acct-bob; froze acct-bob`,
    `frozen transfer attempt rejected: ${frozenTransferError}`,
    `total supply: ${result.totalSupply} ${ledger.symbol}`,
    ...Object.entries(balances).map(([a, b]) => `  ${a}: ${b} ${ledger.symbol}`),
  ]);
  return EXIT.ok;
}

async function cmdCompliance(io, sub, positional, flags) {
  const usage = COMMAND_HELP.compliance;
  if (sub !== 'check') throw new UsageError(`unknown compliance subcommand: ${sub ?? '(none)'}\n${usage}`);
  rejectUnknownFlags(flags,
    allowed('account', 'amount', 'counterparty', 'direction', 'per-tx',
      'daily-limit', 'daily-volume', 'frozen', 'block'), usage);
  rejectExtra(positional, usage);
  requireFlags(flags, ['account', 'amount'], usage);
  // --account is repeatable for `reserves verify`; here exactly one is wanted.
  if (!Array.isArray(flags.account) || flags.account.length !== 1) {
    throw new UsageError(`compliance check takes exactly one --account\n${usage}`);
  }
  const [accountId] = flags.account;

  const splitIds = (value) => (value ? value.split(',').map((s) => s.trim()).filter(Boolean) : []);
  const engine = createComplianceEngine({
    limits: {
      ...(flags['per-tx'] !== undefined ? { perTx: parseAmount(flags['per-tx']) } : {}),
      ...(flags['daily-limit'] !== undefined ? { daily: parseAmount(flags['daily-limit']) } : {}),
    },
    frozenAccounts: splitIds(flags.frozen),
    blockList: splitIds(flags.block),
    screeningProvider: createStubScreeningProvider(),
  });
  const result = await engine.evaluate({
    accountId,
    ...(flags.counterparty ? { counterpartyId: flags.counterparty } : {}),
    amount: parseAmount(flags.amount),
    direction: flags.direction ?? 'transfer',
    dailyVolumeSoFar: flags['daily-volume'] !== undefined
      ? parseAmount(flags['daily-volume']) : 0n,
  });
  emit(io, flags.json, result, [
    `decision: ${result.decision}`,
    ...result.reasons.map((r) => `  ${r.code}: ${r.message}`),
    'note: stub screening provider — not sanctions/AML screening.',
  ]);
  return result.decision === 'allow' ? EXIT.ok
    : result.decision === 'review' ? EXIT.review : EXIT.block;
}

function cmdWebhook(io, sub, positional, flags) {
  const usage = COMMAND_HELP.webhook;
  if (sub !== 'verify') throw new UsageError(`unknown webhook subcommand: ${sub ?? '(none)'}\n${usage}`);
  rejectUnknownFlags(flags, allowed('body', 'body-file', 'signature', 'tolerance-seconds'), usage);
  rejectExtra(positional, usage);
  requireFlags(flags, ['signature'], usage);
  if ((flags.body === undefined) === (flags['body-file'] === undefined)) {
    throw new UsageError(`provide exactly one of --body or --body-file\n${usage}`);
  }
  const secret = io.env.PARMINT_WEBHOOK_SECRET;
  if (!secret) {
    throw new Error('PARMINT_WEBHOOK_SECRET is not set (secrets are read from the environment, never flags)');
  }
  let rawBody = flags.body;
  if (rawBody === undefined) {
    const bodyPath = resolve(flags['body-file']);
    if (statSync(bodyPath).size > 1024 * 1024) throw new Error('webhook body file too large (max 1 MiB)');
    rawBody = readFileSync(bodyPath, 'utf8');
  }
  let toleranceSeconds;
  if (flags['tolerance-seconds'] !== undefined) {
    toleranceSeconds = Number(flags['tolerance-seconds']);
    if (!Number.isInteger(toleranceSeconds) || toleranceSeconds < 0) {
      throw new UsageError('--tolerance-seconds must be a non-negative integer');
    }
  }
  try {
    const { timestamp } = verifyWebhook(rawBody, flags.signature, secret, {
      now: Math.floor(io.now().getTime() / 1000),
      ...(toleranceSeconds !== undefined ? { toleranceSeconds } : {}),
    });
    emit(io, flags.json, { valid: true, timestamp }, [`webhook signature valid (t=${timestamp})`]);
    return EXIT.ok;
  } catch (err) {
    if (flags.json) io.out(`${JSON.stringify({ valid: false, error: err.message }, null, 2)}\n`);
    else io.err(`webhook signature invalid: ${err.message}\n`);
    return EXIT.error;
  }
}

// ---------------------------------------------------------------------- run

/**
 * Run the CLI. `argv` excludes node/script. `io` may inject
 * { stdout, stderr, env, now } for tests. Returns the exit code; never
 * calls process.exit itself.
 */
export async function run(argv, io = {}) {
  const out = makeIo(io);
  try {
    const { positional, flags } = parseArgs(argv);
    const [command, sub, ...rest] = positional;

    if (flags.version) { out.out(`parmint ${VERSION}\n`); return EXIT.ok; }
    if (!command || command === 'help' || flags.help && !command) {
      out.out(HELP);
      return command || flags.help ? EXIT.ok : EXIT.usage;
    }
    if (flags.help) {
      const help = COMMAND_HELP[command];
      if (!help) throw new UsageError(`unknown command: ${command}\n\n${HELP}`);
      out.out(`${help}\n`);
      return EXIT.ok;
    }

    switch (command) {
      case 'demo': return await cmdDemo(out, [sub, ...rest].filter((x) => x !== undefined), flags);
      case 'invoice': return cmdInvoice(out, sub, rest, flags);
      case 'intent': return cmdIntent(out, sub, rest, flags);
      case 'reserves': return cmdReserves(out, sub, rest, flags);
      case 'ledger': return cmdLedger(out, sub, rest, flags);
      case 'compliance': return await cmdCompliance(out, sub, rest, flags);
      case 'webhook': return cmdWebhook(out, sub, rest, flags);
      default: throw new UsageError(`unknown command: ${command} (run "parmint --help")`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      out.err(`error: ${err.message}\n`);
      return EXIT.usage;
    }
    const code = err instanceof PaymentError || err instanceof LedgerError ? ` [${err.code}]` : '';
    out.err(`error${code}: ${err.message}\n`);
    return EXIT.error;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  // Piping into `head` etc. must exit quietly, not crash with EPIPE.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (err) => {
      if (err.code === 'EPIPE') process.exit(0);
      throw err;
    });
  }
  process.exitCode = await run(process.argv.slice(2));
}
