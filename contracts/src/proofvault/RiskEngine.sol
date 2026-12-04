// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRiskEngine} from "./IRiskEngine.sol";
import {NotImplemented, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title RiskEngine (SKELETON, card G1-02)
/// @notice Formula in IRiskEngine and catalog K05. Constructor wiring is final; bodies revert NotImplemented.
contract RiskEngine is IRiskEngine {
    address public immutable policyRegistry;
    address public immutable adapter;

    constructor(address policyRegistry_, address adapter_) {
        if (policyRegistry_ == address(0) || adapter_ == address(0)) revert ZeroAddress();
        policyRegistry = policyRegistry_;
        adapter = adapter_;
    }

    function stressLossBps(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    function stressCapBps(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    function effectiveCapBps(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    function stressLossAfter(bytes32, uint256) external pure returns (uint256) {
        revert NotImplemented();
    }
}
