// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ICircuitBreaker} from "./ICircuitBreaker.sol";
import {ICircuitBreakerSentinel} from "./ICircuitBreakerSentinel.sol";
import {TripCause, NotImplemented, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title CircuitBreaker (SKELETON, card G1-03; sentinel add-on: card G2-02)
/// @notice See catalog K06 (and K11 for the sentinel). Constructor wiring is final; every other body reverts NotImplemented.
///         G1-03 implements ICircuitBreaker only and leaves the "layer 2" block below untouched.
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

    function refPrice(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    function check(bytes32) external pure returns (TripCause) {
        revert NotImplemented();
    }

    function arm(bytes32) external pure {
        revert NotImplemented();
    }

    function poke(bytes32) external pure returns (TripCause, uint256, uint256) {
        revert NotImplemented();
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
