// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {IPasskeyApprover} from "./IPasskeyApprover.sol";

/// @title PasskeyApprover
/// @notice Approves Float402Treasury admin calls via a CFO WebAuthn (P-256) passkey assertion.
///         Anyone may relay a valid assertion; only the passkey holds authority over both allowed targets and self-admin.
contract PasskeyApprover is IPasskeyApprover {
    /// @dev WebAuthn authenticatorData flags: user-present (0x01) | user-verified (0x04).
    bytes1 private constant REQUIRED_FLAGS = 0x05;

    bytes32 private _qx;
    bytes32 private _qy;
    uint256 public override nonce;
    mapping(address => bool) private _allowedTargets;

    constructor(bytes32 qx, bytes32 qy, address initialTarget) {
        if (!P256.isValidPublicKey(qx, qy)) revert InvalidKey();
        _qx = qx;
        _qy = qy;
        emit PublicKeySet(qx, qy);

        if (initialTarget != address(0)) {
            _allowedTargets[initialTarget] = true;
            emit TargetAllowedSet(initialTarget, true);
        }
    }

    /// @inheritdoc IPasskeyApprover
    function execute(address target, bytes calldata data, uint256 deadline, WebAuthnAuth calldata auth)
        external
        override
        returns (bytes memory result)
    {
        if (block.timestamp > deadline) revert Expired();
        if (!isTargetAllowed(target)) revert TargetNotAllowed();

        uint256 usedNonce = nonce;
        bytes32 challenge = actionHash(target, data, deadline, usedNonce);
        _verifyAssertion(auth, challenge);

        nonce = usedNonce + 1;

        bool ok;
        (ok, result) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 0x20), mload(result))
            }
        }

        bytes4 selector = data.length >= 4 ? bytes4(data[:4]) : bytes4(0);
        emit Executed(usedNonce, target, selector);
    }

    /// @inheritdoc IPasskeyApprover
    function actionHash(address target, bytes calldata data, uint256 deadline, uint256 n)
        public
        view
        override
        returns (bytes32)
    {
        return keccak256(abi.encode(block.chainid, address(this), n, target, keccak256(data), deadline));
    }

    /// @inheritdoc IPasskeyApprover
    function publicKey() external view override returns (bytes32 qx, bytes32 qy) {
        return (_qx, _qy);
    }

    /// @inheritdoc IPasskeyApprover
    function isTargetAllowed(address target) public view override returns (bool) {
        return target == address(this) || _allowedTargets[target];
    }

    /// @inheritdoc IPasskeyApprover
    function setTargetAllowed(address target, bool allowed) external override {
        if (msg.sender != address(this)) revert NotSelf();
        _allowedTargets[target] = allowed;
        emit TargetAllowedSet(target, allowed);
    }

    /// @inheritdoc IPasskeyApprover
    function rotateKey(bytes32 qx, bytes32 qy) external override {
        if (msg.sender != address(this)) revert NotSelf();
        if (!P256.isValidPublicKey(qx, qy)) revert InvalidKey();
        _qx = qx;
        _qy = qy;
        emit PublicKeySet(qx, qy);
    }

    function _verifyAssertion(WebAuthnAuth calldata auth, bytes32 challenge) private view {
        if (auth.authenticatorData.length < 37 || (auth.authenticatorData[32] & REQUIRED_FLAGS) != REQUIRED_FLAGS) {
            revert BadSignature();
        }

        bytes calldata clientData = bytes(auth.clientDataJSON);
        if (!_matchesAt(clientData, auth.typeIndex, '"type":"webauthn.get"')) revert BadSignature();

        bytes memory challengeField =
            abi.encodePacked('"challenge":"', Base64.encodeURL(abi.encodePacked(challenge)), '"');
        if (!_matchesAt(clientData, auth.challengeIndex, challengeField)) revert BadSignature();

        bytes32 digest = sha256(abi.encodePacked(auth.authenticatorData, sha256(clientData)));
        if (!P256.verify(digest, auth.r, auth.s, _qx, _qy)) revert BadSignature();
    }

    function _matchesAt(bytes calldata json, uint256 index, bytes memory field) private pure returns (bool) {
        if (index > json.length || field.length > json.length - index) return false;
        return keccak256(json[index:index + field.length]) == keccak256(field);
    }
}
