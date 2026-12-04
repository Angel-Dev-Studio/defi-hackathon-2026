// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC8004Reputation} from "../../../src/float402/IERC8004Reputation.sol";

/// @notice Test-only ERC-8004 Reputation Registry: records the last giveFeedback call; can be told to revert.
contract MockReputation is IERC8004Reputation {
    uint256 public calls;
    address public lastCaller;
    uint256 public lastAgentId;
    int128 public lastValue;
    uint8 public lastDecimals;
    string public lastTag1;
    string public lastTag2;
    string public lastEndpoint;
    string public lastUri;
    bytes32 public lastHash;
    bool public broken;

    function setBroken(bool b) external {
        broken = b;
    }

    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external override {
        require(!broken, "registry down");
        calls++;
        lastCaller = msg.sender;
        lastAgentId = agentId;
        lastValue = value;
        lastDecimals = valueDecimals;
        lastTag1 = tag1;
        lastTag2 = tag2;
        lastEndpoint = endpoint;
        lastUri = feedbackURI;
        lastHash = feedbackHash;
    }
}
