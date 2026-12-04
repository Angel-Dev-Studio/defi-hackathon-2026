// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Float402 credit extension of the treasury (card F-02, catalog F2): term vendors, receivables, disputes, settlement and
///        payment-proven ERC-8004 reputation.
/// @notice Implemented by `Float402Treasury` next to `IFloat402Treasury` (whose behaviour is unchanged for vendors without
///         terms). A vendor with `termsDays > 0` is paid later: `redeem` turns the increment into a receivable token instead of
///         a transfer, and the amount is ENCUMBERED (promised) so the owner can never withdraw it and the same dollar is never
///         promised twice. The receivable is backed by the treasury's total value (cash float + ProofVault shares), so the
///         promised money keeps earning yield until the due date.
///
///         `redeem` for a term vendor: checks 1-10 exactly as in IFloat402Treasury (the spend gate still brakes and returns 0
///         without minting); step 11 becomes `increment <= freeAssets()` else ExceedsFree (cash is NOT required); then record
///         paid/day/hour as usual, `encumbered += increment`, mint a receivable to r.vendor with dueAt = block.timestamp +
///         termsDays * 1 days and the vendor's current holdbackBps, update stats.lastProof, emit ReceivableCreated then Redeemed
///         (amount = increment), return the increment. Changing a vendor's terms later never changes existing receivables.
///
///         Stats: a pay-now redeem adds `paid` to paidVolume and sets lastProof = r.requestHash; a term redeem sets lastProof
///         only; settle increments settledCount and adds the paid amount to paidVolume; the first dispute of a receivable
///         increments disputedCount.
///
///         Reputation (ERC-8004, registry optional): automatic writes use try/catch and never block money:
///         settle of an undisputed receivable -> value 100; first dispute of a receivable -> value -100. Both with
///         valueDecimals 0, tag1 "float402", tag2 "settled" / "disputed", endpoint "", feedbackURI "", feedbackHash = bytes32(id),
///         then emit ReputationWritten(vendor, agentId, value, ok). Skipped silently (no call, no event) when the registry is
///         unset or the vendor's agentId is 0.
interface IFloat402Credit {
    /// @param termsDays 0 = pay now (IFloat402Treasury behaviour); 1..365 = receivable due after that many days
    /// @param holdbackBps 0..5000: share of each receivable the payer may dispute before the due date (also the pool's
    ///        first-loss buffer)
    /// @param agentId the vendor's ERC-8004 identity token id (0 = none, no reputation writes)
    struct VendorTerms {
        uint32 termsDays;
        uint16 holdbackBps;
        uint256 agentId;
    }

    struct VendorStats {
        uint64 settledCount;
        uint64 disputedCount;
        uint128 paidVolume;
        bytes32 lastProof;
    }

    event VendorTermsSet(address indexed vendor, uint32 termsDays, uint16 holdbackBps, uint256 agentId);
    event ReceivableCreated(
        uint256 indexed id, address indexed agent, address indexed vendor, uint256 amount, uint64 dueAt
    );
    event ReceivableDisputed(uint256 indexed id, uint256 amount, uint256 totalDisputed);
    event ReceivableSettled(uint256 indexed id, address indexed holder, uint256 paid);
    event ReputationRegistrySet(address registry);
    event ReputationWritten(address indexed vendor, uint256 indexed agentId, int128 value, bool ok);

    error UnknownReceivable();
    error NotDue();
    error DisputeWindowClosed();
    error OverHoldback();
    error InvalidAmount();
    error NoPaymentProof();

    /// @notice The receivables token this treasury deployed in its constructor (never zero, never changes).
    function receivables() external view returns (address);

    /// @notice Owner only (NotOwner). termsDays > 365 or holdbackBps > 5000 -> InvalidConfig. Emits VendorTermsSet.
    function setVendorTerms(address vendor, VendorTerms calldata terms) external;
    function vendorTerms(address vendor) external view returns (VendorTerms memory);
    function vendorStats(address vendor) external view returns (VendorStats memory);

    /// @notice Owner only. Checks in order: receivable exists (UnknownReceivable) · block.timestamp < dueAt
    ///         (DisputeWindowClosed) · amount > 0 (InvalidAmount) · disputed + amount <= amount_face * holdbackBps / 10_000
    ///         (OverHoldback). Then the receivable's disputed grows, `encumbered` drops by `amount` (that money is free again),
    ///         stats/reputation on the first dispute, emit ReceivableDisputed(id, amount, newTotalDisputed).
    function dispute(uint256 id, uint256 amount) external;

    /// @notice Anyone, nonReentrant. Checks: exists (UnknownReceivable) · block.timestamp >= dueAt (NotDue). Pays
    ///         due = amount - disputed to the CURRENT token holder. If the cash float is short, first withdraws exactly the
    ///         shortfall from the vault (emit Refilled(shortfall); vault reverts bubble up). Then `encumbered -= due`, burn the
    ///         token, transfer, stats, reputation (undisputed only), emit ReceivableSettled(id, holder, due), return due.
    ///         Not blocked by the price gate or a brake: an obligation already accepted is honoured; the gates stop NEW spend.
    function settle(uint256 id) external returns (uint256 paid);

    /// @notice Owner only. Zero disables reputation writes. Emits ReputationRegistrySet.
    function setReputationRegistry(address registry) external;
    function reputationRegistry() external view returns (address);

    /// @notice Owner only. Manual quality score for a vendor this treasury has actually paid. Checks: value in [-100, 100]
    ///         (InvalidAmount) · registry set and vendor agentId != 0 (InvalidConfig) · stats.paidVolume > 0 (NoPaymentProof).
    ///         Calls giveFeedback(agentId, value, 0, "float402", tag, "", "", stats.lastProof) WITHOUT try/catch (a registry
    ///         revert bubbles), then emits ReputationWritten(vendor, agentId, value, true).
    function rateVendor(address vendor, int128 value, string calldata tag) external;
}
