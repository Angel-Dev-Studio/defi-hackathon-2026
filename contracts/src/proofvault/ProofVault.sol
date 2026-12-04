// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IProofVault} from "./IProofVault.sol";
import {NotImplemented, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title ProofVault (SKELETON, card G0-02)
/// @notice See catalog K03. Constructor wiring is final; every other body reverts NotImplemented.
contract ProofVault is ERC4626, ReentrancyGuard, IProofVault {
    address public immutable policyRegistry;
    address public immutable adapter;

    constructor(IERC20 asset_, address policyRegistry_, address adapter_, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        ERC4626(asset_)
    {
        if (address(asset_) == address(0) || policyRegistry_ == address(0) || adapter_ == address(0)) {
            revert ZeroAddress();
        }
        policyRegistry = policyRegistry_;
        adapter = adapter_;
    }

    // ---- ERC-4626 hooks (reserve first, then withdraw queue = registry.marketIds() order)
    function totalAssets() public pure override returns (uint256) {
        revert NotImplemented();
    }

    function maxWithdraw(address) public pure override returns (uint256) {
        revert NotImplemented();
    }

    function maxRedeem(address) public pure override returns (uint256) {
        revert NotImplemented();
    }

    function _deposit(address, address, uint256, uint256) internal pure override {
        revert NotImplemented();
    }

    function _withdraw(address, address, address, uint256, uint256) internal pure override {
        revert NotImplemented();
    }

    // ---- views
    function idle() external pure returns (uint256) {
        revert NotImplemented();
    }

    function allocation(bytes32) external pure returns (uint256) {
        revert NotImplemented();
    }

    // ---- allocator / breaker
    function allocate(bytes32, uint256) external pure {
        revert NotImplemented();
    }

    function deallocate(bytes32, uint256) external pure returns (uint256) {
        revert NotImplemented();
    }

    function breakerWithdraw(bytes32) external pure returns (uint256, uint256) {
        revert NotImplemented();
    }
}
