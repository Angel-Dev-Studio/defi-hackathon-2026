// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IMorpho} from "morpho-blue/interfaces/IMorpho.sol";

import {IMarketAdapter} from "./IMarketAdapter.sol";
import {NotImplemented, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title MorphoMarketAdapter (SKELETON, card G1-01)
/// @notice See catalog K04. Constructor wiring is final; every other body reverts NotImplemented.
contract MorphoMarketAdapter is IMarketAdapter {
    IMorpho public immutable morpho;
    address public immutable asset;
    address public immutable deployer;

    constructor(address morpho_, address asset_) {
        if (morpho_ == address(0) || asset_ == address(0)) revert ZeroAddress();
        morpho = IMorpho(morpho_);
        asset = asset_;
        deployer = msg.sender;
    }

    function vault() external pure returns (address) {
        revert NotImplemented();
    }

    function setVault(address) external pure {
        revert NotImplemented();
    }

    function marketTokens(bytes32) external pure returns (address, address) {
        revert NotImplemented();
    }

    function collateralPrice(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    function assetsIn(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    function availableLiquidity(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    function utilizationBps(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    function supply(bytes32, uint256) external pure {
        revert NotImplemented();
    }

    function withdraw(bytes32, uint256) external pure returns (uint256) {
        revert NotImplemented();
    }
}
