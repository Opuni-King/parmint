import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, EXIT } from '../src/cli.js';

function capture() {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      stdout: (s) => { stdout += s; },
      stderr: (s) => { stderr += s; },
      env: {},
      now: () => new Date('2027-01-01T09:00:00Z'),
    },
    stdout: () => stdout,
    stderr: () => stderr,
    json: () => JSON.parse(stdout),
  };
}
const stateFile = () => join(mkdtempSync(join(tmpdir(), 'parmint-cli-')), 'state.json');

test('hardening: extra positional arguments are usage errors', async () => {
  for (const argv of [
    ['demo', 'extra'],
    ['invoice', 'create', '--amount', '1', '--asset', 'PUSD', '--customer', 'A', 'extra'],
    ['invoice', 'list', 'extra'],
    ['ledger', 'scenario', 'extra'],
    ['reserves', 'verify', '--account', 'a:1', '--reserves', '2', 'extra'],
  ]) {
    const c = capture();
    assert.equal(await run(argv, c.io), EXIT.usage, argv.join(' '));
    assert.match(c.stderr(), /unexpected argument/);
  }
});

test('hardening: --state is rejected where it would be silently ignored', async () => {
  for (const argv of [
    ['ledger', 'scenario', '--state', '/tmp/x.json'],
    ['demo', '--state', '/tmp/x.json'],
    ['invoice', 'show', 'inv_x', '--intent', 'pi_y'],
  ]) {
    const c = capture();
    assert.equal(await run(argv, c.io), EXIT.usage, argv.join(' '));
    assert.match(c.stderr(), /unknown option/);
  }
});

test('hardening: invoice pay and intent settle honour --idempotency-key', async () => {
  const state = stateFile();
  const inv = capture();
  await run(['invoice', 'create', '--amount', '25.50', '--asset', 'PUSD',
    '--customer', 'Acme Ltd', '--state', state, '--json'], inv.io);
  const invoice = inv.json();
  const created = capture();
  await run(['intent', 'create', '--amount', '25.50', '--asset', 'PUSD', '--chain', 'base',
    '--recipient', 'acct-merchant', '--state', state, '--json'], created.io);
  const intent = created.json();

  const settleArgs = ['intent', 'settle', intent.id, '--state', state,
    '--idempotency-key', 'settle-1', '--json'];
  const settled = capture();
  assert.equal(await run(settleArgs, settled.io), EXIT.ok);
  assert.equal(settled.json().status, 'settled');
  const settleReplay = capture();
  assert.equal(await run(settleArgs, settleReplay.io), EXIT.ok);
  assert.equal(settleReplay.json().idempotentReplayed, true);
  // Without the key, settling again is still an error.
  const settleAgain = capture();
  assert.equal(await run(['intent', 'settle', intent.id, '--state', state], settleAgain.io),
    EXIT.error);

  const payArgs = ['invoice', 'pay', invoice.id, '--intent', intent.id, '--state', state,
    '--idempotency-key', 'pay-1', '--json'];
  const paid = capture();
  assert.equal(await run(payArgs, paid.io), EXIT.ok);
  assert.equal(paid.json().status, 'paid');
  const payReplay = capture();
  assert.equal(await run(payArgs, payReplay.io), EXIT.ok);
  assert.equal(payReplay.json().idempotentReplayed, true);
  // Same key, different request: conflict.
  const conflict = capture();
  assert.equal(await run(['invoice', 'pay', invoice.id, '--intent', 'pi_other',
    '--state', state, '--idempotency-key', 'pay-1'], conflict.io), EXIT.error);
});

test('hardening: malformed state records are a clear error', async () => {
  const state = stateFile();
  writeFileSync(state, JSON.stringify({
    version: 1, invoices: [{ id: 'inv_1' }], intents: [], idempotency: {},
  }));
  const c = capture();
  assert.equal(await run(['invoice', 'list', '--state', state], c.io), EXIT.error);
  assert.match(c.stderr(), /unrecognised shape/);

  writeFileSync(state, JSON.stringify({
    version: 1, invoices: [], intents: [], idempotency: { k: { fingerprint: 42 } },
  }));
  const c2 = capture();
  assert.equal(await run(['invoice', 'list', '--state', state], c2.io), EXIT.error);
});
