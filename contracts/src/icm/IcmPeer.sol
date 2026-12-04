// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {
    ITeleporterMessenger,
    ITeleporterReceiver,
    TeleporterMessageInput,
    TeleporterFeeInfo
} from "./ITeleporter.sol";

/// @title IcmPeer
/// @notice Base for a contract that talks to exactly one trusted contract on one other Avalanche chain over ICM.
/// @dev Every inbound message must come through the TeleporterMessenger, from the configured source chain,
///      from the configured peer address. Anything else reverts. Replay protection for individual messages
///      is done by Teleporter itself (message IDs) and again by the app (per-message nonces).
abstract contract IcmPeer is ITeleporterReceiver, Ownable2Step {
    ITeleporterMessenger public immutable teleporter;

    bytes32 public peerChainId;
    address public peer;
    uint256 public requiredGasLimit = 300_000;

    event PeerSet(bytes32 indexed chainId, address indexed peer);
    event GasLimitSet(uint256 gasLimit);
    event IcmSent(bytes32 indexed messageId, uint8 indexed kind);

    error NotTeleporter();
    error UnknownSource(bytes32 chainId, address sender);
    error PeerNotSet();

    constructor(address teleporter_, address owner_) Ownable(owner_) {
        teleporter = ITeleporterMessenger(teleporter_);
    }

    function setPeer(bytes32 chainId, address peer_) external onlyOwner {
        _beforePeerChange(chainId, peer_);
        peerChainId = chainId;
        peer = peer_;
        emit PeerSet(chainId, peer_);
    }

    function setRequiredGasLimit(uint256 gasLimit) external onlyOwner {
        requiredGasLimit = gasLimit;
        emit GasLimitSet(gasLimit);
    }

    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external
        override
    {
        if (msg.sender != address(teleporter)) revert NotTeleporter();
        if (peer == address(0) || sourceBlockchainID != peerChainId || originSenderAddress != peer) {
            revert UnknownSource(sourceBlockchainID, originSenderAddress);
        }
        _onPeerMessage(message);
    }

    function _sendToPeer(uint8 kind, bytes memory message) internal returns (bytes32 messageId) {
        if (peer == address(0)) revert PeerNotSet();
        messageId = teleporter.sendCrossChainMessage(
            TeleporterMessageInput({
                destinationBlockchainID: peerChainId,
                destinationAddress: peer,
                feeInfo: TeleporterFeeInfo({feeTokenAddress: address(0), amount: 0}),
                requiredGasLimit: requiredGasLimit,
                allowedRelayerAddresses: new address[](0),
                message: message
            })
        );
        emit IcmSent(messageId, kind);
    }

    function _beforePeerChange(bytes32 newChainId, address newPeer) internal virtual {}

    function _onPeerMessage(bytes calldata message) internal virtual;
}
