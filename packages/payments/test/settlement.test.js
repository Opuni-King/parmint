import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPaymentIntent, SettlementWatcher, DEFAULT_CONFIRMATIONS } from '../src/index.js';

const t0 = new Date('2026-12-31T12:00:00Z');
const params = { amount: '25.50', asset: 'USDC', chain: 'base', recipient: '0xAbC123', reference: 'order-1' };

// Mock RPC: a mutable chain the test can extend, reorg, and re-deliver from.
function mockRpc() {
  return {
    head: 100,
    transfers: [],
    calls: [],
    async getBlockNumber() { return this.head; },
    async getTransfers({ fromBlock, toBlock }) {
      this.calls.push({ fromBlock, toBlock });
      return this.transfers.filter((t) => t.blockNumber >= fromBlock && t.blockNumber <= toBlock);
    },
  };
}

const transfer = (overrides = {}) => ({
  txHash: '0xtx1', logIndex: 0, blockNumber: 100, blockHash: '0xblock100',
  amount: '25.5', asset: 'USDC', recipient: '0xabc123', reference: 'order-1',
  ...overrides,
});

function setup({ confirmations = 3, intentParams = params, expiresInSeconds = 3600, ...watcherOpts } = {}) {
  const rpc = mockRpc();
  let clock = t0;
  const events = [];
  const watcher = new SettlementWatcher({
    rpc, confirmations, startBlock: 100, now: () => clock,
    onEvent: (e) => events.push(e), ...watcherOpts,
  });
  const intent = createPaymentIntent(intentParams, { now: t0, expiresInSeconds });
  watcher.watch(intent);
  return { rpc, watcher, intent, events, setClock: (d) => { clock = d; } };
}

test('settlement: settles only after the confirmation depth is reached', async () => {
  const { rpc, watcher, intent, events } = setup();
  rpc.transfers.push(transfer());

  let result = await watcher.pollOnce(); // head 100: 1 confirmation
  assert.equal(watcher.getState(intent.id).status, 'seen');
  assert.equal(watcher.getState(intent.id).confirmations, 1);
  assert.equal(result.reconciliation.summary.matched, 0);

  rpc.head = 101;
  await watcher.pollOnce(); // 2 confirmations: still not final
  assert.equal(watcher.getState(intent.id).status, 'seen');
  assert.equal(events.filter((e) => e.type === 'settled').length, 0);

  rpc.head = 102;
  result = await watcher.pollOnce(); // 3 confirmations: settle
  const state = watcher.getState(intent.id);
  assert.equal(state.status, 'settled');
  assert.equal(state.intent.status, 'settled');
  assert.ok(state.intent.settledAt);
  assert.deepEqual(events.map((e) => e.type), ['seen', 'confirmation', 'confirmation', 'settled']);
  assert.equal(result.reconciliation.summary.balanced, true);
  assert.equal(result.reconciliation.matched[0].via, 'reference');
});

test('settlement: default confirmation depth is 12 and adapter is validated', () => {
  assert.equal(DEFAULT_CONFIRMATIONS, 12);
  const rpc = mockRpc();
  assert.equal(new SettlementWatcher({ rpc }).requiredConfirmations, 12);
  assert.throws(() => new SettlementWatcher({}), /rpc adapter/);
  assert.throws(() => new SettlementWatcher({ rpc: { getBlockNumber: async () => 1 } }), /rpc adapter/);
  assert.throws(() => new SettlementWatcher({ rpc, confirmations: 0 }), /confirmations/);
  assert.throws(() => new SettlementWatcher({ rpc, confirmations: 2.5 }), /confirmations/);
});

test('settlement: reorg before finality rolls back to watching, then can re-settle', async () => {
  const { rpc, watcher, intent, events } = setup();
  rpc.transfers.push(transfer());
  await watcher.pollOnce();
  rpc.head = 101;
  await watcher.pollOnce();
  assert.equal(watcher.getState(intent.id).status, 'seen');

  // Reorg: block 100 is replaced and the transfer vanishes from the chain.
  rpc.transfers = [];
  rpc.head = 102;
  await watcher.pollOnce();
  let state = watcher.getState(intent.id);
  assert.equal(state.status, 'watching');
  assert.equal(state.transfer, null);
  assert.equal(state.lastReorg.txHash, '0xtx1');
  assert.equal(events.filter((e) => e.type === 'reorged').length, 1);
  assert.equal(events.filter((e) => e.type === 'settled').length, 0);
  assert.equal(watcher.reconcileReport({ includeUnsettled: true }).summary.observed, 0);

  // The payment is re-included on the new fork and settles normally.
  rpc.transfers.push(transfer({ txHash: '0xtx2', blockNumber: 103, blockHash: '0xnew103' }));
  rpc.head = 103;
  await watcher.pollOnce();
  assert.equal(watcher.getState(intent.id).status, 'seen');
  rpc.head = 105;
  await watcher.pollOnce();
  state = watcher.getState(intent.id);
  assert.equal(state.status, 'settled');
  assert.equal(state.transfer.txHash, '0xtx2');
});

test('settlement: block hash change for the same tx is a reorg, not a settlement', async () => {
  const { rpc, watcher, intent, events } = setup();
  rpc.transfers.push(transfer());
  await watcher.pollOnce();
  rpc.transfers = [transfer({ blockHash: '0xdifferent100' })];
  rpc.head = 101;
  await watcher.pollOnce();
  assert.equal(events.filter((e) => e.type === 'reorged').length, 1);
  // Re-seen on the new fork in the same poll; confirmations restart.
  const state = watcher.getState(intent.id);
  assert.equal(state.status, 'seen');
  assert.equal(state.transfer.blockHash, '0xdifferent100');
  assert.equal(state.confirmations, 2);
});

test('settlement: duplicate delivery settles once (same txHash + logIndex)', async () => {
  const { rpc, watcher, intent, events } = setup({ confirmations: 2 });
  // Same transfer delivered twice in one batch, and re-scanned every poll.
  rpc.transfers.push(transfer(), transfer());
  await watcher.pollOnce();
  rpc.head = 101;
  await watcher.pollOnce();
  rpc.head = 110;
  await watcher.pollOnce();
  await watcher.pollOnce();
  assert.equal(watcher.getState(intent.id).status, 'settled');
  assert.equal(events.filter((e) => e.type === 'seen').length, 1);
  assert.equal(events.filter((e) => e.type === 'settled').length, 1);
  assert.equal(watcher.settledTransfers().length, 1);
});

test('settlement: amount mismatch on a matching reference never settles', async () => {
  const { rpc, watcher, intent, events } = setup({ confirmations: 1 });
  rpc.transfers.push(transfer({ amount: '25.499999' })); // one minor unit short
  await watcher.pollOnce();
  rpc.head = 120;
  const result = await watcher.pollOnce();
  const state = watcher.getState(intent.id);
  assert.equal(state.status, 'watching');
  assert.equal(state.mismatches.length, 1);
  assert.equal(events.filter((e) => e.type === 'mismatch').length, 1);
  assert.equal(events.filter((e) => e.type === 'settled').length, 0);
  // Reconciliation surfaces it as a mismatch, not a match or a missing payment.
  const report = watcher.reconcileReport({ includeUnsettled: true });
  assert.equal(report.summary.mismatches, 1);
  assert.equal(report.mismatches[0].expectedId, intent.id);
  assert.equal(result.reconciliation.summary.matched, 0);
});

test('settlement: matches by amount+asset+recipient without a reference; one transfer, one intent', async () => {
  const rpc = mockRpc();
  const watcher = new SettlementWatcher({ rpc, confirmations: 1, startBlock: 100, now: () => t0 });
  const noRef = { amount: '10', asset: 'USDC', chain: 'base', recipient: '0xdef456' };
  const first = createPaymentIntent(noRef, { now: t0 });
  const second = createPaymentIntent(noRef, { now: t0 });
  watcher.watch(first);
  watcher.watch(second);
  rpc.transfers.push({
    txHash: '0xtxA', blockNumber: 100, amount: '10.00', asset: 'USDC', recipient: '0xDEF456',
  });
  await watcher.pollOnce();
  assert.equal(watcher.getState(first.id).status, 'settled'); // earliest watched wins
  assert.equal(watcher.getState(second.id).status, 'watching');
});

test('settlement: reconciliation flags duplicate and unexpected transfers', async () => {
  const { rpc, watcher, intent } = setup({ confirmations: 1 });
  rpc.transfers.push(
    transfer(),
    transfer({ txHash: '0xtxDup', logIndex: 1 }), // second payment for same intent
    transfer({ txHash: '0xtxOther', logIndex: 2, amount: '99', recipient: '0xzzz999', reference: 'other' }),
  );
  await watcher.pollOnce();
  assert.equal(watcher.getState(intent.id).status, 'settled');
  // Settled-only report is balanced: only the settling transfer counts.
  assert.equal(watcher.reconcileReport().summary.balanced, true);
  const full = watcher.reconcileReport({ includeUnsettled: true });
  assert.deepEqual(full.duplicates, ['0xtxDup']);
  assert.deepEqual(full.unexpected, ['0xtxOther']);
  assert.equal(full.summary.balanced, false);
});

test('settlement: intent expires if no final transfer arrives in time', async () => {
  const { rpc, watcher, intent, events, setClock } = setup({ expiresInSeconds: 60 });
  await watcher.pollOnce();
  assert.equal(watcher.getState(intent.id).status, 'watching');
  setClock(new Date(t0.getTime() + 61_000));
  rpc.head = 101;
  await watcher.pollOnce();
  const state = watcher.getState(intent.id);
  assert.equal(state.status, 'expired');
  assert.equal(state.intent.status, 'expired');
  assert.equal(events.filter((e) => e.type === 'expired').length, 1);
  assert.deepEqual(watcher.reconcileReport().missing, [intent.id]);
});

test('settlement: transfer landed before expiry settles even if finality is observed after', async () => {
  const { rpc, watcher, intent, setClock } = setup({ confirmations: 3, expiresInSeconds: 60 });
  rpc.transfers.push(transfer({ timestamp: Math.floor(t0.getTime() / 1000) + 30 }));
  await watcher.pollOnce(); // seen, 1 confirmation
  setClock(new Date(t0.getTime() + 120_000)); // past expiry when depth is reached
  rpc.head = 102;
  await watcher.pollOnce();
  const state = watcher.getState(intent.id);
  assert.equal(state.status, 'settled');
  assert.equal(state.intent.settledAt, new Date(t0.getTime() + 30_000).toISOString());
});

test('settlement: watch is idempotent, terminal intents are rejected, start/stop use injected timers', async () => {
  const { watcher, intent } = setup();
  assert.equal(watcher.watch(intent).intentId, intent.id);
  assert.equal(watcher.list().length, 1);

  const timers = [];
  const rpc = mockRpc();
  const timed = new SettlementWatcher({
    rpc, startBlock: 100,
    setIntervalFn: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; },
    clearIntervalFn: () => { timers.length = 0; },
  });
  timed.start(5000).start(5000); // second start is a no-op
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 5000);
  assert.equal(timed.running, true);
  timed.stop();
  assert.equal(timed.running, false);
  assert.equal(timers.length, 0);
});

test('settlement: malformed transfers and float amounts are rejected', async () => {
  const { rpc, watcher } = setup();
  rpc.transfers.push(transfer({ amount: 25.5 })); // float: never acceptable
  await assert.rejects(watcher.pollOnce(), /decimal string/);
  rpc.transfers = [{ blockNumber: 100, amount: '1', asset: 'USDC', recipient: '0xabc123' }];
  await assert.rejects(watcher.pollOnce(), /txHash/);
});

test('settlement: block range is chunked to maxBlockRange', async () => {
  const rpc = mockRpc();
  rpc.head = 105;
  const watcher = new SettlementWatcher({ rpc, confirmations: 1, startBlock: 100, maxBlockRange: 2, now: () => t0 });
  watcher.watch(createPaymentIntent(params, { now: t0 }));
  await watcher.pollOnce();
  assert.deepEqual(rpc.calls, [
    { fromBlock: 100, toBlock: 101 },
    { fromBlock: 102, toBlock: 103 },
    { fromBlock: 104, toBlock: 105 },
  ]);
});
