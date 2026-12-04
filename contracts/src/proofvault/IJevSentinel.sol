// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What Jev (the AI risk analyst) recommends for one market (catalog K11).
enum JevAction {
    Hold,
    Reduce, // advisory only in this version: there is no partial breaker pull (K11)
    Exit
}

/// @notice Why a decision was or was not executed. Written into every JevDecision event.
enum JevReason {
    HoldAction, // Hold: recorded, nothing to do
    BelowConfidence, // Reduce/Exit with confidence < minConfidenceBps: advisory only
    ReduceAdvisory, // Reduce with enough confidence: still advisory (allocator may deallocate)
    Exited, // Exit executed: market paused + funds pulled to reserve (breaker cause AiSignal)
    ExitRetried, // Exit on an already paused market with funds left: pulled again
    NothingToDo // Exit on an already paused, empty market
}

/// @notice Last decision per market, for the frontend / audit trail. The analysis text itself stays off-chain;
///         summaryHash = keccak256(text) (keeper/kararlar/<time>.json).
struct JevRecord {
    bytes32 modelId; // e.g. bytes32("jev-latest")
    bytes32 summaryHash;
    uint16 confidenceBps;
    JevAction action;
    bool executed;
    JevReason reason;
    uint64 timestamp;
}

/// @notice Jev risk analyst gate (catalog K11). One-way door: the analyst can only move money TOWARDS the reserve
///         (pause + pull via CircuitBreaker.sentinelTrip). No path to allocate, unpause or loosen the policy.
interface IJevSentinel {
    event JevDecision(
        bytes32 indexed marketId,
        bytes32 indexed modelId,
        uint16 confidenceBps,
        bytes32 summaryHash,
        JevAction action,
        bool executed,
        JevReason reason
    );
    event AnalystSet(address indexed oldAnalyst, address indexed newAnalyst, address indexed by);
    event MinConfidenceSet(uint16 oldBps, uint16 newBps, address indexed by);

    function policyRegistry() external view returns (address);
    function breaker() external view returns (address);
    function analyst() external view returns (address);
    /// @notice Starts at 10_000 (only a fully confident Exit executes) until the policy admin lowers it.
    function minConfidenceBps() external view returns (uint16);
    function decisionCount() external view returns (uint256);
    function lastDecision(bytes32 marketId) external view returns (JevRecord memory);

    // ---- policy admin only (registry.policyAdmin(); else PolicyViolation(NotPolicyAdmin))
    /// @notice address(0) allowed: switches Jev off; the rule fallback (poke) is unaffected.
    function setAnalyst(address a) external;
    /// @notice > 10_000 -> PolicyViolation(InvalidBps).
    function setMinConfidenceBps(uint16 bps) external;

    // ---- analyst only
    /// @notice Check order: NotAnalyst -> InvalidBps (confidence > 10_000) -> MarketNotApproved.
    ///         Hold -> record. Reduce/Exit below threshold -> record (advisory). Reduce -> record (advisory).
    ///         Exit with confidence >= minConfidenceBps -> breaker.sentinelTrip(m), then record:
    ///         cause AiSignal -> (true, Exited); else withdrawn + shortfall > 0 -> (true, ExitRetried); else (false, NothingToDo).
    ///         Every call: decisionCount++, lastDecision[m] updated, one JevDecision event (after the breaker's events).
    function submitDecision(
        bytes32 marketId,
        JevAction action,
        uint16 confidenceBps,
        bytes32 modelId,
        bytes32 summaryHash
    ) external returns (bool executed, JevReason reason);
}
