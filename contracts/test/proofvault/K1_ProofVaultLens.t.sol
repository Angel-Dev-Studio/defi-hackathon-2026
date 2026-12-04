// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ProofVaultLens} from "../../src/proofvault/ProofVaultLens.sol";
import {MarketView, VaultView} from "../../src/proofvault/IProofVaultLens.sol";
import "../../src/proofvault/ProofVaultTypes.sol";
import {
    MockPolicyRegistry,
    MockMarketAdapter,
    MockRiskEngine,
    MockVaultForBreaker,
    MockBreakerView
} from "./mocks/MockProofVaultDeps.sol";

/// @notice Layer 1 · card G1-04 · catalog K08. Real lens over mocks.
contract K1_ProofVaultLensTest is Test {
    MockPolicyRegistry reg;
    MockMarketAdapter adapter;
    MockRiskEngine risk;
    MockVaultForBreaker vault;
    MockBreakerView cb;
    ProofVaultLens lens;
    bytes32 constant M1 = keccak256("low");
    bytes32 constant M2 = keccak256("mid");

    function setUp() public {
        reg = new MockPolicyRegistry(address(this));
        adapter = new MockMarketAdapter(makeAddr("usdc"));
        risk = new MockRiskEngine();
        vault = new MockVaultForBreaker();
        cb = new MockBreakerView();
        lens = new ProofVaultLens(address(vault), address(reg), address(adapter), address(risk), address(cb));
        reg.setPolicy(Policy(2000, 300, 2000, 9000));
        reg.approveMarket(M1, 5000, 500, 1000);
        reg.approveMarket(M2, 3000, 1500, 2000);
    }

    function test_vaultView() public {
        vault.setBalances(1_000_000e6, 990_000e6, 250_000e6);
        risk.setLossAfter(20_000e6);
        VaultView memory v = lens.vaultView();
        assertEq(v.totalAssets, 1_000_000e6);
        assertEq(v.totalSupply, 990_000e6);
        assertEq(v.idle, 250_000e6);
        assertEq(v.reserveBps, 2500);
        assertEq(v.minReserveBps, 2000);
        assertEq(v.stressBudgetBps, 300);
        assertEq(v.portfolioStressBps, 200);
    }

    function test_vaultView_emptyVault() public view {
        VaultView memory v = lens.vaultView();
        assertEq(v.reserveBps, 0);
        assertEq(v.portfolioStressBps, 0);
    }

    function test_marketView_and_allMarkets() public {
        adapter.setAssetsIn(M2, 50_000e6);
        adapter.setLiquidity(M2, 700_000e6);
        adapter.setUtilization(M2, 5000);
        adapter.setPrice(M2, 9e24);
        risk.set(M2, 2500, 1200, 1200);
        cb.set(M2, 10e24, TripCause.None);
        reg.pauseMarket(M1, TripCause.PriceDrop);

        MarketView memory m = lens.marketView(M2);
        assertEq(m.marketId, M2);
        assertTrue(m.approved && !m.paused);
        assertEq(m.allocated, 50_000e6);
        assertEq(m.policyCapBps, 3000);
        assertEq(m.stressLossBps, 2500);
        assertEq(m.stressCapBps, 1200);
        assertEq(m.effectiveCapBps, 1200);
        assertEq(m.utilizationBps, 5000);
        assertEq(m.availableLiquidity, 700_000e6);
        assertEq(m.price, 9e24);
        assertEq(m.refPrice, 10e24);

        MarketView[] memory all = lens.allMarkets();
        assertEq(all.length, 2);
        assertEq(all[0].marketId, M1);
        assertTrue(all[0].paused);
        assertEq(all[1].marketId, M2);
    }
}
