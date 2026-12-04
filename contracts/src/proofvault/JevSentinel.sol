// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IJevSentinel, JevAction, JevReason, JevRecord} from "./IJevSentinel.sol";
import {ICircuitBreakerSentinel} from "./ICircuitBreakerSentinel.sol";
import {IPolicyRegistry} from "./IPolicyRegistry.sol";
import {BPS, PolicyViolation, TripCause, Violation, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title JevSentinel (card G2-02)
/// @notice Records Jev decisions and sends confident Exit signals to the circuit breaker (K11).
contract JevSentinel is IJevSentinel {
    address public immutable policyRegistry;
    address public immutable breaker;

    address public analyst;
    uint16 public minConfidenceBps = uint16(BPS);
    uint256 public decisionCount;
    mapping(bytes32 => JevRecord) private _lastDecision;

    constructor(address policyRegistry_, address breaker_) {
        if (policyRegistry_ == address(0) || breaker_ == address(0)) revert ZeroAddress();
        policyRegistry = policyRegistry_;
        breaker = breaker_;
    }

    function lastDecision(bytes32 marketId) external view returns (JevRecord memory) {
        return _lastDecision[marketId];
    }

    function setAnalyst(address newAnalyst) external {
        _requirePolicyAdmin();
        address oldAnalyst = analyst;
        analyst = newAnalyst;
        emit AnalystSet(oldAnalyst, newAnalyst, msg.sender);
    }

    function setMinConfidenceBps(uint16 bps) external {
        _requirePolicyAdmin();
        if (bps > BPS) revert PolicyViolation(Violation.InvalidBps);
        uint16 oldBps = minConfidenceBps;
        minConfidenceBps = bps;
        emit MinConfidenceSet(oldBps, bps, msg.sender);
    }

    function submitDecision(
        bytes32 marketId,
        JevAction action,
        uint16 confidenceBps,
        bytes32 modelId,
        bytes32 summaryHash
    ) external returns (bool executed, JevReason reason) {
        address currentAnalyst = analyst;
        if (currentAnalyst == address(0) || msg.sender != currentAnalyst) revert PolicyViolation(Violation.NotAnalyst);
        if (confidenceBps > BPS) revert PolicyViolation(Violation.InvalidBps);
        if (!IPolicyRegistry(policyRegistry).isMarketApproved(marketId)) {
            revert PolicyViolation(Violation.MarketNotApproved);
        }

        if (action == JevAction.Hold) {
            reason = JevReason.HoldAction;
        } else if (confidenceBps < minConfidenceBps) {
            reason = JevReason.BelowConfidence;
        } else if (action == JevAction.Reduce) {
            reason = JevReason.ReduceAdvisory;
        } else {
            (executed, reason) = _executeExit(marketId);
        }

        decisionCount++;
        _lastDecision[marketId] = JevRecord({
            modelId: modelId,
            summaryHash: summaryHash,
            confidenceBps: confidenceBps,
            action: action,
            executed: executed,
            reason: reason,
            timestamp: uint64(block.timestamp)
        });
        emit JevDecision(marketId, modelId, confidenceBps, summaryHash, action, executed, reason);
    }

    function _requirePolicyAdmin() internal view {
        if (msg.sender != IPolicyRegistry(policyRegistry).policyAdmin()) revert PolicyViolation(Violation.NotPolicyAdmin);
    }

    function _executeExit(bytes32 marketId) internal returns (bool, JevReason) {
        (TripCause cause, uint256 withdrawn, uint256 shortfall) = ICircuitBreakerSentinel(breaker).sentinelTrip(marketId);
        if (cause == TripCause.AiSignal) return (true, JevReason.Exited);
        if (withdrawn != 0 || shortfall != 0) return (true, JevReason.ExitRetried);
        return (false, JevReason.NothingToDo);
    }
}
