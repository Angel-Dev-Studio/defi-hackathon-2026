// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPolicyRegistry} from "./IPolicyRegistry.sol";
import {
    BPS,
    Policy,
    MarketConfig,
    PolicyField,
    TripCause,
    Violation,
    PolicyViolation,
    ZeroAddress
} from "./ProofVaultTypes.sol";

/// @title PolicyRegistry (card G0-01)
/// @notice The institution's on-chain investment policy (catalog K02). Only the policy admin changes it; the breaker
///         may only pause a market. Every state change emits exactly one event per changed item (K07):
///         `PolicyChanged` for policy / roles / allowlists / market params, `MarketPaused` / `MarketUnpaused` for the
///         pause flag, `PolicyAdminTransferStarted` for step one of the admin handover. Writes that change nothing emit
///         nothing. No external calls, no funds.
/// @dev Check order in every admin write: caller role first, then inputs (bps, zero address), then market existence.
contract PolicyRegistry is IPolicyRegistry {
    address public policyAdmin;
    address public pendingPolicyAdmin;
    address public allocator;
    address public breaker;
    address public riskEngine;

    Policy internal _policy;
    mapping(address => bool) public isAssetApproved;
    mapping(bytes32 => MarketConfig) internal _markets;
    /// @dev true once a market was ever approved: it is in `_marketIds` and its params may still be read and tuned
    mapping(bytes32 => bool) internal _listed;
    bytes32[] internal _marketIds;

    constructor(address policyAdmin_) {
        if (policyAdmin_ == address(0)) revert ZeroAddress();
        policyAdmin = policyAdmin_;
    }

    // ------------------------------------------------------------------ modifiers

    modifier onlyPolicyAdmin() {
        if (msg.sender != policyAdmin) revert PolicyViolation(Violation.NotPolicyAdmin);
        _;
    }

    // ------------------------------------------------------------------ reads

    function policy() external view returns (Policy memory) {
        return _policy;
    }

    function marketConfig(bytes32 marketId) external view returns (MarketConfig memory) {
        return _markets[marketId];
    }

    function isMarketApproved(bytes32 marketId) external view returns (bool) {
        return _markets[marketId].approved;
    }

    function isMarketPaused(bytes32 marketId) external view returns (bool) {
        return _markets[marketId].paused;
    }

    function marketIds() external view returns (bytes32[] memory) {
        return _marketIds;
    }

    // ------------------------------------------------------------------ policy admin: global policy

    function setPolicy(Policy calldata p) external onlyPolicyAdmin {
        _checkBps(p.minReserveBps);
        _checkBps(p.stressBudgetBps);
        _checkBps(p.priceDropTripBps);
        _checkBps(p.utilizationTripBps);

        Policy memory old = _policy;
        _policy = p;

        // one event per changed field, in struct order (K07)
        _emitIfChanged(PolicyField.MinReserveBps, bytes32(0), old.minReserveBps, p.minReserveBps);
        _emitIfChanged(PolicyField.StressBudgetBps, bytes32(0), old.stressBudgetBps, p.stressBudgetBps);
        _emitIfChanged(PolicyField.PriceDropTripBps, bytes32(0), old.priceDropTripBps, p.priceDropTripBps);
        _emitIfChanged(PolicyField.UtilizationTripBps, bytes32(0), old.utilizationTripBps, p.utilizationTripBps);
    }

    // ------------------------------------------------------------------ policy admin: roles

    function setAllocator(address a) external onlyPolicyAdmin {
        if (a == address(0)) revert ZeroAddress();
        address old = allocator;
        allocator = a;
        _emitIfChanged(PolicyField.Allocator, bytes32(0), uint160(old), uint160(a));
    }

    function setBreaker(address b) external onlyPolicyAdmin {
        if (b == address(0)) revert ZeroAddress();
        address old = breaker;
        breaker = b;
        _emitIfChanged(PolicyField.Breaker, bytes32(0), uint160(old), uint160(b));
    }

    function setRiskEngine(address r) external onlyPolicyAdmin {
        if (r == address(0)) revert ZeroAddress();
        address old = riskEngine;
        riskEngine = r;
        _emitIfChanged(PolicyField.RiskEngine, bytes32(0), uint160(old), uint160(r));
    }

    // ------------------------------------------------------------------ policy admin: allowlists

    function setAssetApproval(address token, bool approved) external onlyPolicyAdmin {
        if (token == address(0)) revert ZeroAddress();
        bool old = isAssetApproved[token];
        isAssetApproved[token] = approved;
        _emitIfChanged(PolicyField.AssetApproval, bytes32(uint256(uint160(token))), _b(old), _b(approved));
    }

    /// @notice Approve (or re-approve) a market with its policy cap and risk params. First approval appends it to
    ///         `marketIds()`; a re-approval never lists it twice. The pause flag is left as it is: only the breaker
    ///         pauses and only `unpauseMarket` unpauses, so every pause change keeps its own event.
    function approveMarket(bytes32 marketId, uint16 capBps, uint16 shockBps, uint16 liquidityPenaltyBps)
        external
        onlyPolicyAdmin
    {
        _checkBps(capBps);
        _checkBps(shockBps);
        _checkBps(liquidityPenaltyBps);

        if (!_listed[marketId]) {
            _listed[marketId] = true;
            _marketIds.push(marketId);
        }

        MarketConfig storage c = _markets[marketId];
        MarketConfig memory old = c;
        c.approved = true;
        c.capBps = capBps;
        c.shockBps = shockBps;
        c.liquidityPenaltyBps = liquidityPenaltyBps;

        _emitIfChanged(PolicyField.MarketApproval, marketId, _b(old.approved), 1);
        _emitIfChanged(PolicyField.MarketCapBps, marketId, old.capBps, capBps);
        _emitIfChanged(PolicyField.MarketShockBps, marketId, old.shockBps, shockBps);
        _emitIfChanged(PolicyField.MarketLiquidityPenaltyBps, marketId, old.liquidityPenaltyBps, liquidityPenaltyBps);
    }

    /// @notice Stop new allocations to a market. It stays in `marketIds()`: it may still hold funds (K02, K03).
    function revokeMarket(bytes32 marketId) external onlyPolicyAdmin {
        MarketConfig storage c = _markets[marketId];
        if (!c.approved) revert PolicyViolation(Violation.MarketNotApproved);
        c.approved = false;
        emit PolicyChanged(PolicyField.MarketApproval, marketId, 1, 0, msg.sender);
    }

    /// @dev Allowed on any listed market, revoked ones included (their risk params still drive the stress figures
    ///      while funds remain). Never-approved ids revert `MarketNotApproved`.
    function setMarketCap(bytes32 marketId, uint16 capBps) external onlyPolicyAdmin {
        _checkBps(capBps);
        _requireListed(marketId);
        MarketConfig storage c = _markets[marketId];
        uint16 old = c.capBps;
        c.capBps = capBps;
        _emitIfChanged(PolicyField.MarketCapBps, marketId, old, capBps);
    }

    /// @dev Emits shock first, then penalty (K07).
    function setMarketRisk(bytes32 marketId, uint16 shockBps, uint16 liquidityPenaltyBps) external onlyPolicyAdmin {
        _checkBps(shockBps);
        _checkBps(liquidityPenaltyBps);
        _requireListed(marketId);
        MarketConfig storage c = _markets[marketId];
        uint16 oldShock = c.shockBps;
        uint16 oldPenalty = c.liquidityPenaltyBps;
        c.shockBps = shockBps;
        c.liquidityPenaltyBps = liquidityPenaltyBps;
        _emitIfChanged(PolicyField.MarketShockBps, marketId, oldShock, shockBps);
        _emitIfChanged(PolicyField.MarketLiquidityPenaltyBps, marketId, oldPenalty, liquidityPenaltyBps);
    }

    function unpauseMarket(bytes32 marketId) external onlyPolicyAdmin {
        _requireListed(marketId);
        MarketConfig storage c = _markets[marketId];
        if (!c.paused) return; // nothing changes, nothing emitted
        c.paused = false;
        emit MarketUnpaused(marketId, msg.sender);
    }

    // ------------------------------------------------------------------ policy admin: two-step handover

    /// @notice Step one. `pending = address(0)` cancels a started handover (nobody can accept as address 0).
    function transferPolicyAdmin(address pending) external onlyPolicyAdmin {
        pendingPolicyAdmin = pending;
        emit PolicyAdminTransferStarted(msg.sender, pending);
    }

    /// @notice Step two, only the pending admin (else `PolicyViolation(NotPolicyAdmin)`).
    function acceptPolicyAdmin() external {
        address next = pendingPolicyAdmin;
        if (next == address(0) || msg.sender != next) revert PolicyViolation(Violation.NotPolicyAdmin);
        address old = policyAdmin;
        policyAdmin = next;
        pendingPolicyAdmin = address(0);
        emit PolicyChanged(PolicyField.PolicyAdmin, bytes32(0), uint160(old), uint160(next), msg.sender);
    }

    // ------------------------------------------------------------------ breaker

    /// @notice Breaker only. Pausing blocks new allocations; pulling back to the reserve stays allowed (K06).
    ///         Works on revoked-but-listed markets too (they may still hold funds). Re-pausing a paused market is a
    ///         no-op without an event, so the first cause recorded stays the audit record.
    function pauseMarket(bytes32 marketId, TripCause cause) external {
        if (msg.sender != breaker) revert PolicyViolation(Violation.NotBreaker);
        _requireListed(marketId);
        MarketConfig storage c = _markets[marketId];
        if (c.paused) return;
        c.paused = true;
        emit MarketPaused(marketId, cause, msg.sender);
    }

    // ------------------------------------------------------------------ internals

    function _checkBps(uint256 v) internal pure {
        if (v > BPS) revert PolicyViolation(Violation.InvalidBps);
    }

    function _requireListed(bytes32 marketId) internal view {
        if (!_listed[marketId]) revert PolicyViolation(Violation.MarketNotApproved);
    }

    function _emitIfChanged(PolicyField field, bytes32 key, uint256 oldValue, uint256 newValue) internal {
        if (oldValue != newValue) emit PolicyChanged(field, key, oldValue, newValue, msg.sender);
    }

    function _b(bool v) internal pure returns (uint256) {
        return v ? 1 : 0;
    }
}
