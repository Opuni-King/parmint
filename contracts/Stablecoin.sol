// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Parmint Stablecoin (testnet / research)
/// @notice Fiat-backed stablecoin token: ERC-20, 6 decimals, mint/burn roles,
///         account freezing, and pausing — the controls a regulated issuer
///         needs (e.g. to comply with court orders / sanctions screening).
/// @dev WARNING: UNAUDITED, TESTNET / RESEARCH ONLY. Not a licensed issuer.
///      Do not deploy to mainnet or hold real value without legal review,
///      reserve banking partners, and an independent security audit.
///
///      No proxy / upgradeability, deliberately: an upgradeable token lets an
///      admin silently change the rules for every holder, which is exactly
///      the trust assumption a stablecoin should minimise. If the logic must
///      change, deploy a new contract and migrate transparently, with holders
///      able to verify the new code before moving. The cost is slower fixes;
///      the pause switch is the emergency brake in the meantime.
///
///      Accounting invariant: totalSupply changes only via mint/burn by
///      authorised roles. The issuer must hold >= totalSupply in reserves;
///      see ReserveAttestation.sol for publishing that evidence on-chain.
contract Stablecoin {
    // ------------------------------------------------------------------ meta
    string public name;
    string public symbol;
    uint8 public constant decimals = 6;

    // ----------------------------------------------------------------- state
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    address public owner;
    mapping(address => bool) public isMinter;
    mapping(address => bool) public isBurner;
    mapping(address => bool) public isFrozen;
    bool public paused;

    // ---------------------------------------------------------------- events
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner_, address indexed spender, uint256 value);
    event Mint(address indexed to, uint256 value);
    event Burn(address indexed from, uint256 value);
    event AccountFrozen(address indexed account);
    event AccountUnfrozen(address indexed account);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event MinterSet(address indexed account, bool enabled);
    event BurnerSet(address indexed account, bool enabled);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    // ---------------------------------------------------------------- errors
    error NotOwner();
    error NotMinter();
    error NotBurner();
    error ZeroAddress();
    error ZeroAmount();
    error InsufficientBalance(uint256 available, uint256 required);
    error InsufficientAllowance(uint256 available, uint256 required);
    error AccountIsFrozen(address account);
    error ContractPaused();
    error ContractNotPaused();

    // ------------------------------------------------------------- modifiers
    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    /// @param name_ Token name, e.g. "Parmint USD".
    /// @param symbol_ Token symbol, e.g. "PUSD".
    /// @param owner_ Admin address (use a multisig in any real deployment).
    constructor(string memory name_, string memory symbol_, address owner_) {
        if (owner_ == address(0)) revert ZeroAddress();
        name = name_;
        symbol = symbol_;
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
    }

    // ----------------------------------------------------------------- admin
    /// @notice Transfer admin ownership. One-step: double-check the address.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    /// @notice Grant/revoke the minter role (issuer treasury operations).
    function setMinter(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isMinter[account] = enabled;
        emit MinterSet(account, enabled);
    }

    /// @notice Grant/revoke the burner role (redemption operations).
    function setBurner(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isBurner[account] = enabled;
        emit BurnerSet(account, enabled);
    }

    /// @notice Freeze an account: it can neither send nor receive.
    /// @dev For sanctions/court-order compliance. Freezing does not move funds.
    function freeze(address account) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isFrozen[account] = true;
        emit AccountFrozen(account);
    }

    /// @notice Unfreeze a previously frozen account.
    function unfreeze(address account) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isFrozen[account] = false;
        emit AccountUnfrozen(account);
    }

    /// @notice Pause all transfers, mints, and burns (emergency brake).
    function pause() external onlyOwner {
        if (paused) revert ContractPaused();
        paused = true;
        emit Paused(msg.sender);
    }

    /// @notice Resume after a pause.
    function unpause() external onlyOwner {
        if (!paused) revert ContractNotPaused();
        paused = false;
        emit Unpaused(msg.sender);
    }

    // ------------------------------------------------------------ mint / burn
    /// @notice Mint new tokens to `to`. Caller must be a minter.
    /// @dev Issuer must have received matching reserve funds first.
    ///      A frozen minter cannot mint: the caller is an actor too, the
    ///      same principle as the frozen-spender check in transferFrom
    ///      (production issuers check both caller and recipient).
    function mint(address to, uint256 value) external whenNotPaused {
        if (!isMinter[msg.sender]) revert NotMinter();
        if (isFrozen[msg.sender]) revert AccountIsFrozen(msg.sender);
        if (to == address(0)) revert ZeroAddress();
        if (value == 0) revert ZeroAmount();
        if (isFrozen[to]) revert AccountIsFrozen(to);
        totalSupply += value;
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
        emit Mint(to, value);
    }

    /// @notice Burn tokens from the caller's own balance. Caller must be a burner.
    /// @dev Redemption flow: user sends tokens to the burner/treasury address,
    ///      issuer pays out fiat, then burns. Burning from arbitrary accounts
    ///      is intentionally not supported.
    function burn(uint256 value) external whenNotPaused {
        if (!isBurner[msg.sender]) revert NotBurner();
        if (value == 0) revert ZeroAmount();
        if (isFrozen[msg.sender]) revert AccountIsFrozen(msg.sender);
        uint256 bal = balanceOf[msg.sender];
        if (bal < value) revert InsufficientBalance(bal, value);
        balanceOf[msg.sender] = bal - value;
        totalSupply -= value;
        emit Transfer(msg.sender, address(0), value);
        emit Burn(msg.sender, value);
    }

    // ---------------------------------------------------------------- ERC-20
    /// @notice Transfer `value` tokens to `to`.
    function transfer(address to, uint256 value) external whenNotPaused returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    /// @notice Approve `spender` to spend up to `value` of the caller's tokens.
    /// @dev Sets the allowance to exactly `value` (ERC-20 standard). Frontends
    ///      should reset to 0 before changing a non-zero allowance.
    function approve(address spender, uint256 value) external whenNotPaused returns (bool) {
        if (spender == address(0)) revert ZeroAddress();
        if (isFrozen[msg.sender]) revert AccountIsFrozen(msg.sender);
        // A frozen spender must not gain new spending power. Revoking an
        // existing allowance (value == 0) stays allowed.
        if (value != 0 && isFrozen[spender]) revert AccountIsFrozen(spender);
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    /// @notice Transfer `value` from `from` to `to` using allowance.
    function transferFrom(address from, address to, uint256 value)
        external
        whenNotPaused
        returns (bool)
    {
        // The spender is an actor too: freezing must stop it moving funds
        // under a pre-existing allowance, not only freeze sender/recipient.
        if (isFrozen[msg.sender]) revert AccountIsFrozen(msg.sender);
        uint256 allowed = allowance[from][msg.sender];
        if (allowed < value) revert InsufficientAllowance(allowed, value);
        // Infinite approval (type(uint256).max) is not decremented, per convention.
        if (allowed != type(uint256).max) {
            allowance[from][msg.sender] = allowed - value;
        }
        _transfer(from, to, value);
        return true;
    }

    // -------------------------------------------------------------- internal
    function _transfer(address from, address to, uint256 value) internal {
        if (to == address(0)) revert ZeroAddress();
        if (isFrozen[from]) revert AccountIsFrozen(from);
        if (isFrozen[to]) revert AccountIsFrozen(to);
        uint256 bal = balanceOf[from];
        if (bal < value) revert InsufficientBalance(bal, value);
        balanceOf[from] = bal - value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }
}
