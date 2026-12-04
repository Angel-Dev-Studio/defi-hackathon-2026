// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IJevSentinel, JevAction, JevReason, JevRecord} from "./IJevSentinel.sol";
import {NotImplemented, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title JevSentinel (SKELETON, card G2-02)
/// @notice See catalog K11. Constructor wiring is final; every other body reverts NotImplemented.
///         Must never call allocate / deposit / unpause / any policy setter / token transfer (one-way door, K11).
contract JevSentinel is IJevSentinel {
    address public immutable policyRegistry;
    address public immutable breaker;

    constructor(address policyRegistry_, address breaker_) {
        if (policyRegistry_ == address(0) || breaker_ == address(0)) revert ZeroAddress();
        policyRegistry = policyRegistry_;
        breaker = breaker_;
    }

    function analyst() external pure returns (address) {
        revert NotImplemented();
    }

    function minConfidenceBps() external pure returns (uint16) {
        revert NotImplemented();
    }

    function decisionCount() external pure returns (uint256) {
        revert NotImplemented();
    }

    function lastDecision(bytes32) external pure returns (JevRecord memory) {
        revert NotImplemented();
    }

    function setAnalyst(address) external pure {
        revert NotImplemented();
    }

    function setMinConfidenceBps(uint16) external pure {
        revert NotImplemented();
    }

    function submitDecision(bytes32, JevAction, uint16, bytes32, bytes32) external pure returns (bool, JevReason) {
        revert NotImplemented();
    }
}
