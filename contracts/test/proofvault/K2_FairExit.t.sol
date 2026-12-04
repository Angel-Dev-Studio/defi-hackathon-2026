// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {K1_ProofVaultIntegrationTest} from "./K1_ProofVaultIntegration.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Layer 2 · card G2-05 · "fair exit" (mentor review 4 Dec: first-to-exit / front-running).
///         Problem: when a market's trigger is met (price drop / utilization) but nobody has poked yet, or the market is paused
///         with funds still stuck in it, totalAssets() counted that position at full value. The first holder to withdraw left at
///         full price and the remaining holders kept the whole loss.
///         Rule: a market that is paused OR whose breaker condition is met (cb.check != None) is valued in totalAssets() at
///         assetsIn * (10_000 - risk.stressLossBps(m)) / 10_000. Healthy markets stay at full value.
///         Real stack (Morpho Blue + all ProofVault contracts); inherits K1 setUp, so the 7 K1 flows also run here.
contract K2_FairExitTest is K1_ProofVaultIntegrationTest {
    address early = makeAddr("earlyLeaver");

    function _crisisOnLow() internal returns (uint256 stressBps) {
        _allocate(LOW, 400_000e6);
        _borrow(0, 40_000e18, 300_000e6); // 75% utilization, 100k liquid
        oracles[0].setPrice(7.5e24); // -25%: trigger met, nobody has poked yet
        stressBps = risk.stressLossBps(LOW);
        assertGt(stressBps, 0);
    }

    function test_fairExit_triggeredMarketMarkedDown_beforePoke() public {
        _allocate(LOW, 400_000e6);
        assertApproxEqAbs(vault.totalAssets(), D, 5, "healthy market: full value");

        _borrow(0, 40_000e18, 300_000e6);
        assertApproxEqAbs(vault.totalAssets(), D, 5, "utilization alone below trigger: full value");

        oracles[0].setPrice(7.5e24);
        assertFalse(reg.isMarketPaused(LOW));
        uint256 stressBps = risk.stressLossBps(LOW);
        uint256 expected = D - (400_000e6 * stressBps) / 10_000;
        assertApproxEqAbs(vault.totalAssets(), expected, 5, "trigger met: position marked down by stress loss");
    }

    function test_fairExit_earlyLeaverSharesTheLoss() public {
        usdc.mint(early, 100_000e6);
        vm.startPrank(early);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(100_000e6, early);
        vm.stopPrank();

        _crisisOnLow();

        uint256 instShares = vault.balanceOf(inst);
        vm.startPrank(early);
        uint256 got = vault.redeem(vault.balanceOf(early), early, early);
        vm.stopPrank();
        assertLt(got, 100_000e6, "early leaver must not exit at full price");

        // same loss ratio for the one who left first and the one who stayed (1e-6 relative tolerance)
        uint256 earlyRatio = (got * 1e18) / 100_000e6;
        uint256 instRatio = (vault.convertToAssets(instShares) * 1e18) / D;
        assertApproxEqRel(earlyRatio, instRatio, 1e12, "loss shared pro rata");
    }

    function test_fairExit_pausedMarketMarkedDown_thenRecoversAfterFullExit() public {
        _crisisOnLow();
        vm.prank(keeper);
        cb.poke(LOW); // pulls the 100k that is liquid, 300k stays stuck
        assertTrue(reg.isMarketPaused(LOW));
        uint256 stuck = adapter.assetsIn(LOW);
        assertApproxEqAbs(stuck, 300_000e6, 2);
        uint256 expected = vault.idle() + stuck - (stuck * risk.stressLossBps(LOW)) / 10_000;
        assertApproxEqAbs(vault.totalAssets(), expected, 5, "paused market with funds: marked down");
        assertLt(vault.totalAssets(), D);

        vm.startPrank(borrower); // liquidity returns, next poke pulls the rest
        usdc.approve(address(morpho), 300_000e6);
        morpho.repay(mps[0], 300_000e6, 0, borrower, "");
        vm.stopPrank();
        vm.prank(keeper);
        cb.poke(LOW);
        assertApproxEqAbs(vault.totalAssets(), D, 5, "nothing lost once the funds are back");
    }

    function test_fairExit_otherMarketsUnaffected() public {
        _allocate(MID, 50_000e6);
        _crisisOnLow();
        uint256 lowValue = 400_000e6 - (400_000e6 * risk.stressLossBps(LOW)) / 10_000;
        assertApproxEqAbs(vault.totalAssets(), vault.idle() + lowValue + 50_000e6, 5, "only the triggered market is marked down");
    }
}
