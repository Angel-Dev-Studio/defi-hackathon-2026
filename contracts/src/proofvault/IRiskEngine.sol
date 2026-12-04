// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Dynamic limit math (catalog K05). Pure views over the registry and the adapter.
///   stressLossBps(m) = min(10_000, shockBps + liquidityPenaltyBps * utilizationBps / 10_000)
///   stressCapBps(m)  = stressLoss == 0 ? 10_000 : min(10_000, stressBudgetBps * 10_000 / stressLoss)
///   effectiveCapBps(m) = (approved && !paused) ? min(policy capBps, stressCapBps) : 0
///   stressLossAfter(m, x) = sum_j (assetsIn(j) + (j == m ? x : 0)) * stressLossBps(j) / 10_000
interface IRiskEngine {
    function stressLossBps(bytes32 marketId) external view returns (uint256);
    function stressCapBps(bytes32 marketId) external view returns (uint256);
    function effectiveCapBps(bytes32 marketId) external view returns (uint256);
    /// @notice Portfolio stressed loss in assets if `extraAssets` more were supplied to `marketId`.
    function stressLossAfter(bytes32 marketId, uint256 extraAssets) external view returns (uint256);
}
