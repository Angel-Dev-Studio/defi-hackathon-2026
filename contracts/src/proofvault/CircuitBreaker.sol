// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ICircuitBreaker} from "./ICircuitBreaker.sol";
import {ICircuitBreakerSentinel} from "./ICircuitBreakerSentinel.sol";
import {IPolicyRegistry} from "./IPolicyRegistry.sol";
import {IMarketAdapter} from "./IMarketAdapter.sol";
import {IProofVault} from "./IProofVault.sol";
import {
    TripCause, Policy, Violation, PolicyViolation, BPS, NotImplemented, ZeroAddress
} from "./ProofVaultTypes.sol";

/// @title CircuitBreaker (card G1-03; sentinel add-on: card G2-02)
/// @notice Catalog K06 (and K11 for the sentinel). Anyone may `poke`; the trip decision is made on-chain from the
///         adapter's price / utilization against `registry.policy()`. The only privileged path is `arm` (policy admin).
///         The "layer 2" sentinel block below is still a skeleton (card G2-02) and reverts NotImplemented.
contract CircuitBreaker is ICircuitBreaker, ICircuitBreakerSentinel {
    address public immutable policyRegistry;
    address public immutable adapter;
    address public immutable vault;

    constructor(address policyRegistry_, address adapter_, address vault_) {
        if (policyRegistry_ == address(0) || adapter_ == address(0) || vault_ == address(0)) revert ZeroAddress();
        policyRegistry = policyRegistry_;
        adapter = adapter_;
        vault = vault_;
    }

    /// @dev Collateral price snapshot taken by `arm` (Morpho 1e36 scale). 0 = not armed: PriceDrop disabled.
    mapping(bytes32 => uint256) private _refPrice;

    function refPrice(bytes32 marketId) external view returns (uint256) {
        return _refPrice[marketId];
    }

    /// @inheritdoc ICircuitBreaker
    function check(bytes32 marketId) external view returns (TripCause) {
        (TripCause cause,,) = _evaluate(marketId);
        return cause;
    }

    /// @inheritdoc ICircuitBreaker
    function arm(bytes32 marketId) external {
        IPolicyRegistry reg = IPolicyRegistry(policyRegistry);
        if (msg.sender != reg.policyAdmin()) revert PolicyViolation(Violation.NotPolicyAdmin);
        if (!reg.isMarketApproved(marketId)) revert PolicyViolation(Violation.MarketNotApproved);
        uint256 price = IMarketAdapter(adapter).collateralPrice(marketId);
        _refPrice[marketId] = price;
        emit Armed(marketId, price, msg.sender);
    }

    /// @inheritdoc ICircuitBreaker
    /// @dev Permissionless: the keeper only supplies gas, the decision is the on-chain condition (K06).
    function poke(bytes32 marketId) external returns (TripCause cause, uint256 withdrawn, uint256 shortfall) {
        IPolicyRegistry reg = IPolicyRegistry(policyRegistry);

        if (!reg.isMarketPaused(marketId)) {
            // (a) new trip
            (TripCause c, uint256 price, uint256 util) = _evaluate(marketId);
            if (c == TripCause.None) return (TripCause.None, 0, 0); // (c) silent no-op
            reg.pauseMarket(marketId, c);
            emit Tripped(marketId, c, price, _refPrice[marketId], util, msg.sender);
            (withdrawn, shortfall) = IProofVault(vault).breakerWithdraw(marketId);
            emit ExitProgress(marketId, withdrawn, shortfall);
            return (c, withdrawn, shortfall);
        }

        // (b) already paused: retry the exit while funds are left; (c) otherwise silent no-op
        if (IMarketAdapter(adapter).assetsIn(marketId) == 0) return (TripCause.None, 0, 0);
        (withdrawn, shortfall) = IProofVault(vault).breakerWithdraw(marketId);
        emit ExitProgress(marketId, withdrawn, shortfall);
        return (TripCause.None, withdrawn, shortfall);
    }

    /// @dev PriceDrop (inclusive, needs refPrice > 0) has priority over Utilization (>= threshold).
    ///      Returns the observed price and utilization so `poke` can log them in `Tripped`.
    function _evaluate(bytes32 marketId) internal view returns (TripCause cause, uint256 price, uint256 util) {
        Policy memory p = IPolicyRegistry(policyRegistry).policy();
        IMarketAdapter a = IMarketAdapter(adapter);
        price = a.collateralPrice(marketId);
        util = a.utilizationBps(marketId);

        uint256 ref = _refPrice[marketId];
        if (ref > 0) {
            uint256 keepBps = p.priceDropTripBps < BPS ? BPS - p.priceDropTripBps : 0;
            if (price * BPS <= ref * keepBps) return (TripCause.PriceDrop, price, util);
        }
        if (util >= p.utilizationTripBps) return (TripCause.Utilization, price, util);
        return (TripCause.None, price, util);
    }

    // ---- layer 2 · sentinel (card G2-02, catalog K11). G1-03 does not touch this block.

    function sentinel() external pure returns (address) {
        revert NotImplemented();
    }

    function setSentinel(address) external pure {
        revert NotImplemented();
    }

    function sentinelTrip(bytes32) external pure returns (TripCause, uint256, uint256) {
        revert NotImplemented();
    }
}
