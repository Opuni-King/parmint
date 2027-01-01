import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { run, EXIT, VERSION } from '../src/cli.js';
import { signWebhook } from '../../../packages/payments/src/index.js';
import { runDemo } from '../../../examples/demo/demo.js';

const execFileAsync = promisify(execFile);
const CLI_PATH = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const DEMO_PATH = fileURLToPath(new URL('../../../examples/demo/demo.js', import.meta.url));
const NOW = new Date('2026-12-31T12:00:00Z');

function capture(env = {}) {
  const stdout = [];
  const stderr = [];
  return {
    io: {
      stdout: (s) => stdout.push(s),
      stderr: (s) => stderr.push(s),
      env,
      now: () => new Date(NOW),
    },
    stdout: () => stdout.join(''),
    stderr: () => stderr.join(''),
    json: () => JSON.parse(stdout.join('')),
  };
}

function stateFile() {
  return join(mkdtempSync(join(tmpdir(), 'parmint-cli-')), 'state.json');
}

test('--help and --version exit 0; no args is a usage error', async () => {
  const help = capture();
  assert.equal(await run(['--help'], help.io), EXIT.ok);
  assert.match(help.stdout(), /parmint demo/);
  assert.match(help.stdout(), /testnet\/research only/i);

  const version = capture();
  assert.equal(await run(['--version'], version.io), EXIT.ok);
  assert.equal(version.stdout().trim(), `parmint ${VERSION}`);

  const bare = capture();
  assert.equal(await run([], bare.io), EXIT.usage);
});

test('unknown command / flag / missing value are usage errors (exit 2)', async () => {
  for (const argv of [['bogus'], ['demo', '--nope'], ['invoice', 'create', '--amount']]) {
    const c = capture();
    assert.equal(await run(argv, c.io), EXIT.usage, argv.join(' '));
    assert.match(c.stderr(), /error:/);
  }
});

test('per-command help', async () => {
  const c = capture();
  assert.equal(await run(['reserves', '--help'], c.io), EXIT.ok);
  assert.match(c.stdout(), /reserves verify/);
});

test('invoice create persists via --state and lists/shows back', async () => {
  const state = stateFile();
  const create = capture();
  const code = await run(
    ['invoice', 'create', '--amount', '25.50', '--asset', 'PUSD',
     '--customer', 'Acme Ltd', '--state', state, '--json'], create.io);
  assert.equal(code, EXIT.ok);
  const invoice = create.json();
  assert.equal(invoice.status, 'open');
  assert.equal(invoice.amount, '25.5');

  const list = capture();
  assert.equal(await run(['invoice', 'list', '--state', state, '--json'], list.io), EXIT.ok);
  assert.equal(list.json().length, 1);
  assert.equal(list.json()[0].id, invoice.id);

  const show = capture();
  assert.equal(await run(['invoice', 'show', invoice.id, '--state', state], show.io), EXIT.ok);
  assert.match(show.stdout(), /Acme Ltd/);

  const missing = capture();
  assert.equal(await run(['invoice', 'show', 'inv_nope', '--state', state], missing.io), EXIT.error);
});

test('without --state, state is in-memory and the user is told', async () => {
  const c = capture();
  assert.equal(await run(
    ['invoice', 'create', '--amount', '1', '--asset', 'PUSD', '--customer', 'X', '--json'], c.io),
    EXIT.ok);
  assert.match(c.stderr(), /in-memory state only/);
});

test('idempotency key replays same request and conflicts on a different one', async () => {
  const state = stateFile();
  const args = ['invoice', 'create', '--amount', '25.50', '--asset', 'PUSD',
    '--customer', 'Acme Ltd', '--state', state, '--idempotency-key', 'k1', '--json'];

  const first = capture();
  assert.equal(await run(args, first.io), EXIT.ok);
  const second = capture();
  assert.equal(await run(args, second.io), EXIT.ok);
  assert.equal(second.json().id, first.json().id);
  assert.equal(second.json().idempotentReplayed, true);

  const list = capture();
  await run(['invoice', 'list', '--state', state, '--json'], list.io);
  assert.equal(list.json().length, 1, 'replay must not create a duplicate');

  const conflict = capture();
  const code = await run(
    ['invoice', 'create', '--amount', '99', '--asset', 'PUSD', '--customer', 'Acme Ltd',
     '--state', state, '--idempotency-key', 'k1'], conflict.io);
  assert.equal(code, EXIT.error);
  assert.match(conflict.stderr(), /idempotency_conflict/);
});

test('intent create -> settle (simulated) -> invoice pay, end to end via state', async () => {
  const state = stateFile();
  const inv = capture();
  await run(['invoice', 'create', '--amount', '25.50', '--asset', 'PUSD',
    '--customer', 'Acme Ltd', '--state', state, '--json'], inv.io);
  const invoice = inv.json();

  const created = capture();
  assert.equal(await run(
    ['intent', 'create', '--amount', '25.50', '--asset', 'PUSD', '--chain', 'base',
     '--recipient', 'acct-merchant', '--reference', invoice.id,
     '--state', state, '--json'], created.io), EXIT.ok);
  const intent = created.json();
  assert.equal(intent.status, 'created');

  const settled = capture();
  assert.equal(await run(['intent', 'settle', intent.id, '--state', state, '--json'], settled.io), EXIT.ok);
  assert.equal(settled.json().status, 'settled');
  assert.match(settled.stderr(), /simulated settlement/);

  const paid = capture();
  assert.equal(await run(
    ['invoice', 'pay', invoice.id, '--intent', intent.id, '--state', state, '--json'], paid.io),
    EXIT.ok);
  assert.equal(paid.json().status, 'paid');
  assert.equal(paid.json().paymentIntentId, intent.id);
});

test('intent validation errors surface with exit 1', async () => {
  const c = capture();
  const code = await run(
    ['intent', 'create', '--amount', 'not-a-number', '--asset', 'PUSD',
     '--chain', 'base', '--recipient', 'acct-merchant'], c.io);
  assert.equal(code, EXIT.error);
  assert.match(c.stderr(), /error/);
});

test('reserves verify: covered + proof exits 0, under-covered exits 1', async () => {
  const ok = capture();
  assert.equal(await run(
    ['reserves', 'verify', '--account', 'acct-a:100.00', '--account', 'acct-b:250.50',
     '--reserves', '400.00', '--prove', 'acct-a', '--json'], ok.io), EXIT.ok);
  const result = ok.json();
  assert.equal(result.covered, true);
  assert.equal(result.totalLiabilities, '350.5');
  assert.equal(result.proofValid, true);
  assert.match(result.liabilitiesRoot, /^[0-9a-f]{64}$/);

  const short = capture();
  assert.equal(await run(
    ['reserves', 'verify', '--account', 'acct-a:100', '--reserves', '50', '--json'], short.io),
    EXIT.error);
  assert.equal(short.json().covered, false);
  assert.equal(short.json().shortfall, '50');

  const unknownProof = capture();
  assert.equal(await run(
    ['reserves', 'verify', '--account', 'acct-a:100', '--reserves', '100',
     '--prove', 'acct-zzz'], unknownProof.io), EXIT.error);
});

test('ledger scenario reports balances and the frozen-transfer rejection', async () => {
  const c = capture();
  assert.equal(await run(['ledger', 'scenario', '--json'], c.io), EXIT.ok);
  const result = c.json();
  assert.equal(result.totalSupply, '1000');
  assert.equal(result.balances['acct-alice'], '874.75');
  assert.equal(result.balances['acct-bob'], '125.25');
  assert.equal(result.frozenTransferError, 'AccountIsFrozen');
});

test('compliance check exit codes: allow 0, block 4', async () => {
  const allow = capture();
  assert.equal(await run(
    ['compliance', 'check', '--account', 'acct-a', '--amount', '50',
     '--per-tx', '100', '--json'], allow.io), EXIT.ok);
  assert.equal(allow.json().decision, 'allow');

  const block = capture();
  assert.equal(await run(
    ['compliance', 'check', '--account', 'acct-a', '--amount', '500',
     '--per-tx', '100', '--json'], block.io), EXIT.block);
  assert.equal(block.json().decision, 'block');
  assert.equal(block.json().reasons[0].code, 'PER_TX_LIMIT');

  const frozen = capture();
  assert.equal(await run(
    ['compliance', 'check', '--account', 'acct-x', '--amount', '1',
     '--frozen', 'acct-x,acct-y'], frozen.io), EXIT.block);
});

test('webhook verify reads the secret from env only', async () => {
  const secret = 'test-webhook-secret';
  const body = JSON.stringify({ type: 'payment_intent.settled' });
  const { header } = signWebhook(body, secret, { timestamp: Math.floor(NOW.getTime() / 1000) });

  const ok = capture({ PARMINT_WEBHOOK_SECRET: secret });
  assert.equal(await run(
    ['webhook', 'verify', '--body', body, '--signature', header, '--json'], ok.io), EXIT.ok);
  assert.equal(ok.json().valid, true);

  const tampered = capture({ PARMINT_WEBHOOK_SECRET: secret });
  assert.equal(await run(
    ['webhook', 'verify', '--body', '{"type":"forged"}', '--signature', header, '--json'],
    tampered.io), EXIT.error);
  assert.equal(tampered.json().valid, false);

  const noSecret = capture({});
  assert.equal(await run(
    ['webhook', 'verify', '--body', body, '--signature', header], noSecret.io), EXIT.error);
  assert.match(noSecret.stderr(), /PARMINT_WEBHOOK_SECRET is not set/);
});

test('corrupt state file is a clear error, not a crash or silent reset', async () => {
  const state = stateFile();
  writeFileSync(state, '{not json');
  const c = capture();
  assert.equal(await run(['invoice', 'list', '--state', state], c.io), EXIT.error);
  assert.match(c.stderr(), /not valid JSON/);
  assert.equal(readFileSync(state, 'utf8'), '{not json', 'state file left untouched');
});

test('demo command (human + json) and runDemo() agree', async () => {
  const human = capture();
  assert.equal(await run(['demo'], human.io), EXIT.ok);
  assert.match(human.stdout(), /TESTNET \/ RESEARCH ONLY/);
  assert.match(human.stdout(), /all checks passed/);

  const json = capture();
  assert.equal(await run(['demo', '--json'], json.io), EXIT.ok);
  const summary = json.json();
  assert.equal(summary.ok, true);
  assert.equal(summary.invoiceStatus, 'paid');
  assert.equal(summary.intentStatus, 'settled');
  assert.equal(summary.covered, true);
  assert.equal(summary.proofValid, true);
  assert.equal(summary.compliance.frozen, 'block');

  const direct = await runDemo({ log: () => {}, now: NOW });
  assert.equal(direct.ok, true);
  assert.equal(direct.liabilities, '600');
});

test('child-process smoke: cli --help and demo script run standalone', async () => {
  const help = await execFileAsync(process.execPath, [CLI_PATH, '--help']);
  assert.match(help.stdout, /parmint demo/);

  const demo = await execFileAsync(process.execPath, [DEMO_PATH]);
  assert.match(demo.stdout, /Demo complete/);
});
