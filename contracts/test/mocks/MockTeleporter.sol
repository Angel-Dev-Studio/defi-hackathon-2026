// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {
    ITeleporterMessenger,
    ITeleporterReceiver,
    TeleporterMessageInput
} from "../../src/icm/ITeleporter.sol";

/// @notice Test double for one chain's TeleporterMessenger. Two instances linked to each other stand in for
///         the RWA L1 and the C-Chain; `relay()` plays the role of the ICM relayer.
contract MockTeleporter is ITeleporterMessenger {
    struct Envelope {
        bytes32 destinationBlockchainID;
        address destination;
        address sender;
        bytes message;
        uint256 gasLimit;
    }

    bytes32 public immutable blockchainID;
    MockTeleporter public counterpart;
    Envelope[] public outbox;
    uint256 public delivered;

    constructor(bytes32 id) {
        blockchainID = id;
    }

    function link(MockTeleporter other) external {
        counterpart = other;
    }

    function sendCrossChainMessage(TeleporterMessageInput calldata m) external returns (bytes32) {
        require(m.destinationBlockchainID == counterpart.blockchainID(), "mock: unknown destination");
        outbox.push(Envelope(m.destinationBlockchainID, m.destinationAddress, msg.sender, m.message, m.requiredGasLimit));
        return keccak256(abi.encode(blockchainID, outbox.length));
    }

    function pending() external view returns (uint256) {
        return outbox.length - delivered;
    }

    /// @notice Deliver the oldest undelivered message to the counterpart chain.
    function relay() external {
        Envelope memory e = outbox[delivered++];
        counterpart.deliver(blockchainID, e.sender, e.destination, e.message, e.gasLimit);
    }

    function deliver(bytes32 source, address sender, address destination, bytes calldata message, uint256 gasLimit)
        external
    {
        require(msg.sender == address(counterpart), "mock: only counterpart");
        ITeleporterReceiver(destination).receiveTeleporterMessage{gas: gasLimit}(source, sender, message);
    }
}
