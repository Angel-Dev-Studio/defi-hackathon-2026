// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRiskEngine} from "./IRiskEngine.sol";
import {IPolicyRegistry} from "./IPolicyRegistry.sol";
import {IMarketAdapter} from "./IMarketAdapter.sol";
import {BPS, MarketConfig, ZeroAddress} from "./ProofVaultTypes.sol";

/// @title RiskEngine (card G1-02)
/// @notice Dynamic per-market caps from the stress budget (catalog K05). View-only over registry + adapter.
contract RiskEngine is IRiskEngine {
    address public immutable policyRegistry;
    address public immutable adapter;

    constructor(address policyRegistry_, address adapter_) {
        if (policyRegistry_ == address(0) || adapter_ == address(0)) revert ZeroAddress();
        policyRegistry = policyRegistry_;
        adapter = adapter_;
    }

    /// @inheritdoc IRiskEngine
    function stressLossBps(bytes32 marketId) external view returns (uint256) {
        MarketConfig memory cfg = IPolicyRegistry(policyRegistry).marketConfig(marketId);
        uint256 util = IMarketAdapter(adapter).utilizationBps(marketId);
        uint256 loss = uint256(cfg.shockBps) + uint256(cfg.liquidityPenaltyBps) * util / BPS;
        return loss > BPS ? BPS : loss;
    }

    /// @inheritdoc IRiskEngine
    function stressCapBps(bytes32 marketId) external view returns (uint256) {
        uint256 loss = this.stressLossBps(marketId);
        if (loss == 0) return BPS;
        uint256 budget = IPolicyRegistry(policyRegistry).policy().stressBudgetBps;
        uint256 cap = uint256(budget) * BPS / loss;
        return cap > BPS ? BPS : cap;
    }

    /// @inheritdoc IRiskEngine
    function effectiveCapBps(bytes32 marketId) external view returns (uint256) {
        MarketConfig memory cfg = IPolicyRegistry(policyRegistry).marketConfig(marketId);
        if (!cfg.approved || cfg.paused) return 0;
        uint256 stressCap = this.stressCapBps(marketId);
        return cfg.capBps < stressCap ? cfg.capBps : stressCap;
    }

    /// @inheritdoc IRiskEngine
    function stressLossAfter(bytes32 marketId, uint256 extraAssets) external view returns (uint256 total) {
        IPolicyRegistry reg = IPolicyRegistry(policyRegistry);
        IMarketAdapter ad = IMarketAdapter(adapter);
        bytes32[] memory ids = reg.marketIds();
        bool listed = false;
        for (uint256 i = 0; i < ids.length; ++i) {
            bytes32 id = ids[i];
            uint256 assets = ad.assetsIn(id);
            if (id == marketId) {
                assets += extraAssets;
                listed = true;
            }
            total += assets * this.stressLossBps(id) / BPS;
        }
        if (!listed && extraAssets != 0) total += extraAssets * this.stressLossBps(marketId) / BPS;
    }
}
