// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IcmPeer} from "../../icm/IcmPeer.sol";
import {IPolicyRegistry} from "../IPolicyRegistry.sol";

/// @notice Applies the trusted L1 governor's orders to the C-Chain registry or circuit breaker.
/// @dev To rotate a passkey, deploy a new governor with the new passkey. Its owner sets its peer to this receiver,
///      then this receiver's owner sets its peer to the new governor. In-flight orders from the old governor revert
///      with `UnknownSource`.
contract PolicyAdminReceiver is IcmPeer {
    address public immutable registry;
    address public immutable breaker;
    uint256 public nextNonce;

    error ZeroAddress();
    error BadNonce(uint256 expected, uint256 got);
    error TargetNotAllowed(address target);

    event PolicyOrderApplied(uint256 indexed nonce, address indexed target, bytes4 selector);
    event PolicyOrderRejected(uint256 indexed nonce, address indexed target, bytes reason);
    event PeerNonceReset(bytes32 indexed chainId, address indexed peer, uint256 previousNextNonce);

    constructor(address teleporter_, address owner_, address registry_, address breaker_) IcmPeer(teleporter_, owner_) {
        if (registry_ == address(0) || breaker_ == address(0)) revert ZeroAddress();
        registry = registry_;
        breaker = breaker_;
    }

    function acceptRegistryAdmin() external onlyOwner {
        IPolicyRegistry(registry).acceptPolicyAdmin();
    }

    function _beforePeerChange(bytes32 newChainId, address newPeer) internal override {
        if (newChainId != peerChainId || newPeer != peer) {
            emit PeerNonceReset(newChainId, newPeer, nextNonce);
            nextNonce = 0;
        }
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
