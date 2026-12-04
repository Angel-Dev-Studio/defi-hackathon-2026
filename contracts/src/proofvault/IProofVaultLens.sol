// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TripCause} from "./ProofVaultTypes.sol";

/// @notice One-call reads for the frontend (catalog K08). View only, no state.
struct MarketView {
    bytes32 marketId;
    bool approved;
    bool paused;
    uint256 allocated; // adapter.assetsIn
    uint256 policyCapBps;
    uint256 stressLossBps;
    uint256 stressCapBps;
    uint256 effectiveCapBps;
    uint256 utilizationBps;
    uint256 availableLiquidity;
    uint256 price; // collateral price, 1e36 scale
    uint256 refPrice; // breaker reference price
    TripCause wouldTrip; // breaker.check
}

struct VaultView {
    uint256 totalAssets;
    uint256 totalSupply;
    uint256 idle;
    uint256 reserveBps; // idle * 10_000 / totalAssets (0 if totalAssets == 0)
    uint256 minReserveBps;
    uint256 stressBudgetBps;
    uint256 portfolioStressBps; // risk.stressLossAfter(0, 0) * 10_000 / totalAssets (0 if totalAssets == 0)
}

interface IProofVaultLens {
    function vaultView() external view returns (VaultView memory);
    function marketView(bytes32 marketId) external view returns (MarketView memory);
    /// @notice marketView for every id in registry.marketIds(), same order.
    function allMarkets() external view returns (MarketView[] memory);
}
