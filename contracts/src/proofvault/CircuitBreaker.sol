// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ICircuitBreaker} from "./ICircuitBreaker.sol";
import {TripCause, NotImplemented, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title CircuitBreaker (SKELETON, card G1-03)
/// @notice See catalog K06. Constructor wiring is final; every other body reverts NotImplemented.
contract CircuitBreaker is ICircuitBreaker {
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
}
