// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IProofVaultLens, MarketView, VaultView} from "./IProofVaultLens.sol";
import {IPolicyRegistry} from "./IPolicyRegistry.sol";
import {IMarketAdapter} from "./IMarketAdapter.sol";
import {IRiskEngine} from "./IRiskEngine.sol";
import {ICircuitBreaker} from "./ICircuitBreaker.sol";
import {Policy, MarketConfig, ZeroAddress} from "./ProofVaultTypes.sol";

/// @notice The only vault reads the lens needs (ERC-4626 totals + idle reserve).
interface IProofVaultReads {
    function totalAssets() external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function idle() external view returns (uint256);
}

/// @title ProofVaultLens (card G1-04)
/// @notice One-call reads for the frontend and the audit screen (catalog K08). Pure read layer: no storage
///         beyond the immutables, no state changes. Every ratio is 0 when the vault is empty.
contract ProofVaultLens is IProofVaultLens {
    uint256 internal constant BPS = 10_000;

    address public immutable vault;
    address public immutable policyRegistry;
    address public immutable adapter;
    address public immutable riskEngine;
    address public immutable breaker;

    constructor(address vault_, address policyRegistry_, address adapter_, address riskEngine_, address breaker_) {
        if (
            vault_ == address(0) || policyRegistry_ == address(0) || adapter_ == address(0)
                || riskEngine_ == address(0) || breaker_ == address(0)
        ) revert ZeroAddress();
        vault = vault_;
        policyRegistry = policyRegistry_;
        adapter = adapter_;
        riskEngine = riskEngine_;
        breaker = breaker_;
    }

    /// @inheritdoc IProofVaultLens
    function vaultView() external view returns (VaultView memory v) {
        IProofVaultReads pv = IProofVaultReads(vault);
        v.totalAssets = pv.totalAssets();
        v.totalSupply = pv.totalSupply();
        v.idle = pv.idle();

        Policy memory p = IPolicyRegistry(policyRegistry).policy();
        v.minReserveBps = p.minReserveBps;
        v.stressBudgetBps = p.stressBudgetBps;

        if (v.totalAssets != 0) {
            v.reserveBps = v.idle * BPS / v.totalAssets;
            v.portfolioStressBps = IRiskEngine(riskEngine).stressLossAfter(bytes32(0), 0) * BPS / v.totalAssets;
        }
    }

    /// @inheritdoc IProofVaultLens
    function marketView(bytes32 marketId) public view returns (MarketView memory m) {
        MarketConfig memory c = IPolicyRegistry(policyRegistry).marketConfig(marketId);
        IMarketAdapter a = IMarketAdapter(adapter);
        IRiskEngine r = IRiskEngine(riskEngine);
        ICircuitBreaker b = ICircuitBreaker(breaker);

        m.marketId = marketId;
        m.approved = c.approved;
        m.paused = c.paused;
        m.policyCapBps = c.capBps;

        m.allocated = a.assetsIn(marketId);
        m.utilizationBps = a.utilizationBps(marketId);
        m.availableLiquidity = a.availableLiquidity(marketId);
        // A missing Morpho market / broken oracle must not brick allMarkets(): show price 0 instead.
        try a.collateralPrice(marketId) returns (uint256 price) {
            m.price = price;
        } catch {}

        m.stressLossBps = r.stressLossBps(marketId);
        m.stressCapBps = r.stressCapBps(marketId);
        m.effectiveCapBps = r.effectiveCapBps(marketId);

        m.refPrice = b.refPrice(marketId);
        m.wouldTrip = b.check(marketId);
    }

    /// @inheritdoc IProofVaultLens
    function allMarkets() external view returns (MarketView[] memory all) {
        bytes32[] memory ids = IPolicyRegistry(policyRegistry).marketIds();
        all = new MarketView[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            all[i] = marketView(ids[i]);
        }
    }
}
