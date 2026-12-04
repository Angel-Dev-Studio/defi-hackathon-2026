// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title The one ERC-8004 Reputation Registry call Float402 uses.
/// @notice Measured on Fuji (4 Dec 2026, cast, no transaction): Reputation Registry proxy
///         0x8004B663056A597Dffe9eCcC1965A193B7388713, getVersion() = "2.0.0", identity registry
///         0x8004A818BFB912233c491871b3d84c89A494BD9e. This selector (0x3c036a7e) is in the implementation bytecode; the older
///         `feedbackAuth` variants are not. An eth_call from an arbitrary address to an existing agent id succeeded; an unknown
///         agent id reverts ERC721NonexistentToken. The treasury is the "client": only a contract that actually paid writes.
interface IERC8004Reputation {
    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external;
}
