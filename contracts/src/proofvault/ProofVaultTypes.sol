// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Shared types of ProofVault (catalog K02, K07). Owned by the lead; cards read, never edit.

uint256 constant BPS = 10_000;

/// @notice Why an allocator / admin / breaker action was rejected. Every policy breach reverts with
///         `PolicyViolation(code)`. Check order inside `ProofVault.allocate` is fixed in K02.
enum Violation {
    None,
    NotPolicyAdmin,
    NotAllocator,
    NotBreaker,
    InvalidBps,
    MarketNotApproved,
    AssetNotApproved,
    MarketPaused,
    InsufficientIdle,
    BelowReserve,
    ExceedsPolicyCap,
    ExceedsStressCap,
    StressBudgetExceeded,
    // ---- layer 2 · Jev risk analyst (K11), appended: earlier codes keep their numbers
    NotSentinel,
    NotAnalyst,
    TripConditionActive
}

/// @notice Reason code of every money movement (event `AuditMove`, K07).
enum MoveReason {
    UserDeposit,
    UserWithdraw,
    WithdrawQueuePull,
    Allocate,
    Deallocate,
    CircuitBreaker
}

/// @notice Which policy item changed (event `PolicyChanged`, K07).
enum PolicyField {
    MinReserveBps,
    StressBudgetBps,
    PriceDropTripBps,
    UtilizationTripBps,
    Allocator,
    Breaker,
    RiskEngine,
    PolicyAdmin,
    AssetApproval,
    MarketApproval,
    MarketCapBps,
    MarketShockBps,
    MarketLiquidityPenaltyBps,
    MarketPause
}

/// @notice What tripped the circuit breaker (K06).
enum TripCause {
    None,
    PriceDrop,
    Utilization,
    AiSignal, // layer 2 (K11): JevSentinel Exit via CircuitBreaker.sentinelTrip; never returned by check()
    OracleDeviation
}

/// @notice Global policy, all values in basis points of vault total assets (or of price / utilization).
struct Policy {
    uint16 minReserveBps; // idle USDC that must stay in the vault after any allocation
    uint16 stressBudgetBps; // max stressed loss of the whole portfolio, bps of total assets
    uint16 priceDropTripBps; // breaker trips when collateral price < refPrice * (1 - x)
    uint16 utilizationTripBps; // breaker trips when market utilization >= x
}

/// @notice Per-market policy. Risk params feed the dynamic limit formula (K05).
struct MarketConfig {
    bool approved;
    bool paused;
    uint16 capBps; // policy cap: max share of total assets in this market
    uint16 shockBps; // stressed loss at zero utilization (volatility of collateral)
    uint16 liquidityPenaltyBps; // extra stressed loss at 100% utilization (exit risk)
}

error NotImplemented();
error PolicyViolation(Violation code);
error ZeroAddress();
error NotVault();
error VaultAlreadySet();
error NotDeployer();
error UnknownMorphoMarket(bytes32 marketId);
