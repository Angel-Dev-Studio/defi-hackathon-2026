// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Minimal copies of the Avalanche ICM (Teleporter v1) interfaces we call.
// Source of truth: github.com/ava-labs/icm-contracts contracts/teleporter/ITeleporterMessenger.sol
// and ITeleporterReceiver.sol (checked 4 Dec 2026). TeleporterMessenger v1 lives at
// 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf on every chain.

struct TeleporterFeeInfo {
    address feeTokenAddress;
    uint256 amount;
}

struct TeleporterMessageInput {
    bytes32 destinationBlockchainID;
    address destinationAddress;
    TeleporterFeeInfo feeInfo;
    uint256 requiredGasLimit;
    address[] allowedRelayerAddresses;
    bytes message;
}

interface ITeleporterMessenger {
    function sendCrossChainMessage(TeleporterMessageInput calldata messageInput) external returns (bytes32);
}

interface ITeleporterReceiver {
    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external;
}
