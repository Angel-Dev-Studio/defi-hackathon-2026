// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {IcmPeer} from "../../icm/IcmPeer.sol";

/// @notice Sends policy orders approved by the institution's passkey from its L1.
contract PasskeyPolicyGovernor is IcmPeer {
    struct WebAuthnAuth {
        bytes authenticatorData;
        string clientDataJSON;
        uint256 challengeIndex;
        uint256 typeIndex;
        bytes32 r;
        bytes32 s;
    }

    bytes32 public immutable qx;
    bytes32 public immutable qy;
    uint256 public nonce;

    error InvalidPasskeySignature();
    error UnexpectedMessage();

    event PolicyOrderSent(
        uint256 indexed nonce, address indexed target, bytes4 selector, bytes32 actionHash, bytes32 messageId
    );

    constructor(address teleporter_, address owner_, bytes32 qx_, bytes32 qy_) IcmPeer(teleporter_, owner_) {
        qx = qx_;
        qy = qy_;
    }

    function actionHash(address target, bytes calldata data, uint256 n) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), n, target, data));
    }

    /// @notice Anyone can relay an assertion for the next order.
    function submit(address target, bytes calldata data, WebAuthnAuth calldata auth) external returns (bytes32 messageId) {
        uint256 n = nonce;
        bytes32 challenge = actionHash(target, data, n);
        _verifyAssertion(auth, challenge);

        nonce = n + 1;
        messageId = _sendToPeer(1, abi.encode(n, target, data));
        emit PolicyOrderSent(n, target, data.length >= 4 ? bytes4(data) : bytes4(0), challenge, messageId);
    }

    function _verifyAssertion(WebAuthnAuth calldata auth, bytes32 challenge) private view {
        if (auth.authenticatorData.length < 37 || (auth.authenticatorData[32] & 0x01) == 0) {
            revert InvalidPasskeySignature();
        }

        bytes calldata clientData = bytes(auth.clientDataJSON);
        if (!_matchesAt(clientData, auth.typeIndex, '"type":"webauthn.get"')) revert InvalidPasskeySignature();
        bytes memory field = abi.encodePacked('"challenge":"', Base64.encodeURL(abi.encodePacked(challenge)), '"');
        if (!_matchesAt(clientData, auth.challengeIndex, field)) revert InvalidPasskeySignature();

        bytes32 digest = sha256(abi.encodePacked(auth.authenticatorData, sha256(clientData)));
        if (!P256.verify(digest, auth.r, auth.s, qx, qy)) revert InvalidPasskeySignature();
    }

    function _matchesAt(bytes calldata json, uint256 index, bytes memory field) private pure returns (bool) {
        if (index > json.length || field.length > json.length - index) return false;
        return keccak256(json[index:index + field.length]) == keccak256(field);
    }

    function _onPeerMessage(bytes calldata) internal pure override {
        revert UnexpectedMessage();
    }
}
