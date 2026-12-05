// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {LossyVault} from "./K1_Crisis.t.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {MockReputation} from "./mocks/ReputationMocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {IFloat402ReceivablePool} from "../../src/float402/IFloat402ReceivablePool.sol";
import {IFloat402Revenue, IFloat402PoolRevenue} from "../../src/float402/IFloat402Revenue.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {Float402ReceivablePool} from "../../src/float402/Float402ReceivablePool.sol";

/// @dev Test-only "treasury" that is its own receivables token and pays the pool LESS than the advance at settlement
///      (a realized loss the real treasury cannot produce): proves the protocol share is never taken on a loss.
contract LossyTreasury {
    IERC20 public immutable asset;
    uint64 public immutable dueAt;
    uint256 public payout;
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => uint256) public settledPaid;

    constructor(IERC20 a, uint64 d) {
        asset = a;
        dueAt = d;
    }

    function give(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function setPayout(uint256 x) external {
        payout = x;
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
        r.dueAt = dueAt;
        r.holdbackBps = 1_000;
    }

    function vendorStats(address) external pure returns (IFloat402Credit.VendorStats memory s) {}

    function encumbered() external pure returns (uint256) {
        return 0;
    }

    function totalValue() external pure returns (uint256) {
        return 0;
    }

    function transferFrom(address, address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function settle(uint256 id) external returns (uint256) {
        address holder = ownerOf[id];
        delete ownerOf[id];
        settledPaid[id] = payout;
        asset.transfer(holder, payout);
        return payout;
    }
}

/// @notice Card K-07 · protocol revenue in the code + the demo term unit. Test-first (written before the code).
///         Story: Float402 earns like a card network: (1) every receipt the treasury settles pays a small fee (default 0,
///         at most 1%) from the VENDOR's side to the Float402 operator; the company that owns the treasury cannot switch it
///         off; the agent's limits and the company's checks still see the gross amount. (2) The receivable pool gives a
///         protocol share (at most 20%) of the discount it realizes; only the pool owner (the timelock, so LPs see it coming)
///         sets it, it is snapshotted at purchase, never taken on a loss, and LP NAV accrues net of it with no step.
///         (3) A demo deployment may shorten the "term day" (60 s .. 1 day, set once before the first receivable), so a
///         receivable matures, settles and writes the ERC-8004 "settled" feedback on Fuji in minutes.
abstract contract K8_Base is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days;
    uint32 constant TERMS = 30;
    uint16 constant HOLDBACK = 1_000; // 10%
    uint256 constant FUND = 10_000e6;
    uint256 constant LP_DEPOSIT = 5_000e6;
    uint256 constant NET_AGENT_ID = 42;
    // the F-03 reference receivable: 10 USDC, 30 days, new vendor: entitled 9, rate 800 + 500 = 1300 bps
    uint256 constant ENTITLED_10 = 9e6;
    uint256 constant DISCOUNT_10 = 96_164;
    uint256 constant ADVANCE_10 = 8_903_836;

    MockERC20 usdc;
    TestVault tVault;
    TestVault pv;
    MockAggregator feed;
    MockReputation rep;
    Float402Treasury t;
    IFloat402Credit c;
    IFloat402Receivables rcv;
    IFloat402Revenue rev;
    Float402ReceivablePool p;
    IFloat402PoolRevenue prev;

    address cfo = makeAddr("cfo");
    address protocolOp = makeAddr("float402Operator"); // deploys the treasury = the protocol role
    address feeTo = makeAddr("feeRecipient");
    address tOperator = makeAddr("treasuryKeeper");
    address poolAdmin = makeAddr("poolAdmin");
    address poolOp = makeAddr("poolKeeper");
    address lp = makeAddr("lp");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor"); // pays now
    address netVendor = makeAddr("netVendor"); // 30-day terms, 10% holdback, ERC-8004 agent 42
    address stranger = makeAddr("stranger");
    address agent;
    uint256 payCum;
    uint256 netCum;

    function setUp() public virtual {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        tVault = new TestVault(usdc);
        pv = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        rep = new MockReputation();

        vm.prank(protocolOp);
        t = new Float402Treasury(address(usdc), address(tVault), cfo);
        c = IFloat402Credit(address(t));
        rcv = IFloat402Receivables(c.receivables());
        rev = IFloat402Revenue(address(t));

        usdc.mint(company, FUND);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(FUND);
        vm.stopPrank();

        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setVendor(vendor, true);
        t.setAgentVendor(agent, vendor, true);
        t.setVendor(netVendor, true);
        t.setAgentVendor(agent, netVendor, true);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, HOLDBACK, NET_AGENT_ID));
        t.setRoles(tOperator, address(0));
        t.setPriceGate(address(feed), 200, 1 days);
        c.setReputationRegistry(address(rep));
        vm.stopPrank();

        p = new Float402ReceivablePool(address(usdc), address(pv), poolAdmin);
        prev = IFloat402PoolRevenue(address(p));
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

    function _receipt(address v, uint256 cumulative) internal view returns (IFloat402Treasury.Receipt memory r) {
        r = IFloat402Treasury.Receipt(
            agent, v, cumulative, keccak256(abi.encode(v, cumulative)), uint64(block.timestamp + 1 hours)
        );
    }

    function _signed(address v, uint256 cumulative)
        internal
        view
        returns (IFloat402Treasury.Receipt memory r, bytes memory sig)
    {
        r = _receipt(v, cumulative);
        (uint8 sv, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        sig = abi.encodePacked(rr, s, sv);
    }

    /// @dev raw redeem, no bookkeeping
    function _redeemRaw(address v, uint256 cumulative) internal returns (uint256) {
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _signed(v, cumulative);
        vm.prank(v);
        return t.redeem(r, sig);
    }

    /// @dev a redeem that must revert with err (the receipt is signed BEFORE expectRevert: hashReceipt is a call too)
    function _redeemReverts(address v, uint256 cumulative, bytes memory err) internal {
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _signed(v, cumulative);
        vm.prank(v);
        vm.expectRevert(err);
        t.redeem(r, sig);
    }

    /// @dev a pay-now receipt worth `amount` more than the last one
    function _pay(uint256 amount) internal returns (uint256 paid) {
        payCum += amount;
        paid = _redeemRaw(vendor, payCum);
    }

    /// @dev a term receipt worth `amount` more than the last one -> a new receivable for netVendor
    function _receivable(uint256 amount) internal returns (uint256 id) {
        id = rcv.nextId();
        netCum += amount;
        _redeemRaw(netVendor, netCum);
    }

    function _setFee(uint16 bps) internal {
        vm.prank(protocolOp);
        rev.setProtocolFee(bps, feeTo);
    }

    function _setShare(uint16 bps) internal {
        vm.prank(poolAdmin);
        prev.setProtocolShare(bps, feeTo);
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

    function _countLogs(Vm.Log[] memory logs, address emitter, bytes32 topic0) internal pure returns (uint256 n) {
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == emitter && logs[i].topics.length > 0 && logs[i].topics[0] == topic0) n++;
        }
    }
}

contract K8_RevenueTreasuryTest is K8_Base {
    // ---- roles and defaults

    function test_defaults_protocolIsTheDeployer_notTheOwner() public view {
        assertEq(rev.protocol(), protocolOp, "protocol = msg.sender of the constructor");
        assertEq(t.owner(), cfo);
        assertEq(rev.feeBps(), 0);
        assertEq(rev.feeRecipient(), address(0));
        assertEq(rev.termUnit(), 1 days, "default term day = a real day");
        assertEq(rev.MAX_FEE_BPS(), 100);
        assertEq(rev.MIN_TERM_UNIT(), 60);
        assertEq(rev.MAX_TERM_UNIT(), 1 days);
    }

    function test_setters_onlyProtocol_ownerOperatorStrangerRefused() public {
        address[3] memory others = [cfo, tOperator, stranger];
        for (uint256 i; i < others.length; i++) {
            vm.startPrank(others[i]);
            vm.expectRevert(IFloat402Revenue.NotProtocol.selector);
            rev.setProtocolFee(30, others[i]);
            vm.expectRevert(IFloat402Revenue.NotProtocol.selector);
            rev.setTermUnit(60);
            vm.expectRevert(IFloat402Revenue.NotProtocol.selector);
            rev.transferProtocol(others[i]);
            vm.stopPrank();
        }
    }

    function test_companyOwnerCannotSwitchOffTheFee() public {
        _setFee(30);
        vm.prank(cfo);
        vm.expectRevert(IFloat402Revenue.NotProtocol.selector);
        rev.setProtocolFee(0, cfo);
        assertEq(rev.feeBps(), 30);
        _pay(10e6);
        assertEq(usdc.balanceOf(feeTo), 30_000);
    }

    function test_protocolHasNoOwnerPowers() public {
        vm.startPrank(protocolOp);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setAgent(stranger, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 0));
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setVendor(stranger, true);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.ownerWithdraw(protocolOp, 1);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.unbrake(agent);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(1, 0, 0));
        vm.stopPrank();
    }

    function test_setProtocolFee_capRecipientAndEvent() public {
        vm.startPrank(protocolOp);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        rev.setProtocolFee(101, feeTo);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        rev.setProtocolFee(30, address(0));
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        rev.setProtocolFee(0, address(0));

        vm.expectEmit(false, false, false, true, address(t));
        emit IFloat402Revenue.ProtocolFeeSet(100, feeTo);
        rev.setProtocolFee(100, feeTo);
        vm.stopPrank();
        assertEq(rev.feeBps(), 100);
        assertEq(rev.feeRecipient(), feeTo);

        _pay(10e6);
        assertEq(usdc.balanceOf(feeTo), 100_000, "1% cap");
        assertEq(usdc.balanceOf(vendor), 9_900_000);

        _setFee(0); // switched off by the protocol
        _pay(10e6);
        assertEq(usdc.balanceOf(feeTo), 100_000);
        assertEq(usdc.balanceOf(vendor), 19_900_000);
    }

    function test_transferProtocol() public {
        address next = makeAddr("nextOperator");
        vm.prank(protocolOp);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        rev.transferProtocol(address(0));

        vm.expectEmit(true, true, false, false, address(t));
        emit IFloat402Revenue.ProtocolTransferred(protocolOp, next);
        vm.prank(protocolOp);
        rev.transferProtocol(next);
        assertEq(rev.protocol(), next);

        vm.prank(protocolOp);
        vm.expectRevert(IFloat402Revenue.NotProtocol.selector);
        rev.setProtocolFee(30, feeTo);
        vm.prank(next);
        rev.setProtocolFee(30, feeTo);
        assertEq(rev.feeBps(), 30);
    }

    // ---- the settlement fee on redeem

    function test_feeOff_payNow_exactPreK07Numbers_noFeeEvent() public {
        vm.recordLogs();
        uint256 paid = _pay(10e6);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(paid, 10e6);
        assertEq(usdc.balanceOf(vendor), 10e6);
        assertEq(usdc.balanceOf(feeTo), 0);
        assertEq(t.floatBalance(), FUND - 10e6);
        assertEq(c.vendorStats(vendor).paidVolume, 10e6);
        assertEq(_countLogs(logs, address(t), IFloat402Revenue.SettlementFeeCharged.selector), 0);
    }

    function test_payNow_fee30bps_vendorPaysNet_companyAndAgentSeeGross() public {
        _setFee(30);
        uint256 d0 = t.dailyAvailable(agent);
        uint256 h0 = t.hourlyAvailable(agent);

        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Revenue.SettlementFeeCharged(vendor, agent, 10e6, 30_000);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Treasury.Redeemed(agent, vendor, 10e6, 10e6, keccak256(abi.encode(vendor, uint256(10e6))));
        uint256 paid = _pay(10e6);

        assertEq(paid, 10e6, "redeem returns the gross increment");
        assertEq(usdc.balanceOf(vendor), 9_970_000, "vendor gets net");
        assertEq(usdc.balanceOf(feeTo), 30_000, "0.30% fee");
        assertEq(t.floatBalance(), FUND - 10e6, "the company pays gross, nothing more");
        assertEq(t.paidCumulative(agent, vendor), 10e6);
        assertEq(t.dailyAvailable(agent), d0 - 10e6, "K-05 daily bucket counts gross");
        assertEq(t.hourlyAvailable(agent), h0 - 10e6, "K-05 hourly bucket counts gross");
        assertEq(c.vendorStats(vendor).paidVolume, 9_970_000, "paidVolume = what reached the vendor");
    }

    function test_fee_roundsDown_inFavourOfVendor() public {
        _setFee(30);
        vm.recordLogs();
        _pay(333); // 333 * 30 / 10_000 = 0.999 -> 0
        assertEq(usdc.balanceOf(feeTo), 0);
        assertEq(usdc.balanceOf(vendor), 333);
        assertEq(_countLogs(vm.getRecordedLogs(), address(t), IFloat402Revenue.SettlementFeeCharged.selector), 0);
        _pay(334); // 1.002 -> 1
        assertEq(usdc.balanceOf(feeTo), 1);
        assertEq(usdc.balanceOf(vendor), 333 + 333);
    }

    function test_term_fee_receivableIsNet_feePaidInCashNow() public {
        _setFee(30);
        uint256 id = rcv.nextId();
        uint256 float0 = t.floatBalance();
        uint256 free0 = t.freeAssets();
        uint64 due = uint64(block.timestamp) + TERMS * 1 days;

        vm.expectEmit(true, true, true, true, address(t));
        emit IFloat402Credit.ReceivableCreated(id, agent, netVendor, 9_970_000, due);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Revenue.SettlementFeeCharged(netVendor, agent, 10e6, 30_000);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Treasury.Redeemed(agent, netVendor, 10e6, 10e6, keccak256(abi.encode(netVendor, uint256(10e6))));
        _receivable(10e6);

        assertEq(rcv.receivable(id).amount, 9_970_000);
        assertEq(rcv.receivable(id).dueAt, due);
        assertEq(IERC721(address(rcv)).ownerOf(id), netVendor);
        assertEq(t.encumbered(), 9_970_000, "only the net claim is encumbered");
        assertEq(usdc.balanceOf(feeTo), 30_000);
        assertEq(t.floatBalance(), float0 - 30_000);
        assertEq(t.freeAssets(), free0 - 10e6, "free drops by gross: net promised + fee paid");

        // settle pays the holder the receivable's own amount: no second fee
        vm.warp(due);
        assertEq(c.settle(id), 9_970_000);
        assertEq(usdc.balanceOf(netVendor), 9_970_000);
        assertEq(usdc.balanceOf(feeTo), 30_000);
        assertEq(t.encumbered(), 0);
    }

    function test_term_fee_needsCashForTheFee_feeOffDoesNot() public {
        // all money in the vault: sweep down to the float target, then the owner takes the float out
        vm.prank(tOperator);
        t.sweep(FUND - DAILY);
        vm.prank(cfo);
        t.ownerWithdraw(cfo, DAILY);
        assertEq(t.floatBalance(), 0);

        _setFee(30);
        _redeemReverts(netVendor, 10e6, abi.encodeWithSelector(IFloat402Treasury.InsufficientFloat.selector));

        _setFee(0); // pre-K-07 behaviour: a term redeem needs no cash
        uint256 id = _receivable(10e6);
        assertEq(rcv.receivable(id).amount, 10e6);
    }

    function test_K01_exceedsFree_comparesGross() public {
        vm.prank(cfo);
        t.ownerWithdraw(cfo, FUND - (20e6 - 1)); // treasury keeps 19.999999
        _setFee(100);
        _receivable(10e6); // fee 0.1 out, 9.9 encumbered -> free 9.999999
        assertEq(t.freeAssets(), 9_999_999);

        // net would be 9.9 <= free, but the company check is on the gross increment
        _redeemReverts(vendor, 10e6, abi.encodeWithSelector(IFloat402Treasury.ExceedsFree.selector));

        _pay(9_999_999);
        assertEq(usdc.balanceOf(vendor), 9_900_000);
        assertEq(usdc.balanceOf(feeTo), 100_000 + 99_999);
        assertEq(t.totalValue(), t.encumbered(), "exactly the promised money is left");
    }

    function test_K05_bucketsGross_velocityBrakeChargesNoFee() public {
        _setFee(100);
        for (uint256 i; i < 5; i++) _pay(10e6); // drains the hourly bucket (50)
        assertEq(t.hourlyAvailable(agent), 0);
        assertEq(t.spentInHour(agent), 50e6);
        assertEq(t.spentInDay(agent), 50e6);
        assertEq(usdc.balanceOf(feeTo), 500_000);

        uint256 paid = _redeemRaw(vendor, payCum + 10e6); // over the hourly bucket: brake, return 0
        assertEq(paid, 0);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Velocity));
        assertEq(usdc.balanceOf(feeTo), 500_000, "a brake charges no fee");
        assertEq(t.paidCumulative(agent, vendor), 50e6);
    }

    function test_brakedAgent_revertsFirst_noFee() public {
        _setFee(30);
        vm.prank(cfo);
        t.brake(agent);
        _redeemReverts(
            vendor, 10e6, abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.Owner)
        );
        assertEq(usdc.balanceOf(feeTo), 0);
    }

    // ---- the demo term unit

    function test_setTermUnit_boundsEventAndRepeatBeforeFirstReceivable() public {
        vm.startPrank(protocolOp);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        rev.setTermUnit(0);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        rev.setTermUnit(59);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        rev.setTermUnit(1 days + 1);

        vm.expectEmit(false, false, false, true, address(t));
        emit IFloat402Revenue.TermUnitSet(60);
        rev.setTermUnit(60);
        assertEq(rev.termUnit(), 60);
        rev.setTermUnit(120);
        assertEq(rev.termUnit(), 120);
        rev.setTermUnit(1 days);
        assertEq(rev.termUnit(), 1 days);
        vm.stopPrank();
    }

    function test_termUnit_setsDueAt_andIsFrozenByTheFirstReceivable() public {
        vm.prank(protocolOp);
        rev.setTermUnit(60);
        _pay(1e6); // a pay-now redeem mints nothing and does not freeze the unit
        vm.prank(protocolOp);
        rev.setTermUnit(60);

        uint256 id = _receivable(1e6);
        assertEq(_due(id), block.timestamp + TERMS * 60, "30 term days of 60 s = 30 minutes");

        vm.prank(protocolOp);
        vm.expectRevert(IFloat402Revenue.TermUnitLocked.selector);
        rev.setTermUnit(120);
        assertEq(rev.termUnit(), 60);
    }

    function test_termUnit_doesNotTouchTheSpendWindows() public {
        vm.prank(protocolOp);
        rev.setTermUnit(60);
        _pay(10e6);
        vm.warp(block.timestamp + 60);
        // the hourly bucket refills over a REAL hour: 60 s * 50 / 3600 = 0.833333
        assertEq(t.hourlyAvailable(agent), 40_833_333);
    }
}

contract K8_RevenuePoolTest is K8_Base {
    // ---- roles and defaults

    function test_pool_defaults() public view {
        assertEq(prev.protocolShareBps(), 0);
        assertEq(prev.feeRecipient(), address(0));
        assertEq(prev.MAX_PROTOCOL_SHARE_BPS(), 2_000);
        assertEq(prev.positionShareBps(address(t), 1), 0);
    }

    function test_setProtocolShare_onlyOwner_capAndEvent() public {
        address[4] memory others = [stranger, protocolOp, cfo, poolOp];
        for (uint256 i; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
            prev.setProtocolShare(1_000, feeTo);
        }
        vm.startPrank(poolAdmin);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        prev.setProtocolShare(2_001, feeTo);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        prev.setProtocolShare(1_000, address(0));
        vm.expectEmit(false, false, false, true, address(p));
        emit IFloat402PoolRevenue.ProtocolShareSet(2_000, feeTo);
        prev.setProtocolShare(2_000, feeTo);
        vm.stopPrank();
        assertEq(prev.protocolShareBps(), 2_000);
        assertEq(prev.feeRecipient(), feeTo);
    }

    function test_setProtocolShare_throughTheTimelock_onlyAfterTheDelay() public {
        address[] memory proposers = new address[](1);
        proposers[0] = poolAdmin;
        address[] memory executors = new address[](1); // address(0) = anyone executes
        TimelockController tl = new TimelockController(120, proposers, executors, address(0));
        vm.prank(poolAdmin);
        p.transferOwnership(address(tl));

        vm.prank(poolAdmin);
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        prev.setProtocolShare(1_000, feeTo);

        bytes memory payload = abi.encodeCall(IFloat402PoolRevenue.setProtocolShare, (1_000, feeTo));
        vm.prank(poolAdmin);
        tl.schedule(address(p), 0, payload, bytes32(0), bytes32(0), 120);
        vm.expectRevert(); // LPs see it scheduled; it cannot run before the delay
        tl.execute(address(p), 0, payload, bytes32(0), bytes32(0));
        vm.warp(block.timestamp + 120);
        tl.execute(address(p), 0, payload, bytes32(0), bytes32(0));
        assertEq(prev.protocolShareBps(), 1_000);
    }

    // ---- the share at collect

    function test_shareOff_collect_exactPreK07Numbers() public {
        uint256 id = _receivable(10e6);
        assertEq(_sell(id), ADVANCE_10);
        vm.warp(_due(id));
        vm.recordLogs();
        p.collect(address(t), id);
        assertEq(_countLogs(vm.getRecordedLogs(), address(p), IFloat402PoolRevenue.ProtocolShareCharged.selector), 0);
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10);
        assertEq(usdc.balanceOf(feeTo), 0);
    }

    function test_share10pct_onTheRealizedDiscount() public {
        _setShare(1_000);
        uint256 id = _receivable(10e6);
        assertEq(_sell(id), ADVANCE_10, "the share never changes the vendor's price");
        assertEq(prev.positionShareBps(address(t), id), 1_000);
        vm.warp(_due(id));

        vm.expectEmit(true, true, false, true, address(p));
        emit IFloat402ReceivablePool.Collected(address(t), id, 10e6, 1e6);
        vm.expectEmit(true, true, false, true, address(p));
        emit IFloat402PoolRevenue.ProtocolShareCharged(address(t), id, DISCOUNT_10, 9_616); // 96_164 * 10% floor
        assertEq(p.collect(address(t), id), 10e6);

        assertEq(usdc.balanceOf(feeTo), 9_616);
        assertEq(usdc.balanceOf(netVendor), ADVANCE_10 + 1e6, "advance + unused holdback");
        assertEq(p.totalAssets(), LP_DEPOSIT + DISCOUNT_10 - 9_616);
        assertEq(prev.positionShareBps(address(t), id), 0, "snapshot cleared with the position");
    }

    function test_navAccruesNetOfShare_noStepAtCollect() public {
        _setShare(1_000);
        uint256 id = _receivable(10e6);
        _sell(id);
        assertEq(p.totalAssets(), LP_DEPOSIT, "at purchase the position is worth its advance");
        // netEntitled = 9e6 - 9_616 = 8_990_384; net discount 86_548 accrues linearly over 30 days
        vm.warp(block.timestamp + 15 days);
        assertEq(p.totalAssets(), LP_DEPOSIT + 43_274);
        vm.warp(_due(id));
        assertEq(p.totalAssets(), LP_DEPOSIT + 86_548);
        p.collect(address(t), id);
        assertEq(p.totalAssets(), LP_DEPOSIT + 86_548, "no step when the share is paid");
    }

    function test_settledByKeeperBeforeCollect_shareStillOwed() public {
        _setShare(1_000);
        uint256 id = _receivable(10e6);
        _sell(id);
        vm.warp(_due(id));
        vm.prank(stranger);
        c.settle(id); // the keeper settles on the treasury: 10 USDC land in the pool
        assertEq(p.totalAssets(), LP_DEPOSIT + 86_548, "refund 1 and share 0.009616 are not LP money");
        assertEq(p.liquidAssets(), LP_DEPOSIT + 86_548);
        p.collect(address(t), id);
        assertEq(usdc.balanceOf(feeTo), 9_616);
        assertEq(p.totalAssets(), LP_DEPOSIT + 86_548);
    }

    function test_shareIsSnapshottedAtSell() public {
        uint256 a = _receivable(10e6);
        _sell(a); // bought with share 0
        _setShare(2_000);
        uint256 b = _receivable(10e6);
        _sell(b); // bought with share 20%
        _setShare(0); // switched off later: b keeps its terms
        assertEq(prev.positionShareBps(address(t), a), 0);
        assertEq(prev.positionShareBps(address(t), b), 2_000);

        vm.warp(_due(b));
        p.collect(address(t), a);
        assertEq(usdc.balanceOf(feeTo), 0);
        p.collect(address(t), b);
        assertEq(usdc.balanceOf(feeTo), 19_232, "96_164 * 20% floor");
    }

    function test_noShare_onZeroDiscount() public {
        // 10 clean settlements remove the risk premium; base rate 0 -> advance == entitled, profit 0
        uint256 first = rcv.nextId();
        for (uint256 i; i < 10; i++) _receivable(1e6);
        vm.warp(_due(first));
        for (uint256 i; i < 10; i++) c.settle(first + i);
        feed.set(1e8, block.timestamp);
        vm.prank(poolAdmin);
        p.setParams(0, 90);
        _setShare(2_000);

        uint256 id = _receivable(10e6);
        assertEq(_sell(id), ENTITLED_10);
        vm.warp(_due(id));
        vm.recordLogs();
        p.collect(address(t), id);
        assertEq(_countLogs(vm.getRecordedLogs(), address(p), IFloat402PoolRevenue.ProtocolShareCharged.selector), 0);
        assertEq(usdc.balanceOf(feeTo), 0);
    }

    function test_noShare_onALoss() public {
        LossyTreasury lossy = new LossyTreasury(IERC20(address(usdc)), uint64(block.timestamp + 30 days));
        vm.prank(poolAdmin);
        p.setTreasury(address(lossy), true, 1_000e6);
        _setShare(2_000);
        lossy.give(stranger, 1);
        vm.prank(stranger);
        assertEq(p.sell(address(lossy), 1, 0), ADVANCE_10);

        usdc.mint(address(lossy), 5e6);
        lossy.setPayout(5e6); // pays back less than the advance
        vm.warp(block.timestamp + 30 days);
        vm.recordLogs();
        p.collect(address(lossy), 1);
        assertEq(_countLogs(vm.getRecordedLogs(), address(p), IFloat402PoolRevenue.ProtocolShareCharged.selector), 0);
        assertEq(usdc.balanceOf(feeTo), 0, "no share on a loss");
        assertEq(p.totalAssets(), LP_DEPOSIT - ADVANCE_10 + 5e6, "the LPs carry the whole loss, nothing extra");
    }

    function test_K02_underwaterTreasury_writesDownTheNetValueProRata() public {
        // a second company treasury whose collateral sits in a vault that then loses 95%
        LossyVault lv = new LossyVault(usdc);
        vm.prank(protocolOp);
        Float402Treasury t2 = new Float402Treasury(address(usdc), address(lv), cfo);
        usdc.mint(company, 100e6);
        vm.startPrank(company);
        usdc.approve(address(t2), type(uint256).max);
        t2.fund(100e6);
        vm.stopPrank();
        vm.startPrank(cfo);
        t2.setAgent(agent, IFloat402Treasury.AgentConfig(10e6, 10e6, 10e6, 0));
        t2.setVendor(netVendor, true);
        t2.setAgentVendor(agent, netVendor, true);
        IFloat402Credit(address(t2)).setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, HOLDBACK, 0));
        t2.setRoles(tOperator, address(0));
        vm.stopPrank();
        vm.prank(tOperator);
        t2.sweep(90e6); // float 10 (= float target), vault 90

        IFloat402Treasury.Receipt memory r = IFloat402Treasury.Receipt(
            agent, netVendor, 10e6, keccak256("k07-underwater"), uint64(block.timestamp + 1 hours)
        );
        (uint8 sv, bytes32 rr, bytes32 ss) = vm.sign(AGENT_KEY, t2.hashReceipt(r));
        t2.redeem(r, abi.encodePacked(rr, ss, sv)); // receivable #1 of t2, 10 USDC, E = 10
        vm.prank(cfo);
        t2.ownerWithdraw(cfo, 10e6); // the float leaves; the 90 in the vault cover E with 110%

        vm.prank(poolAdmin);
        p.setTreasury(address(t2), true, 1_000e6);
        _setShare(1_000);
        IERC721 rcv2 = IERC721(IFloat402Credit(address(t2)).receivables());
        vm.startPrank(netVendor);
        rcv2.approve(address(p), 1);
        assertEq(p.sell(address(t2), 1, 0), ADVANCE_10);
        vm.stopPrank();

        lv.lose(lv.totalAssets() * 95 / 100); // TV 4.5 < E 10: underwater
        uint256 cov = p.treasuryCoverage(address(t2));
        assertLt(cov, 0.5e18);
        uint256 cash = usdc.balanceOf(address(p));
        assertEq(p.totalAssets(), cash + Math.mulDiv(ADVANCE_10, cov, 1e18));
        vm.warp(block.timestamp + 30 days);
        // the protocol share comes off BEFORE the pro-rata write-down: netEntitled 8_990_384 scaled by coverage
        assertEq(p.totalAssets(), cash + Math.mulDiv(ENTITLED_10 - 9_616, cov, 1e18));
    }

    // ---- the demo: everything on a 60-second term unit

    function test_fullFlow_demoTermUnit_maturesSettlesAndRatesInMinutes() public {
        vm.prank(protocolOp);
        rev.setTermUnit(60);
        _setFee(30);
        _setShare(1_000);
        vm.prank(cfo);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(1, HOLDBACK, NET_AGENT_ID)); // 1 term day = 60 s

        uint256 id = _receivable(10e6);
        assertEq(rcv.receivable(id).amount, 9_970_000, "net of the 0.30% fee");
        assertEq(_due(id), block.timestamp + 60);
        assertEq(usdc.balanceOf(feeTo), 30_000);

        // the pool prices the REAL time to maturity: ceil(60 s / 1 day) = 1 day at 13% a year
        // entitled 8_973_000; discount 8_973_000 * 1300 * 1 / 3_650_000 = 3_195 (floor)
        (uint256 advanceQ, uint256 entitled, uint256 discount,) = p.quote(address(t), id);
        assertEq(entitled, 8_973_000);
        assertEq(discount, 3_195);
        assertEq(advanceQ, 8_969_805);
        assertEq(_sell(id), 8_969_805);

        vm.warp(block.timestamp + 59);
        vm.expectRevert(IFloat402Credit.NotDue.selector);
        c.settle(id);

        vm.warp(block.timestamp + 1);
        vm.prank(stranger); // the keeper
        assertEq(c.settle(id), 9_970_000);
        assertEq(rep.calls(), 1, "automatic ERC-8004 feedback at settlement");
        assertEq(rep.lastValue(), 100);
        assertEq(rep.lastAgentId(), NET_AGENT_ID);
        assertEq(keccak256(bytes(rep.lastTag2())), keccak256("settled"));

        p.collect(address(t), id);
        assertEq(usdc.balanceOf(netVendor), 8_969_805 + 997_000, "advance today + unused holdback");
        assertEq(usdc.balanceOf(feeTo), 30_000 + 319, "settlement fee + 10% of the 3_195 discount (floor)");
        assertEq(p.totalAssets(), LP_DEPOSIT + 3_195 - 319);
        // every unit of the 10 USDC the company paid is accounted for
        assertEq(usdc.balanceOf(netVendor) + (p.totalAssets() - LP_DEPOSIT) + usdc.balanceOf(feeTo), 10e6);
        assertEq(t.encumbered(), 0);
        assertEq(p.openPositions(), 0);
    }
}
