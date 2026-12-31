import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StablecoinLedger, LedgerError, MAX_UINT256, parseAmount, formatAmount } from '../src/index.js';

const OWNER = 'owner', MINTER = 'minter', BURNER = 'burner', ALICE = 'alice', BOB = 'bob';

function fresh() {
  const l = new StablecoinLedger({ owner: OWNER });
  l.setMinter(OWNER, MINTER, true);
  l.setBurner(OWNER, BURNER, true);
  return l;
}
const code = (fn) => {
  try { fn(); } catch (e) { assert.ok(e instanceof LedgerError); return e.code; }
  assert.fail('expected throw');
};

test('amounts: parse/format round-trip and edges', () => {
  assert.equal(parseAmount('0'), 0n);
  assert.equal(parseAmount('1'), 1_000_000n);
  assert.equal(parseAmount('12.34'), 12_340_000n);
  assert.equal(parseAmount('0.000001'), 1n);
  assert.equal(formatAmount(0n), '0');
  assert.equal(formatAmount(1_000_000n), '1');
  assert.equal(formatAmount(12_340_000n), '12.34');
  assert.equal(formatAmount(1n), '0.000001');
  for (const bad of ['', '-1', '1e6', '1,000', '1.1234567', '.5', '01', ' 1', 1, 1.5, null]) {
    assert.throws(() => parseAmount(bad), TypeError, JSON.stringify(bad));
  }
  assert.throws(() => formatAmount(1.5), TypeError);
  assert.throws(() => formatAmount(-1n), RangeError);
});

test('mint: role, supply, balances, events', () => {
  const l = fresh();
  assert.equal(code(() => l.mint(ALICE, ALICE, 100n)), 'NotMinter');
  assert.equal(code(() => l.mint(MINTER, ALICE, 0n)), 'ZeroAmount');
  assert.equal(code(() => l.mint(MINTER, '', 100n)), 'ZeroAddress');
  assert.equal(code(() => l.mint(MINTER, ALICE, 100)), 'InvalidAmount');
  l.mint(MINTER, ALICE, parseAmount('100.5'));
  assert.equal(l.balanceOf(ALICE), 100_500_000n);
  assert.equal(l.totalSupply, 100_500_000n);
  assert.deepEqual(l.events().map(e => e.type).slice(-2), ['Transfer', 'Mint']);
});

test('burn: only burner, own balance, supply shrinks', () => {
  const l = fresh();
  l.mint(MINTER, BURNER, 500n);
  assert.equal(code(() => l.burn(ALICE, 1n)), 'NotBurner');
  assert.equal(code(() => l.burn(BURNER, 501n)), 'InsufficientBalance');
  assert.equal(code(() => l.burn(BURNER, 0n)), 'ZeroAmount');
  l.burn(BURNER, 500n);
  assert.equal(l.balanceOf(BURNER), 0n);
  assert.equal(l.totalSupply, 0n);
});

test('transfer: happy path, insufficient, zero allowed, self-transfer', () => {
  const l = fresh();
  l.mint(MINTER, ALICE, 1000n);
  l.transfer(ALICE, BOB, 400n);
  assert.equal(l.balanceOf(ALICE), 600n);
  assert.equal(l.balanceOf(BOB), 400n);
  assert.equal(code(() => l.transfer(ALICE, BOB, 601n)), 'InsufficientBalance');
  assert.equal(code(() => l.transfer(ALICE, '', 1n)), 'ZeroAddress');
  l.transfer(ALICE, BOB, 0n); // ERC-20 zero transfer is legal
  l.transfer(ALICE, ALICE, 600n);
  assert.equal(l.balanceOf(ALICE), 600n);
});

test('freeze: blocks send, receive, mint, approve; unfreeze restores', () => {
  const l = fresh();
  l.mint(MINTER, ALICE, 1000n);
  assert.equal(code(() => l.freeze(ALICE, BOB)), 'NotOwner');
  l.freeze(OWNER, ALICE);
  assert.equal(code(() => l.transfer(ALICE, BOB, 1n)), 'AccountIsFrozen');
  assert.equal(code(() => l.transfer(BOB, ALICE, 1n)), 'AccountIsFrozen');
  assert.equal(code(() => l.mint(MINTER, ALICE, 1n)), 'AccountIsFrozen');
  assert.equal(code(() => l.approve(ALICE, BOB, 1n)), 'AccountIsFrozen');
  l.unfreeze(OWNER, ALICE);
  l.transfer(ALICE, BOB, 1n);
  assert.equal(l.balanceOf(BOB), 1n);
});

test('pause: blocks mint/burn/transfer/approve; admin still works', () => {
  const l = fresh();
  l.mint(MINTER, ALICE, 1000n);
  l.mint(MINTER, BURNER, 100n);
  assert.equal(code(() => l.pause(ALICE)), 'NotOwner');
  l.pause(OWNER);
  assert.equal(code(() => l.pause(OWNER)), 'ContractPaused');
  assert.equal(code(() => l.transfer(ALICE, BOB, 1n)), 'ContractPaused');
  assert.equal(code(() => l.mint(MINTER, ALICE, 1n)), 'ContractPaused');
  assert.equal(code(() => l.burn(BURNER, 1n)), 'ContractPaused');
  assert.equal(code(() => l.approve(ALICE, BOB, 1n)), 'ContractPaused');
  l.freeze(OWNER, BOB); // compliance actions remain available while paused
  l.unpause(OWNER);
  assert.equal(code(() => l.unpause(OWNER)), 'ContractNotPaused');
  l.unfreeze(OWNER, BOB);
  l.transfer(ALICE, BOB, 1n);
  assert.equal(l.balanceOf(BOB), 1n);
});

test('allowance: approve/transferFrom, decrement, infinite, revoke', () => {
  const l = fresh();
  l.mint(MINTER, ALICE, 1000n);
  assert.equal(code(() => l.transferFrom(BOB, ALICE, BOB, 1n)), 'InsufficientAllowance');
  l.approve(ALICE, BOB, 300n);
  assert.equal(l.allowance(ALICE, BOB), 300n);
  l.transferFrom(BOB, ALICE, BOB, 120n);
  assert.equal(l.allowance(ALICE, BOB), 180n);
  assert.equal(l.balanceOf(BOB), 120n);
  assert.equal(code(() => l.transferFrom(BOB, ALICE, BOB, 181n)), 'InsufficientAllowance');
  l.approve(ALICE, BOB, MAX_UINT256);
  l.transferFrom(BOB, ALICE, BOB, 100n);
  assert.equal(l.allowance(ALICE, BOB), MAX_UINT256); // infinite not decremented
  l.approve(ALICE, BOB, 0n); // revoke
  assert.equal(code(() => l.transferFrom(BOB, ALICE, BOB, 1n)), 'InsufficientAllowance');
});

test('roles & ownership: grant/revoke, transfer ownership', () => {
  const l = fresh();
  l.setMinter(OWNER, MINTER, false);
  assert.equal(code(() => l.mint(MINTER, ALICE, 1n)), 'NotMinter');
  assert.equal(code(() => l.setMinter(ALICE, ALICE, true)), 'NotOwner');
  assert.equal(code(() => l.transferOwnership(OWNER, '')), 'ZeroAddress');
  l.transferOwnership(OWNER, ALICE);
  assert.equal(code(() => l.pause(OWNER)), 'NotOwner');
  l.pause(ALICE);
  assert.equal(l.paused, true);
});

test('invariant: sum of balances always equals totalSupply', () => {
  const l = fresh();
  l.mint(MINTER, ALICE, parseAmount('1000'));
  l.mint(MINTER, BURNER, parseAmount('50'));
  l.transfer(ALICE, BOB, parseAmount('123.456'));
  l.approve(ALICE, BOB, parseAmount('10'));
  l.transferFrom(BOB, ALICE, BURNER, parseAmount('10'));
  l.burn(BURNER, parseAmount('60'));
  const sum = l.balances().reduce((a, b) => a + b.balance, 0n);
  assert.equal(sum, l.totalSupply);
});

test('frozen spender: cannot use pre-existing allowance or gain new allowance', () => {
  const l = fresh();
  l.mint(MINTER, ALICE, 1000n);
  l.approve(ALICE, BOB, 300n);
  l.freeze(OWNER, BOB);
  // Pre-existing allowance must not let a frozen spender move funds.
  assert.equal(code(() => l.transferFrom(BOB, ALICE, BOB, 100n)), 'AccountIsFrozen');
  assert.equal(l.allowance(ALICE, BOB), 300n); // unchanged after revert
  assert.equal(l.balanceOf(ALICE), 1000n);
  // No new allowance for a frozen spender, but revocation stays allowed.
  assert.equal(code(() => l.approve(ALICE, BOB, 500n)), 'AccountIsFrozen');
  l.approve(ALICE, BOB, 0n);
  assert.equal(l.allowance(ALICE, BOB), 0n);
  // After unfreeze the normal path works again.
  l.unfreeze(OWNER, BOB);
  l.approve(ALICE, BOB, 50n);
  l.transferFrom(BOB, ALICE, BOB, 50n);
  assert.equal(l.balanceOf(BOB), 50n);
});
