// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Float402 protocol revenue on the treasury (card K-07): a settlement fee paid by vendors and a demo term unit.
/// @notice Implemented by `Float402Treasury` next to its other interfaces; no constructor change. Every default keeps the
///         pre-K-07 behaviour bit for bit (fee 0, one term day = 86400 seconds).
///
///         Roles. `protocol` = the Float402 operator, fixed at construction as the treasury's DEPLOYER (msg.sender of the
///         constructor), NOT the company owner: the company that owns the treasury cannot switch the network fee off, and the
///         protocol cannot touch the company's money, agents, vendors or brakes (it only has the three setters below).
///         The constructor emits ProtocolTransferred(0, deployer).
///
///         Settlement fee (vendors pay). On every successful `redeem` (after ALL existing checks, in the existing order),
///         with gross = the receipt increment:
///           fee = gross * feeBps / 10_000   (floor, in favour of the vendor; 0 for tiny increments)
///           net = gross - fee
///           - pay now  (termsDays == 0): net -> vendor, fee -> feeRecipient; vendorStats.paidVolume += net
///           - on terms (termsDays  > 0): the receivable is minted for `net` (encumbered += net) and the fee is paid to
///             feeRecipient in cash at once; if the cash float is below the fee: InsufficientFloat (the fee is never a
///             promise, so it is never encumbered)
///           - emits SettlementFeeCharged(vendor, agent, gross, fee) before Redeemed, only when fee != 0
///         Everything the company and its agent see stays GROSS: the signed receipt, paidCumulative, the K-05 token buckets
///         (hourly / daily, and the velocity brake), perReceiptMax, the K-01 checks (InsufficientFloat / ExceedsFree compare
///         the gross increment), the Redeemed event amount and redeem's return value. A velocity brake or any revert charges
///         no fee. `settle` charges nothing: the holder of a receivable (e.g. the pool) is paid the receivable's own amount.
///         A dispute only cuts the vendor's net receivable (the fee is not refunded).
///
///         Demo term unit. `termUnit` = seconds per term day: dueAt = createdAt + termsDays * termUnit. Default 86400
///         (real days). The protocol may set it to 60 .. 86400 seconds, only while the treasury has never minted a receivable
///         (receivables.nextId() == 1); after the first receivable it is frozen for the life of the treasury, so every
///         receivable of one treasury uses the same unit. Web, keeper and README must label a non-default unit honestly
///         ("demo term unit: 1 minute"). The pool prices by real seconds to dueAt, so a demo-unit receivable is priced as the
///         short loan it really is.
interface IFloat402Revenue {
    event ProtocolTransferred(address indexed previousProtocol, address indexed newProtocol);
    event ProtocolFeeSet(uint16 feeBps, address feeRecipient);
    event TermUnitSet(uint32 termUnit);
    event SettlementFeeCharged(address indexed vendor, address indexed agent, uint256 gross, uint256 fee);

    error NotProtocol();
    error TermUnitLocked();

    /// @notice 100 = 1%.
    function MAX_FEE_BPS() external view returns (uint16);
    /// @notice 60 seconds.
    function MIN_TERM_UNIT() external view returns (uint32);
    /// @notice 86400 seconds (one real day, the default).
    function MAX_TERM_UNIT() external view returns (uint32);

    function protocol() external view returns (address);
    function feeRecipient() external view returns (address);
    function feeBps() external view returns (uint16);
    function termUnit() external view returns (uint32);

    /// @notice Protocol only (NotProtocol). feeBps <= MAX_FEE_BPS and feeRecipient != 0, else InvalidConfig (switch the fee
    ///         off with feeBps 0 and any non-zero recipient). Applies to later redeems only. Emits ProtocolFeeSet.
    function setProtocolFee(uint16 feeBps, address feeRecipient) external;
    /// @notice Protocol only (NotProtocol). MIN_TERM_UNIT <= unit <= MAX_TERM_UNIT else InvalidConfig; TermUnitLocked once
    ///         the treasury has minted any receivable. May be called again before that. Emits TermUnitSet.
    function setTermUnit(uint32 unit) external;
    /// @notice Protocol only (NotProtocol). newProtocol != 0 else InvalidConfig. Emits ProtocolTransferred.
    function transferProtocol(address newProtocol) external;
}

/// @title Float402 protocol revenue on the receivable pool (card K-07): a protocol share of the realized discount.
/// @notice Implemented by `Float402ReceivablePool`; no constructor change. Default share 0 keeps the pre-K-07 numbers.
///
///         Set only by the pool OWNER (in production the TimelockController of K-04, so LPs see a change coming and can
///         leave before it applies). The share in force at `sell` is snapshotted per position (`positionShareBps`) and
///         applies at `collect` even if the owner changes it later: a change never reprices positions already bought.
///
///         At `collect`: kept = received - refund (what the pool keeps, = min(received, entitled)).
///           profit = kept - advance if kept > advance, else 0 (a loss or a zero discount pays NO share)
///           share  = profit * positionShareBps / 10_000 (floor) -> feeRecipient (cash shortfall unparked first, like the
///                    refund), emits ProtocolShareCharged(treasury, id, profit, share) after Collected, only when share != 0
///         LP NAV stays continuous (no step at collect): an open position accrues linearly from `advance` to
///           netEntitled = entitled - (entitled - advance) * positionShareBps / 10_000   (the floor share)
///         instead of `entitled` (the K-02 pro-rata write-down of an underwater treasury scales this net value), and for a
///         position already settled on the treasury but not yet collected, the protocol share still owed is deducted from
///         totalAssets and liquidAssets next to the seller's pending refund.
interface IFloat402PoolRevenue {
    event ProtocolShareSet(uint16 shareBps, address feeRecipient);
    event ProtocolShareCharged(address indexed treasury, uint256 indexed id, uint256 profit, uint256 share);

    /// @notice 2000 = 20% of the discount.
    function MAX_PROTOCOL_SHARE_BPS() external view returns (uint16);
    function protocolShareBps() external view returns (uint16);
    function feeRecipient() external view returns (address);
    /// @notice The share snapshotted at `sell` for an open position (0 when none or unknown).
    function positionShareBps(address treasury, uint256 id) external view returns (uint16);

    /// @notice Owner only (NotOwner). shareBps <= MAX_PROTOCOL_SHARE_BPS and feeRecipient != 0, else InvalidConfig.
    ///         Applies to later `sell`s only. Emits ProtocolShareSet.
    function setProtocolShare(uint16 shareBps, address feeRecipient) external;
}
