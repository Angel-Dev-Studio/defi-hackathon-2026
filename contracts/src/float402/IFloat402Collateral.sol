// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Float402 collateral protection (card K-02): treasury side.
/// @notice A receivable is collateralized by company funds the moment it is minted (`encumbered`). The collateral may keep
///         earning yield in the ERC-4626 vault, but only with a safety margin. Definitions (all integer, floor unless said):
///           E  = encumbered()                      promised to receivable holders
///           C  = floatBalance()                    cash held by the treasury
///           V  = vaultAssets()                     vault.previewRedeem(vaultShares())
///           CV = collateralInVault() = E > C ? E - C : 0     the part of the collateral that is NOT covered by cash
///           B  = MIN_VAULT_COVERAGE_BPS = 11_000   (110%)
///         COVERAGE RULE ("healthy"): CV == 0, or V * 10_000 >= CV * B. In words: whatever part of the collateral sits in the
///         vault must be covered at least 110% by what the vault holds (the 10% is the buffer: free company money and yield).
///         A vault loss of up to 1 - 1/1.1 (about 9.09%) of the vault-held collateral therefore never touches the collateral.
///         Integer arithmetic only; every division in `rebalanceNeeded` rounds up so one rebalance restores the rule.
///         `Float402Treasury` must inherit this interface (`is IFloat402Treasury, IFloat402Credit, IFloat402Settlement,
///         IFloat402Collateral, ...`). Nothing here changes redeem, dispute or settle.
interface IFloat402Collateral {
    /// @notice Emitted by `rebalance` when it pulled something (never emitted for a pull of 0).
    /// @param by caller (anyone)
    /// @param assets assets moved from the vault into the float
    event Rebalanced(address indexed by, uint256 assets);

    /// @notice `sweep` or `ownerWithdraw` would leave the coverage rule broken (see the rule above).
    error CollateralBuffer();

    /// @notice The coverage floor in basis points: 11_000 (constant).
    function MIN_VAULT_COVERAGE_BPS() external view returns (uint256);

    /// @notice CV = encumbered() > floatBalance() ? encumbered() - floatBalance() : 0. Never reverts.
    function collateralInVault() external view returns (uint256);

    /// @notice vaultAssets() * 10_000 / collateralInVault(); type(uint256).max when collateralInVault() == 0. Never reverts.
    function vaultCoverageBps() external view returns (uint256);

    /// @notice Assets that `rebalance` would try to pull now, ignoring vault liquidity. 0 when the rule holds. Otherwise
    ///         x = ceil((CV * B - V * 10_000) / (B - 10_000)), then x = min(x, CV, V). Pulling x moves CV and V down by x
    ///         each, which restores the rule (or empties the vault if V < CV). Never reverts.
    function rebalanceNeeded() external view returns (uint256);

    /// @notice ANYONE (keeper or stranger); no role, the money only moves from the vault into this treasury's own float.
    ///         pulled = min(rebalanceNeeded(), vault.maxWithdraw(this)); if pulled > 0: vault.withdraw(pulled, this, this) and
    ///         emit Rebalanced(msg.sender, pulled). Healthy rule, empty vault or illiquid vault: returns 0, no revert, no
    ///         event. nonReentrant. Never changes encumbered, receivables, agents or roles.
    function rebalance() external returns (uint256 pulled);
}

/// @title Float402 receivable pool: treasury coverage view (card K-02).
/// @notice `Float402ReceivablePool.totalAssets()` values every open position of a treasury at
///         accrued * min(1, totalValue / encumbered) (pro-rata write-down: what that treasury can actually cover), computed
///         once per treasury per call; encumbered == 0 means coverage 1e18. Positions whose receivable is already settled
///         keep the existing pending-refund accounting (they are cash, not a promise). `liquidAssets`, `maxWithdraw` and
///         `maxRedeem` are unchanged (cash based). `sell` keeps `TreasuryUnderwater`. The write-down is mark-to-market,
///         not permanent: when the treasury recovers (top-up, vault recovers) the same call values positions higher again.
///         `Float402ReceivablePool` must inherit this interface.
interface IFloat402PoolCoverage {
    /// @notice min(1e18, totalValue * 1e18 / encumbered) of `treasury`; 1e18 if encumbered == 0 or totalValue >= encumbered.
    ///         Never reverts for a treasury that implements the credit interface.
    function treasuryCoverage(address treasury) external view returns (uint256 coverageWad);
}
