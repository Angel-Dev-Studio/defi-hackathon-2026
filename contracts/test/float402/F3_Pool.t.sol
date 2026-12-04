// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {IFloat402Settlement} from "../../src/float402/IFloat402Settlement.sol";
import {IFloat402ReceivablePool} from "../../src/float402/IFloat402ReceivablePool.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {Float402ReceivablePool} from "../../src/float402/Float402ReceivablePool.sol";

/// @dev Test-only hostile "treasury" that is also its own receivables token (the pool owner allow-listed it by mistake).
///      mode 1: re-enters pool.sell from transferFrom; mode 2: re-enters pool.collect from settle. Without nonReentrant the
///      inner call would succeed (sell) or corrupt the books (collect).
contract ReentrantTreasury {
    IFloat402ReceivablePool public pool;
    uint8 public mode;
    bool private _entered;
    uint64 private immutable _dueAt;
    mapping(uint256 => address) public ownerOf;

    constructor(uint64 dueAt_) {
        _dueAt = dueAt_;
    }

    function arm(IFloat402ReceivablePool p, uint8 m) external {
        pool = p;
        mode = m;
    }

    function give(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function receivables() external view returns (address) {
        return address(this);
    }

    function exists(uint256 id) external view returns (bool) {
        return ownerOf[id] != address(0);
    }

    function receivable(uint256) external view returns (IFloat402Receivables.Receivable memory r) {
        r.vendor = address(this);
        r.amount = 10e6;
        r.createdAt = uint64(block.timestamp);
        r.dueAt = _dueAt;
        r.holdbackBps = 1_000;
    }

    function vendorStats(address) external pure returns (IFloat402Credit.VendorStats memory s) {}

    function encumbered() external pure returns (uint256) {
        return 0;
    }

    function totalValue() external pure returns (uint256) {
        return 0;
    }

    function settledPaid(uint256) external pure returns (uint256) {
        return 0;
    }

    function transferFrom(address, address to, uint256 id) external {
        ownerOf[id] = to;
        if (mode == 1 && !_entered) {
            _entered = true;
            pool.sell(address(this), id + 1, 0);
        }
    }

    function settle(uint256 id) external returns (uint256) {
        if (mode == 2 && !_entered) {
            _entered = true;
            pool.collect(address(this), id);
        }
        return 0;
    }
}

/// @notice Float402 receivable pool · card F-03 · catalog F3. Test-first (written by the chief before the code).
///         Story: a vendor that gave the company 30-day terms does not wait 30 days. It sells the receivable token to the pool
///         and is paid the same second. Liquidity providers finance only the part the payer cannot dispute (the holdback stays
///         with the vendor and comes back at settlement if unused), so the LP carries no dispute risk; the pool's idle cash
///         earns ProofVault yield, the same vault the company's float sits in. Integration test: real treasury, real pool.
contract F3_PoolTest is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days;
    uint32 constant TERMS = 30;
    uint16 constant HOLDBACK = 1_000; // 10%
    uint256 constant LP_DEPOSIT = 5_000e6;
    // 10 USDC receivable, 30 days, new vendor: entitled 9, rate 800 + 500 = 1300 bps
    uint256 constant ENTITLED_10 = 9e6;
    uint256 constant DISCOUNT_10 = 96_164; // 9e6 * 1300 * 30 / 3_650_000 = 96_164.38 -> floor
    uint256 constant ADVANCE_10 = 8_903_836;

    MockERC20 usdc;
    TestVault tVault; // the company's ProofVault
    TestVault pv; // the pool's ProofVault
    MockAggregator feed;
    Float402Treasury t;
    IFloat402Credit c;
    IFloat402Receivables rcv;
    Float402ReceivablePool p;

    address cfo = makeAddr("cfo");
    address tOperator = makeAddr("treasuryKeeper");
    address poolAdmin = makeAddr("poolAdmin");
    address poolOp = makeAddr("poolKeeper");
    address lp = makeAddr("lp");
    address company = makeAddr("company");
    address netVendor = makeAddr("netVendor");
    address stranger = makeAddr("stranger");
    address agent;
    uint256 netCumulative;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        tVault = new TestVault(usdc);
        pv = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        t = new Float402Treasury(address(usdc), address(tVault), cfo);
        c = IFloat402Credit(address(t));
        rcv = IFloat402Receivables(c.receivables());

        usdc.mint(company, 10_000e6);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(10_000e6);
        vm.stopPrank();

        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setVendor(netVendor, true);
        t.setAgentVendor(agent, netVendor, true);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, HOLDBACK, 42));
        t.setRoles(tOperator, address(0));
        t.setPriceGate(address(feed), 200, 1 days);
        vm.stopPrank();

        p = new Float402ReceivablePool(address(usdc), address(pv), poolAdmin);
        vm.startPrank(poolAdmin);
        p.setOperator(poolOp);
        p.setTreasury(address(t), true, 1_000e6);
        vm.stopPrank();

        usdc.mint(lp, LP_DEPOSIT);
        vm.startPrank(lp);
        usdc.approve(address(p), type(uint256).max);
        p.deposit(LP_DEPOSIT, lp);
        vm.stopPrank();
    }

    // ---- helpers

    function _redeem(uint256 cumulative) internal {
        IFloat402Treasury.Receipt memory r = IFloat402Treasury.Receipt(
            agent, netVendor, cumulative, keccak256(abi.encode(cumulative)), uint64(block.timestamp + 1 hours)
        );
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        t.redeem(r, abi.encodePacked(rr, s, v));
    }

    function _receivable(uint256 amount) internal returns (uint256 id) {
        id = rcv.nextId();
        netCumulative += amount;
        _redeem(netCumulative);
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

    function _cash() internal view returns (uint256) {
        return usdc.balanceOf(address(p));
    }

    /// @dev n clean (or, if disputeFirst, first one disputed) settlements so the vendor gets a track record
    function _trackRecord(uint256 n, bool disputeFirst) internal {
        uint256 first = rcv.nextId();
        for (uint256 i; i < n; i++) _receivable(1e6);
        if (disputeFirst) {
            vm.prank(cfo);
            c.dispute(first, 1);
        }
        vm.warp(_due(first));
        for (uint256 i; i < n; i++) c.settle(first + i);
        feed.set(1e8, block.timestamp); // keep the price gate fresh for later receipts
    }

    // ---- wiring and admin

    function test_constructor_wiring() public view {
        assertEq(p.asset(), address(usdc));
        assertEq(p.proofVault(), address(pv));
        assertEq(p.owner(), poolAdmin);
        assertEq(p.operator(), poolOp);
        assertEq(p.name(), "Float402 Receivable Pool");
        assertEq(p.symbol(), "f402LP");
        assertEq(p.baseRateBps(), 800);
        assertEq(p.maxTenorDays(), 90);
        assertEq(p.MAX_OPEN(), 50);
        assertTrue(p.treasuryAllowed(address(t)));
        assertEq(p.maxExposure(address(t)), 1_000e6);
        assertEq(p.totalAssets(), LP_DEPOSIT);
        assertEq(p.balanceOf(lp), LP_DEPOSIT);
    }

    function test_constructor_invalid_reverts() public {
        MockERC20 other = new MockERC20("Other", "OTH", 6);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        new Float402ReceivablePool(address(other), address(pv), poolAdmin);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        new Float402ReceivablePool(address(usdc), address(pv), address(0));
    }

    function test_admin_ownerOnly() public {
        vm.startPrank(stranger);
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        p.setOperator(stranger);
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        p.setTreasury(stranger, true, 1);
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        p.setParams(100, 30);
        vm.stopPrank();
    }

    function test_setParams_validation_andEvents() public {
        vm.startPrank(poolAdmin);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        p.setParams(5_001, 30);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        p.setParams(100, 0);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        p.setParams(100, 366);
        vm.expectEmit(false, false, false, true, address(p));
        emit IFloat402ReceivablePool.ParamsSet(5_000, 365);
        p.setParams(5_000, 365);
        vm.expectEmit(true, false, false, true, address(p));
        emit IFloat402ReceivablePool.TreasurySet(stranger, true, 7);
        p.setTreasury(stranger, true, 7);
        vm.stopPrank();
    }

    // ---- pricing

    function test_riskPremium_newVendor() public view {
        assertEq(p.riskPremiumBps(address(t), netVendor), 500);
    }

    function test_riskPremium_fallsWithCleanHistory() public {
        _trackRecord(3, false);
        assertEq(p.riskPremiumBps(address(t), netVendor), 350);
    }

    function test_riskPremium_zeroAfterTenClean() public {
        _trackRecord(10, false);
        assertEq(p.riskPremiumBps(address(t), netVendor), 0);
        _trackRecord(2, false); // 12 clean: the history term floors at 0, it never underflows
        assertEq(p.riskPremiumBps(address(t), netVendor), 0);
    }

    function test_riskPremium_risesWithDisputes() public {
        _trackRecord(2, true); // settled 2, disputed 1
        assertEq(p.riskPremiumBps(address(t), netVendor), 400 + uint256(2_000) / 3);
    }

    function test_quote_tenUsdc_thirtyDays() public {
        uint256 id = _receivable(10e6);
        (uint256 advance, uint256 entitled, uint256 discount, uint256 room) = p.quote(address(t), id);
        assertEq(room, 1e6);
        assertEq(entitled, ENTITLED_10);
        assertEq(discount, DISCOUNT_10);
        assertEq(advance, ADVANCE_10);
    }

    function test_quote_daysRoundUp() public {
        uint256 id = _receivable(10e6);
        vm.warp(_due(id) - 1 days - 1);
        (,, uint256 discount,) = p.quote(address(t), id);
        assertEq(discount, ENTITLED_10 * 1_300 * 2 / 3_650_000);
        vm.warp(_due(id) - 1 days);
        (,, discount,) = p.quote(address(t), id);
        assertEq(discount, ENTITLED_10 * 1_300 * 1 / 3_650_000);
    }

    function test_quote_afterDispute_shrinksRoomNotEntitled() public {
        uint256 id = _receivable(10e6);
        vm.prank(cfo);
        c.dispute(id, 4e5);
        (, uint256 entitled,, uint256 room) = p.quote(address(t), id);
        assertEq(room, 6e5);
        assertEq(entitled, ENTITLED_10, "disputes come out of the holdback, never out of the financed part");
    }

    function test_quote_unknownOrDue_reverts() public {
        vm.expectRevert(IFloat402ReceivablePool.UnknownReceivable.selector);
        p.quote(address(t), 99);
        uint256 id = _receivable(10e6);
        vm.warp(_due(id));
        vm.expectRevert(IFloat402ReceivablePool.AlreadyDue.selector);
        p.quote(address(t), id);
    }

    // ---- sell

    function test_sell_paysAdvanceSameTransaction() public {
        uint256 id = _receivable(10e6);
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), id);
        vm.expectEmit(true, true, true, true, address(p));
        emit IFloat402ReceivablePool.Bought(address(t), id, netVendor, 10e6, ENTITLED_10, ADVANCE_10);
        uint256 advance = p.sell(address(t), id, ADVANCE_10);
        vm.stopPrank();

        assertEq(advance, ADVANCE_10);
        assertEq(usdc.balanceOf(netVendor), ADVANCE_10);
        assertEq(IERC721(address(rcv)).ownerOf(id), address(p));
        assertEq(_cash(), LP_DEPOSIT - ADVANCE_10);
        assertEq(p.exposure(address(t)), ENTITLED_10);
        assertEq(p.openPositions(), 1);
        IFloat402ReceivablePool.Position memory pos = p.position(address(t), id);
        assertEq(pos.seller, netVendor);
        assertEq(pos.face, 10e6);
        assertEq(pos.entitled, ENTITLED_10);
        assertEq(pos.advance, ADVANCE_10);
        assertEq(pos.boughtAt, uint64(block.timestamp));
        assertEq(pos.dueAt, _due(id));
        assertEq(p.totalAssets(), LP_DEPOSIT, "no instant gain: the discount accrues over time");
    }

    function test_sell_slippage_reverts() public {
        uint256 id = _receivable(10e6);
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), id);
        vm.expectRevert(IFloat402ReceivablePool.SlippageExceeded.selector);
        p.sell(address(t), id, ADVANCE_10 + 1);
        vm.stopPrank();
    }

    function test_sell_treasuryNotAllowed_reverts() public {
        uint256 id = _receivable(10e6);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), false, 1_000e6);
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.TreasuryNotAllowed.selector);
        p.sell(address(t), id, 0);
    }

    function test_sell_unknownReceivable_reverts() public {
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.UnknownReceivable.selector);
        p.sell(address(t), 99, 0);
    }

    function test_sell_notTokenOwner_reverts() public {
        uint256 id = _receivable(10e6);
        vm.prank(stranger);
        vm.expectRevert(IFloat402ReceivablePool.NotTokenOwner.selector);
        p.sell(address(t), id, 0);
    }

    function test_sell_alreadyDue_reverts() public {
        uint256 id = _receivable(10e6);
        vm.warp(_due(id));
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.AlreadyDue.selector);
        p.sell(address(t), id, 0);
    }

    function test_sell_tenorTooLong_reverts() public {
        uint256 id = _receivable(10e6);
        vm.prank(poolAdmin);
        p.setParams(800, 29);
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.TenorTooLong.selector);
        p.sell(address(t), id, 0);
        vm.prank(poolAdmin);
        p.setParams(800, 30); // a 30-day receivable at exactly the max tenor is allowed
        _sell(id);
        assertEq(p.openPositions(), 1);
    }

    function test_sell_treasuryUnderwater_reverts() public {
        uint256 id = _receivable(10e6);
        vm.prank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 7)); // floatTarget 0
        vm.prank(tOperator);
        t.sweep(10_000e6);
        deal(address(usdc), address(tVault), 5e6); // the company's vault lost almost everything
        assertLt(t.totalValue(), t.encumbered());
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.TreasuryUnderwater.selector);
        p.sell(address(t), id, 0);
    }

    function test_sell_exposureCap_reverts() public {
        uint256 id = _receivable(10e6);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, ENTITLED_10 - 1);
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.ExposureExceeded.selector);
        p.sell(address(t), id, 0);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, ENTITLED_10); // exactly at the cap is allowed
        _sell(id);
        assertEq(p.exposure(address(t)), ENTITLED_10);
    }

    function test_sell_insufficientLiquidity_reverts() public {
        vm.startPrank(lp);
        p.withdraw(LP_DEPOSIT - 1e6, lp, lp); // 1 USDC left
        vm.stopPrank();
        uint256 id = _receivable(10e6);
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.InsufficientLiquidity.selector);
        p.sell(address(t), id, 0);
    }

    function test_sell_unparksFromProofVault() public {
        vm.prank(poolOp);
        p.parkIdle(LP_DEPOSIT);
        assertEq(_cash(), 0);
        uint256 id = _receivable(10e6);
        _sell(id);
        assertEq(usdc.balanceOf(netVendor), ADVANCE_10);
        assertEq(_cash(), 0);
        assertEq(p.liquidAssets(), LP_DEPOSIT - ADVANCE_10);
    }

    function test_sell_tooManyPositions_reverts() public {
        uint256 n = p.MAX_OPEN();
        for (uint256 i; i < n; i++) _sell(_receivable(5e5));
        uint256 id = _receivable(5e5);
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), id);
        vm.expectRevert(IFloat402ReceivablePool.TooManyPositions.selector);
        p.sell(address(t), id, 0);
        vm.stopPrank();
    }

    function test_sell_checkOrder() public {
        uint256 id = _receivable(10e6);
        // make every later check fail too, then lift them one by one
        vm.prank(lp);
        p.withdraw(LP_DEPOSIT - 1e6, lp, lp); // liquidity 1 USDC
        vm.prank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 7));
        vm.prank(tOperator);
        t.sweep(10_000e6);
        deal(address(usdc), address(tVault), 5e6); // treasury underwater
        vm.startPrank(poolAdmin);
        p.setTreasury(address(t), false, ENTITLED_10 - 1);
        p.setParams(800, 29);
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(IFloat402ReceivablePool.TreasuryNotAllowed.selector);
        p.sell(address(t), id, type(uint256).max);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, ENTITLED_10 - 1);
        vm.prank(stranger);
        vm.expectRevert(IFloat402ReceivablePool.NotTokenOwner.selector);
        p.sell(address(t), id, type(uint256).max);
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.TenorTooLong.selector);
        p.sell(address(t), id, type(uint256).max);
        vm.prank(poolAdmin);
        p.setParams(800, 90);
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.TreasuryUnderwater.selector);
        p.sell(address(t), id, type(uint256).max);
        deal(address(usdc), address(tVault), 10_000e6); // the company's vault recovers
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.ExposureExceeded.selector);
        p.sell(address(t), id, type(uint256).max);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, 1_000e6);
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.SlippageExceeded.selector);
        p.sell(address(t), id, type(uint256).max);
        vm.prank(netVendor);
        vm.expectRevert(IFloat402ReceivablePool.InsufficientLiquidity.selector);
        p.sell(address(t), id, 0);
    }

    function test_sell_byFactor_refundToSeller_premiumFromVendor() public {
        address factor = makeAddr("factor");
        _trackRecord(3, false); // netVendor: 3 clean settlements
        uint256 id = _receivable(10e6);
        vm.prank(cfo);
        c.dispute(id, 2e5); // first dispute: netVendor now 3 settled, 1 disputed
        vm.prank(netVendor);
        IERC721(address(rcv)).transferFrom(netVendor, factor, id); // the vendor sold the token to a factor
        uint256 premium = p.riskPremiumBps(address(t), netVendor);
        assertEq(premium, 350 + uint256(2_000) / 4);
        assertEq(p.riskPremiumBps(address(t), factor), 500);
        uint256 vendorBefore = usdc.balanceOf(netVendor);

        vm.startPrank(factor);
        IERC721(address(rcv)).approve(address(p), id);
        uint256 advance = p.sell(address(t), id, 0);
        vm.stopPrank();
        uint256 discount = ENTITLED_10 * (800 + premium) * 30 / 3_650_000;
        assertEq(advance, ENTITLED_10 - discount, "priced on the original vendor's record, not the seller's");
        IFloat402ReceivablePool.Position memory pos = p.position(address(t), id);
        assertEq(pos.seller, factor);
        assertEq(pos.face, 98e5, "face = amount - disputed at the sale");

        vm.warp(_due(id));
        p.collect(address(t), id);
        assertEq(usdc.balanceOf(factor), advance + 8e5, "the unused holdback goes to whoever sold the token");
        assertEq(usdc.balanceOf(netVendor), vendorBefore);
    }

    function test_sell_nonReentrant() public {
        ReentrantTreasury evil = new ReentrantTreasury(uint64(block.timestamp + 30 days));
        vm.prank(poolAdmin);
        p.setTreasury(address(evil), true, 1_000e6);
        evil.give(address(this), 1);
        evil.give(address(evil), 2);
        evil.arm(IFloat402ReceivablePool(address(p)), 1);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        p.sell(address(evil), 1, 0);
    }

    // ---- collect

    function test_collect_beforeDue_bubblesNotDue() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        vm.expectRevert(IFloat402Credit.NotDue.selector);
        p.collect(address(t), id);
    }

    function test_collect_refundsUnusedHoldback() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        vm.warp(_due(id));
        vm.expectEmit(true, true, false, true, address(p));
        emit IFloat402ReceivablePool.Collected(address(t), id, 10e6, 1e6);
        vm.prank(stranger); // anyone
        uint256 received = p.collect(address(t), id);
        assertEq(received, 10e6);
        assertEq(usdc.balanceOf(netVendor), ADVANCE_10 + 1e6, "advance now + unused holdback at the due date");
        assertEq(_cash(), LP_DEPOSIT - ADVANCE_10 + ENTITLED_10);
        assertEq(p.exposure(address(t)), 0);
        assertEq(p.openPositions(), 0);
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10, "the LP earned the discount");
        vm.expectRevert(IFloat402ReceivablePool.UnknownPosition.selector);
        p.position(address(t), id);
    }

    function test_collect_disputeComesOutOfHoldback() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        vm.prank(cfo);
        c.dispute(id, 6e5);
        vm.warp(_due(id));
        uint256 received = p.collect(address(t), id);
        assertEq(received, 94e5);
        assertEq(usdc.balanceOf(netVendor), ADVANCE_10 + 4e5);
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10);
    }

    function test_collect_fullDispute_lpStillWhole() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        vm.prank(cfo);
        c.dispute(id, 1e6);
        vm.warp(_due(id));
        p.collect(address(t), id);
        assertEq(usdc.balanceOf(netVendor), ADVANCE_10, "no refund left");
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10);
    }

    function test_collect_afterSomeoneElseSettled() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        vm.warp(_due(id));
        vm.prank(stranger);
        c.settle(id); // the money lands in the pool before collect
        assertEq(IFloat402Settlement(address(t)).settledPaid(id), 10e6);
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10, "the seller's refund is not counted as pool money");
        uint256 received = p.collect(address(t), id);
        assertEq(received, 10e6);
        assertEq(usdc.balanceOf(netVendor), ADVANCE_10 + 1e6);
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10);
    }

    function test_collect_unknownPosition_reverts() public {
        vm.expectRevert(IFloat402ReceivablePool.UnknownPosition.selector);
        p.collect(address(t), 1);
    }

    function test_collect_afterSomeoneElseSettled_disputed_refundParked() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        vm.prank(cfo);
        c.dispute(id, 3e5);
        vm.warp(_due(id));
        vm.prank(stranger);
        c.settle(id); // 9.7 USDC lands in the pool: 9 for the LPs, 0.7 for the seller
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10);
        assertEq(p.liquidAssets(), LP_DEPOSIT + DISCOUNT_10);
        vm.startPrank(poolOp);
        p.parkIdle(_cash()); // the keeper parks everything, the seller's refund included
        vm.stopPrank();
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10);

        vm.expectEmit(false, false, false, true, address(p));
        emit IFloat402ReceivablePool.Unparked(7e5);
        vm.expectEmit(true, true, false, true, address(p));
        emit IFloat402ReceivablePool.Collected(address(t), id, 97e5, 7e5);
        uint256 received = p.collect(address(t), id);
        assertEq(received, 97e5);
        assertEq(usdc.balanceOf(netVendor), ADVANCE_10 + 7e5);
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10);
    }

    function test_collect_outOfOrder_afterDelisting() public {
        uint256 a = _receivable(10e6);
        uint256 b = _receivable(10e6);
        uint256 d = _receivable(10e6);
        _sell(a);
        _sell(b);
        _sell(d);
        assertEq(p.openPositions(), 3);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), false, 0); // delisting stops new purchases, never collection
        vm.warp(_due(a));
        p.collect(address(t), a);
        p.collect(address(t), d);
        assertEq(p.openPositions(), 1);
        assertEq(p.exposure(address(t)), ENTITLED_10);
        assertEq(p.position(address(t), b).entitled, ENTITLED_10);
        p.collect(address(t), b);
        assertEq(p.openPositions(), 0);
        assertEq(p.exposure(address(t)), 0);
        assertEq(p.totalAssets(), LP_DEPOSIT + 3 * DISCOUNT_10);
        assertEq(usdc.balanceOf(netVendor), 3 * (ADVANCE_10 + 1e6));
    }

    function test_collect_nonReentrant() public {
        ReentrantTreasury evil = new ReentrantTreasury(uint64(block.timestamp + 30 days));
        vm.prank(poolAdmin);
        p.setTreasury(address(evil), true, 1_000e6);
        evil.give(address(this), 1);
        p.sell(address(evil), 1, 0); // a normal sale (not armed yet)
        evil.arm(IFloat402ReceivablePool(address(p)), 2);
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        p.collect(address(evil), 1);
    }

    function test_settledPaid_zeroUntilSettled() public {
        uint256 id = _receivable(10e6);
        IFloat402Settlement s = IFloat402Settlement(address(t));
        assertEq(s.settledPaid(id), 0);
        vm.prank(cfo);
        c.dispute(id, 3e5);
        vm.warp(_due(id));
        c.settle(id);
        assertEq(s.settledPaid(id), 97e5);
    }

    // ---- accounting and liquidity

    function test_totalAssets_accruesLinearly() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        uint64 dueAt = _due(id);
        uint256 span = uint256(dueAt) - block.timestamp;
        vm.warp(block.timestamp + span / 2);
        uint256 expected = LP_DEPOSIT - ADVANCE_10 + ADVANCE_10 + DISCOUNT_10 * (span / 2) / span;
        assertEq(p.totalAssets(), expected);
        vm.warp(dueAt + 5 days);
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10, "capped at entitled after the due date");
    }

    function test_lp_redeemsWithProfit() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        vm.warp(_due(id));
        p.collect(address(t), id);
        vm.startPrank(lp);
        uint256 out = p.redeem(p.balanceOf(lp), lp, lp);
        vm.stopPrank();
        assertApproxEqAbs(out, LP_DEPOSIT + DISCOUNT_10, 1);
    }

    function test_maxWithdraw_limitedToLiquid() public {
        uint256 id = _receivable(10e6);
        _sell(id);
        uint256 liquid = p.liquidAssets();
        assertEq(liquid, LP_DEPOSIT - ADVANCE_10);
        assertEq(p.maxWithdraw(lp), liquid);
        vm.prank(lp);
        vm.expectRevert();
        p.withdraw(liquid + 1, lp, lp);
    }

    function test_maxRedeem_limitedToLiquid() public {
        _sell(_receivable(10e6));
        uint256 liquid = p.liquidAssets();
        uint256 maxShares = p.maxRedeem(lp);
        assertEq(maxShares, p.convertToShares(liquid));
        assertLt(maxShares, p.balanceOf(lp));
        vm.startPrank(lp);
        vm.expectRevert();
        p.redeem(maxShares + 1, lp, lp);
        uint256 out = p.redeem(maxShares, lp, lp);
        vm.stopPrank();
        assertLe(out, liquid);
    }

    function test_liquidAssets_excludesPendingRefund() public {
        uint256 id1 = _receivable(10e6);
        _sell(id1);
        vm.warp(block.timestamp + 15 days);
        feed.set(1e8, block.timestamp);
        uint256 advance2 = _sell(_receivable(10e6)); // still open when id1 is due
        vm.warp(_due(id1));
        vm.prank(stranger);
        c.settle(id1); // e.g. the keeper settles everything that is due: 10 USDC lands in the pool, 1 is the seller's
        uint256 cash = _cash();
        assertEq(cash, LP_DEPOSIT - ADVANCE_10 - advance2 + 10e6);
        assertEq(p.liquidAssets(), cash - 1e6, "the seller's refund is never liquidity");
        assertEq(p.maxWithdraw(lp), cash - 1e6);
        vm.startPrank(lp);
        p.withdraw(p.maxWithdraw(lp), lp, lp);
        vm.stopPrank();
        uint256 before = usdc.balanceOf(netVendor);
        p.collect(address(t), id1);
        assertEq(usdc.balanceOf(netVendor), before + 1e6, "the refund is still paid after LPs took all liquidity");
    }

    function test_withdraw_unparksShortfall() public {
        vm.prank(poolOp);
        p.parkIdle(4_000e6);
        vm.prank(lp);
        p.withdraw(2_000e6, lp, lp);
        assertEq(usdc.balanceOf(lp), 2_000e6);
        assertEq(p.totalAssets(), LP_DEPOSIT - 2_000e6);
    }

    function test_park_operatorOnly_andNeutralForTotalAssets() public {
        vm.prank(stranger);
        vm.expectRevert(IFloat402ReceivablePool.NotOperator.selector);
        p.parkIdle(1e6);
        vm.expectEmit(false, false, false, true, address(p));
        emit IFloat402ReceivablePool.Parked(1_000e6);
        vm.prank(poolOp);
        p.parkIdle(1_000e6);
        assertEq(pv.balanceOf(address(p)) > 0, true);
        assertEq(p.totalAssets(), LP_DEPOSIT);
        assertEq(p.liquidAssets(), LP_DEPOSIT);
        vm.expectEmit(false, false, false, true, address(p));
        emit IFloat402ReceivablePool.Unparked(400e6);
        vm.prank(poolOp);
        p.unpark(400e6);
        assertEq(_cash(), 4_400e6);
        vm.prank(stranger);
        vm.expectRevert(IFloat402ReceivablePool.NotOperator.selector);
        p.unpark(1e6);
    }

    function test_multiTreasury_sameIdNoCollision() public {
        Float402Treasury t2 = new Float402Treasury(address(usdc), address(tVault), cfo);
        IFloat402Credit c2 = IFloat402Credit(address(t2));
        usdc.mint(company, 100e6);
        vm.startPrank(company);
        usdc.approve(address(t2), 100e6);
        t2.fund(100e6);
        vm.stopPrank();
        vm.startPrank(cfo);
        t2.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t2.setVendor(netVendor, true);
        t2.setAgentVendor(agent, netVendor, true);
        c2.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, HOLDBACK, 42));
        vm.stopPrank();
        vm.prank(poolAdmin);
        p.setTreasury(address(t2), true, 1_000e6);

        uint256 id1 = _receivable(10e6);
        _sell(id1);
        IFloat402Treasury.Receipt memory r =
            IFloat402Treasury.Receipt(agent, netVendor, 10e6, bytes32(uint256(2)), uint64(block.timestamp + 1 hours));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t2.hashReceipt(r));
        t2.redeem(r, abi.encodePacked(rr, s, v));
        IFloat402Receivables rcv2 = IFloat402Receivables(c2.receivables());
        assertEq(id1, 1);
        vm.startPrank(netVendor);
        IERC721(address(rcv2)).approve(address(p), 1);
        p.sell(address(t2), 1, 0);
        vm.stopPrank();

        assertEq(p.openPositions(), 2);
        assertEq(p.exposure(address(t)), ENTITLED_10);
        assertEq(p.exposure(address(t2)), ENTITLED_10);
        assertEq(p.position(address(t2), 1).seller, netVendor);
    }

    // ---- the LP never loses principal to a dispute

    function testFuzz_lpWhole_sellerGetsRest(uint256 amount, uint256 disputed, uint256 sellDelay) public {
        amount = bound(amount, 10, PER_RECEIPT);
        uint256 id = _receivable(amount);
        uint256 cap = amount * HOLDBACK / 10_000;
        disputed = bound(disputed, 0, cap);
        sellDelay = bound(sellDelay, 0, 29 days);
        vm.warp(block.timestamp + sellDelay);

        (uint256 advance, uint256 entitled,,) = p.quote(address(t), id);
        _sell(id);
        assertEq(p.totalAssets(), LP_DEPOSIT, "no instant gain at any sale time: accrual starts at boughtAt");
        if (disputed > 0) {
            vm.prank(cfo);
            c.dispute(id, disputed);
        }
        vm.warp(_due(id));
        uint256 received = p.collect(address(t), id);

        assertEq(received, amount - disputed);
        assertEq(entitled, amount - cap);
        assertGe(p.totalAssets(), LP_DEPOSIT, "LP principal intact");
        assertEq(p.totalAssets(), LP_DEPOSIT + entitled - advance);
        assertEq(usdc.balanceOf(netVendor), advance + (amount - disputed - entitled));
    }
}
