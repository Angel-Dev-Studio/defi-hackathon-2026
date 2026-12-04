// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Float402 receivables (catalog F2): one ERC-721 token per delivered, not yet paid vendor claim on a treasury.
/// @notice Deployed by the treasury in its constructor (`new Float402Receivables(address(this), asset)`); only that treasury
///         mints, marks disputes and burns. The token is freely transferable (ERC-721): a vendor can sell it to the
///         receivable pool, and the treasury pays whoever holds it at settlement. Name "Float402 Receivable", symbol "F402R".
///         Ids start at 1 and are never reused. Minting uses `_mint` (no receiver callback).
///         The ERC-721 surface (ownerOf, transferFrom, approve, ...) is the standard OpenZeppelin one and is not repeated here.
interface IFloat402Receivables {
    /// @param agent the agent whose receipt created the claim
    /// @param vendor the original creditor (stats and the pool's risk premium follow the vendor, not the holder; the pool
    ///        refunds the unused holdback to whoever sold it the token)
    /// @param amount face value at creation, in asset units
    /// @param disputed total cut by the payer's disputes; always <= amount * holdbackBps / 10_000
    /// @param holdbackBps the share of `amount` the payer may still dispute before `dueAt` (copied from the vendor's terms)
    struct Receivable {
        address agent;
        address vendor;
        uint128 amount;
        uint128 disputed;
        uint64 createdAt;
        uint64 dueAt;
        uint16 holdbackBps;
    }

    error NotTreasury();
    error UnknownReceivable();

    function treasury() external view returns (address);
    function asset() external view returns (address);
    /// @notice The id the next mint will use (1 before the first mint).
    function nextId() external view returns (uint256);
    /// @notice True from mint until burn.
    function exists(uint256 id) external view returns (bool);
    /// @notice Reverts UnknownReceivable if the token does not exist (never minted or already burned).
    function receivable(uint256 id) external view returns (Receivable memory);
    /// @notice amount - disputed. Reverts UnknownReceivable if the token does not exist.
    function outstanding(uint256 id) external view returns (uint256);

    /// @notice Treasury only (else NotTreasury). Mints the next id to `to` with the given data; returns the id.
    function mint(address to, Receivable calldata r) external returns (uint256 id);
    /// @notice Treasury only. Overwrites `disputed` (the treasury enforces the cap). Reverts UnknownReceivable if missing.
    function setDisputed(uint256 id, uint128 disputed) external;
    /// @notice Treasury only. Burns the token and deletes its data. Reverts UnknownReceivable if missing.
    function burn(uint256 id) external;
}
