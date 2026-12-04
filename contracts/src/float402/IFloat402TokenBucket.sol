// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice K-05: the agent spend limits are token buckets, not fixed clock-hour / clock-day counters.
///         The treasury inherits this interface; IFloat402Treasury only keeps the unchanged old views.
///
///         Model (per agent, O(1) storage):
///           - hourly bucket: capacity hourlyLimit, refills continuously at hourlyLimit per 3600 seconds
///           - daily bucket:  capacity dailyLimit,  refills continuously at dailyLimit per 86400 seconds
///           - refill is exact (no per-update rounding loss): the fractional part of a refill is never lost, however often
///             the bucket is touched; only the VIEWS and the redeem check round DOWN to whole base units
///           - a redeem of `paid` needs paid <= hourlyAvailable and paid <= dailyAvailable; it consumes `paid` from both
///           - bucket state starts full the first time an agent becomes active (setAgent with dailyLimit != 0)
///
///         Sliding-window guarantee (the reason for K-05): for ANY interval of length L <= 3600 s the amount paid to an agent
///         is at most hourlyLimit + hourlyLimit * L / 3600 (the full bucket plus what refilled meanwhile); the same for the
///         daily bucket with 86400 s and dailyLimit. There is no clock-hour or clock-day boundary any more.
///
///         setAgent on an already active agent (owner only, never mints tokens):
///           1 tokens are first refilled to `now` with the OLD limits (what accrued stays; nothing is credited retroactively
///             at a new rate)
///           2 each bucket's tokens become min(tokens, new capacity): lowering a limit takes effect immediately; raising a
///             limit does NOT refill, the bucket just refills faster from now on
///           3 a call that changes only perReceiptMax / agentId (or repeats the same config) changes nothing about the tokens
///         setAgent with dailyLimit == 0 deactivates and clears the buckets; the next activation starts full again (owner-only
///         act; documented choice, see plan/kartlar/K-05.md D4).
interface IFloat402TokenBucket {
    /// @notice Whole base units the agent could pay out of the hourly bucket right now (floor). 0 if the agent is inactive.
    function hourlyAvailable(address agent) external view returns (uint256);
    /// @notice Same for the daily bucket.
    function dailyAvailable(address agent) external view returns (uint256);
}
