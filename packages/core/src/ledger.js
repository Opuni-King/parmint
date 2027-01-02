// JS mirror of contracts/Stablecoin.sol ledger rules, so the logic is
// testable without an EVM. Keep behaviour in sync with the contract:
// same roles, same freeze/pause checks, same errors (as typed exceptions).
//
// Addresses are opaque non-empty strings here (chain-specific validation
// lives in the adapters). Amounts are bigint base units (6 decimals).

export class LedgerError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'LedgerError';
    this.code = code;
  }
}

const MAX_UINT256 = (1n << 256n) - 1n;

function requireAddress(addr, label = 'address') {
  // NUL is rejected because allowance keys join owner/spender with '\0';
  // an address containing NUL could collide with a different (owner, spender)
  // pair and inherit its allowance.
  if (typeof addr !== 'string' || addr.length === 0 || addr.includes('\0')) {
    throw new LedgerError('ZeroAddress', `${label} must be a non-empty string without NUL`);
  }
}

function requireAmount(value, { allowZero = false } = {}) {
  if (typeof value !== 'bigint') {
    throw new LedgerError('InvalidAmount', 'amount must be a bigint of base units');
  }
  if (value < 0n) throw new LedgerError('InvalidAmount', 'amount must not be negative');
  // Mirror uint256: the contract cannot represent larger amounts (checked
  // arithmetic reverts), so the JS mirror must refuse them too.
  if (value > MAX_UINT256) throw new LedgerError('AmountOverflow', 'amount exceeds uint256');
  if (!allowZero && value === 0n) throw new LedgerError('ZeroAmount');
}

export class StablecoinLedger {
  #balances = new Map();
  #allowances = new Map(); // `${owner}\0${spender}` -> bigint
  #minters = new Set();
  #burners = new Set();
  #frozen = new Set();
  #events = [];
  // Read-only from outside (getters below), like the contract's public
  // variables: external code must not be able to rewrite supply/owner/paused
  // and break the sum-of-balances invariant behind the ledger's back.
  #name;
  #symbol;
  #owner;
  #totalSupply = 0n;
  #paused = false;

  constructor({ name = 'Parmint USD', symbol = 'PUSD', owner } = {}) {
    requireAddress(owner, 'owner');
    if (typeof name !== 'string' || name.length === 0) {
      throw new TypeError('name must be a non-empty string');
    }
    if (typeof symbol !== 'string' || symbol.length === 0) {
      throw new TypeError('symbol must be a non-empty string');
    }
    this.#name = name;
    this.#symbol = symbol;
    this.#owner = owner;
  }

  get name() { return this.#name; }
  get symbol() { return this.#symbol; }
  get decimals() { return 6; }
  get owner() { return this.#owner; }
  get totalSupply() { return this.#totalSupply; }
  get paused() { return this.#paused; }

  // -------------------------------------------------------------- queries
  balanceOf(account) {
    return this.#balances.get(account) ?? 0n;
  }

  allowance(owner, spender) {
    return this.#allowances.get(`${owner}\0${spender}`) ?? 0n;
  }

  isMinter(a) { return this.#minters.has(a); }
  isBurner(a) { return this.#burners.has(a); }
  isFrozen(a) { return this.#frozen.has(a); }

  /** Snapshot of all non-zero balances (for liabilities / Merkle tree). */
  balances() {
    return [...this.#balances.entries()]
      .filter(([, v]) => v > 0n)
      .map(([account, balance]) => ({ account, balance }));
  }

  /** Events emitted so far (mirrors contract events); returns a copy. */
  events() {
    return this.#events.map((e) => ({ ...e }));
  }

  // ---------------------------------------------------------------- admin
  #onlyOwner(caller) {
    if (caller !== this.owner) throw new LedgerError('NotOwner');
  }

  transferOwnership(caller, newOwner) {
    this.#onlyOwner(caller);
    requireAddress(newOwner, 'newOwner');
    this.#emit('OwnershipTransferred', { previousOwner: this.#owner, newOwner });
    this.#owner = newOwner;
  }

  setMinter(caller, account, enabled) {
    this.#onlyOwner(caller);
    requireAddress(account);
    // Strict boolean: a truthy string like 'false' must not grant the role
    // (Solidity's bool parameter cannot be confused this way).
    if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean');
    enabled ? this.#minters.add(account) : this.#minters.delete(account);
    this.#emit('MinterSet', { account, enabled });
  }

  setBurner(caller, account, enabled) {
    this.#onlyOwner(caller);
    requireAddress(account);
    if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean');
    enabled ? this.#burners.add(account) : this.#burners.delete(account);
    this.#emit('BurnerSet', { account, enabled });
  }

  freeze(caller, account) {
    this.#onlyOwner(caller);
    requireAddress(account);
    this.#frozen.add(account);
    this.#emit('AccountFrozen', { account });
  }

  unfreeze(caller, account) {
    this.#onlyOwner(caller);
    requireAddress(account);
    this.#frozen.delete(account);
    this.#emit('AccountUnfrozen', { account });
  }

  pause(caller) {
    this.#onlyOwner(caller);
    if (this.#paused) throw new LedgerError('ContractPaused');
    this.#paused = true;
    this.#emit('Paused', { by: caller });
  }

  unpause(caller) {
    this.#onlyOwner(caller);
    if (!this.#paused) throw new LedgerError('ContractNotPaused');
    this.#paused = false;
    this.#emit('Unpaused', { by: caller });
  }

  // ------------------------------------------------------------ mint / burn
  mint(caller, to, value) {
    this.#whenNotPaused();
    if (!this.#minters.has(caller)) throw new LedgerError('NotMinter');
    // The minter is an actor too (same principle as the frozen-spender fix):
    // a frozen minter must not create new supply. Production issuers check
    // the caller as well as the recipient (e.g. USDC's blacklist checks).
    this.#requireNotFrozen(caller);
    requireAddress(to, 'to');
    requireAmount(value);
    this.#requireNotFrozen(to);
    if (this.#totalSupply + value > MAX_UINT256) {
      throw new LedgerError('AmountOverflow', 'totalSupply would exceed uint256');
    }
    this.#totalSupply += value;
    this.#balances.set(to, this.balanceOf(to) + value);
    this.#emit('Transfer', { from: null, to, value });
    this.#emit('Mint', { to, value });
  }

  burn(caller, value) {
    this.#whenNotPaused();
    if (!this.#burners.has(caller)) throw new LedgerError('NotBurner');
    requireAmount(value);
    this.#requireNotFrozen(caller);
    const bal = this.balanceOf(caller);
    if (bal < value) {
      throw new LedgerError('InsufficientBalance', `have ${bal}, need ${value}`);
    }
    this.#balances.set(caller, bal - value);
    this.#totalSupply -= value;
    this.#emit('Transfer', { from: caller, to: null, value });
    this.#emit('Burn', { from: caller, value });
  }

  // ---------------------------------------------------------------- ERC-20
  transfer(caller, to, value) {
    this.#whenNotPaused();
    requireAmount(value, { allowZero: true });
    this.#transfer(caller, to, value);
    return true;
  }

  approve(caller, spender, value) {
    this.#whenNotPaused();
    requireAddress(caller, 'caller');
    requireAddress(spender, 'spender');
    requireAmount(value, { allowZero: true });
    this.#requireNotFrozen(caller);
    // A frozen spender must not gain new spending power; revoking (0) is allowed.
    if (value !== 0n) this.#requireNotFrozen(spender);
    this.#allowances.set(`${caller}\0${spender}`, value);
    this.#emit('Approval', { owner: caller, spender, value });
    return true;
  }

  transferFrom(caller, from, to, value) {
    this.#whenNotPaused();
    requireAddress(caller, 'caller');
    requireAmount(value, { allowZero: true });
    // The spender is an actor too: freezing must stop it moving funds
    // under a pre-existing allowance, not only freeze sender/recipient.
    this.#requireNotFrozen(caller);
    const allowed = this.allowance(from, caller);
    if (allowed < value) {
      throw new LedgerError('InsufficientAllowance', `allowed ${allowed}, need ${value}`);
    }
    this.#transfer(from, to, value);
    if (allowed !== MAX_UINT256) {
      this.#allowances.set(`${from}\0${caller}`, allowed - value);
    }
    return true;
  }

  // -------------------------------------------------------------- internal
  #transfer(from, to, value) {
    // Addresses are non-empty strings in this mirror (see header): the empty
    // string is the zero-address analogue and can never send, even 0.
    requireAddress(from, 'from');
    requireAddress(to, 'to');
    this.#requireNotFrozen(from);
    this.#requireNotFrozen(to);
    const bal = this.balanceOf(from);
    if (bal < value) {
      throw new LedgerError('InsufficientBalance', `have ${bal}, need ${value}`);
    }
    this.#balances.set(from, bal - value);
    this.#balances.set(to, this.balanceOf(to) + value);
    this.#emit('Transfer', { from, to, value });
  }

  #whenNotPaused() {
    if (this.#paused) throw new LedgerError('ContractPaused');
  }

  #requireNotFrozen(account) {
    if (this.#frozen.has(account)) {
      throw new LedgerError('AccountIsFrozen', `${account} is frozen`);
    }
  }

  #emit(type, fields) {
    this.#events.push({ type, ...fields });
  }
}

export { MAX_UINT256 };
