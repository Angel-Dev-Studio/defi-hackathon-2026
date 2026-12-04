// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IMorpho, MarketParams, Id} from "morpho-blue/interfaces/IMorpho.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";
import {MorphoBalancesLib} from "morpho-blue/libraries/periphery/MorphoBalancesLib.sol";
import {SharesMathLib} from "morpho-blue/libraries/SharesMathLib.sol";

import {IMarketAdapter} from "./IMarketAdapter.sol";
import {
    BPS,
    ZeroAddress,
    NotVault,
    VaultAlreadySet,
    NotDeployer,
    UnknownMorphoMarket
} from "./ProofVaultTypes.sol";

/// @title MorphoMarketAdapter
/// @notice Vault-only bridge to Morpho Blue markets (catalog K04). Holds supply positions on behalf of itself;
///         only the bound vault may supply or withdraw. Withdrawals are liquidity-bounded and never revert on low liquidity.
contract MorphoMarketAdapter is IMarketAdapter {
    using SafeERC20 for IERC20;
    using MorphoBalancesLib for IMorpho;
    using SharesMathLib for uint256;

    IMorpho public immutable morpho;
    address public immutable asset;
    address public immutable deployer;
    address public vault;

    modifier onlyVault() {
        if (vault == address(0) || msg.sender != vault) revert NotVault();
        _;
    }

    constructor(address morpho_, address asset_) {
        if (morpho_ == address(0) || asset_ == address(0)) revert ZeroAddress();
        morpho = IMorpho(morpho_);
        asset = asset_;
        deployer = msg.sender;
    }

    /// @inheritdoc IMarketAdapter
    function setVault(address vault_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (vault != address(0)) revert VaultAlreadySet();
        if (vault_ == address(0)) revert ZeroAddress();
        vault = vault_;
        emit VaultSet(vault_);
    }

    /// @inheritdoc IMarketAdapter
    function marketTokens(bytes32 marketId) external view returns (address loanToken, address collateralToken) {
        MarketParams memory mp = _marketParams(marketId);
        return (mp.loanToken, mp.collateralToken);
    }

    /// @inheritdoc IMarketAdapter
    function collateralPrice(bytes32 marketId) external view returns (uint256) {
        MarketParams memory mp = _marketParams(marketId);
        return IOracle(mp.oracle).price();
    }

    /// @inheritdoc IMarketAdapter
    function assetsIn(bytes32 marketId) external view returns (uint256) {
        MarketParams memory mp = _marketParams(marketId);
        return morpho.expectedSupplyAssets(mp, address(this));
    }

    /// @inheritdoc IMarketAdapter
    function availableLiquidity(bytes32 marketId) external view returns (uint256) {
        MarketParams memory mp = _marketParams(marketId);
        (uint256 totalSupplyAssets,, uint256 totalBorrowAssets,) = morpho.expectedMarketBalances(mp);
        return totalSupplyAssets > totalBorrowAssets ? totalSupplyAssets - totalBorrowAssets : 0;
    }

    /// @inheritdoc IMarketAdapter
    function utilizationBps(bytes32 marketId) external view returns (uint256) {
        MarketParams memory mp = _marketParams(marketId);
        (uint256 totalSupplyAssets,, uint256 totalBorrowAssets,) = morpho.expectedMarketBalances(mp);
        if (totalSupplyAssets == 0) return 0;
        return (totalBorrowAssets * BPS) / totalSupplyAssets;
    }

    /// @inheritdoc IMarketAdapter
    function supply(bytes32 marketId, uint256 assets) external onlyVault {
        MarketParams memory mp = _marketParams(marketId);
        if (assets == 0) return;

        IERC20(asset).safeTransferFrom(msg.sender, address(this), assets);
        IERC20(asset).forceApprove(address(morpho), assets);
        (uint256 supplied,) = morpho.supply(mp, assets, 0, address(this), "");

        emit Supplied(marketId, supplied);
    }

    /// @inheritdoc IMarketAdapter
    function withdraw(bytes32 marketId, uint256 assets) external onlyVault returns (uint256 withdrawn) {
        MarketParams memory mp = _marketParams(marketId);
        if (assets == 0) return 0;

        uint256 supplyShares = morpho.position(Id.wrap(marketId), address(this)).supplyShares;
        if (supplyShares == 0) return 0;

        (uint256 totalSupplyAssets, uint256 totalSupplyShares, uint256 totalBorrowAssets,) =
            morpho.expectedMarketBalances(mp);

        uint256 inMarket = supplyShares.toAssetsDown(totalSupplyAssets, totalSupplyShares);
        uint256 liquidity = totalSupplyAssets > totalBorrowAssets ? totalSupplyAssets - totalBorrowAssets : 0;

        uint256 w = assets;
        if (inMarket < w) w = inMarket;
        if (liquidity < w) w = liquidity;
        if (w == 0) return 0;

        if (w == inMarket) {
            (withdrawn,) = morpho.withdraw(mp, 0, supplyShares, address(this), msg.sender);
        } else {
            (withdrawn,) = morpho.withdraw(mp, w, 0, address(this), msg.sender);
        }

        emit Withdrawn(marketId, assets, withdrawn);
    }

    function _marketParams(bytes32 marketId) internal view returns (MarketParams memory mp) {
        mp = morpho.idToMarketParams(Id.wrap(marketId));
        if (mp.loanToken == address(0)) revert UnknownMorphoMarket(marketId);
    }
}
