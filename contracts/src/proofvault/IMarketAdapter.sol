// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Thin wrapper the vault uses to reach Morpho Blue markets (catalog K04). Market id = Morpho `Id`
///         as bytes32. The adapter holds the Morpho supply positions; only the bound vault moves money.
interface IMarketAdapter {
    event VaultSet(address indexed vault);
    event Supplied(bytes32 indexed marketId, uint256 assets);
    event Withdrawn(bytes32 indexed marketId, uint256 requested, uint256 withdrawn);

    function asset() external view returns (address);
    function vault() external view returns (address);

    /// @notice One-time binding, deployer only. Reverts NotDeployer / VaultAlreadySet / ZeroAddress.
    function setVault(address vault_) external;

    /// @notice (loanToken, collateralToken) of a Morpho market. Reverts UnknownMorphoMarket if not created.
    function marketTokens(bytes32 marketId) external view returns (address loanToken, address collateralToken);
    /// @notice Morpho oracle price of the market collateral (1e36 scale, Morpho convention).
    function collateralPrice(bytes32 marketId) external view returns (uint256);
    /// @notice Vault's supplied assets in the market, interest included (rounded down).
    function assetsIn(bytes32 marketId) external view returns (uint256);
    /// @notice Market-wide withdrawable liquidity: totalSupplyAssets - totalBorrowAssets.
    function availableLiquidity(bytes32 marketId) external view returns (uint256);
    /// @notice totalBorrowAssets * 10_000 / totalSupplyAssets (0 if no supply).
    function utilizationBps(bytes32 marketId) external view returns (uint256);

    /// @notice Vault only. Pulls `assets` from the vault (transferFrom) and supplies them on behalf of the adapter.
    function supply(bytes32 marketId, uint256 assets) external;
    /// @notice Vault only. Withdraws min(assets, assetsIn, availableLiquidity) to the vault; never reverts on
    ///         low liquidity, returns what was actually withdrawn.
    function withdraw(bytes32 marketId, uint256 assets) external returns (uint256 withdrawn);
}
