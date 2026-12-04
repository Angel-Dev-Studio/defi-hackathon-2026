// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IcmPeer} from "../icm/IcmPeer.sol";
import {IFloat402Treasury} from "./IFloat402Treasury.sol";
import {IFloat402ControlPlane, IFloat402ControlReceiver, Float402ControlActions} from "./IFloat402ControlPlane.sol";

/// @notice C-Chain end of the L1 control plane (K-06). Tighten-only: see IFloat402ControlReceiver / IFloat402ControlPlane.
contract Float402ControlReceiver is IcmPeer, IFloat402ControlReceiver {
    address public immutable override treasury;

    /// @dev keccak256(peerChainId, peer, nonce) => applied
    mapping(bytes32 => bool) private _applied;

    constructor(address teleporter_, address owner_, address treasury_) IcmPeer(teleporter_, owner_) {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
    }

    function orderApplied(uint256 nonce) external view override returns (bool) {
        return _applied[_key(nonce)];
    }

    function _key(uint256 nonce) private view returns (bytes32) {
        return keccak256(abi.encode(peerChainId, peer, nonce));
    }

    function _onPeerMessage(bytes calldata message) internal override {
        (uint256 n, address target, bytes memory data) = abi.decode(message, (uint256, address, bytes));
        if (target != address(this)) revert WrongTarget(target);
        bytes32 key = _key(n);
        if (_applied[key]) revert OrderAlreadyApplied(n);

        (uint8 action, bytes memory payload) = abi.decode(data, (uint8, bytes));
        _applied[key] = true;
        IFloat402ControlPlane t = IFloat402ControlPlane(treasury);
        address agent;
        if (action == Float402ControlActions.BRAKE) {
            agent = abi.decode(payload, (address));
            IFloat402Treasury(treasury).brake(agent);
        } else if (action == Float402ControlActions.LOWER_LIMITS) {
            (address a, uint128 daily, uint128 hourly, uint128 per) = abi.decode(payload, (address, uint128, uint128, uint128));
            agent = a;
            t.lowerAgentLimits(a, daily, hourly, per);
        } else if (action == Float402ControlActions.REVOKE_VENDOR) {
            (address a, address vendor) = abi.decode(payload, (address, address));
            agent = a;
            t.revokeAgentVendor(a, vendor);
        } else if (action == Float402ControlActions.RECORD) {
            t.recordControl(abi.decode(payload, (bytes32)));
        } else {
            revert UnknownAction(action);
        }
        emit ControlOrderApplied(n, action, agent);
    }
}
