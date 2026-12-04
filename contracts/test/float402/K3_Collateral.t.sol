// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {LossyVault} from "./K1_Crisis.t.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {IFloat402Collateral, IFloat402PoolCoverage} from "../../src/float402/IFloat402Collateral.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {Float402ReceivablePool} from "../../src/float402/Float402ReceivablePool.sol";

/// @notice Card K-02: LP protection / collateralized credit. Real Float402Treasury + Float402ReceivablePool, LossyVault for
///         both vaults. The "tight" fixture is built so the 110% coverage rule can actually bind:
///           company funds 10,000; three receivables 4,000 + 4,000 + 1,500 -> E = 9,500, free = 500 (5.3% of E).
///           Sweeping s into the vault gives C = 10,000 - s, V = s, CV = E - C = s - 500.
///           Coverage rule V*10_000 >= CV*11_000  <=>  s <= 5,500. So sweep(5,500) passes and sweep(5,500 + 1 wei) reverts.
///         Worked numbers used below (sweep 5,500: C = 4,500, V = 5,500, CV = 5,000):
///           5% vault loss  -> V = 5,225, rebalance pulls 2,750 (V = 2,475, CV = 2,250, ratio exactly 110%), TV = 9,725 >= E
///           20% vault loss -> V = 4,400, rebalance pulls all 4,400 (V < CV), TV = 8,900 < E = 9,500 (93.68% covered)
///           100% loss      -> V = 0, TV = 4,500 (47.37% covered)
contract K3_CollateralTest is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint128 constant CAP = 4_000e6;
    uint256 constant DAY0 = 20_000 days;
    uint256 constant H = DAY0 + 1 hours;
    uint32 constant TERMS = 30;
    uint16 constant HOLDBACK = 1_000;
    uint256 constant FUND = 10_000e6;
    uint256 constant LP_DEPOSIT = 10_000e6;
    uint256 constant WAD = 1e18;

    MockERC20 usdc;
    LossyVault tv;
    LossyVault pv;
    Float402Treasury t;
    IFloat402Credit c;
    IFloat402Collateral col;
    IFloat402Receivables rcv;
    Float402ReceivablePool p;
    IFloat402PoolCoverage pc;

    address cfo = makeAddr("cfo");
    address keeper = makeAddr("keeper");
    address poolAdmin = makeAddr("poolAdmin");
    address lp = makeAddr("lp");
    address lp2 = makeAddr("lp2");
    address company = makeAddr("company");
    address cashVendor = makeAddr("cashVendor");
    address netVendor = makeAddr("netVendor");
    address stranger = makeAddr("stranger");
    address agent;
    uint256 cashCum;
    uint256 netCum;
    uint256 idA;
    uint256 idB;
    uint256 idC;

    function setUp() public {
        vm.warp(H);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        tv = new LossyVault(usdc);
        pv = new LossyVault(usdc);
        t = new Float402Treasury(address(usdc), address(tv), cfo);
        c = IFloat402Credit(address(t));
        col = IFloat402Collateral(address(t));
        rcv = IFloat402Receivables(c.receivables());

        usdc.mint(company, FUND);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(FUND);
        vm.stopPrank();

        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(CAP, CAP, CAP, 7));
        t.setVendor(cashVendor, true);
        t.setAgentVendor(agent, cashVendor, true);
        t.setVendor(netVendor, true);
        t.setAgentVendor(agent, netVendor, true);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, HOLDBACK, 42));
        t.setRoles(keeper, address(0));
        vm.stopPrank();

        p = new Float402ReceivablePool(address(usdc), address(pv), poolAdmin);
        pc = IFloat402PoolCoverage(address(p));
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, 100_000e6);
        _lpDeposit(lp, LP_DEPOSIT);
        _lpDeposit(lp2, LP_DEPOSIT);
    }

    // ------------------------------------------------------------------ helpers

    function _lpDeposit(address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.startPrank(who);
        usdc.approve(address(p), type(uint256).max);
        p.deposit(amount, who);
        vm.stopPrank();
    }

    function _sign(address vendor, uint256 cumulative)
        internal
        view
        returns (IFloat402Treasury.Receipt memory r, bytes memory sig)
    {
        r = IFloat402Treasury.Receipt(
            agent, vendor, cumulative, keccak256(abi.encode(vendor, cumulative)), uint64(block.timestamp + 1 hours)
        );
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        sig = abi.encodePacked(rr, s, v);
    }

    function _redeem(address vendor, uint256 cumulative) internal returns (uint256) {
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _sign(vendor, cumulative);
        return t.redeem(r, sig);
    }

    function _receivable(uint256 amount) internal returns (uint256 id) {
        id = rcv.nextId();
        netCum += amount;
        _redeem(netVendor, netCum);
    }

    /// E = 9,500 (3 receivables on 3 consecutive days), all cash still in the float (V = 0).
    function _tight() internal {
        idA = _receivable(4_000e6);
        vm.warp(H + 1 days);
        idB = _receivable(4_000e6);
        vm.warp(H + 2 days);
        idC = _receivable(1_500e6);
        assertEq(t.encumbered(), 9_500e6);
        assertEq(t.floatBalance(), FUND);
    }

    function _sweep(uint256 amount) internal {
        vm.prank(keeper);
        t.sweep(amount);
    }

    /// tight fixture with the vault holding exactly the most the coverage rule allows (V = 5,500, C = 4,500, CV = 5,000)
    function _tightAtFloor() internal {
        _tight();
        _sweep(5_500e6);
        assertEq(col.collateralInVault(), 5_000e6);
        assertEq(t.vaultAssets(), 5_500e6);
    }

    function _lose(uint256 pct) internal {
        tv.lose(tv.totalAssets() * pct / 100);
    }

    function _sell(uint256 id) internal returns (uint256 advance) {
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), id);
        advance = p.sell(address(t), id, 0);
        vm.stopPrank();
    }

    function _due(uint256 id) internal view returns (uint64) {
        return rcv.receivable(id).dueAt;
    }

    function _healthy() internal view returns (bool) {
        uint256 cv = col.collateralInVault();
        return cv == 0 || t.vaultAssets() * 10_000 >= cv * 11_000;
    }

    function _sumBalances() internal view returns (uint256 s) {
        address[16] memory who = [
            company, cfo, keeper, poolAdmin, lp, lp2, cashVendor, netVendor, stranger, address(t), address(tv), address(pv),
            address(p), address(0xdead), address(rcv), agent
        ];
        for (uint256 i; i < who.length; i++) {
            s += usdc.balanceOf(who[i]);
        }
    }

    // ================================================================== 1. constants and views

    function test_k2_constant_floorIs110Percent() public view {
        assertEq(col.MIN_VAULT_COVERAGE_BPS(), 11_000);
    }

    function test_k2_collateralInVault_isEncumberedMinusCash_floorZero() public {
        assertEq(col.collateralInVault(), 0, "nothing encumbered");
        _tight();
        assertEq(col.collateralInVault(), 0, "cash 10,000 covers E 9,500");
        _sweep(5_000e6);
        assertEq(col.collateralInVault(), 4_500e6, "C 5,000, E 9,500");
        assertEq(col.vaultCoverageBps(), uint256(5_000e6) * 10_000 / 4_500e6);
    }

    function test_k2_vaultCoverageBps_maxWhenNoCollateralInVault() public {
        assertEq(col.vaultCoverageBps(), type(uint256).max);
        _tight();
        assertEq(col.vaultCoverageBps(), type(uint256).max);
    }

    // ================================================================== 2. sweep guard

    function test_k2_sweep_atExactFloor_allowed() public {
        _tight();
        _sweep(5_500e6);
        assertTrue(_healthy());
        assertEq(col.rebalanceNeeded(), 0, "exactly 110%: healthy");
        assertEq(col.vaultCoverageBps(), 11_000);
    }

    function test_k2_sweep_oneWeiOverFloor_revertsCollateralBuffer() public {
        _tight();
        vm.prank(keeper);
        vm.expectRevert(IFloat402Collateral.CollateralBuffer.selector);
        t.sweep(5_500e6 + 1);
        assertEq(t.vaultAssets(), 0, "nothing moved");
        assertEq(t.floatBalance(), FUND);
    }

    function test_k2_sweep_twoSteps_secondOneIsTheOneRefused() public {
        _tight();
        _sweep(3_000e6);
        _sweep(2_500e6); // total 5,500 = floor
        vm.prank(keeper);
        vm.expectRevert(IFloat402Collateral.CollateralBuffer.selector);
        t.sweep(1);
    }

    function test_k2_sweep_withoutReceivables_onlyFloatTargetRuleApplies() public {
        // E == 0: the collateral rule is silent, the old rule (cash >= floatTarget) still holds
        _sweep(FUND - CAP);
        assertEq(t.floatBalance(), CAP);
        vm.prank(keeper);
        vm.expectRevert(IFloat402Treasury.BelowFloatTarget.selector);
        t.sweep(1);
    }

    function test_k2_sweep_floatTargetErrorComesBeforeCollateralError() public {
        _tight();
        vm.prank(keeper);
        vm.expectRevert(IFloat402Treasury.BelowFloatTarget.selector);
        t.sweep(FUND - CAP + 1); // below floatTarget AND above the coverage floor: the old error wins
    }

    function test_k2_sweep_afterOwnerTopUp_allowsMore() public {
        _tight();
        _sweep(5_500e6);
        usdc.mint(company, 1_000e6);
        vm.prank(company);
        t.fund(1_000e6); // free 500 -> 1,500: C 5,500, V 5,500, CV 4,000
        _sweep(1_000e6); // C 4,500 (= floatTarget side ok), V 6,500, CV 5,000: 6,500 >= 5,500
        assertTrue(_healthy());
    }

    // ================================================================== 3. ownerWithdraw guard

    function test_k2_ownerWithdraw_thatBreaksCoverage_revertsCollateralBuffer() public {
        _tightAtFloor();
        assertEq(t.freeAssets(), 500e6);
        vm.prank(cfo);
        vm.expectRevert(IFloat402Collateral.CollateralBuffer.selector);
        t.ownerWithdraw(cfo, 100e6); // free is 500, but taking cash raises CV and the vault would be under 110%
        assertEq(usdc.balanceOf(cfo), 0);
    }

    function test_k2_ownerWithdraw_exceedsFreeStillWinsOverBuffer() public {
        _tightAtFloor();
        vm.prank(cfo);
        vm.expectRevert(IFloat402Treasury.ExceedsFree.selector);
        t.ownerWithdraw(cfo, 501e6);
    }

    function test_k2_ownerWithdraw_noVaultMoney_freeCashStillWithdrawable() public {
        _tight(); // V = 0: nothing sits in the vault, the rule is silent
        vm.prank(cfo);
        t.ownerWithdraw(cfo, 500e6);
        assertEq(usdc.balanceOf(cfo), 500e6);
        assertEq(t.freeAssets(), 0);
    }

    function test_k2_ownerWithdraw_afterTopUp_allowedUpToBuffer() public {
        _tightAtFloor();
        usdc.mint(company, 2_000e6);
        vm.prank(company);
        t.fund(2_000e6); // C 6,500, E 9,500: CV 3,000, V 5,500 -> 183%
        vm.prank(cfo);
        t.ownerWithdraw(cfo, 1_000e6); // C 5,500, CV 4,000, 5,500*10000 >= 4,000*11000 ok
        assertTrue(_healthy());
    }

    // ================================================================== 4. rebalance

    function test_k2_rebalance_healthy_isNoop_noEvent() public {
        _tightAtFloor();
        vm.recordLogs();
        vm.prank(stranger);
        assertEq(col.rebalance(), 0);
        assertEq(vm.getRecordedLogs().length, 0, "no event, no vault call");
        assertEq(t.vaultAssets(), 5_500e6);
    }

    function test_k2_rebalance_after5pctLoss_pullsExactAmount_restoresCoverage() public {
        _tightAtFloor();
        _lose(5);
        assertEq(t.vaultAssets(), 5_225e6);
        assertFalse(_healthy());
        assertEq(col.rebalanceNeeded(), 2_750e6, "ceil((5000*11000 - 5225*10000)/1000)");
        uint256 tvBefore = t.totalValue();
        vm.prank(stranger);
        uint256 pulled = col.rebalance();
        assertEq(pulled, 2_750e6);
        assertEq(t.floatBalance(), 4_500e6 + 2_750e6);
        assertApproxEqAbs(t.vaultAssets(), 2_475e6, 2);
        assertLe(col.rebalanceNeeded(), 100, "rule restored (a few wei of share rounding at most)");
        assertApproxEqAbs(t.totalValue(), tvBefore, 2, "cash moved, value conserved");
        assertEq(t.encumbered(), 9_500e6, "collateral promise untouched");
        assertGe(t.totalValue(), t.encumbered(), "still solvent");
    }

    function test_k2_rebalance_emitsEvent_withCaller() public {
        _tightAtFloor();
        _lose(5);
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Collateral.Rebalanced(stranger, 2_750e6);
        vm.prank(stranger);
        col.rebalance();
    }

    function test_k2_rebalance_stranger_moneyOnlyEntersTreasury() public {
        _tightAtFloor();
        _lose(5);
        uint256 usdcBefore = usdc.balanceOf(stranger);
        vm.prank(stranger);
        col.rebalance();
        assertEq(usdc.balanceOf(stranger), usdcBefore, "caller gets nothing");
        assertEq(tv.balanceOf(stranger), 0);
        assertEq(t.vaultShares(), tv.balanceOf(address(t)));
        assertEq(t.owner(), cfo, "no role change");
    }

    function test_k2_rebalance_isIdempotent() public {
        _tightAtFloor();
        _lose(5);
        col.rebalance();
        uint256 cash = t.floatBalance();
        assertLe(col.rebalance(), 100, "second call has (almost) nothing left to do");
        assertApproxEqAbs(t.floatBalance(), cash, 100);
    }

    function test_k2_rebalance_after20pctLoss_pullsEverythingLiquid_underwaterReported() public {
        _tightAtFloor();
        _lose(20);
        assertEq(t.vaultAssets(), 4_400e6);
        assertEq(col.rebalanceNeeded(), 4_400e6, "V < CV: the whole vault comes back");
        col.rebalance();
        assertEq(t.vaultAssets(), 0);
        assertEq(t.floatBalance(), 8_900e6);
        assertLt(t.totalValue(), t.encumbered(), "20% loss exceeds the 10% buffer: honest underwater");
        assertEq(t.freeAssets(), 0);
    }

    function test_k2_rebalance_after100pctLoss_nothingToPull_noRevert() public {
        _tightAtFloor();
        _lose(100);
        assertEq(t.vaultAssets(), 0);
        assertEq(col.rebalanceNeeded(), 0);
        assertEq(col.vaultCoverageBps(), 0);
        assertEq(col.rebalance(), 0);
        assertEq(t.totalValue(), 4_500e6);
    }

    function test_k2_rebalance_vaultIlliquid_pullsOnlyWhatIsLiquid_noRevert() public {
        _tightAtFloor();
        _lose(5);
        tv.setMaxLiquid(1_000e6);
        assertEq(col.rebalance(), 1_000e6, "partial pull");
        assertGt(col.rebalanceNeeded(), 0, "still needs more once the vault frees up");
        tv.setMaxLiquid(0);
        assertEq(col.rebalance(), 0, "fully illiquid: no revert, no pull");
        tv.setMaxLiquid(type(uint256).max);
        assertGt(col.rebalance(), 0);
        assertLe(col.rebalanceNeeded(), 100);
    }

    function test_k2_rebalance_beforeDueDate_lets_settleWorkWhileVaultIsFrozen() public {
        _tightAtFloor();
        _lose(5);
        col.rebalance(); // keeper acted before the freeze: cash 7,250
        tv.setMaxLiquid(0); // vault freezes
        vm.warp(_due(idA));
        assertEq(t.settle(idA), 4_000e6, "paid from cash, the frozen vault is not needed");
        assertEq(t.encumbered(), 5_500e6);
    }

    function test_k2_noRebalance_frozenVaultCanBlockSettle_documentsWhyKeeperMatters() public {
        _tightAtFloor();
        _lose(5);
        tv.setMaxLiquid(0); // frozen before anybody rebalanced
        vm.warp(_due(idB));
        t.settle(idA); // 4,500 cash covers the first 4,000
        vm.expectRevert(); // cash 500 < 4,000 and the vault is frozen
        t.settle(idB);
        assertTrue(rcv.exists(idB), "not lost, just late");
    }

    function test_k2_rebalance_pullsExactlyWhatTheViewPromised() public {
        _tightAtFloor();
        _lose(5);
        uint256 needed = col.rebalanceNeeded();
        uint256 pulled = col.rebalance();
        assertEq(pulled, needed);
    }

    // ================================================================== 5. available() never exceeds what pay-now can pay (D8)

    function test_k2_available_cappedByFreeAssets_whenEncumbered() public {
        _receivable(1_000e6); // E = 1,000
        vm.prank(cfo);
        t.ownerWithdraw(cfo, 8_900e6); // free was 9,000 -> 100; cash 1,100
        assertEq(t.floatBalance(), 1_100e6);
        assertEq(t.freeAssets(), 100e6);
        assertEq(t.available(agent, cashVendor), 100e6, "min(limits, float 1,100, free 100)");
    }

    function test_k2_available_equalsWhatARedeemCanActuallyPay_andOneMoreReverts() public {
        _receivable(1_000e6);
        vm.prank(cfo);
        t.ownerWithdraw(cfo, 8_900e6);
        uint256 a = t.available(agent, cashVendor);
        assertEq(a, 100e6);
        assertEq(_redeem(cashVendor, a), a, "available() is payable");
        assertEq(t.available(agent, cashVendor), 0);
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _sign(cashVendor, a + 1);
        vm.expectRevert(IFloat402Treasury.ExceedsFree.selector);
        t.redeem(r, sig);
    }

    function test_k2_available_withoutReceivables_stillFloatCapped() public view {
        assertEq(t.encumbered(), 0);
        assertEq(t.available(agent, cashVendor), CAP, "min(daily, hourly, perReceipt = 4,000, float 10,000)");
    }

    function test_k2_available_underwater_isZero_noRevert() public {
        _tightAtFloor();
        _lose(100); // TV 4,500 < E 9,500
        assertEq(t.freeAssets(), 0);
        assertEq(t.floatBalance(), 4_500e6);
        assertEq(t.available(agent, cashVendor), 0, "float exists but none of it is free");
    }

    function testFuzz_k2_available_neverExceedsWhatARedeemCanPay(uint256 withdraw_) public {
        _receivable(1_000e6);
        withdraw_ = bound(withdraw_, 0, t.freeAssets());
        if (withdraw_ != 0) {
            vm.prank(cfo);
            t.ownerWithdraw(cfo, withdraw_);
        }
        uint256 a = t.available(agent, cashVendor);
        assertLe(a, t.floatBalance());
        assertLe(a, t.freeAssets());
        if (a != 0) assertEq(_redeem(cashVendor, a), a, "never promises more than pay-now delivers");
    }

    // ================================================================== 6. pool write-down (D6, D7)

    /// pool bought receivable A (face 4,000, entitled 3,600) before any trouble; returns baseline NAV
    function _poolHoldsA() internal returns (uint256 advance, uint256 baselineNav) {
        advance = _sell(idA);
        baselineNav = p.totalAssets();
        assertEq(baselineNav, 2 * LP_DEPOSIT, "bought at accrued value: NAV unchanged by the sale itself");
    }

    function test_k2_pool_coverageView_healthyAndEmptyTreasury() public {
        assertEq(pc.treasuryCoverage(address(t)), WAD, "E == 0: no division by zero");
        _tightAtFloor();
        assertEq(pc.treasuryCoverage(address(t)), WAD, "TV 10,000 >= E 9,500");
    }

    function test_k2_pool_nav_notWrittenDown_whenTreasuryStillCovered() public {
        _tightAtFloor();
        (, uint256 baseline) = _poolHoldsA();
        _lose(5); // TV 9,725 >= E 9,500
        assertEq(pc.treasuryCoverage(address(t)), WAD);
        assertEq(p.totalAssets(), baseline);
        col.rebalance();
        assertEq(p.totalAssets(), baseline, "after the 5% loss + rebalance the LP lost nothing");
    }

    function test_k2_pool_nav_writtenDownProRata_whenUnderwater() public {
        _tightAtFloor();
        (uint256 advance, uint256 baseline) = _poolHoldsA();
        _lose(20); // TV 8,900 < E 9,500
        uint256 cov = pc.treasuryCoverage(address(t));
        assertEq(cov, Math.mulDiv(8_900e6, WAD, 9_500e6));
        assertGt(cov, 0.93e18);
        assertLt(cov, 0.94e18);
        uint256 expected = usdc.balanceOf(address(p)) + Math.mulDiv(advance, cov, WAD);
        assertApproxEqAbs(p.totalAssets(), expected, 2);
        assertLt(p.totalAssets(), baseline, "NAV reflects what the treasury can cover");
    }

    function test_k2_pool_nav_writtenDown_totalLoss_floorsAtCashOnly() public {
        _tightAtFloor();
        (uint256 advance,) = _poolHoldsA();
        _lose(100);
        uint256 cov = pc.treasuryCoverage(address(t));
        assertEq(cov, Math.mulDiv(4_500e6, WAD, 9_500e6));
        assertApproxEqAbs(p.totalAssets(), usdc.balanceOf(address(p)) + Math.mulDiv(advance, cov, WAD), 2);
    }

    function test_k2_pool_nav_isMarkToMarket_recoversAfterTopUp() public {
        _tightAtFloor();
        (, uint256 baseline) = _poolHoldsA();
        _lose(20);
        assertLt(p.totalAssets(), baseline);
        usdc.mint(company, 600e6);
        vm.prank(company);
        t.fund(600e6); // TV 9,500 = E
        assertEq(pc.treasuryCoverage(address(t)), WAD);
        assertEq(p.totalAssets(), baseline, "write-down reverses when the treasury is whole again");
    }

    function test_k2_pool_noFirstExitAdvantage_samePricePerShareForBothLPs() public {
        _tightAtFloor();
        _poolHoldsA();
        _lose(20);
        uint256 shares = 1_000e6;
        uint256 quoted = p.previewRedeem(shares);
        assertLt(quoted, shares - 5e6, "share price is below 1.00 after the write-down");
        vm.prank(lp);
        uint256 out1 = p.redeem(shares, lp, lp);
        vm.prank(lp2);
        uint256 out2 = p.redeem(shares, lp2, lp2);
        assertEq(out1, quoted);
        assertApproxEqAbs(out1, out2, 2, "first and second exit get the same value per share");
        assertEq(usdc.balanceOf(lp), out1);
    }

    function test_k2_pool_exitOrderDoesNotMatter_snapshotBothOrders() public {
        _tightAtFloor();
        _poolHoldsA();
        _lose(20);
        uint256 snap = vm.snapshotState();
        vm.prank(lp);
        uint256 a1 = p.redeem(2_000e6, lp, lp);
        vm.prank(lp2);
        uint256 a2 = p.redeem(2_000e6, lp2, lp2);
        vm.revertToState(snap);
        vm.prank(lp2);
        uint256 b2 = p.redeem(2_000e6, lp2, lp2);
        vm.prank(lp);
        uint256 b1 = p.redeem(2_000e6, lp, lp);
        assertApproxEqAbs(a1, b1, 2);
        assertApproxEqAbs(a2, b2, 2);
        assertApproxEqAbs(a1, a2, 2);
    }

    function test_k2_pool_exitBeforeLoss_getsFullValue_exitAfterGetsWrittenDown() public {
        // honest boundary: an LP who leaves BEFORE the loss happens is whole; the write-down is visible from the block of the loss
        _tightAtFloor();
        _poolHoldsA();
        uint256 whole = p.previewRedeem(1_000e6);
        assertEq(whole, 1_000e6);
        _lose(20);
        assertLt(p.previewRedeem(1_000e6), whole, "no LP can still cash out at the old price once the loss exists");
    }

    function test_k2_pool_newDepositAfterWriteDown_buysAtWrittenDownPrice_noDilution() public {
        _tightAtFloor();
        _poolHoldsA();
        _lose(20);
        uint256 navBefore = p.totalAssets();
        uint256 supplyBefore = p.totalSupply();
        address newLp = makeAddr("newLp");
        _lpDeposit(newLp, 1_000e6);
        assertApproxEqAbs(p.convertToAssets(p.balanceOf(newLp)), 1_000e6, 3);
        assertApproxEqAbs(p.totalAssets(), navBefore + 1_000e6, 3);
        assertGt(p.balanceOf(newLp), 1_000e6, "more shares per dollar than at par");
        assertApproxEqAbs(p.totalSupply(), supplyBefore + p.balanceOf(newLp), 0);
    }

    function test_k2_pool_sellStillRefused_whenTreasuryUnderwater() public {
        _tightAtFloor();
        _lose(20);
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), idB);
        vm.expectRevert(bytes4(keccak256("TreasuryUnderwater()")));
        p.sell(address(t), idB, 0);
        vm.stopPrank();
    }

    function test_k2_pool_views_neverRevert_atEveryLossLevel() public {
        uint16[5] memory pcts = [uint16(0), 5, 20, 50, 100];
        for (uint256 i; i < pcts.length; i++) {
            setUp();
            vm.warp(H);
            netCum = 0;
            _tightAtFloor();
            _sell(idA);
            _lose(pcts[i]);
            p.totalAssets();
            p.liquidAssets();
            p.maxWithdraw(lp);
            p.maxRedeem(lp);
            p.previewRedeem(1e6);
            p.previewDeposit(1e6);
            p.convertToAssets(1e6);
            p.convertToShares(1e6);
            pc.treasuryCoverage(address(t));
            t.freeAssets();
            t.totalValue();
            t.available(agent, cashVendor);
            col.collateralInVault();
            col.vaultCoverageBps();
            col.rebalanceNeeded();
        }
    }

    function test_k2_treasuryViews_neverRevert_freshTreasury() public view {
        assertEq(col.collateralInVault(), 0);
        assertEq(col.rebalanceNeeded(), 0);
        assertEq(pc.treasuryCoverage(address(t)), WAD);
        assertEq(p.totalAssets(), 2 * LP_DEPOSIT);
    }

    // ================================================================== 7. end to end and conservation

    function test_k2_e2e_5pctLoss_keeperRebalances_vendorAndLpAreMadeWhole() public {
        _tightAtFloor();
        uint256 advance = _sell(idA);
        _lose(5);
        vm.prank(stranger);
        col.rebalance(); // anybody can be the keeper
        tv.setMaxLiquid(0); // the vault then freezes completely
        vm.warp(_due(idA));
        uint256 poolCashBefore = usdc.balanceOf(address(p));
        uint256 received = p.collect(address(t), idA);
        assertEq(received, 4_000e6, "payer pays the full face from collateral cash");
        assertEq(usdc.balanceOf(address(p)) - poolCashBefore, 3_600e6, "LP gets its entitled 90%");
        assertEq(usdc.balanceOf(netVendor) - advance, 400e6, "vendor gets the holdback back");
        assertEq(p.openPositions(), 0);
        assertGe(p.totalAssets(), 2 * LP_DEPOSIT, "LPs earned the discount, lost nothing");
    }

    function test_k2_conservation_noMintNoBurn_throughLossRebalanceSaleCollect() public {
        uint256 supply = usdc.totalSupply();
        assertEq(_sumBalances(), supply);
        _tightAtFloor();
        uint256 advance = _sell(idA);
        assertGt(advance, 0);
        _lose(5);
        col.rebalance();
        vm.warp(_due(idA));
        p.collect(address(t), idA);
        vm.warp(_due(idB));
        t.settle(idB);
        assertEq(usdc.totalSupply(), supply);
        assertEq(_sumBalances(), supply, "every wei is still somewhere; nothing minted or burned");
    }

    // ================================================================== 8. fuzz: the rule survives any sweep and any loss

    function testFuzz_k2_sweepAndLoss_rebalanceAlwaysRestoresCoverage(uint256 sweepAmt, uint256 lossPct) public {
        _tight();
        sweepAmt = bound(sweepAmt, 0, FUND);
        lossPct = bound(lossPct, 0, 100);
        vm.prank(keeper);
        try t.sweep(sweepAmt) {
            assertTrue(_healthy(), "a successful sweep never leaves the rule broken");
        } catch (bytes memory err) {
            bytes4 sel = bytes4(err);
            assertTrue(
                sel == IFloat402Treasury.BelowFloatTarget.selector || sel == IFloat402Collateral.CollateralBuffer.selector,
                "only the two documented reasons"
            );
        }
        uint256 tvBefore = t.totalValue();
        _lose(lossPct);
        col.rebalance();
        if (t.vaultAssets() != 0) {
            assertLe(col.rebalanceNeeded(), 200, "rule restored after one rebalance");
        }
        assertLe(t.totalValue(), tvBefore + 1);
        assertEq(t.encumbered(), 9_500e6);
    }
}
