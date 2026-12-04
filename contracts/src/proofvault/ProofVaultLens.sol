// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IProofVaultLens, MarketView, VaultView} from "./IProofVaultLens.sol";
import {NotImplemented, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title ProofVaultLens (SKELETON, card G1-04)
/// @notice See catalog K08. Constructor wiring is final; bodies revert NotImplemented.
contract ProofVaultLens is IProofVaultLens {
    address public immutable vault;
    address public immutable policyRegistry;
    address public immutable adapter;
    address public immutable riskEngine;
    address public immutable breaker;

    constructor(address vault_, address policyRegistry_, address adapter_, address riskEngine_, address breaker_) {
        if (
            vault_ == address(0) || policyRegistry_ == address(0) || adapter_ == address(0)
                || riskEngine_ == address(0) || breaker_ == address(0)
        ) revert ZeroAddress();
        vault = vault_;
        policyRegistry = policyRegistry_;
        adapter = adapter_;
        riskEngine = riskEngine_;
        breaker = breaker_;
    }

    function vaultView() external pure returns (VaultView memory) {
        revert NotImplemented();
    }

    function marketView(bytes32) external pure returns (MarketView memory) {
        revert NotImplemented();
    }

    function allMarkets() external pure returns (MarketView[] memory) {
        revert NotImplemented();
    }
}
