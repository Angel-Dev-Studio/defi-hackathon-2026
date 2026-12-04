// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Passkey approver (catalog F4): the CFO's passkey is the only authority over the Float402 treasury's admin functions.
/// @notice This contract becomes `Float402Treasury.owner()`. Raising a budget, adding a vendor, releasing a brake, resuming
///         payments or withdrawing therefore needs a WebAuthn assertion from the CFO's passkey (secp256r1 / P-256, verified with
///         the RIP-7212 precompile at 0x100, measured working on Fuji C-Chain; OpenZeppelin `P256.verify` falls back to Solidity
///         where the precompile is missing, e.g. in forge). The browser submits on Fuji C-Chain directly (no L1, no ICM).
///         Anyone may relay a valid authorization: msg.sender is never checked by `execute`.
///         There is no owner and no admin key: the passkey manages this contract too, through `execute(address(this), ...)`.
///
///         Constructor: `constructor(bytes32 qx, bytes32 qy, address initialTarget)`.
///         - (qx, qy) must be a valid P-256 public key (OpenZeppelin `P256.isValidPublicKey`), else `InvalidKey`.
///         - `initialTarget` becomes an allowed target (normally the treasury); zero means no target besides this contract.
///         - Emits `PublicKeySet(qx, qy)`, then `TargetAllowedSet(initialTarget, true)` if `initialTarget != address(0)`.
///         - Starts at nonce 0.
///
///         Verification of `auth` against a 32-byte challenge (same shape and rules as G2-09 `PasskeyPolicyGovernor`, plus the
///         user-verified flag). Any failure reverts `BadSignature` (never a panic, never an OpenZeppelin error):
///         1 `authenticatorData.length >= 37` and its flags byte (index 32) has BOTH user-present (0x01) and user-verified (0x04)
///         set (the CFO unlocked the passkey with biometrics or PIN) ·
///         2 `clientDataJSON` contains `"type":"webauthn.get"` starting exactly at byte `typeIndex` ·
///         3 `clientDataJSON` contains `"challenge":"<base64url(challenge), no padding>"` starting exactly at byte `challengeIndex`
///           (out-of-range indexes are a mismatch, not an out-of-bounds panic) ·
///         4 `P256.verify(sha256(authenticatorData || sha256(clientDataJSON)), r, s, qx, qy)` is true (low-s only, as in
///           OpenZeppelin; a high-s signature is rejected).
///         Origin and rpIdHash are not checked on-chain (the credential is already bound to its relying party).
interface IPasskeyApprover {
    /// @notice A WebAuthn assertion exactly as a browser passkey returns it (ABI-identical to G2-09
    ///         `PasskeyPolicyGovernor.WebAuthnAuth`, so the same browser and script code can produce it).
    struct WebAuthnAuth {
        bytes authenticatorData;
        string clientDataJSON;
        uint256 challengeIndex;
        uint256 typeIndex;
        bytes32 r;
        bytes32 s;
    }

    /// @param nonce the nonce this authorization consumed (the value of `nonce()` before the call)
    /// @param selector first 4 bytes of `data` (bytes4(0) if `data` is shorter than 4 bytes)
    event Executed(uint256 indexed nonce, address indexed target, bytes4 selector);
    event TargetAllowedSet(address indexed target, bool allowed);
    event PublicKeySet(bytes32 qx, bytes32 qy);

    error BadSignature();
    error Expired();
    error TargetNotAllowed();
    error NotSelf();
    error InvalidKey();

    /// @notice Anyone may relay. Checks in this exact order:
    ///         1 `block.timestamp > deadline` -> Expired (the deadline second itself is still valid) ·
    ///         2 `!isTargetAllowed(target)` -> TargetNotAllowed ·
    ///         3 the assertion verifies (see contract NatSpec) against
    ///           `actionHash(target, data, deadline, nonce())` = keccak256(abi.encode(block.chainid, address(this), nonce(),
    ///           target, keccak256(data), deadline)) -> else BadSignature.
    ///         Then: nonce = nonce + 1 (BEFORE the call, so a re-entrant replay of the same assertion fails), call
    ///         `target` with `data` and zero value, and emit `Executed(usedNonce, target, selector)` AFTER the call.
    ///         If the call reverts, `execute` reverts with the target's revert data byte for byte (empty stays empty); the whole
    ///         transaction rolls back, so the nonce is NOT consumed and the same authorization stays usable until its deadline.
    /// @return result the target's return data, unchanged
    function execute(address target, bytes calldata data, uint256 deadline, WebAuthnAuth calldata auth)
        external
        returns (bytes memory result);

    /// @notice The 32-byte challenge the passkey must sign for this action at nonce `n` (the browser reads it, base64url-encodes
    ///         it and passes it to `navigator.credentials.get`):
    ///         keccak256(abi.encode(block.chainid, address(this), n, target, keccak256(data), deadline)).
    function actionHash(address target, bytes calldata data, uint256 deadline, uint256 n)
        external
        view
        returns (bytes32);

    /// @notice Next nonce to sign (starts at 0; +1 per successful `execute`).
    function nonce() external view returns (uint256);

    /// @notice The passkey's P-256 public key.
    function publicKey() external view returns (bytes32 qx, bytes32 qy);

    /// @notice Always true for `address(this)` (self-administration can never be locked out); otherwise the stored flag.
    function isTargetAllowed(address target) external view returns (bool);

    /// @notice Only this contract itself (i.e. through `execute(address(this), ...)`), else NotSelf. Stores the flag and emits
    ///         `TargetAllowedSet`. Setting `address(this)` is stored but has no effect (see `isTargetAllowed`).
    function setTargetAllowed(address target, bool allowed) external;

    /// @notice Only this contract itself, else NotSelf. Replaces the passkey: (qx, qy) must be a valid P-256 public key, else
    ///         InvalidKey (a bad key would lock the treasury's admin forever). Emits `PublicKeySet`. Assertions signed by the old
    ///         key stop working immediately.
    function rotateKey(bytes32 qx, bytes32 qy) external;
}
