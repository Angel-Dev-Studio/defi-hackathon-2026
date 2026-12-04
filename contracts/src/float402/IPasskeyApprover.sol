// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Passkey approver (catalog F4 + K-03 M-of-N): registered WebAuthn passkeys are the only authority over the Float402
///        treasury's admin functions.
/// @notice This contract becomes `Float402Treasury.owner()` (and, from K-04, the proposer of the pool's timelock). Raising a
///         budget, adding a vendor, releasing a brake, resuming payments or withdrawing therefore needs WebAuthn assertions
///         (secp256r1 / P-256, verified with the RIP-7212 precompile at 0x100, measured working on Fuji C-Chain; OpenZeppelin
///         `P256.verify` falls back to Solidity where the precompile is missing, e.g. in forge). The browser submits on Fuji
///         C-Chain directly (no L1, no ICM). Anyone may relay a valid authorization: msg.sender is never checked by `execute`.
///         There is no owner and no admin key: the passkeys manage this contract too, through `execute(address(this), ...)`.
///
///         Constructor: `constructor(bytes32 qx, bytes32 qy, address initialTarget)`.
///         - (qx, qy) must be a valid P-256 public key (OpenZeppelin `P256.isValidPublicKey`), else `InvalidKey`.
///         - It is registered as the one and only key; `opThreshold == critThreshold == 1`; nothing is flagged operational.
///         - `initialTarget` becomes an allowed target (normally the treasury); zero means no target besides this contract.
///         - Emits `PublicKeySet(qx, qy)`, then `TargetAllowedSet(initialTarget, true)` if `initialTarget != address(0)`.
///         - Starts at nonce 0.
///
///         Verification of `auth` against a 32-byte challenge (same shape and rules as G2-09 `PasskeyPolicyGovernor`, plus the
///         user-verified flag). Any failure reverts `BadSignature` (never a panic, never an OpenZeppelin error):
///         1 `authenticatorData.length >= 37` and its flags byte (index 32) has BOTH user-present (0x01) and user-verified (0x04)
///         set (the signer unlocked the passkey with biometrics or PIN) ·
///         2 `clientDataJSON` contains `"type":"webauthn.get"` starting exactly at byte `typeIndex` ·
///         3 `clientDataJSON` contains `"challenge":"<base64url(challenge), no padding>"` starting exactly at byte `challengeIndex`
///           (out-of-range indexes are a mismatch, not an out-of-bounds panic) ·
///         4 `P256.verify(sha256(authenticatorData || sha256(clientDataJSON)), r, s, qx, qy)` is true for AT LEAST ONE
///           registered key (low-s only, as in OpenZeppelin; a high-s signature is rejected). That key is "the signer".
///         Origin and rpIdHash are not checked on-chain (the credential is already bound to its relying party).
///
///         K-03 (M-of-N). Up to `MAX_KEYS` (5) keys and two thresholds, `1 <= opThreshold <= critThreshold <= keyCount()`.
///         Every action has a CLASS that the contract derives from (target, data); the caller can neither choose nor change it:
///         - CRITICAL (needs `critThreshold` distinct keys): every call to `address(this)` (add/remove/replace key, thresholds,
///           operational flags, allow-list), every call whose `data` is shorter than 4 bytes, and every call to an allow-listed
///           target whose (target, selector) is NOT flagged operational. Fail-safe default: whatever is not explicitly flagged is
///           critical (owner withdraw, ownership transfer, vendor/route changes, a TimelockController `schedule`, ...).
///         - OPERATIONAL (needs `opThreshold` keys): a call to a target other than `address(this)` whose (target, selector) was
///           flagged with `setOperational` (itself a critical action). Flags are per target: the same selector on another target
///           stays critical. Never flag a selector of a target that forwards arbitrary calls (multicall, timelock `execute`):
///           the contract only sees the outer selector.
///         The 1-of-1 start behaves exactly like the former single-passkey approver. The owners then add keys, flag operational
///         selectors and raise thresholds with ordinary `execute` calls to `address(this)` (still 1-of-1 while setting up; set the
///         thresholds last).
///
///         Approvals: a key approves by submitting its OWN assertion in its OWN transaction through `execute`; the contract
///         finds which registered key produced the signature. The challenge is `actionHash(target, data, deadline, nonce())`, so
///         an approval is bound to the exact payload, deadline and the nonce at signing time. Approvals accumulate on-chain per
///         action hash; one key counts once (`AlreadyApproved`); the approval that reaches the threshold also runs the call.
///         Below the threshold `execute` records the approval, emits `ApprovalRecorded` and returns empty bytes (no call made).
///
///         Replay and removed keys: a CRITICAL execution increments `nonce()` (before the call). That voids ALL pending approvals
///         of the old nonce at once, including those of a key removed by that very action; a re-added key does not get them back.
///         An OPERATIONAL execution does NOT increment `nonce()` (so one stolen key cannot keep voiding the owners' pending
///         critical approvals by running operational actions); it marks its action hash as used instead (`AlreadyExecuted` on a
///         replay; sign again with a new deadline to repeat the same operational action).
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

    /// @notice How many keys must approve. Derived on-chain by `classOf`.
    enum ActionClass {
        Operational,
        Critical
    }

    /// @param nonce the nonce the executed action was signed at (the value of `nonce()` before the call)
    /// @param selector first 4 bytes of `data` (bytes4(0) if `data` is shorter than 4 bytes)
    event Executed(uint256 indexed nonce, address indexed target, bytes4 selector);
    event TargetAllowedSet(address indexed target, bool allowed);
    /// @notice A key was registered (constructor, `addKey`, `replaceKey` new key, legacy `rotateKey` new key).
    event PublicKeySet(bytes32 qx, bytes32 qy);
    /// @notice A key was unregistered (`removeKey`, `replaceKey` old key, legacy `rotateKey` old key).
    event KeyRemoved(bytes32 qx, bytes32 qy);
    event ThresholdsSet(uint256 opThreshold, uint256 critThreshold);
    /// @notice Emitted by `setOperational` for every call, even when the flag value does not change.
    event OperationalSet(address indexed target, bytes4 indexed selector, bool operational);
    /// @notice A valid assertion was counted. `count` includes this approval; `required` is the threshold of the action's
    ///         class. Emitted for every approval, including the one that executes (then `count == required`, followed by
    ///         `Executed` after the target's own events).
    /// @param qx,qy the key that signed
    event ApprovalRecorded(
        bytes32 indexed actionHash, bytes32 qx, bytes32 qy, uint256 count, uint256 required, ActionClass class_
    );

    error BadSignature();
    error Expired();
    error TargetNotAllowed();
    error NotSelf();
    error InvalidKey();
    /// @notice The signer already approved this exact action hash.
    error AlreadyApproved();
    /// @notice An OPERATIONAL action hash was already executed (replay).
    error AlreadyExecuted();
    /// @notice `addKey` / `replaceKey` with a key that is already registered.
    error KeyAlreadyRegistered();
    /// @notice `removeKey` / `replaceKey` / legacy `rotateKey` naming a key that is not registered.
    error UnknownKey();
    /// @notice `addKey` beyond `MAX_KEYS`.
    error TooManyKeys();
    /// @notice Thresholds not `1 <= op <= crit <= keyCount()`, or a removal that would leave `keyCount() < critThreshold`.
    error InvalidThreshold();
    /// @notice Legacy `rotateKey(qx, qy)` while more than one key is registered (use `replaceKey`).
    error NotSingleKey();
    /// @notice `setOperational` with `target == address(this)` (self-administration is always critical) or `selector == 0`.
    error InvalidOperational();

    /// @notice Anyone may relay. Checks in this exact order:
    ///         1 `block.timestamp > deadline` -> Expired (the deadline second itself is still valid) ·
    ///         2 `!isTargetAllowed(target)` -> TargetNotAllowed ·
    ///         3 the assertion verifies (see contract NatSpec) against
    ///           `actionHash(target, data, deadline, nonce())` = keccak256(abi.encode(block.chainid, address(this), nonce(),
    ///           target, keccak256(data), deadline)) for at least one registered key -> else BadSignature ·
    ///         4 OPERATIONAL class only: the action hash was already executed -> AlreadyExecuted ·
    ///         5 the signer already approved this action hash -> AlreadyApproved.
    ///         Then the approval is stored and `ApprovalRecorded` emitted. If the count is below the class threshold, return
    ///         empty bytes (nothing else happens). Otherwise: CRITICAL -> nonce = nonce + 1; OPERATIONAL -> mark the action hash
    ///         as executed; (both BEFORE the call, so a re-entrant replay fails), call `target` with `data` and zero value
    ///         (a plain CALL, never delegatecall), and emit `Executed(usedNonce, target, selector)` AFTER the call.
    ///         If the call reverts, `execute` reverts with the target's revert data byte for byte (empty stays empty); the whole
    ///         transaction rolls back, so this approval is not stored either and the same assertion stays usable until its
    ///         deadline (approvals stored by earlier transactions stay).
    /// @return result the target's return data, unchanged (empty if the threshold was not reached)
    function execute(address target, bytes calldata data, uint256 deadline, WebAuthnAuth calldata auth)
        external
        returns (bytes memory result);

    /// @notice The 32-byte challenge every key must sign for this action at nonce `n` (the browser reads it, base64url-encodes
    ///         it and passes it to `navigator.credentials.get`):
    ///         keccak256(abi.encode(block.chainid, address(this), n, target, keccak256(data), deadline)).
    function actionHash(address target, bytes calldata data, uint256 deadline, uint256 n)
        external
        view
        returns (bytes32);

    /// @notice Next nonce to sign (starts at 0; +1 per successful CRITICAL execution, not per operational one).
    function nonce() external view returns (uint256);

    // ---- views for the web UI ("k of M approved")

    /// @notice The class of an action: Critical if `target == address(this)`, `data.length < 4`, or (target, selector) is not
    ///         flagged operational; else Operational. Does not check the allow-list.
    function classOf(address target, bytes calldata data) external view returns (ActionClass);

    /// @notice Number of valid approvals stored for an action hash (see `actionHash`) at the nonce inside it.
    function approvalCount(bytes32 actionHash_) external view returns (uint256);

    /// @notice Whether the key (qx, qy) already approved this action hash.
    function hasApproved(bytes32 actionHash_, bytes32 qx, bytes32 qy) external view returns (bool);

    /// @notice True once an OPERATIONAL action hash was executed (replay guard). Always false for critical hashes.
    function isExecuted(bytes32 actionHash_) external view returns (bool);

    function opThreshold() external view returns (uint256);

    function critThreshold() external view returns (uint256);

    /// @notice Maximum number of registered keys (5).
    function MAX_KEYS() external view returns (uint256);

    function keyCount() external view returns (uint256);

    /// @notice The i-th registered key, 0 <= i < keyCount() (order unspecified and may change when keys are removed;
    ///         i out of range reverts). `keyAt(0)` after construction is the constructor key.
    function keyAt(uint256 i) external view returns (bytes32 qx, bytes32 qy);

    function isKey(bytes32 qx, bytes32 qy) external view returns (bool);

    /// @notice Legacy view of the single-key era: the key at index 0.
    function publicKey() external view returns (bytes32 qx, bytes32 qy);

    function isOperational(address target, bytes4 selector) external view returns (bool);

    /// @notice Always true for `address(this)` (self-administration can never be locked out); otherwise the stored flag.
    function isTargetAllowed(address target) external view returns (bool);

    // ---- self-administration: all `msg.sender == address(this)` only (else NotSelf), i.e. reachable only through a CRITICAL
    //      `execute(address(this), ...)`

    /// @notice Stores the flag and emits `TargetAllowedSet`. Setting `address(this)` is stored but has no effect (see
    ///         `isTargetAllowed`).
    function setTargetAllowed(address target, bool allowed) external;

    /// @notice Registers a key: InvalidKey (not a valid P-256 point), KeyAlreadyRegistered, TooManyKeys (keyCount would exceed
    ///         MAX_KEYS), in this order. Emits `PublicKeySet`.
    function addKey(bytes32 qx, bytes32 qy) external;

    /// @notice Unregisters a key: UnknownKey, or InvalidThreshold if `keyCount() - 1 < critThreshold`. Emits `KeyRemoved`.
    ///         Assertions of the removed key stop working immediately.
    function removeKey(bytes32 qx, bytes32 qy) external;

    /// @notice Atomic swap of a lost key for a new one (recovery): UnknownKey (old), InvalidKey (new), KeyAlreadyRegistered
    ///         (new), in this order. Emits `KeyRemoved(old)` then `PublicKeySet(new)`. keyCount and thresholds unchanged.
    function replaceKey(bytes32 oldQx, bytes32 oldQy, bytes32 newQx, bytes32 newQy) external;

    /// @notice Legacy single-key rotation: NotSingleKey unless `keyCount() == 1`; then like `replaceKey(theKey, (qx, qy))`
    ///         (InvalidKey for a bad key; keeps the old key if it reverts; rotating to the same key reverts
    ///         KeyAlreadyRegistered). Emits `KeyRemoved(old)` then `PublicKeySet(new)`.
    function rotateKey(bytes32 qx, bytes32 qy) external;

    /// @notice Sets both thresholds: InvalidThreshold unless `1 <= op <= crit <= keyCount()`. Emits `ThresholdsSet`.
    function setThresholds(uint256 op, uint256 crit) external;

    /// @notice Flags (or unflags) a target's selector as operational. InvalidOperational if `target == address(this)` or
    ///         `selector == bytes4(0)`. Emits `OperationalSet`.
    function setOperational(address target, bytes4 selector, bool operational) external;
}
