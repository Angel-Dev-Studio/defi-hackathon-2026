// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPolicyRegistry} from "./IPolicyRegistry.sol";
import {Policy, MarketConfig, TripCause, NotImplemented, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title PolicyRegistry (SKELETON, card G0-01)
/// @notice See catalog K02. Bodies revert NotImplemented until G0-01 is done.
contract PolicyRegistry is IPolicyRegistry {
    address public policyAdmin;

    constructor(address policyAdmin_) {
        if (policyAdmin_ == address(0)) revert ZeroAddress();
        policyAdmin = policyAdmin_;
    }

    function pendingPolicyAdmin() external pure returns (address) {
        revert NotImplemented();
    }

    function allocator() external pure returns (address) {
        revert NotImplemented();
    }

    function breaker() external pure returns (address) {
        revert NotImplemented();
    }

    function riskEngine() external pure returns (address) {
        revert NotImplemented();
    }

    function policy() external pure returns (Policy memory) {
        revert NotImplemented();
    }

    function isAssetApproved(address) external pure returns (bool) {
        revert NotImplemented();
    }

    function marketConfig(bytes32) external pure returns (MarketConfig memory) {
        revert NotImplemented();
    }

    function isMarketApproved(bytes32) external pure returns (bool) {
        revert NotImplemented();
    }

    function isMarketPaused(bytes32) external pure returns (bool) {
        revert NotImplemented();
    }

    function marketIds() external pure returns (bytes32[] memory) {
        revert NotImplemented();
    }

    function setPolicy(Policy calldata) external pure {
        revert NotImplemented();
    }

    function setAllocator(address) external pure {
        revert NotImplemented();
    }

    function setBreaker(address) external pure {
        revert NotImplemented();
    }

    function setRiskEngine(address) external pure {
        revert NotImplemented();
    }

    function setAssetApproval(address, bool) external pure {
        revert NotImplemented();
    }

    function approveMarket(bytes32, uint16, uint16, uint16) external pure {
        revert NotImplemented();
    }

    function revokeMarket(bytes32) external pure {
        revert NotImplemented();
    }

    function setMarketCap(bytes32, uint16) external pure {
        revert NotImplemented();
    }

    function setMarketRisk(bytes32, uint16, uint16) external pure {
        revert NotImplemented();
    }

    function unpauseMarket(bytes32) external pure {
        revert NotImplemented();
    }

    function transferPolicyAdmin(address) external pure {
        revert NotImplemented();
    }

    function acceptPolicyAdmin() external pure {
        revert NotImplemented();
    }

    function pauseMarket(bytes32, TripCause) external pure {
        revert NotImplemented();
    }
}
