// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TripCause} from "./ProofVaultTypes.sol";

/// @notice Permissionless circuit breaker (catalog K06). The decision is made on-chain; keepers only call poke.
interface ICircuitBreaker {
    event Armed(bytes32 indexed marketId, uint256 refPrice, address indexed by);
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
    /// @notice Pure condition check: PriceDrop has priority over Utilization; refPrice 0 disables PriceDrop.
    function check(bytes32 marketId) external view returns (TripCause);
    /// @notice Policy admin only. Snapshots the current collateral price as reference. Market must be approved.
    function arm(bytes32 marketId) external;
    /// @notice Anyone. Not paused + condition -> pause in registry, Tripped, pull to reserve, ExitProgress.
    ///         Already paused + funds left -> pull again, ExitProgress. Otherwise: no state change, no event.
    function poke(bytes32 marketId) external returns (TripCause cause, uint256 withdrawn, uint256 shortfall);
}
