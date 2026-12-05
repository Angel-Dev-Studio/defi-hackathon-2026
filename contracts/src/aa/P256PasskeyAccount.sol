// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseAccount} from "account-abstraction/core/BaseAccount.sol";
import {SIG_VALIDATION_FAILED, SIG_VALIDATION_SUCCESS} from "account-abstraction/core/Helpers.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";

/// @title P256PasskeyAccount (card F-37, unaudited demo)
/// @notice A minimal ERC-4337 account for EntryPoint v0.7, controlled by one P-256 key in passkey (WebAuthn) form.
/// The key signs the EntryPoint's userOpHash as the WebAuthn challenge, the same assertion format the L1 governor
/// (PasskeyPolicyGovernor) checks for its own action hash. The signature is verified with OpenZeppelin P256, which uses
/// the secp256r1 precompile at 0x100 (ACP-204, active on our L1) and falls back to Solidity elsewhere.
/// There is no owner EOA: the only way to make the account act is a userOp signed by the key, through the EntryPoint.
contract P256PasskeyAccount is BaseAccount {
    struct WebAuthnAuth {
        bytes authenticatorData;
        string clientDataJSON;
        uint256 challengeIndex;
        uint256 typeIndex;
        bytes32 r;
        bytes32 s;
    }

    IEntryPoint private immutable _entryPoint;
    bytes32 public immutable qx;
    bytes32 public immutable qy;

    error InvalidPublicKey();

    constructor(IEntryPoint entryPoint_, bytes32 qx_, bytes32 qy_) {
        if (!P256.isValidPublicKey(qx_, qy_)) revert InvalidPublicKey();
        _entryPoint = entryPoint_;
        qx = qx_;
        qy = qy_;
    }

    function entryPoint() public view override returns (IEntryPoint) {
        return _entryPoint;
    }

    /// @notice Runs one call. Only the EntryPoint can call it, after validateUserOp accepted the passkey signature.
    function execute(address target, uint256 value, bytes calldata data) external {
        _requireFromEntryPoint();
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    /// @dev `userOp.signature` is `abi.encode(WebAuthnAuth)`. A wrong key or challenge returns SIG_VALIDATION_FAILED
    /// (the EntryPoint then reverts the whole bundle with AA24); malformed bytes revert (AA23).
    function _validateSignature(PackedUserOperation calldata userOp, bytes32 userOpHash)
        internal
        view
        override
        returns (uint256 validationData)
    {
        WebAuthnAuth memory auth = abi.decode(userOp.signature, (WebAuthnAuth));
        return _verifyAssertion(auth, userOpHash) ? SIG_VALIDATION_SUCCESS : SIG_VALIDATION_FAILED;
    }

    function _verifyAssertion(WebAuthnAuth memory auth, bytes32 challenge) private view returns (bool) {
        // user-presence flag, as in PasskeyPolicyGovernor
        if (auth.authenticatorData.length < 37 || (auth.authenticatorData[32] & 0x01) == 0) return false;

        bytes memory clientData = bytes(auth.clientDataJSON);
        if (!_matchesAt(clientData, auth.typeIndex, '"type":"webauthn.get"')) return false;
        bytes memory field = abi.encodePacked('"challenge":"', Base64.encodeURL(abi.encodePacked(challenge)), '"');
        if (!_matchesAt(clientData, auth.challengeIndex, field)) return false;

        bytes32 digest = sha256(abi.encodePacked(auth.authenticatorData, sha256(clientData)));
        return P256.verify(digest, auth.r, auth.s, qx, qy);
    }

    function _matchesAt(bytes memory json, uint256 index, bytes memory field) private pure returns (bool) {
        if (index > json.length || field.length > json.length - index) return false;
        bytes32 got;
        uint256 len = field.length;
        assembly ("memory-safe") {
            got := keccak256(add(add(json, 0x20), index), len)
        }
        return got == keccak256(field);
    }
}
