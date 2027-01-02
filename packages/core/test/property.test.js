// Property / fuzz-style tests for the core ledger (day 3 hardening).
//
// Deterministic seeded RNG (mulberry32) — no new dependencies, failures are
// reproducible from the seed in the test name/assertion message. Instead of
// mirroring the whole implementation as a shadow model, the main test drives
// random operation sequences (including invalid callers, amounts, frozen and
// paused states) and asserts invariants after every single operation:
//   - sum of balances == totalSupply, balances never negative, supply <= uint256
//   - a failed operation changes nothing (atomicity, incl. events)
//   - supply changes only via successful mint/burn, by exactly the amount
//   - a frozen account's balance never moves; a frozen spender's allowance
//     never increases
//   - while paused, every value-moving operation reverts ContractPaused

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  StablecoinLedger, LedgerError, MAX_UINT256, parseAmount, formatAmount,
} from '../src/index.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ACCOUNTS = ['owner', 'minter', 'burner', 'alice', 'bob', 'carol', 'dave'];

function snapshot(ledger) {
  return {
    owner: ledger.owner,
    paused: ledger.paused,
    totalSupply: ledger.totalSupply,
    balances: new Map(ACCOUNTS.map((a) => [a, ledger.balanceOf(a)])),
    allowances: new Map(
      ACCOUNTS.flatMap((o) => ACCOUNTS.map((s) => [`${o}->${s}`, ledger.allowance(o, s)])),
    ),
    frozen: new Set(ACCOUNTS.filter((a) => ledger.isFrozen(a))),
    minters: new Set(ACCOUNTS.filter((a) => ledger.isMinter(a))),
    burners: new Set(ACCOUNTS.filter((a) => ledger.isBurner(a))),
    events: ledger.events().length,
  };
}

test('property: random op sequences preserve ledger invariants (seeded)', () => {
  const counters = { ok: 0, failed: 0, mint: 0, burn: 0, transfer: 0, transferFrom: 0, pausedRevert: 0 };

  for (const seed of [1, 42, 777, 31337, 20270101]) {
    const rand = mulberry32(seed);
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const chance = (p) => rand() < p;
    const amount = () => {
      const r = rand();
      if (r < 0.55) return BigInt(Math.floor(rand() * 2000));
      if (r < 0.75) return BigInt(Math.floor(rand() * 10_000_000));
      if (r < 0.83) return 0n;
      if (r < 0.88) return 10n ** 12n;
      if (r < 0.92) return MAX_UINT256;
      if (r < 0.96) return MAX_UINT256 + 1n;
      return -1n;
    };
    const account = () => (chance(0.03) ? pick(['', 'x\0y']) : pick(ACCOUNTS));

    const ledger = new StablecoinLedger({ owner: 'owner' });
    ledger.setMinter('owner', 'minter', true);
    ledger.setBurner('owner', 'burner', true);
    ledger.mint('minter', 'alice', 1_000_000n);
    ledger.mint('minter', 'burner', 100_000n);

    for (let step = 0; step < 1500; step++) {
      const before = snapshot(ledger);
      // Bias towards unpausing so most steps exercise value operations
      // rather than bouncing off the pause switch.
      const roll = before.paused && chance(0.6) ? 0.885 : rand();
      let op; let value = 0n; let supplyDelta = 0n; let isValueOp = false;
      const run = () => {
        if (roll < 0.18) {
          op = 'mint'; isValueOp = true; value = amount();
          ledger.mint(chance(0.8) ? 'minter' : account(), account(), value);
          supplyDelta = value;
        } else if (roll < 0.26) {
          op = 'burn'; isValueOp = true; value = amount();
          ledger.burn(chance(0.8) ? 'burner' : account(), value);
          supplyDelta = -value;
        } else if (roll < 0.48) {
          op = 'transfer'; isValueOp = true;
          ledger.transfer(account(), account(), amount());
        } else if (roll < 0.60) {
          op = 'approve'; isValueOp = true;
          ledger.approve(account(), account(), amount());
        } else if (roll < 0.74) {
          op = 'transferFrom'; isValueOp = true;
          // Half the time spend against a real existing allowance, otherwise
          // random triples almost never align and the path goes untested.
          const funded = ACCOUNTS.flatMap((o) => ACCOUNTS
            .filter((s) => ledger.allowance(o, s) > 0n)
            .map((s) => [o, s]));
          if (funded.length && chance(0.6)) {
            const [from, spender] = pick(funded);
            const cap = ledger.allowance(from, spender);
            const spend = cap > 5000n ? BigInt(Math.floor(rand() * 5000)) : cap;
            ledger.transferFrom(spender, from, account(), spend);
          } else {
            ledger.transferFrom(account(), account(), account(), amount());
          }
        } else if (roll < 0.79) {
          op = 'freeze';
          ledger.freeze(chance(0.85) ? ledger.owner : account(), pick(ACCOUNTS));
        } else if (roll < 0.84) {
          op = 'unfreeze';
          ledger.unfreeze(chance(0.85) ? ledger.owner : account(), pick(ACCOUNTS));
        } else if (roll < 0.87) {
          op = 'pause';
          ledger.pause(chance(0.85) ? ledger.owner : account());
        } else if (roll < 0.90) {
          op = 'unpause';
          ledger.unpause(chance(0.85) ? ledger.owner : account());
        } else if (roll < 0.94) {
          op = 'setMinter';
          ledger.setMinter(ledger.owner, pick(ACCOUNTS), chance(0.7));
        } else if (roll < 0.98) {
          op = 'setBurner';
          ledger.setBurner(ledger.owner, pick(ACCOUNTS), chance(0.7));
        } else {
          op = 'transferOwnership';
          ledger.transferOwnership(ledger.owner, pick(ACCOUNTS));
        }
      };

      let error = null;
      try { run(); } catch (e) { error = e; }
      const after = snapshot(ledger);
      const ctx = `seed=${seed} step=${step} op=${op}`;

      if (error) {
        counters.failed++;
        assert.ok(error instanceof LedgerError, `${ctx}: unexpected error ${error}`);
        // Atomicity: a reverted operation must leave no trace.
        assert.deepEqual(after, before, `${ctx}: failed op mutated state (${error.code})`);
        if (before.paused && isValueOp) {
          assert.equal(error.code, 'ContractPaused', `${ctx}: paused value op`);
          counters.pausedRevert++;
        }
      } else {
        counters.ok++;
        if (op in counters) counters[op]++;
        assert.equal(
          after.totalSupply, before.totalSupply + supplyDelta,
          `${ctx}: supply delta`,
        );
        if (before.paused) assert.ok(!isValueOp, `${ctx}: value op succeeded while paused`);
      }

      // Invariants that must hold after every operation, success or failure.
      let sum = 0n;
      for (const [acct, bal] of after.balances) {
        assert.ok(bal >= 0n, `${ctx}: negative balance for ${acct}`);
        sum += bal;
      }
      assert.equal(sum, after.totalSupply, `${ctx}: sum(balances) != totalSupply`);
      assert.ok(after.totalSupply <= MAX_UINT256, `${ctx}: supply exceeds uint256`);
      assert.equal(
        ledger.balances().reduce((acc, b) => acc + b.balance, 0n),
        after.totalSupply,
        `${ctx}: balances() snapshot disagrees with supply`,
      );
      for (const acct of before.frozen) {
        assert.equal(
          after.balances.get(acct), before.balances.get(acct),
          `${ctx}: frozen account ${acct} balance moved`,
        );
        for (const owner of ACCOUNTS) {
          assert.ok(
            after.allowances.get(`${owner}->${acct}`) <= before.allowances.get(`${owner}->${acct}`),
            `${ctx}: frozen spender ${acct} gained allowance`,
          );
        }
      }
      for (const allowed of after.allowances.values()) {
        assert.ok(allowed >= 0n && allowed <= MAX_UINT256, `${ctx}: allowance out of range`);
      }
    }
  }

  // The fuzz must actually exercise the interesting paths, not vacuously pass.
  assert.ok(counters.ok > 1000, JSON.stringify(counters));
  assert.ok(counters.failed > 1000, JSON.stringify(counters));
  assert.ok(counters.mint > 80 && counters.burn > 20, JSON.stringify(counters));
  assert.ok(counters.transfer > 100 && counters.transferFrom > 50, JSON.stringify(counters));
  assert.ok(counters.pausedRevert > 20, JSON.stringify(counters));
});

test('property: allowance accounting matches a shadow model incl. infinite approval', () => {
  for (const seed of [7, 99, 123456]) {
    const rand = mulberry32(seed);
    const ledger = new StablecoinLedger({ owner: 'owner' });
    ledger.setMinter('owner', 'minter', true);
    ledger.mint('minter', 'alice', 1_000_000n);
    const shadow = { alice: 1_000_000n, bob: 0n, allowance: 0n };

    for (let step = 0; step < 600; step++) {
      const ctx = `seed=${seed} step=${step}`;
      const value = rand() < 0.1
        ? MAX_UINT256
        : BigInt(Math.floor(rand() * 3000));
      if (rand() < 0.4) {
        ledger.approve('alice', 'bob', value);
        shadow.allowance = value;
      } else {
        let error = null;
        try { ledger.transferFrom('bob', 'alice', 'bob', value); } catch (e) { error = e; }
        if (shadow.allowance < value) {
          assert.equal(error?.code, 'InsufficientAllowance', ctx);
        } else if (shadow.alice < value) {
          assert.equal(error?.code, 'InsufficientBalance', ctx);
        } else {
          assert.equal(error, null, ctx);
          if (shadow.allowance !== MAX_UINT256) shadow.allowance -= value;
          shadow.alice -= value;
          shadow.bob += value;
        }
      }
      assert.equal(ledger.allowance('alice', 'bob'), shadow.allowance, ctx);
      assert.equal(ledger.balanceOf('alice'), shadow.alice, ctx);
      assert.equal(ledger.balanceOf('bob'), shadow.bob, ctx);
      assert.equal(ledger.totalSupply, 1_000_000n, ctx);
    }
  }
});

test('property: amount parse/format round-trips; malformed strings never parse', () => {
  const rand = mulberry32(20270101);
  const cases = [0n, 1n, 999_999n, 1_000_000n, 1_000_001n, 10n ** 18n, MAX_UINT256];
  for (let i = 0; i < 2000; i++) {
    const digits = 1 + Math.floor(rand() * 18);
    let v = 0n;
    for (let d = 0; d < digits; d++) v = v * 10n + BigInt(Math.floor(rand() * 10));
    cases.push(v);
  }
  for (const v of cases) {
    const s = formatAmount(v);
    assert.equal(parseAmount(s), v, `round-trip ${v} via "${s}"`);
    assert.match(s, /^(0|[1-9]\d*)(\.\d*[1-9])?$/, `canonical format "${s}"`);
  }
  // Random junk: anything that parses must be a well-formed decimal that
  // round-trips; everything else must throw TypeError, never silently coerce.
  const charset = '0123456789.eE+-,_ ';
  for (let i = 0; i < 2000; i++) {
    const len = Math.floor(rand() * 12);
    let s = '';
    for (let c = 0; c < len; c++) s += charset[Math.floor(rand() * charset.length)];
    try {
      const parsed = parseAmount(s);
      assert.match(s, /^(0|[1-9]\d*)(\.\d{1,6})?$/, `parsed malformed "${s}"`);
      assert.equal(parseAmount(formatAmount(parsed)), parsed);
    } catch (e) {
      assert.ok(e instanceof TypeError, `"${s}" threw ${e}`);
    }
  }
});

test('regression: frozen minter cannot mint; uint256 bounds enforced', () => {
  const ledger = new StablecoinLedger({ owner: 'owner' });
  ledger.setMinter('owner', 'minter', true);
  ledger.setBurner('owner', 'burner', true);
  const code = (fn) => {
    try { fn(); } catch (e) { assert.ok(e instanceof LedgerError); return e.code; }
    assert.fail('expected throw');
  };

  // Frozen-spender principle applied to the minter role.
  ledger.freeze('owner', 'minter');
  assert.equal(code(() => ledger.mint('minter', 'alice', 100n)), 'AccountIsFrozen');
  assert.equal(ledger.totalSupply, 0n);
  ledger.unfreeze('owner', 'minter');

  // Amounts above uint256 are unrepresentable on-chain; refuse them here.
  assert.equal(code(() => ledger.mint('minter', 'alice', MAX_UINT256 + 1n)), 'AmountOverflow');
  assert.equal(code(() => ledger.approve('alice', 'bob', MAX_UINT256 + 1n)), 'AmountOverflow');
  assert.equal(code(() => ledger.transfer('alice', 'bob', MAX_UINT256 + 1n)), 'AmountOverflow');
  // Cumulative supply overflow: minting the max is legal, one more base unit is not.
  ledger.mint('minter', 'alice', MAX_UINT256);
  assert.equal(ledger.totalSupply, MAX_UINT256);
  assert.equal(code(() => ledger.mint('minter', 'alice', 1n)), 'AmountOverflow');
  assert.equal(ledger.balanceOf('alice'), MAX_UINT256);
  ledger.transfer('alice', 'bob', MAX_UINT256);
  assert.equal(ledger.balanceOf('bob'), MAX_UINT256);
});

test('regression: address/role input hardening', () => {
  const ledger = new StablecoinLedger({ owner: 'owner' });
  ledger.setMinter('owner', 'minter', true);
  ledger.mint('minter', 'alice', 1000n);
  const code = (fn) => {
    try { fn(); } catch (e) { assert.ok(e instanceof LedgerError); return e.code; }
    assert.fail('expected throw');
  };

  // NUL in an address could collide allowance keys (owner\0spender join).
  assert.equal(code(() => ledger.mint('minter', 'a\0b', 1n)), 'ZeroAddress');
  assert.equal(code(() => ledger.approve('alice', 'b\0c', 1n)), 'ZeroAddress');
  assert.equal(code(() => ledger.freeze('owner', 'a\0b')), 'ZeroAddress');
  // The empty string is the zero-address analogue: it can never act.
  assert.equal(code(() => ledger.transfer('', 'bob', 0n)), 'ZeroAddress');
  assert.equal(code(() => ledger.approve('', 'bob', 1n)), 'ZeroAddress');
  assert.equal(code(() => ledger.transferFrom('', 'alice', 'bob', 0n)), 'ZeroAddress');
  assert.equal(code(() => ledger.transferFrom('bob', '', 'bob', 0n)), 'ZeroAddress');
  // Truthy non-booleans must not grant roles ('false' string trap).
  assert.throws(() => ledger.setMinter('owner', 'mallory', 'false'), TypeError);
  assert.throws(() => ledger.setBurner('owner', 'mallory', 1), TypeError);
  assert.equal(ledger.isMinter('mallory'), false);
  // Supply/owner/paused are read-only from outside, like contract state.
  assert.throws(() => { ledger.totalSupply = 999n; }, TypeError);
  assert.throws(() => { ledger.owner = 'mallory'; }, TypeError);
  assert.throws(() => { ledger.paused = true; }, TypeError);
  assert.equal(ledger.totalSupply, 1000n);
  // Constructor metadata must be usable strings.
  assert.throws(() => new StablecoinLedger({ owner: 'o', name: '' }), TypeError);
  assert.throws(() => new StablecoinLedger({ owner: 'o', symbol: 42 }), TypeError);
});
