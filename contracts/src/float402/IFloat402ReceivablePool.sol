// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Float402 receivable pool (card F-03, catalog F3): an ERC-4626 pool that buys delivered vendor receivables at a
///        discount and whose idle cash earns ProofVault yield.
/// @notice Liquidity providers deposit the asset (ERC-4626 shares, name "Float402 Receivable Pool", symbol "f402LP", OZ ERC4626
///         with the default decimals offset). A vendor holding a receivable token from an allowed Float402 treasury sells it
///         with `sell` and gets the advance in the same transaction; at the due date `collect` settles it on the treasury and
///         refunds the unused holdback to the seller. The LP never carries dispute risk: the payer can cut at most the
///         holdback, and the pool only finances `entitled = face - holdbackRoom`.
///
///         Pricing at `sell` (and `quote`), for receivable r of treasury T at time now:
///           face         = r.amount - r.disputed
///           holdbackRoom = r.amount * r.holdbackBps / 10_000 - r.disputed      (what the payer may still cut)
///           entitled     = face - holdbackRoom                                  (what the pool keeps at settlement)
///           days         = ceil((r.dueAt - now) / 1 days)
///           rateBps      = baseRateBps + riskPremiumBps(T, r.vendor)
///           discount     = entitled * rateBps * days / (365 * 10_000)          (floor)
///           advance      = entitled - discount                                  (paid to the seller now)
///         riskPremiumBps(T, vendor), from T.vendorStats(vendor) (settled s, disputed d):
///           max(0, 500 - 50 * s) + (s + d > 0 ? 2_000 * d / (s + d) : 0)       (floor; range 0..2_500)
///
///         Accounting: totalAssets = cash + proofVault.previewRedeem(pool shares) + sum over open positions of
///           - token still exists: accrued = now >= dueAt ? entitled
///                                  : advance + (entitled - advance) * (now - boughtAt) / (dueAt - boughtAt)   (floor)
///           - token already settled by someone else (receivable gone): minus the pending refund
///             (T.settledPaid(id) - entitled, 0 if negative), because that money sits in the pool but belongs to the seller.
///         (Floor at 0: a ProofVault loss must not make totalAssets revert.)
///         liquidAssets = cash + proofVault.previewRedeem(pool shares) - sum of pending refunds (floor 0): the sellers' refunds
///         are never available to LPs or to new advances. maxWithdraw(o) = min(convertToAssets(balanceOf(o)), liquidAssets);
///         maxRedeem(o) = min(balanceOf(o), convertToShares(liquidAssets)). Whenever the pool must pay out more than its cash
///         (sell advance, collect refund, withdraw/redeem) it first withdraws exactly the shortfall from ProofVault and emits
///         Unparked(shortfall). At most MAX_OPEN() = 50 open positions (bounds the totalAssets loop).
interface IFloat402ReceivablePool {
    struct Position {
        address seller;
        uint128 face;
        uint128 entitled;
        uint128 advance;
        uint64 boughtAt;
        uint64 dueAt;
    }

    event OperatorSet(address operator);
    /// @notice K-04: emitted by `transferOwnership` (same shape as the treasury's event).
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event TreasurySet(address indexed treasury, bool allowed, uint256 maxExposure);
    event ParamsSet(uint16 baseRateBps, uint16 maxTenorDays);
    event Bought(
        address indexed treasury,
        uint256 indexed id,
        address indexed seller,
        uint256 face,
        uint256 entitled,
        uint256 advance
    );
    event Collected(address indexed treasury, uint256 indexed id, uint256 received, uint256 refund);
    event Parked(uint256 assets);
    event Unparked(uint256 assets);

    error NotOwner();
    error NotOperator();
    error InvalidConfig();
    error TreasuryNotAllowed();
    error UnknownReceivable();
    error NotTokenOwner();
    error AlreadyDue();
    error TenorTooLong();
    error TreasuryUnderwater();
    error ExposureExceeded();
    error SlippageExceeded();
    error InsufficientLiquidity();
    error TooManyPositions();
    error UnknownPosition();

    /// @notice Constructor (documented here): (address asset_, address proofVault_, address owner_). proofVault_.asset() must
    ///         equal asset_ and owner_ != 0, else InvalidConfig. Defaults: baseRateBps 800, maxTenorDays 90, no treasuries.
    function proofVault() external view returns (address);
    function owner() external view returns (address);
    function operator() external view returns (address);
    function MAX_OPEN() external view returns (uint256);

    /// @notice K-04. Owner only. Hands the pool to `newOwner` (single step, like the treasury); newOwner == 0 reverts
    ///         InvalidConfig. Emits OwnershipTransferred. The intended new owner is an OpenZeppelin TimelockController whose only
    ///         proposer/canceller is the M-of-N PasskeyApprover, so every owner action (setOperator, setTreasury, setParams,
    ///         transferOwnership) runs only after the timelock delay and is visible on-chain (CallScheduled) first.
    function transferOwnership(address newOwner) external;
    /// @notice Owner only.
    function setOperator(address operator_) external;
    /// @notice Owner only. maxExposure caps the sum of `entitled` over this treasury's open positions.
    function setTreasury(address treasury, bool allowed, uint256 maxExposure) external;
    /// @notice Owner only. baseRateBps <= 5_000 and 1 <= maxTenorDays <= 365, else InvalidConfig.
    function setParams(uint16 baseRateBps, uint16 maxTenorDays) external;

    function treasuryAllowed(address treasury) external view returns (bool);
    function maxExposure(address treasury) external view returns (uint256);
    /// @notice Sum of `entitled` over the treasury's open positions.
    function exposure(address treasury) external view returns (uint256);
    function baseRateBps() external view returns (uint16);
    function maxTenorDays() external view returns (uint16);
    function openPositions() external view returns (uint256);
    /// @notice Reverts UnknownPosition if the pool does not hold (treasury, id).
    function position(address treasury, uint256 id) external view returns (Position memory);

    function riskPremiumBps(address treasury, address vendor) external view returns (uint256);
    /// @notice Pricing above, no state checks except existence (UnknownReceivable) and dueAt > now (AlreadyDue).
    function quote(address treasury, uint256 id)
        external
        view
        returns (uint256 advance, uint256 entitled, uint256 discount, uint256 holdbackRoom);

    /// @notice Checks in order: treasury allowed (TreasuryNotAllowed) · receivable exists (UnknownReceivable) · caller owns
    ///         the token (NotTokenOwner) · dueAt > now (AlreadyDue) · days <= maxTenorDays (TenorTooLong) ·
    ///         T.encumbered() <= T.totalValue() (TreasuryUnderwater) · exposure + entitled <= maxExposure (ExposureExceeded) ·
    ///         openPositions < MAX_OPEN (TooManyPositions) · advance >= minAdvance (SlippageExceeded) ·
    ///         advance <= liquidAssets (InsufficientLiquidity). Then record the position (seller = caller, face = amount -
    ///         disputed, boughtAt = now) and raise exposure BEFORE any external transfer, pull the token (transferFrom caller ->
    ///         pool; the caller must have approved), unpark the cash shortfall from ProofVault if any, pay the advance to the
    ///         caller, emit Bought, return the advance. nonReentrant. The seller may be anyone holding the token (e.g. a factor
    ///         that bought it from the vendor); the risk premium always uses the receivable's original `vendor`.
    function sell(address treasury, uint256 id, uint256 minAdvance) external returns (uint256 advance);

    /// @notice Anyone, nonReentrant, works even if the treasury was delisted later. UnknownPosition if not held. If the
    ///         receivable still exists: received = T.settle(id) (its NotDue bubbles). Else (someone settled it already):
    ///         received = T.settledPaid(id). refund = received - entitled (0 if negative). Delete the position and lower
    ///         exposure, then pay the refund to the position's seller (unparking the cash shortfall first if the refund money
    ///         was parked), emit Collected, return received.
    function collect(address treasury, uint256 id) external returns (uint256 received);

    /// @notice Operator only. Deposits idle cash into ProofVault (emit Parked) / withdraws it back (emit Unparked).
    function parkIdle(uint256 assets) external;
    function unpark(uint256 assets) external;
    function liquidAssets() external view returns (uint256);
}
