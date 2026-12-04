// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Settlement lookup on the treasury (added by card F-03).
/// @notice `settle` is open to anyone, so a pool that holds a receivable may find it already settled by someone else (the
///         money already arrived in its cash). The pool then needs the exact amount that was paid to refund the vendor's
///         holdback correctly. A settled amount is never 0 (the holdback cap is at most 50%), so 0 means "not settled".
interface IFloat402Settlement {
    /// @notice The amount `settle(id)` paid to the holder; 0 if the receivable was never settled.
    function settledPaid(uint256 id) external view returns (uint256);
}
