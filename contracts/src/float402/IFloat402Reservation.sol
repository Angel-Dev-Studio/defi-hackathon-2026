// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Float402 vendor reservations (card F-23): an x402 session pre-approval that a vendor can rely on.
/// @notice Without a reservation two vendors can see the same free money, both serve, and the second redeem fails
///         (ExceedsFree / InsufficientFloat). With one, the agent signs `Reservation{agent, vendor, amount, expiry, nonce}`
///         (EIP-712, same domain as receipts: name "Float402", version "1"), anyone submits it, and the treasury HOLDS
///         `amount` for that vendor until `expiry`:
///           - the agent's hourly and daily buckets are DEBITED at reserve time (the reserved amount is pre-approved budget);
///           - `reservedTotal` grows: `freeAssets() = totalValue - encumbered - reservedTotal`, so no other payment,
///             receivable, sweep or owner withdrawal can use held money; the 110% coverage rule counts it like `encumbered`;
///           - for a pay-now vendor (termsDays == 0 at reserve time) the hold must sit in CASH: `reservedPayNow` grows and
///             `floatBalance() >= reservedPayNow` is kept by sweep, ownerWithdraw, settle and redeem.
///         `redeem` draws a live hold first: the covered part skips the price gate, the brake, the buckets (already debited)
///         and the free-asset check (already held); only the excess goes through the usual checks. A valid receipt, an active
///         agent and an allowed vendor are still required for every redeem. Brake policy: a braked agent cannot reserve and
///         its excess is blocked, but a vendor still gets paid inside a live reservation (bounded by the remainder, at most
///         perReceiptMax, at most MAX_RESERVATION_TTL): the brake stops NEW spend, an accepted hold is honoured like a
///         receivable. At most one live reservation per (agent, vendor); an expired one with a remainder is released
///         automatically by the next reserve or redeem of that pair, or by anyone through `release`.
interface IFloat402Reservation {
    /// @notice Signed by `agent`. Typehash: Reservation(address agent,address vendor,uint256 amount,uint64 expiry,uint256 nonce)
    struct Reservation {
        address agent;
        address vendor;
        uint256 amount;
        uint64 expiry;
        uint256 nonce;
    }

    /// @notice A hold for (agent, vendor). `amount` = remainder; live while amount != 0 and block.timestamp <= expiry.
    ///         `payNow` is fixed at reserve time (decides whether the hold counts in reservedPayNow).
    struct Hold {
        uint128 amount;
        uint64 expiry;
        bool payNow;
    }

    event Reserved(address indexed agent, address indexed vendor, uint256 amount, uint64 expiry, uint256 nonce, bool payNow);
    /// @param used the part of a redeem paid from the hold; remaining = what is left in it
    event ReservationUsed(address indexed agent, address indexed vendor, uint256 used, uint256 remaining);
    event ReservationReleased(address indexed agent, address indexed vendor, uint256 amount, address indexed by);

    error ReservationNonceUsed();
    error BadReservationExpiry();
    error ReservationExists();
    error NoReservation();
    error NotReleasable();
    error OverHourlyLimit();

    function RESERVATION_TYPEHASH() external view returns (bytes32);
    /// @notice 1 hour: the longest a hold may live.
    function MAX_RESERVATION_TTL() external view returns (uint64);
    function hashReservation(Reservation calldata r) external view returns (bytes32);

    /// @notice Anyone may submit. Checks in this order: signature (signer == r.agent) InvalidSignature · nonce unused for the
    ///         agent ReservationNonceUsed · block.timestamp < expiry <= block.timestamp + MAX_RESERVATION_TTL
    ///         BadReservationExpiry · agent active UnknownAgent · vendor allowed VendorNotAllowed · amount > 0 InvalidAmount ·
    ///         amount <= perReceiptMax OverReceiptMax · payments open PaymentsArePaused · not braked AgentIsBraked(cause) ·
    ///         no live hold for (agent, vendor) ReservationExists (an expired one is released first) · daily bucket
    ///         OverDailyLimit · hourly bucket OverHourlyLimit (revert, no velocity brake: nothing was served yet) ·
    ///         amount <= freeAssets() ExceedsFree · pay-now vendor: amount + reservedPayNow <= floatBalance()
    ///         InsufficientFloat. Then debit both buckets, store the hold, emit Reserved, and finally the coverage rule
    ///         (CollateralBuffer, IFloat402Collateral) with the new hold counted.
    function reserve(Reservation calldata r, bytes calldata signature) external;

    /// @notice The vendor at any time, anyone once block.timestamp > expiry (else NotReleasable). No remainder: NoReservation.
    ///         Frees the remainder (reservedTotal, reservedPayNow); the agent's buckets are NOT refunded (conservative).
    function release(address agent, address vendor) external returns (uint256 released);

    function reservation(address agent, address vendor) external view returns (Hold memory);
    /// @notice Sum of all hold remainders (live and expired-but-not-yet-released).
    function reservedTotal() external view returns (uint128);
    /// @notice The part of reservedTotal held for pay-now vendors (kept in cash).
    function reservedPayNow() external view returns (uint128);
    function reservationNonceUsed(address agent, uint256 nonce) external view returns (bool);
}
