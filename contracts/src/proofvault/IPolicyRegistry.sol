// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Policy, MarketConfig, PolicyField, TripCause} from "./ProofVaultTypes.sol";

/// @notice The institution's on-chain investment policy (catalog K02). Only the policy admin changes it; the
///         breaker may only pause a market. Every change emits `PolicyChanged` (K07).
interface IPolicyRegistry {
    /// @param key   0 for global fields; the market id for market fields; bytes32(uint256(uint160(token))) for assets
    /// @param oldValue / newValue  bps values, 0/1 for booleans, uint160(address) for roles
    event PolicyChanged(
        PolicyField indexed field, bytes32 indexed key, uint256 oldValue, uint256 newValue, address indexed by
    );
    event MarketPaused(bytes32 indexed marketId, TripCause cause, address indexed by);
    event MarketUnpaused(bytes32 indexed marketId, address indexed by);
    event PolicyAdminTransferStarted(address indexed current, address indexed pending);

    // ---- roles
    function policyAdmin() external view returns (address);
    function pendingPolicyAdmin() external view returns (address);
    function allocator() external view returns (address);
    function breaker() external view returns (address);
    function riskEngine() external view returns (address);

    // ---- reads
    function policy() external view returns (Policy memory);
    function isAssetApproved(address token) external view returns (bool);
    function marketConfig(bytes32 marketId) external view returns (MarketConfig memory);
    function isMarketApproved(bytes32 marketId) external view returns (bool);
    function isMarketPaused(bytes32 marketId) external view returns (bool);
    /// @notice Every market ever approved, in approval order (revoked ones stay: they may still hold funds).
    function marketIds() external view returns (bytes32[] memory);

    // ---- policy admin only (else PolicyViolation(NotPolicyAdmin))
    function setPolicy(Policy calldata p) external;
    function setAllocator(address a) external;
    function setBreaker(address b) external;
    function setRiskEngine(address r) external;
    function setAssetApproval(address token, bool approved) external;
    function approveMarket(bytes32 marketId, uint16 capBps, uint16 shockBps, uint16 liquidityPenaltyBps) external;
    function revokeMarket(bytes32 marketId) external;
    function setMarketCap(bytes32 marketId, uint16 capBps) external;
    function setMarketRisk(bytes32 marketId, uint16 shockBps, uint16 liquidityPenaltyBps) external;
    function unpauseMarket(bytes32 marketId) external;
    function transferPolicyAdmin(address pending) external;

    // ---- pending admin only
    function acceptPolicyAdmin() external;

    // ---- breaker only (else PolicyViolation(NotBreaker))
    function pauseMarket(bytes32 marketId, TripCause cause) external;
}
