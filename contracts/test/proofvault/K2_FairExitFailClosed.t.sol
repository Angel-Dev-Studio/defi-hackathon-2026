// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {K1_ProofVaultIntegrationTest} from "./K1_ProofVaultIntegration.t.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";
import {IRiskEngine} from "../../src/proofvault/IRiskEngine.sol";
import "../../src/proofvault/ProofVaultTypes.sol";

/// @notice Layer 2 · card G2-12 · fair exit must FAIL CLOSED (GPT review 4 Dec 21:59, P0 #5).
///         Problem: ProofVault._marketValue values a market at FULL assetsIn when breaker.check or risk.stressLossBps reverts.
///         The moment a market's oracle dies is exactly a crisis: the first holder to redeem then exits at full price.
///         Rule: breaker and risk engine set (have code) but the breaker check reverts -> the market is marked down like a
///         triggered one (risk.stressLossBps). If the risk engine reverts too -> fallback haircut from the registry's own config:
///         min(10_000, shockBps + liquidityPenaltyBps). Unset breaker / risk (no code: K0 unit tests) keep full value as before.
///         Real stack; inherits K1 setUp, so the K1 flows also run here.
contract K2_FairExitFailClosedTest is K1_ProofVaultIntegrationTest {
    function _oracleDown(uint256 i) internal {
        vm.mockCallRevert(address(oracles[i]), abi.encodeWithSelector(IOracle.price.selector), "oracle down");
    }

    function test_oracleReverts_marketMarkedDown() public {
        _allocate(LOW, 400_000e6);
        uint256 stressBps = risk.stressLossBps(LOW); // read while healthy (does not depend on the oracle)
        assertGt(stressBps, 0);
        _oracleDown(0);
        vm.expectRevert();
        cb.check(LOW); // the breaker cannot judge the market any more
        uint256 expected = D - (400_000e6 * stressBps) / 10_000;
        assertApproxEqAbs(vault.totalAssets(), expected, 5, "unknown state is valued like a triggered market");
    }

    function test_oracleReverts_earlyLeaverSharesTheLoss() public {
        address early = makeAddr("earlyLeaver");
        usdc.mint(early, 100_000e6);
        vm.startPrank(early);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(100_000e6, early);
        vm.stopPrank();

        _allocate(LOW, 400_000e6);
        _oracleDown(0);

        uint256 shares = vault.balanceOf(early);
        vm.prank(early);
        uint256 got = vault.redeem(shares, early, early);
        assertLt(got, 100_000e6, "no full-price exit while the market cannot be valued");
    }

    function test_oracleAndRiskRevert_registryHaircut() public {
        _allocate(LOW, 400_000e6);
        _oracleDown(0);
        vm.mockCallRevert(address(risk), abi.encodeWithSelector(IRiskEngine.stressLossBps.selector), "risk down");
        MarketConfig memory c = reg.marketConfig(LOW);
        uint256 haircut = uint256(c.shockBps) + c.liquidityPenaltyBps; // 500 + 1000 for LOW
        uint256 expected = D - (400_000e6 * haircut) / 10_000;
        assertApproxEqAbs(vault.totalAssets(), expected, 5, "fallback haircut from the registry config");
    }

    function test_healthyMarkets_unchanged() public {
        _allocate(LOW, 400_000e6);
        _allocate(MID, 50_000e6);
        _oracleDown(1); // only MID's oracle dies
        uint256 midHaircut = (50_000e6 * risk.stressLossBps(MID)) / 10_000;
        assertApproxEqAbs(vault.totalAssets(), D - midHaircut, 5, "LOW stays at full value");
    }

    function test_totalAssets_neverReverts_whenOracleDown() public {
        _allocate(LOW, 400_000e6);
        _oracleDown(0);
        vault.totalAssets(); // must not revert: deposits / withdrawals keep working
        vault.maxWithdraw(inst);
    }

    function test_allocate_intoDeadOracleMarket_refused() public {
        _oracleDown(0);
        vm.prank(alloc);
        vm.expectRevert(); // breaker.check reverts inside allocate: fail closed, no money goes in
        vault.allocate(LOW, 1e6);
    }
}
