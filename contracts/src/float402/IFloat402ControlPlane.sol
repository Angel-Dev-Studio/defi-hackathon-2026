// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice K-06: the institution's L1 is the CONTROL PLANE of the Float402 treasury, strictly TIGHTEN-ONLY.
///         A passkey-signed order on the L1 (PasskeyPolicyGovernor, chain 161901) travels over ICM (Teleporter) to a small
///         C-Chain receiver (IFloat402ControlReceiver) that holds the treasury's single `controlPlane` role. That role may only
///         make the treasury SAFER; it can never raise a limit, add a vendor, lift a brake, refill a bucket or move a unit
///         of money. Loosening and all money movement stay on C-Chain under the owner (the M-of-N PasskeyApprover).
///         Liveness: the treasury never depends on the L1 or on ICM. No message, a late message or a dropped message
///         changes nothing about what C-Chain can do; only the "freeze from the L1" convenience is missing.
///
///         The treasury implements this interface; `controlPlane` is set (and can be unset) by the owner, i.e. through the
///         CRITICAL class of the approver (`classOf(treasury, setControlPlane)` is Critical: it is not flagged operational).
interface IFloat402ControlPlane {
    /// @notice The only address allowed to call the tighten-only functions below (0 = control plane switched off).
    event ControlPlaneSet(address indexed controlPlane);
    /// @notice Audit marker written by the control plane. `ref` is whatever the L1 order carried (e.g. a hash of an L1 record).
    event ControlRecorded(bytes32 indexed ref, address indexed by);

    /// @notice A tighten-only function was called by someone other than `controlPlane()`. The owner is NOT the control plane.
    error NotControlPlane();
    /// @notice `lowerAgentLimits` was asked to raise at least one limit above the agent's current value.
    error NotLowering();

    function controlPlane() external view returns (address);

    /// @notice Owner only (NotOwner otherwise). Any address, including zero (switches the control plane off). Emits ControlPlaneSet.
    function setControlPlane(address controlPlane_) external;

    /// @notice Control plane only (NotControlPlane). Lowers an ACTIVE agent's limits. Checks in this order:
    ///         1 caller NotControlPlane · 2 agent inactive UnknownAgent · 3 the new config is not a valid ACTIVE config
    ///         (needs 0 < perReceiptMax <= hourlyLimit <= dailyLimit, so it can never deactivate: use brake) InvalidConfig ·
    ///         4 any of the three values above the current value NotLowering. Equal values are allowed (idempotent).
    ///         Effect: exactly setAgent(agent, cfg) with agentId kept, EXCEPT that it can never add tokens: the buckets are
    ///         first refilled to now with the OLD limits, then each bucket's tokens become min(tokens, new capacity); no bucket
    ///         is refilled by this call. floatTarget drops by the daily difference. Emits AgentSet (IFloat402Treasury) with the
    ///         new values. Raising is impossible here by construction; the owner raises with setAgent.
    function lowerAgentLimits(address agent, uint128 dailyLimit, uint128 hourlyLimit, uint128 perReceiptMax) external;

    /// @notice Control plane only (NotControlPlane). Writes false to the (agent, vendor) permission, emits
    ///         AgentVendorSet(agent, vendor, false). Idempotent: an already false pair does not revert. The global vendor flag
    ///         and every other (agent, vendor) pair are untouched. There is no control-plane function that sets a permission true.
    function revokeAgentVendor(address agent, address vendor) external;

    /// @notice Control plane only (NotControlPlane). Only emits ControlRecorded(ref, msg.sender); changes no state.
    function recordControl(bytes32 ref) external;
}

/// @notice The C-Chain side: receives the L1 order over ICM and applies it to the treasury. Built on IcmPeer, so the
///         checks "caller is the TeleporterMessenger", "source chain == peerChainId" and "origin sender == peer" (the L1
///         PasskeyPolicyGovernor) come from the existing base and revert NotTeleporter / UnknownSource. The receiver holds
///         no funds and no other role; it is the treasury's `controlPlane` and nothing else.
///
///         Wire format (unchanged governor): the governor sends `abi.encode(uint256 nonce, address target, bytes data)`.
///         The receiver requires `target == address(this)` (the order is addressed to this receiver, and the passkey signed
///         it: the governor's actionHash covers target and data) and decodes `data = abi.encode(uint8 action, bytes payload)`.
///         Payloads (all ABI-encoded, strict decoding, missing or malformed bytes revert):
///           BRAKE          abi.encode(address agent)                                          -> treasury.brake(agent)
///           LOWER_LIMITS   abi.encode(address agent, uint128 daily, uint128 hourly, uint128 perReceiptMax)
///                                                                                             -> treasury.lowerAgentLimits
///           REVOKE_VENDOR  abi.encode(address agent, address vendor)                          -> treasury.revokeAgentVendor
///           RECORD         abi.encode(bytes32 ref)                                            -> treasury.recordControl(ref)
///         Anything else is UnknownAction. Nonces are an UNORDERED replay set per (peerChainId, peer): an order is applied at
///         most once, in any arrival order, and a lost or failing order never blocks a later one (all four actions commute).
///         A revert anywhere rolls the whole delivery back, so a failed order does NOT consume its nonce.
interface IFloat402ControlReceiver {
    event ControlOrderApplied(uint256 indexed nonce, uint8 indexed action, address indexed agent);

    error ZeroAddress();
    /// @notice The message's `target` is not this receiver.
    error WrongTarget(address target);
    error OrderAlreadyApplied(uint256 nonce);
    error UnknownAction(uint8 action);

    /// @notice The Float402 treasury this receiver controls (immutable, non-zero).
    function treasury() external view returns (address);
    /// @notice Whether `nonce` was already applied for the CURRENT (peerChainId, peer).
    function orderApplied(uint256 nonce) external view returns (bool);
}

/// @notice Action codes of the control order (`data = abi.encode(uint8 action, bytes payload)`).
library Float402ControlActions {
    uint8 internal constant BRAKE = 1;
    uint8 internal constant LOWER_LIMITS = 2;
    uint8 internal constant REVOKE_VENDOR = 3;
    uint8 internal constant RECORD = 4;
}
