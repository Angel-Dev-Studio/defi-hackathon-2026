// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ICircuitBreaker} from "./ICircuitBreaker.sol";
import {ICircuitBreakerSentinel} from "./ICircuitBreakerSentinel.sol";
import {IPolicyRegistry} from "./IPolicyRegistry.sol";
import {IMarketAdapter} from "./IMarketAdapter.sol";
import {IProofVault} from "./IProofVault.sol";
import {TripCause, Policy, Violation, PolicyViolation, BPS, ZeroAddress} from "./ProofVaultTypes.sol";

/// @dev Morpho price() selector. The caller checks the response length before reading the uint256.
interface IReferenceOracle {
    function price() external view;
}

/// @title CircuitBreaker
/// @notice Anyone may poke a market on a reference price deviation, a snapshot price drop or high utilization.
///         The configured sentinel may also trip a market.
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
    address public sentinel;

    struct ReferenceFeed {
        address oracle;
        uint16 maxDeviationBps;
    }

    /// @inheritdoc ICircuitBreaker
    mapping(bytes32 => ReferenceFeed) public referenceOracle;

    function refPrice(bytes32 marketId) external view returns (uint256) {
        return _refPrice[marketId];
    }

    /// @inheritdoc ICircuitBreaker
    function check(bytes32 marketId) external view returns (TripCause) {
        (TripCause cause,,,) = _evaluate(marketId);
        return cause;
    }

    /// @inheritdoc ICircuitBreaker
    function arm(bytes32 marketId) external {
        _requireAdminAndApprovedMarket(marketId);
        uint256 price = IMarketAdapter(adapter).collateralPrice(marketId);
        _refPrice[marketId] = price;
        emit Armed(marketId, price, msg.sender);
    }

    /// @inheritdoc ICircuitBreaker
    function setReferenceOracle(bytes32 marketId, address oracle, uint16 maxDeviationBps) external {
        _requireAdminAndApprovedMarket(marketId);
        if (oracle == address(0)) {
            maxDeviationBps = 0;
        } else if (maxDeviationBps == 0 || maxDeviationBps > BPS) {
            revert PolicyViolation(Violation.InvalidBps);
        }
        referenceOracle[marketId] = ReferenceFeed(oracle, maxDeviationBps);
        emit ReferenceOracleSet(marketId, oracle, maxDeviationBps, msg.sender);
    }

    function _requireAdminAndApprovedMarket(bytes32 marketId) private view {
        IPolicyRegistry reg = IPolicyRegistry(policyRegistry);
        if (msg.sender != reg.policyAdmin()) revert PolicyViolation(Violation.NotPolicyAdmin);
        if (!reg.isMarketApproved(marketId)) revert PolicyViolation(Violation.MarketNotApproved);
    }

    /// @inheritdoc ICircuitBreaker
    function oracleDeviationBps(bytes32 marketId) external view returns (uint256) {
        address oracle = referenceOracle[marketId].oracle;
        if (oracle == address(0)) return 0;
        uint256 ref = _readReferencePrice(oracle);
        if (ref == 0) return type(uint256).max;
        return _deviationBps(IMarketAdapter(adapter).collateralPrice(marketId), ref);
    }

    function _readReferencePrice(address oracle) private view returns (uint256 price) {
        if (oracle.code.length == 0) return 0;
        try IReferenceOracle(oracle).price() {
            // Solidity decodes typed return values outside try/catch. Treat short replies like failed reads.
            assembly ("memory-safe") {
                if iszero(lt(returndatasize(), 32)) {
                    returndatacopy(0, 0, 32)
                    price := mload(0)
                }
            }
        } catch {
            return 0;
        }
    }

    function _deviationBps(uint256 price, uint256 ref) private pure returns (uint256) {
        if (ref == 0) return type(uint256).max;
        uint256 delta = price >= ref ? price - ref : ref - price;
        // Only a denominator below BPS can make the quotient exceed uint256.
        if (ref < BPS && delta > Math.mulDiv(type(uint256).max, ref, BPS)) return type(uint256).max;
        return Math.mulDiv(delta, BPS, ref);
    }

    /// @inheritdoc ICircuitBreaker
    /// @dev Permissionless: the keeper only supplies gas, the decision is the on-chain condition (K06).
    function poke(bytes32 marketId) external returns (TripCause cause, uint256 withdrawn, uint256 shortfall) {
        IPolicyRegistry reg = IPolicyRegistry(policyRegistry);

        if (!reg.isMarketPaused(marketId)) {
            // (a) new trip
            (TripCause c, uint256 price, uint256 ref, uint256 util) = _evaluate(marketId);
            if (c == TripCause.None) return (TripCause.None, 0, 0); // (c) silent no-op
            reg.pauseMarket(marketId, c);
            emit Tripped(marketId, c, price, ref, util, msg.sender);
            (withdrawn, shortfall) = _withdrawToReserve(marketId);
            return (c, withdrawn, shortfall);
        }

        // (b) already paused: retry the exit while funds are left; (c) otherwise silent no-op
        if (IMarketAdapter(adapter).assetsIn(marketId) == 0) return (TripCause.None, 0, 0);
        (withdrawn, shortfall) = _withdrawToReserve(marketId);
        return (TripCause.None, withdrawn, shortfall);
    }

    /// @dev Keep the observations used for the decision so poke logs the same prices even if a feed varies by call.
    function _evaluate(bytes32 marketId)
        internal
        view
        returns (TripCause cause, uint256 price, uint256 ref, uint256 util)
    {
        IMarketAdapter a = IMarketAdapter(adapter);
        price = a.collateralPrice(marketId);
        util = a.utilizationBps(marketId);

        ReferenceFeed memory feed = referenceOracle[marketId];
        if (feed.oracle != address(0)) {
            ref = _readReferencePrice(feed.oracle);
            if (_deviationBps(price, ref) > feed.maxDeviationBps) return (TripCause.OracleDeviation, price, ref, util);
        }

        Policy memory p = IPolicyRegistry(policyRegistry).policy();
        ref = _refPrice[marketId];
        if (ref > 0) {
            uint256 keepBps = p.priceDropTripBps < BPS ? BPS - p.priceDropTripBps : 0;
            if (price <= Math.mulDiv(ref, keepBps, BPS)) return (TripCause.PriceDrop, price, ref, util);
        }
        if (util >= p.utilizationTripBps) return (TripCause.Utilization, price, ref, util);
        return (TripCause.None, price, ref, util);
    }

    // ---- layer 2 · sentinel (card G2-02, catalog K11)

    /// @inheritdoc ICircuitBreakerSentinel
    function setSentinel(address newSentinel) external {
        if (msg.sender != IPolicyRegistry(policyRegistry).policyAdmin()) revert PolicyViolation(Violation.NotPolicyAdmin);
        address oldSentinel = sentinel;
        sentinel = newSentinel;
        emit SentinelSet(oldSentinel, newSentinel, msg.sender);
    }

    /// @inheritdoc ICircuitBreakerSentinel
    function sentinelTrip(bytes32 marketId) external returns (TripCause cause, uint256 withdrawn, uint256 shortfall) {
        address currentSentinel = sentinel;
        if (currentSentinel == address(0) || msg.sender != currentSentinel) revert PolicyViolation(Violation.NotSentinel);

        IPolicyRegistry reg = IPolicyRegistry(policyRegistry);
        IMarketAdapter marketAdapter = IMarketAdapter(adapter);
        if (!reg.isMarketPaused(marketId)) {
            uint256 price = marketAdapter.collateralPrice(marketId);
            uint256 util = marketAdapter.utilizationBps(marketId);
            cause = TripCause.AiSignal;
            reg.pauseMarket(marketId, cause);
            emit Tripped(marketId, cause, price, _refPrice[marketId], util, msg.sender);
        } else if (marketAdapter.assetsIn(marketId) == 0) {
            return (TripCause.None, 0, 0);
        }

        (withdrawn, shortfall) = _withdrawToReserve(marketId);
    }

    function _withdrawToReserve(bytes32 marketId) internal returns (uint256 withdrawn, uint256 shortfall) {
        try IProofVault(vault).breakerWithdraw(marketId) returns (uint256 moved, uint256 remaining) {
            withdrawn = moved;
            shortfall = remaining;
        } catch {
            // Keep the market paused and report what remains so a later call can retry.
            shortfall = IMarketAdapter(adapter).assetsIn(marketId);
        }
        emit ExitProgress(marketId, withdrawn, shortfall);
    }
}
