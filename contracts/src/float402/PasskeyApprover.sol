// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {IPasskeyApprover} from "./IPasskeyApprover.sol";

/// @title PasskeyApprover (K-03: M-of-N)
/// @notice Approves Float402 admin calls via WebAuthn (P-256) passkey assertions: up to 5 keys, two thresholds (operational and
///         critical), approvals accumulate on-chain per action hash. See IPasskeyApprover for the full specification.
contract PasskeyApprover is IPasskeyApprover {
    /// @dev WebAuthn authenticatorData flags: user-present (0x01) | user-verified (0x04).
    bytes1 private constant REQUIRED_FLAGS = 0x05;

    uint256 public constant override MAX_KEYS = 5;

    struct Key {
        bytes32 qx;
        bytes32 qy;
    }

    Key[] private _keys;
    mapping(bytes32 => uint256) private _keyIndexPlusOne; // keccak256(qx, qy) => index + 1
    uint256 public override nonce;
    uint256 public override opThreshold;
    uint256 public override critThreshold;
    mapping(address => bool) private _allowedTargets;
    mapping(address => mapping(bytes4 => bool)) private _operational;
    mapping(bytes32 => uint256) public override approvalCount;
    mapping(bytes32 => mapping(bytes32 => bool)) private _approved; // action hash => key id => approved
    mapping(bytes32 => bool) public override isExecuted;

    constructor(bytes32 qx, bytes32 qy, address initialTarget) {
        if (!P256.isValidPublicKey(qx, qy)) revert InvalidKey();
        _keys.push(Key(qx, qy));
        _keyIndexPlusOne[_keyId(qx, qy)] = 1;
        opThreshold = 1;
        critThreshold = 1;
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
        Key memory signer = _verifyAssertion(auth, challenge);

        bool critical = classOf(target, data) == ActionClass.Critical;
        if (!critical && isExecuted[challenge]) revert AlreadyExecuted();
        bytes32 id = _keyId(signer.qx, signer.qy);
        if (_approved[challenge][id]) revert AlreadyApproved();
        _approved[challenge][id] = true;
        uint256 count = ++approvalCount[challenge];
        uint256 required = critical ? critThreshold : opThreshold;
        emit ApprovalRecorded(
            challenge, signer.qx, signer.qy, count, required, critical ? ActionClass.Critical : ActionClass.Operational
        );
        if (count < required) return "";

        if (critical) nonce = usedNonce + 1;
        else isExecuted[challenge] = true;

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

    // ---- views

    /// @inheritdoc IPasskeyApprover
    function classOf(address target, bytes calldata data) public view override returns (ActionClass) {
        if (target == address(this) || data.length < 4) return ActionClass.Critical;
        return _operational[target][bytes4(data[:4])] ? ActionClass.Operational : ActionClass.Critical;
    }

    /// @inheritdoc IPasskeyApprover
    function hasApproved(bytes32 actionHash_, bytes32 qx, bytes32 qy) external view override returns (bool) {
        return _approved[actionHash_][_keyId(qx, qy)];
    }

    /// @inheritdoc IPasskeyApprover
    function keyCount() external view override returns (uint256) {
        return _keys.length;
    }

    /// @inheritdoc IPasskeyApprover
    function keyAt(uint256 i) external view override returns (bytes32 qx, bytes32 qy) {
        Key storage k = _keys[i];
        return (k.qx, k.qy);
    }

    /// @inheritdoc IPasskeyApprover
    function isKey(bytes32 qx, bytes32 qy) external view override returns (bool) {
        return _keyIndexPlusOne[_keyId(qx, qy)] != 0;
    }

    /// @inheritdoc IPasskeyApprover
    function publicKey() external view override returns (bytes32 qx, bytes32 qy) {
        return (_keys[0].qx, _keys[0].qy);
    }

    /// @inheritdoc IPasskeyApprover
    function isOperational(address target, bytes4 selector) external view override returns (bool) {
        return _operational[target][selector];
    }

    /// @inheritdoc IPasskeyApprover
    function isTargetAllowed(address target) public view override returns (bool) {
        return target == address(this) || _allowedTargets[target];
    }

    // ---- self-administration

    /// @inheritdoc IPasskeyApprover
    function setTargetAllowed(address target, bool allowed) external override {
        _onlySelf();
        _allowedTargets[target] = allowed;
        emit TargetAllowedSet(target, allowed);
    }

    /// @inheritdoc IPasskeyApprover
    function addKey(bytes32 qx, bytes32 qy) external override {
        _onlySelf();
        if (!P256.isValidPublicKey(qx, qy)) revert InvalidKey();
        if (_keyIndexPlusOne[_keyId(qx, qy)] != 0) revert KeyAlreadyRegistered();
        if (_keys.length >= MAX_KEYS) revert TooManyKeys();
        _push(qx, qy);
    }

    /// @inheritdoc IPasskeyApprover
    function removeKey(bytes32 qx, bytes32 qy) external override {
        _onlySelf();
        if (_keyIndexPlusOne[_keyId(qx, qy)] == 0) revert UnknownKey();
        if (_keys.length - 1 < critThreshold) revert InvalidThreshold();
        _pop(qx, qy);
    }

    /// @inheritdoc IPasskeyApprover
    function replaceKey(bytes32 oldQx, bytes32 oldQy, bytes32 newQx, bytes32 newQy) external override {
        _onlySelf();
        _replace(oldQx, oldQy, newQx, newQy);
    }

    /// @inheritdoc IPasskeyApprover
    function rotateKey(bytes32 qx, bytes32 qy) external override {
        _onlySelf();
        if (_keys.length != 1) revert NotSingleKey();
        _replace(_keys[0].qx, _keys[0].qy, qx, qy);
    }

    /// @inheritdoc IPasskeyApprover
    function setThresholds(uint256 op, uint256 crit) external override {
        _onlySelf();
        if (op == 0 || op > crit || crit > _keys.length) revert InvalidThreshold();
        opThreshold = op;
        critThreshold = crit;
        emit ThresholdsSet(op, crit);
    }

    /// @inheritdoc IPasskeyApprover
    function setOperational(address target, bytes4 selector, bool operational) external override {
        _onlySelf();
        if (target == address(this) || selector == bytes4(0)) revert InvalidOperational();
        _operational[target][selector] = operational;
        emit OperationalSet(target, selector, operational);
    }

    // ---- internals

    function _onlySelf() private view {
        if (msg.sender != address(this)) revert NotSelf();
    }

    function _keyId(bytes32 qx, bytes32 qy) private pure returns (bytes32) {
        return keccak256(abi.encodePacked(qx, qy));
    }

    function _push(bytes32 qx, bytes32 qy) private {
        _keys.push(Key(qx, qy));
        _keyIndexPlusOne[_keyId(qx, qy)] = _keys.length;
        emit PublicKeySet(qx, qy);
    }

    function _pop(bytes32 qx, bytes32 qy) private {
        bytes32 id = _keyId(qx, qy);
        uint256 idx = _keyIndexPlusOne[id] - 1;
        uint256 last = _keys.length - 1;
        if (idx != last) {
            Key memory moved = _keys[last];
            _keys[idx] = moved;
            _keyIndexPlusOne[_keyId(moved.qx, moved.qy)] = idx + 1;
        }
        _keys.pop();
        delete _keyIndexPlusOne[id];
        emit KeyRemoved(qx, qy);
    }

    function _replace(bytes32 oldQx, bytes32 oldQy, bytes32 newQx, bytes32 newQy) private {
        if (_keyIndexPlusOne[_keyId(oldQx, oldQy)] == 0) revert UnknownKey();
        if (!P256.isValidPublicKey(newQx, newQy)) revert InvalidKey();
        if (_keyIndexPlusOne[_keyId(newQx, newQy)] != 0) revert KeyAlreadyRegistered();
        _pop(oldQx, oldQy);
        _push(newQx, newQy);
    }

    function _verifyAssertion(WebAuthnAuth calldata auth, bytes32 challenge) private view returns (Key memory signer) {
        if (auth.authenticatorData.length < 37 || (auth.authenticatorData[32] & REQUIRED_FLAGS) != REQUIRED_FLAGS) {
            revert BadSignature();
        }

        bytes calldata clientData = bytes(auth.clientDataJSON);
        if (!_matchesAt(clientData, auth.typeIndex, '"type":"webauthn.get"')) revert BadSignature();

        bytes memory challengeField =
            abi.encodePacked('"challenge":"', Base64.encodeURL(abi.encodePacked(challenge)), '"');
        if (!_matchesAt(clientData, auth.challengeIndex, challengeField)) revert BadSignature();

        bytes32 digest = sha256(abi.encodePacked(auth.authenticatorData, sha256(clientData)));
        uint256 n = _keys.length;
        for (uint256 i; i < n; ++i) {
            Key memory k = _keys[i];
            if (P256.verify(digest, auth.r, auth.s, k.qx, k.qy)) return k;
        }
        revert BadSignature();
    }

    function _matchesAt(bytes calldata json, uint256 index, bytes memory field) private pure returns (bool) {
        if (index > json.length || field.length > json.length - index) return false;
        return keccak256(json[index:index + field.length]) == keccak256(field);
    }
}
