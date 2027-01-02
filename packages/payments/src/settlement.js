import { EventEmitter } from 'node:events';
import { invalid, PaymentError } from './errors.js';
import { normalizeAmount, parseAmount } from './amounts.js';
import { transitionIntent, TERMINAL_STATUSES, validatePaymentParams } from './intents.js';
import { reconcile } from './reconciliation.js';

// Settlement watcher (testnet/research only).
//
// Polls an injected RPC adapter for on-chain transfers, matches them to
// watched payment intents, and only settles an intent once its transfer has
// reached the configured confirmation depth. A transfer that disappears (or
// whose block hash changes) before finality is treated as reorged out: the
// pending settlement is rolled back to `watching` and a `reorged` event is
// emitted, so the intent can still settle on the new canonical chain.
//
// RPC adapter interface (both methods async):
//   getBlockNumber() -> number | bigint
//   getTransfers({ fromBlock, toBlock }) -> Transfer[]
// Transfer:
//   { txHash, logIndex?, blockNumber, blockHash?, amount, asset, recipient,
//     reference?, chain?, from?, timestamp? }
// `amount` is a decimal string (never a float), `timestamp` is unix seconds
// or an ISO string. Adapters wrap a real chain (e.g. eth_getLogs Transfer
// logs); tests inject a mock. No network, keys, or funds live here.
//
// Per-intent watcher states: watching -> seen -> settled | expired, with
// seen -> watching on reorg. Events (EventEmitter + optional onEvent
// callback): seen, confirmation, settled, reorged, expired, mismatch,
// poll_error. Delivery is idempotent: a transfer is keyed by
// `${txHash}:${logIndex}`, so re-delivery settles an intent at most once.

export const DEFAULT_CONFIRMATIONS = 12;
export const WATCHER_STATUSES = ['watching', 'seen', 'settled', 'expired'];

const normalizeRecipient = (r) => (/^0x[0-9a-fA-F]+$/.test(r) ? r.toLowerCase() : r);
const transferKey = (t) => `${t.txHash}:${t.logIndex ?? 0}`;

function toBlockNumber(value, field) {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 0) throw invalid(`${field} must be a non-negative integer block number`);
  return n;
}

function validateTransfer(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('transfer must be an object');
  const { txHash, logIndex = 0, blockHash, asset, recipient, reference, chain, from, timestamp } = raw;
  if (typeof txHash !== 'string' || txHash.length === 0 || txHash.length > 128 || /\s/.test(txHash)) throw invalid('transfer.txHash must be a non-empty string');
  if (!Number.isSafeInteger(logIndex) || logIndex < 0) throw invalid('transfer.logIndex must be a non-negative integer');
  if (typeof asset !== 'string' || asset.length === 0 || asset.length > 12) throw invalid('transfer.asset must be a non-empty string');
  if (typeof recipient !== 'string' || recipient.length === 0 || recipient.length > 128 || /\s/.test(recipient)) throw invalid('transfer.recipient must be a non-empty string');
  if (reference !== undefined && (typeof reference !== 'string' || reference.length === 0 || reference.length > 128)) throw invalid('transfer.reference must be a string of 1-128 characters');
  if (chain !== undefined && (typeof chain !== 'string' || chain.length === 0 || chain.length > 32)) throw invalid('transfer.chain must be a string');
  if (blockHash !== undefined && (typeof blockHash !== 'string' || blockHash.length === 0 || blockHash.length > 128)) throw invalid('transfer.blockHash must be a string');
  if (from !== undefined && (typeof from !== 'string' || from.length === 0 || from.length > 128 || /\s/.test(from))) throw invalid('transfer.from must be a string');
  if (timestamp !== undefined
      && !((typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp >= 0)
        || (typeof timestamp === 'string' && !Number.isNaN(Date.parse(timestamp))))) {
    throw invalid('transfer.timestamp must be unix seconds or an ISO timestamp');
  }
  // Exact amount: decimal string -> minor units; floats are rejected here.
  const amount = normalizeAmount(raw.amount);
  return Object.freeze({
    txHash,
    logIndex,
    blockNumber: toBlockNumber(raw.blockNumber, 'transfer.blockNumber'),
    ...(blockHash !== undefined ? { blockHash } : {}),
    amount,
    asset,
    recipient,
    ...(reference !== undefined ? { reference } : {}),
    ...(chain !== undefined ? { chain } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
  });
}

export class SettlementWatcher extends EventEmitter {
  #rpc;
  #confirmations;
  #startBlock;
  #maxBlockRange;
  #now;
  #onEvent;
  #setIntervalFn;
  #clearIntervalFn;
  #pollIntervalMs;
  #timer = null;
  #polling = false;
  #lastScannedBlock = null;
  #entries = new Map(); // intentId -> entry, insertion order = watch order
  #observed = new Map(); // transferKey -> transfer (canonical, as last seen)
  #settledKeys = new Set(); // transferKeys that settled an intent (final)

  constructor({
    rpc,
    confirmations = DEFAULT_CONFIRMATIONS,
    startBlock,
    maxBlockRange = 2000,
    pollIntervalMs = 12_000,
    now = () => new Date(),
    onEvent,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
  } = {}) {
    super();
    if (!rpc || typeof rpc.getBlockNumber !== 'function' || typeof rpc.getTransfers !== 'function') {
      throw invalid('rpc adapter must provide async getBlockNumber() and getTransfers({ fromBlock, toBlock })');
    }
    if (!Number.isSafeInteger(confirmations) || confirmations < 1) {
      throw invalid('confirmations must be an integer >= 1');
    }
    if (startBlock !== undefined) toBlockNumber(startBlock, 'startBlock');
    if (!Number.isSafeInteger(maxBlockRange) || maxBlockRange < 1) throw invalid('maxBlockRange must be an integer >= 1');
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1) throw invalid('pollIntervalMs must be an integer >= 1');
    if (onEvent !== undefined && typeof onEvent !== 'function') throw invalid('onEvent must be a function');
    this.#rpc = rpc;
    this.#confirmations = confirmations;
    this.#startBlock = startBlock;
    this.#maxBlockRange = maxBlockRange;
    this.#pollIntervalMs = pollIntervalMs;
    this.#now = now;
    this.#onEvent = onEvent;
    this.#setIntervalFn = setIntervalFn;
    this.#clearIntervalFn = clearIntervalFn;
  }

  get requiredConfirmations() { return this.#confirmations; }
  get lastScannedBlock() { return this.#lastScannedBlock; }
  get running() { return this.#timer !== null; }

  // Start watching an intent. `created` intents are submitted (pending);
  // terminal intents are rejected. Re-watching the same id is a no-op that
  // returns the current snapshot.
  watch(intent) {
    if (!intent || typeof intent !== 'object' || typeof intent.id !== 'string' || intent.id.length === 0) {
      throw invalid('watch() requires a payment intent');
    }
    if (intent.status !== 'created' && intent.status !== 'pending' && !TERMINAL_STATUSES.has(intent.status)) {
      throw invalid(`watch() requires a payment intent with a known status, got: ${intent.status}`);
    }
    // Re-validate the money fields so a hand-built or corrupted intent
    // cannot wedge the poll loop later (e.g. settle throwing every poll).
    validatePaymentParams(intent);
    if (Number.isNaN(Date.parse(intent.expiresAt))) {
      throw invalid('watch() requires an intent with a valid expiresAt');
    }
    const existing = this.#entries.get(intent.id);
    if (existing) return this.#snapshot(existing);
    if (TERMINAL_STATUSES.has(intent.status)) {
      throw new PaymentError('invalid_transition', `cannot watch a ${intent.status} payment intent`);
    }
    const now = this.#now();
    const pending = intent.status === 'created' ? transitionIntent(intent, 'submit', { now }) : intent;
    const entry = {
      intent: pending,
      status: 'watching',
      transfer: null,
      confirmations: 0,
      lastReorg: null,
      mismatches: [],
    };
    this.#entries.set(intent.id, entry);
    return this.#snapshot(entry);
  }

  getState(intentId) {
    const entry = this.#entries.get(intentId);
    return entry ? this.#snapshot(entry) : undefined;
  }

  list() {
    return [...this.#entries.values()].map((e) => this.#snapshot(e));
  }

  observedTransfers() {
    return [...this.#observed.values()];
  }

  settledTransfers() {
    return [...this.#settledKeys].map((k) => this.#observed.get(k)).filter(Boolean);
  }

  // Reconciliation report over watched intents vs settled transfers (the
  // money that actually counted). Pass { includeUnsettled: true } to also
  // surface duplicate/unexpected transfers still awaiting finality.
  reconcileReport({ includeUnsettled = false } = {}) {
    const expected = [...this.#entries.values()].map(({ intent }) => ({
      id: intent.id,
      amount: intent.amount,
      asset: intent.asset,
      recipient: normalizeRecipient(intent.recipient),
      ...(intent.reference !== undefined ? { reference: intent.reference } : {}),
    }));
    const observed = (includeUnsettled ? this.observedTransfers() : this.settledTransfers())
      .map((t) => ({
        txHash: t.txHash, amount: t.amount, asset: t.asset, recipient: normalizeRecipient(t.recipient),
        ...(t.reference !== undefined ? { reference: t.reference } : {}),
      }));
    return reconcile(expected, observed);
  }

  start(intervalMs = this.#pollIntervalMs) {
    if (this.#timer !== null) return this;
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw invalid('intervalMs must be an integer >= 1');
    this.#timer = this.#setIntervalFn(() => {
      // Poll errors are reported as events, never crash the loop.
      this.pollOnce().catch((err) => this.#emit({ type: 'poll_error', error: err }));
    }, intervalMs);
    this.#timer?.unref?.();
    return this;
  }

  stop() {
    if (this.#timer !== null) {
      this.#clearIntervalFn(this.#timer);
      this.#timer = null;
    }
    return this;
  }

  async pollOnce() {
    if (this.#polling) throw new PaymentError('poll_in_progress', 'a settlement poll is already in progress');
    this.#polling = true;
    try {
      const head = toBlockNumber(await this.#rpc.getBlockNumber(), 'head block');
      const fromBlock = this.#scanFrom(head);
      const fetched = fromBlock <= head ? await this.#fetchRange(fromBlock, head) : [];
      const events = [];
      const emit = (event) => { events.push(event); this.#emit(event); };

      this.#detectReorgs(fetched, fromBlock, head, emit);
      this.#ingest(fetched, head, emit);
      this.#advance(head, emit);

      this.#lastScannedBlock = head;
      return { head, fromBlock, events, reconciliation: this.reconcileReport() };
    } finally {
      this.#polling = false;
    }
  }

  // Re-scan from the earliest unfinalized sighting so a reorg that removes
  // it is observable (polling eth_getLogs never announces removals); other-
  // wise scan only new blocks. First poll starts at startBlock (default 0 —
  // set startBlock near the intent's creation block on a real chain).
  #scanFrom(head) {
    let from = this.#lastScannedBlock === null
      ? (this.#startBlock ?? 0)
      : this.#lastScannedBlock + 1;
    for (const entry of this.#entries.values()) {
      if (entry.status === 'seen' && entry.transfer) from = Math.min(from, entry.transfer.blockNumber);
    }
    if (head < (this.#lastScannedBlock ?? head)) from = Math.min(from, head);
    return Math.max(0, from);
  }

  async #fetchRange(fromBlock, toBlock) {
    const transfers = [];
    for (let start = fromBlock; start <= toBlock; start += this.#maxBlockRange) {
      const end = Math.min(start + this.#maxBlockRange - 1, toBlock);
      const batch = await this.#rpc.getTransfers({ fromBlock: start, toBlock: end });
      if (!Array.isArray(batch)) throw invalid('rpc.getTransfers must return an array');
      for (const raw of batch) transfers.push(validateTransfer(raw));
    }
    return transfers;
  }

  #detectReorgs(fetched, fromBlock, head, emit) {
    const byKey = new Map(fetched.map((t) => [transferKey(t), t]));
    for (const entry of this.#entries.values()) {
      if (entry.status !== 'seen' || !entry.transfer) continue;
      const seen = entry.transfer;
      const current = byKey.get(transferKey(seen));
      const hashChanged = current && seen.blockHash !== undefined
        && current.blockHash !== undefined && current.blockHash !== seen.blockHash;
      const vanished = !current && seen.blockNumber >= fromBlock;
      if (!hashChanged && !vanished) continue;
      // Roll back the pending settlement; the intent can settle again if the
      // payment is re-included on the canonical chain.
      entry.status = 'watching';
      entry.transfer = null;
      entry.confirmations = 0;
      entry.lastReorg = Object.freeze({ txHash: seen.txHash, blockNumber: seen.blockNumber, at: this.#now().toISOString() });
      if (!current) this.#observed.delete(transferKey(seen));
      emit({
        type: 'reorged', intentId: entry.intent.id, intent: entry.intent,
        transfer: seen, confirmations: 0, requiredConfirmations: this.#confirmations, head,
      });
    }
    // Unmatched observations inside the scanned range that vanished were
    // reorged out too; settled transfers are final and always retained.
    for (const [key, transfer] of this.#observed) {
      if (this.#settledKeys.has(key) || byKey.has(key)) continue;
      if (transfer.blockNumber >= fromBlock && transfer.blockNumber <= head) this.#observed.delete(key);
      else if (transfer.blockNumber > head) this.#observed.delete(key);
    }
  }

  #ingest(fetched, head, emit) {
    const claimed = new Set(
      [...this.#entries.values()].filter((e) => e.transfer).map((e) => transferKey(e.transfer)),
    );
    for (const transfer of fetched) {
      const key = transferKey(transfer);
      this.#observed.set(key, transfer);
      if (claimed.has(key) || this.#settledKeys.has(key)) continue; // idempotent re-delivery

      const entry = this.#match(transfer, emit);
      if (!entry) continue;
      claimed.add(key);
      entry.status = 'seen';
      entry.transfer = transfer;
      entry.confirmations = Math.max(0, head - transfer.blockNumber + 1);
      emit({
        type: 'seen', intentId: entry.intent.id, intent: entry.intent, transfer,
        confirmations: entry.confirmations, requiredConfirmations: this.#confirmations, head,
      });
    }
  }

  // Match by reference when both sides carry one (amount/asset/recipient
  // must still agree exactly, else it is a mismatch, never a settlement);
  // otherwise by exact amount + asset + recipient (+ chain when present).
  // A transfer settles at most one intent: the earliest watched match.
  #match(transfer, emit) {
    for (const entry of this.#entries.values()) {
      if (entry.status !== 'watching') continue;
      const { intent } = entry;
      if (transfer.chain !== undefined && transfer.chain !== intent.chain) continue;
      const agrees = parseAmount(transfer.amount) === parseAmount(intent.amount)
        && transfer.asset === intent.asset
        && normalizeRecipient(transfer.recipient) === normalizeRecipient(intent.recipient);
      if (intent.reference !== undefined && transfer.reference !== undefined) {
        if (transfer.reference !== intent.reference) continue;
        if (agrees) return entry;
        if (!entry.mismatches.some((m) => transferKey(m) === transferKey(transfer))) {
          entry.mismatches.push(transfer);
          emit({
            type: 'mismatch', intentId: intent.id, intent, transfer,
            confirmations: 0, requiredConfirmations: this.#confirmations,
          });
        }
        return null;
      }
      if (agrees) return entry;
    }
    return null;
  }

  #advance(head, emit) {
    const now = this.#now();
    for (const entry of this.#entries.values()) {
      if (entry.status === 'settled' || entry.status === 'expired') continue;
      if (entry.status === 'seen' && entry.transfer) {
        const confirmations = Math.max(0, head - entry.transfer.blockNumber + 1);
        if (confirmations !== entry.confirmations) {
          entry.confirmations = confirmations;
          emit({
            type: 'confirmation', intentId: entry.intent.id, intent: entry.intent,
            transfer: entry.transfer, confirmations,
            requiredConfirmations: this.#confirmations, head,
          });
        }
        if (confirmations >= this.#confirmations && this.#settle(entry, now, head, emit)) {
          continue;
        }
      }
      if (now.getTime() >= Date.parse(entry.intent.expiresAt)) {
        entry.intent = transitionIntent(entry.intent, 'expire', { now });
        entry.status = 'expired';
        entry.transfer = null;
        entry.confirmations = 0;
        emit({
          type: 'expired', intentId: entry.intent.id, intent: entry.intent,
          confirmations: 0, requiredConfirmations: this.#confirmations, head,
        });
      }
    }
  }

  #settle(entry, now, head, emit) {
    // If the transfer landed before expiry but finality was only observed
    // after it, settle as of the block time rather than expiring a payment
    // that was in fact made in time.
    let settleAt = now;
    if (now.getTime() >= Date.parse(entry.intent.expiresAt)) {
      const ts = entry.transfer.timestamp === undefined ? null
        : new Date(typeof entry.transfer.timestamp === 'number'
          ? entry.transfer.timestamp * 1000
          : entry.transfer.timestamp);
      if (ts && !Number.isNaN(ts.getTime()) && ts.getTime() < Date.parse(entry.intent.expiresAt)) {
        settleAt = ts;
      } else {
        return false; // expired before finality; caller expires the intent
      }
    }
    entry.intent = transitionIntent(entry.intent, 'settle', { now: settleAt });
    entry.status = 'settled';
    this.#settledKeys.add(transferKey(entry.transfer));
    emit({
      type: 'settled', intentId: entry.intent.id, intent: entry.intent,
      transfer: entry.transfer, confirmations: entry.confirmations,
      requiredConfirmations: this.#confirmations, head,
    });
    return true;
  }

  #snapshot(entry) {
    return Object.freeze({
      intentId: entry.intent.id,
      intent: entry.intent,
      status: entry.status,
      transfer: entry.transfer,
      confirmations: entry.confirmations,
      requiredConfirmations: this.#confirmations,
      lastReorg: entry.lastReorg,
      mismatches: Object.freeze([...entry.mismatches]),
    });
  }

  #emit(event) {
    const frozen = Object.freeze({ at: this.#now().toISOString(), ...event });
    this.emit(event.type, frozen);
    this.#onEvent?.(frozen);
  }
}
