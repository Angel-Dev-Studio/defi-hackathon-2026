// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Float402 treasury (catalog F1): an on-chain, credit-backed network binding for the x402 `batch-settlement` scheme.
/// @notice A company funds one treasury. Its AI agents never hold money: each agent signs off-chain cumulative receipts
///         (EIP-712) for the API vendors it calls; a vendor (or any relayer) redeems the latest receipt and the treasury pays
///         the increment only if every rule holds. Rules: per-agent daily limit, hourly velocity limit (the spend gate),
///         per-receipt cap, vendor allow-lists, a price gate on the payment stablecoin, and a brake anyone with the role can pull.
///         The x402 spec defines `batch-settlement` with a capital-backed (escrow) model and an off-chain credit-backed model;
///         this contract is the on-chain credit-backed variant: the trust anchor is a rule-bound treasury, not an intermediary.
///         Money sits in two places: the float (asset held here, covers today's budgets) and ProofVault shares (yield).
interface IFloat402Treasury {
    /// @notice Signed by `agent` (an EOA key). `cumulative` is the running total owed by this agent to this vendor since the
    ///         channel began, in asset units; it only grows. `requestHash` is the hash chain of request/response digests
    ///         (delivery evidence, verified off-chain, logged on-chain). Typehash:
    ///         Receipt(address agent,address vendor,uint256 cumulative,bytes32 requestHash,uint64 deadline)
    ///         EIP-712 domain: name "Float402", version "1", chainId, verifyingContract = this treasury.
    struct Receipt {
        address agent;
        address vendor;
        uint256 cumulative;
        bytes32 requestHash;
        uint64 deadline;
    }

    /// @notice dailyLimit == 0 means inactive. Active requires 0 < perReceiptMax <= hourlyLimit <= dailyLimit.
    ///         agentId = ERC-8004 identity token id (0 = none); informational, not checked.
    struct AgentConfig {
        uint128 dailyLimit;
        uint128 hourlyLimit;
        uint128 perReceiptMax;
        uint256 agentId;
    }

    /// @notice Append-only. K-06: ControlPlane = braked by the L1 control plane (IFloat402ControlPlane).
    enum BrakeCause {
        None,
        Velocity,
        Sentinel,
        Owner,
        ControlPlane
    }

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event AgentSet(address indexed agent, uint128 dailyLimit, uint128 hourlyLimit, uint128 perReceiptMax, uint256 agentId);
    event VendorSet(address indexed vendor, bool allowed);
    event AgentVendorSet(address indexed agent, address indexed vendor, bool allowed);
    event RolesSet(address operator, address sentinel);
    event PriceGateSet(address feed, uint16 maxDeviationBps, uint32 maxStaleness);
    event Funded(address indexed from, uint256 assets);
    event Redeemed(
        address indexed agent, address indexed vendor, uint256 cumulative, uint256 amount, bytes32 requestHash
    );
    /// @param attemptedAmount the increment that was refused (0 for a manual brake)
    event AgentBraked(address indexed agent, BrakeCause cause, address indexed by, uint256 attemptedAmount);
    event AgentUnbraked(address indexed agent, address indexed by);
    event PaymentsPaused(address indexed by, uint256 deviationBps);
    event PaymentsResumed(address indexed by);
    event Swept(uint256 assets, uint256 shares);
    event Refilled(uint256 assets);
    event OwnerWithdrawn(address indexed to, uint256 assets);

    error NotOwner();
    error NotOperator();
    error NotSentinelOrOwner();
    error InvalidConfig();
    error InvalidSignature();
    error ReceiptExpired();
    error UnknownAgent();
    error VendorNotAllowed();
    error NothingToPay();
    error OverReceiptMax();
    error PaymentsArePaused();
    error AgentIsBraked(BrakeCause cause);
    error OverDailyLimit();
    error InsufficientFloat();
    error BelowFloatTarget();
    error ExceedsFree();
    error GateStillFailing();

    // ---- wiring and roles

    function asset() external view returns (address);
    function vault() external view returns (address);
    function owner() external view returns (address);
    function operator() external view returns (address);
    function sentinel() external view returns (address);

    /// @notice Owner only (single step; the owner is meant to be the passkey approver contract).
    function transferOwnership(address newOwner) external;
    /// @notice Owner only. Either may be zero (role unused).
    function setRoles(address operator_, address sentinel_) external;

    // ---- agents and vendors (owner only)

    function setAgent(address agent, AgentConfig calldata cfg) external;
    function agentConfig(address agent) external view returns (AgentConfig memory);
    function setVendor(address vendor, bool allowed) external;
    function setAgentVendor(address agent, address vendor, bool allowed) external;
    /// @notice True only if the vendor is allowed globally AND for this agent.
    function isVendorAllowed(address agent, address vendor) external view returns (bool);

    // ---- price gate on the payment stablecoin (fail-closed)

    /// @notice Owner only. feed = Chainlink-style AggregatorV3 for asset/USD. feed == 0 disables the gate (bps and staleness
    ///         stored as 0). Otherwise maxDeviationBps in [1, 10_000] and maxStaleness > 0, else InvalidConfig.
    function setPriceGate(address feed, uint16 maxDeviationBps, uint32 maxStaleness) external;
    function priceGate() external view returns (address feed, uint16 maxDeviationBps, uint32 maxStaleness);
    /// @notice Disabled gate: (true, 0). Feed call reverts, answer <= 0, updatedAt == 0 or older than maxStaleness:
    ///         (false, type(uint256).max). Otherwise deviation = |answer - 10**decimals| * 10_000 / 10**decimals (floor),
    ///         ok = deviation <= maxDeviationBps. Never reverts.
    function priceGateStatus() external view returns (bool ok, uint256 deviationBps);
    /// @notice Anyone. If the gate fails and payments are not paused yet: pause (latched) and emit PaymentsPaused.
    ///         Healthy gate or already paused: no-op. Returns the paused flag after the call.
    function pokePriceGate() external returns (bool paused);
    /// @notice Owner only. Reverts GateStillFailing if the gate fails now.
    function resumePayments() external;
    function paymentsPaused() external view returns (bool);

    // ---- brake

    /// @notice Sentinel (cause Sentinel), owner (cause Owner) or, since K-06, the control plane (cause ControlPlane); anyone
    ///         else reverts NotSentinelOrOwner. Already braked: no-op (cause and event unchanged). Never lifts a brake.
    function brake(address agent) external;
    /// @notice Owner only.
    function unbrake(address agent) external;
    function brakeCause(address agent) external view returns (BrakeCause);

    // ---- receipts

    function RECEIPT_TYPEHASH() external view returns (bytes32);
    function hashReceipt(Receipt calldata r) external view returns (bytes32);
    function paidCumulative(address agent, address vendor) external view returns (uint256);
    /// @notice Spend in the current fixed window: day = block.timestamp / 1 days, hour = block.timestamp / 1 hours.
    function spentInDay(address agent) external view returns (uint256);
    function spentInHour(address agent) external view returns (uint256);
    /// @notice What a vendor may still serve before payment (x402 "verify"). 0 if the agent is inactive, the vendor is not
    ///         allowed, payments are paused or the gate fails, or the agent is braked. Otherwise
    ///         min(daily left, hourly left, perReceiptMax, floatBalance()), and when encumbered() != 0 also capped by
    ///         freeAssets() (K-02: a pay-now redeem reverts ExceedsFree above freeAssets(), so `available` must never promise
    ///         more than a pay-now redeem can pay). Never reverts.
    function available(address agent, address vendor) external view returns (uint256);

    /// @notice Anyone may relay; the increment always goes to r.vendor. Checks in this exact order:
    ///         1 signature (ECDSA over hashReceipt, signer == r.agent) InvalidSignature · 2 deadline ReceiptExpired ·
    ///         3 agent active UnknownAgent · 4 isVendorAllowed VendorNotAllowed · 5 cumulative > paid NothingToPay ·
    ///         6 increment <= perReceiptMax OverReceiptMax · 7 not paused and gate ok PaymentsArePaused ·
    ///         8 not braked AgentIsBraked(cause) · 9 day spend + increment <= dailyLimit OverDailyLimit ·
    ///         10 SPEND GATE: hour spend + increment > hourlyLimit -> brake(Velocity), emit AgentBraked(agent, Velocity,
    ///            msg.sender, increment), pay nothing, return 0 WITHOUT reverting (the receipt stays valid for later) ·
    ///         11 floatBalance() >= increment InsufficientFloat · then record paid/day/hour, transfer, emit Redeemed.
    function redeem(Receipt calldata r, bytes calldata signature) external returns (uint256 paid);

    // ---- money

    /// @notice Anyone: pulls `assets` from the caller into the float.
    function fund(uint256 assets) external;
    function floatBalance() external view returns (uint256);
    /// @notice Sum of dailyLimit over active agents: the float the treasury keeps in cash.
    function floatTarget() external view returns (uint256);
    function vaultShares() external view returns (uint256);
    /// @notice vault.previewRedeem(vaultShares()).
    function vaultAssets() external view returns (uint256);
    function totalValue() external view returns (uint256);
    /// @notice Assets promised to vendors but not yet paid (receivables; always 0 until the receivables card).
    function encumbered() external view returns (uint256);
    /// @notice totalValue() - encumbered() (0 if negative).
    function freeAssets() external view returns (uint256);
    /// @notice Operator only. Deposits float into the vault; reverts BelowFloatTarget if assets > floatBalance() or the float
    ///         would drop below floatTarget(). K-02: after that check, reverts CollateralBuffer (IFloat402Collateral) if the vault
    ///         would then hold less than 110% of the collateral sitting in it (coverage rule, see IFloat402Collateral).
    function sweep(uint256 assets) external;
    /// @notice Operator only. vault.withdraw(assets) into the float (vault reverts bubble up).
    function refill(uint256 assets) external;
    /// @notice Owner only. assets > freeAssets() -> ExceedsFree; assets > floatBalance() -> InsufficientFloat; K-02: a
    ///         withdrawal that would leave the coverage rule broken -> CollateralBuffer (IFloat402Collateral), in that order.
    function ownerWithdraw(address to, uint256 assets) external;
}
