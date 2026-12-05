// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BasePaymaster} from "account-abstraction/core/BasePaymaster.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";

/// @title SingleAccountPaymaster (card F-37, unaudited demo)
/// @notice Gas sponsor for exactly one ERC-4337 account. It pays from its EntryPoint deposit (BasePaymaster.deposit)
/// for userOps whose sender is that account and whose worst-case cost is under a fixed cap. The account's own signature
/// check runs first in the EntryPoint, so the deposit only pays for operations the account's key signed.
/// No postOp (empty context): the EntryPoint charges the actual gas cost to the deposit and pays the bundler.
contract SingleAccountPaymaster is BasePaymaster {
    address public immutable sponsoredAccount;
    uint256 public immutable maxCostPerOp;

    error NotSponsored(address sender);
    error CostTooHigh(uint256 maxCost, uint256 cap);

    constructor(IEntryPoint entryPoint_, address sponsoredAccount_, uint256 maxCostPerOp_) BasePaymaster(entryPoint_) {
        sponsoredAccount = sponsoredAccount_;
        maxCostPerOp = maxCostPerOp_;
    }

    function _validatePaymasterUserOp(PackedUserOperation calldata userOp, bytes32, uint256 maxCost)
        internal
        view
        override
        returns (bytes memory context, uint256 validationData)
    {
        if (userOp.sender != sponsoredAccount) revert NotSponsored(userOp.sender);
        if (maxCost > maxCostPerOp) revert CostTooHigh(maxCost, maxCostPerOp);
        return ("", 0);
    }
}
