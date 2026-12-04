// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {RiskEngine} from "../../src/proofvault/RiskEngine.sol";
import "../../src/proofvault/ProofVaultTypes.sol";
import {MockPolicyRegistry, MockMarketAdapter} from "./mocks/MockProofVaultDeps.sol";

/// @notice Layer 1 · card G1-02 · catalog K05. Real RiskEngine over mock registry / adapter.
///         Example market set (K05): budget 300 bps; low 5000/500/1000, mid 3000/1500/2000, high 1500/3000/3000.
contract K1_RiskEngineTest is Test {
    MockPolicyRegistry reg;
    MockMarketAdapter adapter;
    RiskEngine risk;
    bytes32 constant LOW = keccak256("low");
    bytes32 constant MID = keccak256("mid");
    bytes32 constant HIGH = keccak256("high");

    function setUp() public {
        reg = new MockPolicyRegistry(address(this));
        adapter = new MockMarketAdapter(makeAddr("usdc"));
        risk = new RiskEngine(address(reg), address(adapter));
        reg.setPolicy(Policy(2000, 300, 2000, 9000));
        reg.approveMarket(LOW, 5000, 500, 1000);
        reg.approveMarket(MID, 3000, 1500, 2000);
        reg.approveMarket(HIGH, 1500, 3000, 3000);
    }

    function test_stressLoss_formula() public {
        assertEq(risk.stressLossBps(LOW), 500); // utilization 0
        adapter.setUtilization(LOW, 5000);
        assertEq(risk.stressLossBps(LOW), 1000); // 500 + 1000 * 50%
        adapter.setUtilization(MID, 5000);
        assertEq(risk.stressLossBps(MID), 2500); // 1500 + 2000 * 50%
        reg.setMarketRisk(HIGH, 9000, 5000);
        adapter.setUtilization(HIGH, 10_000);
        assertEq(risk.stressLossBps(HIGH), 10_000); // capped at 100%
    }

    function test_stressCap_fromBudget() public {
        assertEq(risk.stressCapBps(LOW), 6000); // 300 * 1e4 / 500
        assertEq(risk.stressCapBps(MID), 2000); // 300 * 1e4 / 1500
        assertEq(risk.stressCapBps(HIGH), 1000); // 300 * 1e4 / 3000
        reg.setMarketRisk(LOW, 0, 0);
        assertEq(risk.stressCapBps(LOW), 10_000); // no stressed loss -> no stress limit
        reg.setPolicy(Policy(2000, 10_000, 2000, 9000));
        assertEq(risk.stressCapBps(MID), 10_000); // never above 100%
    }

    function test_effectiveCap_isMinOfPolicyAndStress() public view {
        assertEq(risk.effectiveCapBps(LOW), 5000); // policy binds
        assertEq(risk.effectiveCapBps(MID), 2000); // stress binds
        assertEq(risk.effectiveCapBps(HIGH), 1000); // stress binds
    }

    function test_dynamicCap_shrinksWithUtilization() public {
        assertEq(risk.effectiveCapBps(MID), 2000);
        adapter.setUtilization(MID, 5000);
        assertEq(risk.effectiveCapBps(MID), 1200); // 300 * 1e4 / 2500
        adapter.setUtilization(LOW, 8000);
        assertEq(risk.effectiveCapBps(LOW), 2307); // 300 * 1e4 / 1300, rounded down
    }

    function test_dynamicCap_shrinksWithStressBudget() public {
        reg.setPolicy(Policy(2000, 150, 2000, 9000));
        assertEq(risk.effectiveCapBps(LOW), 3000);
        assertEq(risk.effectiveCapBps(MID), 1000);
    }

    function test_effectiveCap_zeroWhenUnapprovedOrPaused() public {
        assertEq(risk.effectiveCapBps(keccak256("unknown")), 0);
        reg.pauseMarket(LOW, TripCause.PriceDrop);
        assertEq(risk.effectiveCapBps(LOW), 0);
        reg.revokeMarket(MID);
        assertEq(risk.effectiveCapBps(MID), 0);
    }

    function test_stressLossAfter_sumsPortfolio() public {
        adapter.setAssetsIn(LOW, 400_000e6);
        adapter.setAssetsIn(MID, 50_000e6);
        assertEq(risk.stressLossAfter(bytes32(0), 0), 27_500e6); // 400k*5% + 50k*15%
        assertEq(risk.stressLossAfter(MID, 50_000e6), 35_000e6); // 400k*5% + 100k*15%
        assertEq(risk.stressLossAfter(HIGH, 100_000e6), 57_500e6); // + 100k*30%
    }
}
