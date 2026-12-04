// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TripCause} from "./ProofVaultTypes.sol";

/// @notice Permissionless circuit breaker (catalog K06). The decision is made on-chain; keepers only call poke.
interface ICircuitBreaker {
    event Armed(bytes32 indexed marketId, uint256 refPrice, address indexed by);
    event ReferenceOracleSet(bytes32 indexed marketId, address oracle, uint16 maxDeviationBps, address indexed by);
    event Tripped(
        bytes32 indexed marketId,
        TripCause cause,
        uint256 price,
        uint256 refPrice,
        uint256 utilizationBps,
        address indexed caller
    );
    event ExitProgress(bytes32 indexed marketId, uint256 withdrawn, uint256 shortfall);

    function refPrice(bytes32 marketId) external view returns (uint256);
    /// @notice Policy admin only. Bind an independent Morpho-scale feed to an approved market, or pass zero to disable.
    function setReferenceOracle(bytes32 marketId, address oracle, uint16 maxDeviationBps) external;
    function referenceOracle(bytes32 marketId) external view returns (address oracle, uint16 maxDeviationBps);
    /// @notice Absolute deviation in bps relative to the feed, rounded down. An unbound market returns zero.
    ///         An unreadable or zero feed, or a result above uint256 range, returns type(uint256).max.
    function oracleDeviationBps(bytes32 marketId) external view returns (uint256);
    /// @notice Trip priority is OracleDeviation, then PriceDrop, then Utilization. A zero snapshot disables PriceDrop.
    function check(bytes32 marketId) external view returns (TripCause);
    /// @notice Policy admin only. Snapshots the current collateral price as reference. Market must be approved.
    function arm(bytes32 marketId) external;
    /// @notice Anyone. Not paused + condition -> pause in registry, Tripped, pull to reserve, ExitProgress.
    ///         Already paused + funds left -> pull again, ExitProgress. Otherwise: no state change, no event.
    function poke(bytes32 marketId) external returns (TripCause cause, uint256 withdrawn, uint256 shortfall);
}
