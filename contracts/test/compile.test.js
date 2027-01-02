// Contract compile/ABI/source-regression tests (node:test, no EVM execution).
//
// These tests prove the Solidity compiles cleanly with the pinned solc and
// that the public interface + key safety guards are present. They do NOT
// execute the contracts on an EVM and are NOT an audit. Behavioural rules
// are mirrored and tested in packages/core; EVM-level unit/fuzz/invariant
// tests are a day-3+ item (see docs/research/2026-12-31-contract-tooling.md).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compileContracts,
  MAX_RUNTIME_BYTES,
} from '../../scripts/compile-contracts.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const result = compileContracts({ root: repoRoot });
const byName = new Map(result.contracts.map((c) => [c.name, c]));

function abiNames(contract, type) {
  return contract.abi.filter((e) => e.type === type).map((e) => e.name);
}

function source(file) {
  return readFileSync(join(repoRoot, file), 'utf8');
}

test('both contracts compile with pinned solc, zero errors and warnings', () => {
  assert.match(result.version, /^0\.8\.26\+/);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual([...byName.keys()].sort(), ['ReserveAttestation', 'Stablecoin']);
});

test('bytecode is non-empty and deployed code fits the EIP-170 limit', () => {
  for (const c of result.contracts) {
    assert.ok(c.bytecodeBytes > 0, `${c.name} creation bytecode empty`);
    assert.ok(c.deployedBytecodeBytes > 0, `${c.name} deployed bytecode empty`);
    assert.ok(
      c.deployedBytecodeBytes <= MAX_RUNTIME_BYTES,
      `${c.name} deployed bytecode ${c.deployedBytecodeBytes} > ${MAX_RUNTIME_BYTES}`,
    );
    assert.match(c.bytecode, /^[0-9a-f]+$/i);
  }
});

test('Stablecoin ABI exposes ERC-20 + issuer controls', () => {
  const stablecoin = byName.get('Stablecoin');
  const functions = abiNames(stablecoin, 'function');
  for (const fn of [
    'name', 'symbol', 'decimals', 'totalSupply', 'balanceOf', 'allowance',
    'transfer', 'approve', 'transferFrom',
    'mint', 'burn', 'freeze', 'unfreeze', 'pause', 'unpause',
    'setMinter', 'setBurner', 'transferOwnership',
    'owner', 'isMinter', 'isBurner', 'isFrozen', 'paused',
  ]) {
    assert.ok(functions.includes(fn), `Stablecoin missing function ${fn}`);
  }
  const events = abiNames(stablecoin, 'event');
  for (const ev of [
    'Transfer', 'Approval', 'Mint', 'Burn',
    'AccountFrozen', 'AccountUnfrozen', 'Paused', 'Unpaused',
    'MinterSet', 'BurnerSet', 'OwnershipTransferred',
  ]) {
    assert.ok(events.includes(ev), `Stablecoin missing event ${ev}`);
  }
  const errors = abiNames(stablecoin, 'error');
  for (const err of [
    'NotOwner', 'NotMinter', 'NotBurner', 'ZeroAddress', 'ZeroAmount',
    'InsufficientBalance', 'InsufficientAllowance', 'AccountIsFrozen',
    'ContractPaused', 'ContractNotPaused',
  ]) {
    assert.ok(errors.includes(err), `Stablecoin missing error ${err}`);
  }
  const ctor = stablecoin.abi.find((e) => e.type === 'constructor');
  assert.deepEqual(
    ctor.inputs.map((i) => i.type),
    ['string', 'string', 'address'],
  );
});

test('ReserveAttestation ABI exposes publish/read/coverage surface', () => {
  const attestation = byName.get('ReserveAttestation');
  const functions = abiNames(attestation, 'function');
  for (const fn of [
    'owner', 'isAttestor', 'setAttestor', 'transferOwnership',
    'publish', 'attestationCount', 'getAttestation', 'latest',
    'latestCoveragePpm', 'isFullyBacked',
  ]) {
    assert.ok(functions.includes(fn), `ReserveAttestation missing function ${fn}`);
  }
  const events = abiNames(attestation, 'event');
  for (const ev of ['AttestationPublished', 'AttestorSet', 'OwnershipTransferred']) {
    assert.ok(events.includes(ev), `ReserveAttestation missing event ${ev}`);
  }
});

test('frozen-spender guards stay in approve and transferFrom (regression)', () => {
  const src = source('contracts/Stablecoin.sol');
  const approve = src.slice(src.indexOf('function approve'), src.indexOf('function transferFrom'));
  const transferFrom = src.slice(src.indexOf('function transferFrom'), src.indexOf('function _transfer'));
  // Non-zero approval to a frozen spender must revert; revoking (0) stays allowed.
  assert.match(approve, /value != 0 && isFrozen\[spender\]/);
  assert.match(approve, /isFrozen\[msg\.sender\]/);
  // A frozen spender must not move funds under a pre-existing allowance.
  assert.match(transferFrom, /isFrozen\[msg\.sender\]/);
  // Sender/recipient freeze checks live in the shared internal transfer.
  const internal = src.slice(src.indexOf('function _transfer'));
  assert.match(internal, /isFrozen\[from\]/);
  assert.match(internal, /isFrozen\[to\]/);
});

test('frozen-minter guard stays in mint; zero liabilities root is refused', () => {
  const src = source('contracts/Stablecoin.sol');
  const mint = src.slice(src.indexOf('function mint'), src.indexOf('function burn'));
  // A frozen minter must not create supply; recipient freeze check stays too.
  assert.match(mint, /isFrozen\[msg\.sender\]/);
  assert.match(mint, /isFrozen\[to\]/);

  const attestation = source('contracts/ReserveAttestation.sol');
  const publish = attestation.slice(
    attestation.indexOf('function publish'),
    attestation.indexOf('function attestationCount'),
  );
  assert.match(publish, /liabilitiesRoot == bytes32\(0\)/);
  assert.match(publish, /ZeroLiabilitiesRoot/);
});

test('sources keep licence, pragma, research warnings, no dangerous opcodes', () => {
  for (const file of ['contracts/Stablecoin.sol', 'contracts/ReserveAttestation.sol']) {
    const src = source(file);
    assert.match(src, /SPDX-License-Identifier: MIT/);
    assert.match(src, /pragma solidity \^0\.8\.24;/);
    assert.match(src, /UNAUDITED, TESTNET \/ RESEARCH ONLY/);
    assert.doesNotMatch(src, /\b(selfdestruct|delegatecall|suicide)\b/);
  }
});
