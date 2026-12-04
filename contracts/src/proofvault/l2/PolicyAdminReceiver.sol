// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IcmPeer} from "../../icm/IcmPeer.sol";
import {IPolicyRegistry} from "../IPolicyRegistry.sol";

/// @notice Applies the trusted L1 governor's orders to the C-Chain registry or circuit breaker.
contract PolicyAdminReceiver is IcmPeer {
    address public immutable registry;
    address public immutable breaker;
    uint256 public nextNonce;

    error ZeroAddress();
    error BadNonce(uint256 expected, uint256 got);
    error TargetNotAllowed(address target);

    event PolicyOrderApplied(uint256 indexed nonce, address indexed target, bytes4 selector);
    event PolicyOrderRejected(uint256 indexed nonce, address indexed target, bytes reason);

    constructor(address teleporter_, address owner_, address registry_, address breaker_) IcmPeer(teleporter_, owner_) {
        if (registry_ == address(0) || breaker_ == address(0)) revert ZeroAddress();
        registry = registry_;
        breaker = breaker_;
    }

    function acceptRegistryAdmin() external onlyOwner {
        IPolicyRegistry(registry).acceptPolicyAdmin();
    }

    function _onPeerMessage(bytes calldata message) internal override {
        (uint256 n, address target, bytes memory data) = abi.decode(message, (uint256, address, bytes));
        if (n != nextNonce) revert BadNonce(nextNonce, n);

        // Consume a rejected order as well, so later orders can still be applied.
        nextNonce = n + 1;
        if (target != registry && target != breaker) {
            emit PolicyOrderRejected(n, target, abi.encodeWithSelector(TargetNotAllowed.selector, target));
            return;
        }

        (bool applied, bytes memory reason) = target.call(data);
        if (applied) {
            emit PolicyOrderApplied(n, target, data.length >= 4 ? bytes4(data) : bytes4(0));
        } else {
            emit PolicyOrderRejected(n, target, reason);
        }
    }
}
