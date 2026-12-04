// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TripCause} from "./ProofVaultTypes.sol";

/// @notice Layer 2 add-on of the circuit breaker (catalog K11). One extra caller, the sentinel (JevSentinel), may trip a
///         market WITHOUT the on-chain price/utilization condition. It reuses the breaker's only power: pause + pull to
///         reserve. Nothing here can move money into a market, unpause, or change the policy (one-way door).
interface ICircuitBreakerSentinel {
    event SentinelSet(address indexed oldSentinel, address indexed newSentinel, address indexed by);

    function sentinel() external view returns (address);
    /// @notice Policy admin only (else PolicyViolation(NotPolicyAdmin)). address(0) is allowed: switches the AI path off.
    function setSentinel(address s) external;
    /// @notice Sentinel only (else PolicyViolation(NotSentinel)). Same three branches as poke, without the condition:
    ///         not paused -> registry.pauseMarket(m, AiSignal), Tripped(m, AiSignal, price, refPrice, util, sentinel),
    ///         vault.breakerWithdraw, ExitProgress, returns (AiSignal, w, s). Paused + funds left -> pull again,
    ///         ExitProgress, returns (None, w, s). Otherwise no state change, no event, returns (None, 0, 0).
    function sentinelTrip(bytes32 marketId) external returns (TripCause cause, uint256 withdrawn, uint256 shortfall);
}
