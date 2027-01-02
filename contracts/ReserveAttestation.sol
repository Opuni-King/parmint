// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Parmint ReserveAttestation (testnet / research)
/// @notice On-chain registry for proof-of-reserves attestations. An authorised
///         attestor (e.g. the issuer's auditor) periodically publishes:
///           - total reserves held (in token base units, 6 decimals),
///           - a Merkle root committing to the liabilities ledger
///             (sum-tree root over holder balances), and
///           - the total liabilities the root commits to.
///         Anyone can read the latest attestation and check the coverage
///         ratio reserves / liabilities >= 1.
/// @dev WARNING: UNAUDITED, TESTNET / RESEARCH ONLY. An attestation is only as
///      trustworthy as the attestor and the off-chain reserve evidence behind
///      it; this contract makes the claim public and timestamped, it does not
///      verify bank balances. No proxy/upgradeability, same rationale as
///      Stablecoin.sol: rules holders rely on must not change silently.
contract ReserveAttestation {
    struct Attestation {
        uint256 reserves; // base units (6 decimals), matching the token
        uint256 liabilities; // base units committed to by liabilitiesRoot
        bytes32 liabilitiesRoot; // Merkle sum-tree root over holder balances
        uint64 timestamp; // block timestamp when published
        address attestor; // who published it
    }

    address public owner;
    mapping(address => bool) public isAttestor;
    Attestation[] private _attestations;

    event AttestationPublished(
        uint256 indexed index,
        address indexed attestor,
        uint256 reserves,
        uint256 liabilities,
        bytes32 liabilitiesRoot,
        uint64 timestamp
    );
    event AttestorSet(address indexed account, bool enabled);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotAttestor();
    error ZeroAddress();
    error ZeroLiabilitiesRoot();
    error NoAttestations();
    error IndexOutOfRange(uint256 index, uint256 count);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @param owner_ Admin address (use a multisig in any real deployment).
    constructor(address owner_) {
        if (owner_ == address(0)) revert ZeroAddress();
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
    }

    /// @notice Transfer admin ownership.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    /// @notice Grant/revoke the attestor role.
    function setAttestor(address account, bool enabled) external onlyOwner {
        if (account == address(0)) revert ZeroAddress();
        isAttestor[account] = enabled;
        emit AttestorSet(account, enabled);
    }

    /// @notice Publish a new attestation. Caller must be an attestor.
    /// @param reserves Total reserves held, in token base units.
    /// @param liabilities Total liabilities (should equal token totalSupply),
    ///        in token base units.
    /// @param liabilitiesRoot Merkle sum-tree root over holder balances.
    /// @return index Index of the stored attestation.
    function publish(uint256 reserves, uint256 liabilities, bytes32 liabilitiesRoot)
        external
        returns (uint256 index)
    {
        if (!isAttestor[msg.sender]) revert NotAttestor();
        // A zero root commits to nothing (even an empty liabilities tree has
        // a non-zero domain-separated root off-chain), so publishing one can
        // only be a mistake or a meaningless claim. Refuse it.
        if (liabilitiesRoot == bytes32(0)) revert ZeroLiabilitiesRoot();
        index = _attestations.length;
        uint64 ts = uint64(block.timestamp);
        _attestations.push(
            Attestation({
                reserves: reserves,
                liabilities: liabilities,
                liabilitiesRoot: liabilitiesRoot,
                timestamp: ts,
                attestor: msg.sender
            })
        );
        emit AttestationPublished(index, msg.sender, reserves, liabilities, liabilitiesRoot, ts);
    }

    /// @notice Number of attestations published so far.
    function attestationCount() external view returns (uint256) {
        return _attestations.length;
    }

    /// @notice Read an attestation by index (history is append-only).
    function getAttestation(uint256 index) external view returns (Attestation memory) {
        if (index >= _attestations.length) {
            revert IndexOutOfRange(index, _attestations.length);
        }
        return _attestations[index];
    }

    /// @notice Read the most recent attestation.
    function latest() external view returns (Attestation memory) {
        if (_attestations.length == 0) revert NoAttestations();
        return _attestations[_attestations.length - 1];
    }

    /// @notice Coverage ratio of the latest attestation, scaled by 1e6
    ///         (1_000_000 == 100% backed). Returns type(uint256).max when
    ///         liabilities are zero (nothing owed = fully covered).
    /// @dev Checked arithmetic: reverts if reserves > type(uint256).max / 1e6
    ///      (an absurd value for 6-decimal base units, ~10^71 tokens) rather
    ///      than returning a wrapped ratio. Fail-closed; a future version
    ///      should use a 512-bit mulDiv from an audited library instead.
    function latestCoveragePpm() external view returns (uint256) {
        if (_attestations.length == 0) revert NoAttestations();
        Attestation storage a = _attestations[_attestations.length - 1];
        if (a.liabilities == 0) return type(uint256).max;
        return (a.reserves * 1_000_000) / a.liabilities;
    }

    /// @notice True if the latest attestation shows reserves >= liabilities.
    function isFullyBacked() external view returns (bool) {
        if (_attestations.length == 0) revert NoAttestations();
        Attestation storage a = _attestations[_attestations.length - 1];
        return a.reserves >= a.liabilities;
    }
}
