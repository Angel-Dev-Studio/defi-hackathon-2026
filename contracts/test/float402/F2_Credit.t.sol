// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Metadata} from "@openzeppelin/contracts/token/ERC721/extensions/IERC721Metadata.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {MockReputation} from "./mocks/ReputationMocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";

/// @notice Float402 credit · card F-02 · catalog F2. Test-first (written by the chief before the code).
///         Story: a vendor that gives the company 30-day terms is not paid at redeem; the treasury mints a receivable token
///         and ENCUMBERS the amount (the CFO can never withdraw it, the same dollar is never promised twice) while that money
///         keeps earning yield in ProofVault. The vendor can sell the token; whoever holds it is paid at the due date.
///         The payer may dispute bad service before the due date, at most the holdback (10%), which is also the pool's
///         first-loss buffer. Reputation is payment-proven: only the treasury that paid writes the vendor's ERC-8004 score.
contract F2_CreditTest is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days; // a day boundary; tests start at DAY0 + 1 hours
    uint32 constant TERMS = 30;
    uint16 constant HOLDBACK = 1_000; // 10%
    uint256 constant NET_AGENT_ID = 42;

    MockERC20 usdc;
    TestVault vault;
    MockAggregator feed;
    MockReputation rep;
    Float402Treasury t;
    IFloat402Credit c;
    IFloat402Receivables rcv;

    address owner = makeAddr("cfo");
    address operator = makeAddr("keeper");
    address sentinelAddr = makeAddr("jev");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor"); // pays now
    address netVendor = makeAddr("netVendor"); // 30-day terms, 10% holdback, ERC-8004 agent 42
    address pool = makeAddr("pool");
    address stranger = makeAddr("stranger");
    address agent;
    uint256 netCumulative;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        vault = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        rep = new MockReputation();
        t = new Float402Treasury(address(usdc), address(vault), owner);
        c = IFloat402Credit(address(t));
        rcv = IFloat402Receivables(c.receivables());

        usdc.mint(company, 10_000e6);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(10_000e6);
        vm.stopPrank();

        vm.startPrank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setVendor(vendor, true);
        t.setAgentVendor(agent, vendor, true);
        t.setVendor(netVendor, true);
        t.setAgentVendor(agent, netVendor, true);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, HOLDBACK, NET_AGENT_ID));
        t.setRoles(operator, sentinelAddr);
        t.setPriceGate(address(feed), 200, 1 days);
        vm.stopPrank();
    }

    // ---- helpers

    function _receipt(address v, uint256 cumulative) internal view returns (IFloat402Treasury.Receipt memory r) {
        r = IFloat402Treasury.Receipt(
            agent, v, cumulative, keccak256(abi.encode(v, cumulative)), uint64(block.timestamp + 1 hours)
        );
    }

    function _sign(IFloat402Treasury.Receipt memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        return abi.encodePacked(rr, s, v);
    }

    function _redeem(address v, uint256 cumulative) internal returns (uint256) {
        IFloat402Treasury.Receipt memory r = _receipt(v, cumulative);
        bytes memory sig = _sign(r);
        vm.prank(v);
        return t.redeem(r, sig);
    }

    /// @dev a term receipt worth `amount` more than the last one -> a new receivable for netVendor
    function _receivable(uint256 amount) internal returns (uint256 id) {
        id = rcv.nextId();
        netCumulative += amount;
        _redeem(netVendor, netCumulative);
    }

    function _due(uint256 id) internal view returns (uint64) {
        return rcv.receivable(id).dueAt;
    }

    function _setRegistry() internal {
        vm.prank(owner);
        c.setReputationRegistry(address(rep));
    }

    function _countLogs(Vm.Log[] memory logs, address emitter, bytes32 topic0) internal pure returns (uint256 n) {
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == emitter && logs[i].topics.length > 0 && logs[i].topics[0] == topic0) n++;
        }
    }

    // ---- the receivables token

    function test_receivables_deployedByTreasury() public view {
        assertTrue(address(rcv) != address(0));
        assertEq(rcv.treasury(), address(t));
        assertEq(rcv.asset(), address(usdc));
        assertEq(rcv.nextId(), 1);
        assertEq(IERC721Metadata(address(rcv)).name(), "Float402 Receivable");
        assertEq(IERC721Metadata(address(rcv)).symbol(), "F402R");
    }

    function test_receivables_onlyTreasury_mintDisputeBurn() public {
        uint256 id = _receivable(10e6);
        IFloat402Receivables.Receivable memory r = rcv.receivable(id);
        vm.startPrank(stranger);
        vm.expectRevert(IFloat402Receivables.NotTreasury.selector);
        rcv.mint(stranger, r);
        vm.expectRevert(IFloat402Receivables.NotTreasury.selector);
        rcv.setDisputed(id, 1);
        vm.expectRevert(IFloat402Receivables.NotTreasury.selector);
        rcv.burn(id);
        vm.stopPrank();
    }

    function test_receivables_unknownId() public {
        assertFalse(rcv.exists(99));
        vm.expectRevert(IFloat402Receivables.UnknownReceivable.selector);
        rcv.receivable(99);
        vm.expectRevert(IFloat402Receivables.UnknownReceivable.selector);
        rcv.outstanding(99);
    }

    // ---- vendor terms

    function test_setVendorTerms_ownerOnly() public {
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(7, 500, 9));
    }

    function test_setVendorTerms_validation() public {
        vm.startPrank(owner);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(366, 500, 9));
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(30, 5_001, 9));
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(365, 5_000, 9)); // both bounds inclusive
        vm.stopPrank();
    }

    function test_setVendorTerms_storesAndEmits() public {
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Credit.VendorTermsSet(vendor, 7, 500, 9);
        vm.prank(owner);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(7, 500, 9));
        IFloat402Credit.VendorTerms memory terms = c.vendorTerms(vendor);
        assertEq(terms.termsDays, 7);
        assertEq(terms.holdbackBps, 500);
        assertEq(terms.agentId, 9);
    }

    // ---- redeem for a term vendor: a receivable, not a transfer

    function test_termRedeem_mintsReceivable_noTransfer() public {
        IFloat402Treasury.Receipt memory r = _receipt(netVendor, 10e6);
        bytes memory sig = _sign(r);
        uint64 dueAt = uint64(block.timestamp + uint256(TERMS) * 1 days);

        vm.expectEmit(true, true, true, true, address(t));
        emit IFloat402Credit.ReceivableCreated(1, agent, netVendor, 10e6, dueAt);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Treasury.Redeemed(agent, netVendor, 10e6, 10e6, r.requestHash);
        vm.prank(stranger); // anyone may relay
        uint256 paid = t.redeem(r, sig);

        assertEq(paid, 10e6);
        assertEq(usdc.balanceOf(netVendor), 0, "no money moves at redeem");
        assertEq(t.floatBalance(), 10_000e6);
        assertEq(t.encumbered(), 10e6);
        assertEq(t.freeAssets(), 9_990e6);
        assertEq(t.paidCumulative(agent, netVendor), 10e6);
        assertEq(t.spentInDay(agent), 10e6);
        assertEq(t.spentInHour(agent), 10e6);

        assertEq(IERC721(address(rcv)).ownerOf(1), netVendor);
        assertTrue(rcv.exists(1));
        assertEq(rcv.nextId(), 2);
        assertEq(rcv.outstanding(1), 10e6);
        IFloat402Receivables.Receivable memory rec = rcv.receivable(1);
        assertEq(rec.agent, agent);
        assertEq(rec.vendor, netVendor);
        assertEq(rec.amount, 10e6);
        assertEq(rec.disputed, 0);
        assertEq(rec.createdAt, uint64(block.timestamp));
        assertEq(rec.dueAt, dueAt);
        assertEq(rec.holdbackBps, HOLDBACK);
    }

    function test_termRedeem_eachIncrementIsItsOwnReceivable() public {
        uint256 a = _receivable(4e6);
        uint256 b = _receivable(6e6);
        assertEq(a, 1);
        assertEq(b, 2);
        assertEq(rcv.receivable(a).amount, 4e6);
        assertEq(rcv.receivable(b).amount, 6e6);
        assertEq(t.encumbered(), 10e6);
        assertEq(IERC721(address(rcv)).balanceOf(netVendor), 2);
    }

    function test_termRedeem_backedByTotalValue_notCash() public {
        vm.prank(owner);
        t.ownerWithdraw(owner, 9_995e6); // cash 5
        usdc.mint(company, 1_000e6);
        vm.startPrank(company);
        usdc.approve(address(vault), 1_000e6);
        vault.deposit(1_000e6, address(t)); // the treasury now holds 1000 in ProofVault shares
        vm.stopPrank();

        uint256 id = _receivable(10e6); // more than the cash float, fine: nothing is paid now
        assertEq(rcv.receivable(id).amount, 10e6);
        assertEq(t.floatBalance(), 5e6);
        assertEq(t.encumbered(), 10e6);
        assertEq(t.freeAssets(), 995e6);
    }

    function test_termRedeem_overFree_reverts() public {
        vm.prank(owner);
        t.ownerWithdraw(owner, 9_995e6); // total value 5
        IFloat402Treasury.Receipt memory r = _receipt(netVendor, 10e6);
        bytes memory sig = _sign(r);
        vm.expectRevert(IFloat402Treasury.ExceedsFree.selector);
        t.redeem(r, sig);
        assertEq(t.paidCumulative(agent, netVendor), 0);
        assertEq(rcv.nextId(), 1);
    }

    function test_ownerWithdraw_cannotTouchEncumbered() public {
        _receivable(10e6);
        assertEq(t.freeAssets(), 9_990e6);
        vm.startPrank(owner);
        vm.expectRevert(IFloat402Treasury.ExceedsFree.selector);
        t.ownerWithdraw(owner, 9_990e6 + 1);
        t.ownerWithdraw(owner, 9_990e6);
        vm.stopPrank();
        assertEq(t.floatBalance(), 10e6, "exactly the promised money stays");
    }

    function test_termRedeem_spendGateStillBrakes_withoutMinting() public {
        for (uint256 i; i < 5; i++) _receivable(PER_RECEIPT); // 50 = the hourly limit
        IFloat402Treasury.Receipt memory r = _receipt(netVendor, netCumulative + PER_RECEIPT);
        bytes memory sig = _sign(r);
        uint256 paid = t.redeem(r, sig);
        assertEq(paid, 0);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Velocity));
        assertEq(rcv.nextId(), 6, "no receivable for the refused increment");
        assertEq(t.encumbered(), 50e6);
    }

    function test_termRedeem_brakedAgent_reverts() public {
        vm.prank(owner);
        t.brake(agent);
        IFloat402Treasury.Receipt memory r = _receipt(netVendor, 1e6);
        bytes memory sig = _sign(r);
        vm.expectRevert(abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.Owner));
        t.redeem(r, sig);
    }

    function test_termRedeem_dailyLimitStillApplies() public {
        for (uint256 h; h < 4; h++) {
            for (uint256 i; i < 5; i++) _receivable(PER_RECEIPT);
            vm.warp(block.timestamp + 1 hours);
        }
        // K-05: the daily bucket refills continuously; after the 4 x 50 above and one more hour it holds 33.33 of 200
        assertEq(t.spentInDay(agent), 166_666_667);
        for (uint256 i; i < 3; i++) _receivable(PER_RECEIPT);
        IFloat402Treasury.Receipt memory r = _receipt(netVendor, netCumulative + PER_RECEIPT);
        bytes memory sig = _sign(r);
        vm.expectRevert(IFloat402Treasury.OverDailyLimit.selector);
        t.redeem(r, sig);
    }

    function test_termsChange_neverAltersExistingReceivables() public {
        uint256 a = _receivable(10e6);
        uint64 dueA = _due(a);
        vm.prank(owner);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(5, 0, NET_AGENT_ID));
        uint256 b = _receivable(10e6);
        assertEq(_due(a), dueA);
        assertEq(rcv.receivable(a).holdbackBps, HOLDBACK);
        assertEq(_due(b), uint64(block.timestamp + 5 days));
        assertEq(rcv.receivable(b).holdbackBps, 0);
    }

    function test_termsBackToZero_paysNowAgain() public {
        vm.prank(owner);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(0, 0, NET_AGENT_ID));
        uint256 paid = _redeem(netVendor, 10e6);
        assertEq(paid, 10e6);
        assertEq(usdc.balanceOf(netVendor), 10e6);
        assertEq(rcv.nextId(), 1);
        assertEq(t.encumbered(), 0);
    }

    // ---- vendor stats (the pool prices risk from these)

    function test_stats_payNowVendor() public {
        _redeem(vendor, 3e6);
        IFloat402Credit.VendorStats memory s = c.vendorStats(vendor);
        assertEq(s.paidVolume, 3e6);
        assertEq(s.lastProof, keccak256(abi.encode(vendor, uint256(3e6))));
        assertEq(s.settledCount, 0);
        assertEq(s.disputedCount, 0);
    }

    function test_stats_termVendor_proofOnlyUntilSettled() public {
        _receivable(10e6);
        IFloat402Credit.VendorStats memory s = c.vendorStats(netVendor);
        assertEq(s.paidVolume, 0);
        assertEq(s.lastProof, keccak256(abi.encode(netVendor, uint256(10e6))));
    }

    // ---- disputes (bounded by the holdback)

    function test_dispute_ownerOnly() public {
        uint256 id = _receivable(10e6);
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        c.dispute(id, 1e6);
    }

    function test_dispute_cutsWithinHoldback_andFreesMoney() public {
        uint256 id = _receivable(10e6);
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Credit.ReceivableDisputed(id, 1e6, 1e6);
        vm.prank(owner);
        c.dispute(id, 1e6);
        assertEq(rcv.receivable(id).disputed, 1e6);
        assertEq(rcv.outstanding(id), 9e6);
        assertEq(t.encumbered(), 9e6);
        assertEq(t.freeAssets(), 9_991e6);
    }

    function test_dispute_partialTwice_thenCapReached() public {
        uint256 id = _receivable(10e6);
        vm.startPrank(owner);
        c.dispute(id, 4e5);
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Credit.ReceivableDisputed(id, 6e5, 1e6);
        c.dispute(id, 6e5);
        vm.expectRevert(IFloat402Credit.OverHoldback.selector);
        c.dispute(id, 1);
        vm.stopPrank();
    }

    function test_dispute_overHoldback_reverts() public {
        uint256 id = _receivable(10e6);
        vm.prank(owner);
        vm.expectRevert(IFloat402Credit.OverHoldback.selector);
        c.dispute(id, 1e6 + 1);
    }

    function test_dispute_zero_reverts() public {
        uint256 id = _receivable(10e6);
        vm.prank(owner);
        vm.expectRevert(IFloat402Credit.InvalidAmount.selector);
        c.dispute(id, 0);
    }

    function test_dispute_atOrAfterDue_reverts() public {
        uint256 id = _receivable(10e6);
        vm.warp(_due(id));
        vm.prank(owner);
        vm.expectRevert(IFloat402Credit.DisputeWindowClosed.selector);
        c.dispute(id, 1);
    }

    function test_dispute_justBeforeDue_ok() public {
        uint256 id = _receivable(10e6);
        vm.warp(_due(id) - 1);
        vm.prank(owner);
        c.dispute(id, 1);
        assertEq(rcv.receivable(id).disputed, 1);
    }

    function test_dispute_unknown_reverts() public {
        vm.prank(owner);
        vm.expectRevert(IFloat402Credit.UnknownReceivable.selector);
        c.dispute(99, 1);
    }

    function test_dispute_zeroHoldback_cannotDispute() public {
        vm.prank(owner);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, 0, NET_AGENT_ID));
        uint256 id = _receivable(10e6);
        vm.prank(owner);
        vm.expectRevert(IFloat402Credit.OverHoldback.selector);
        c.dispute(id, 1);
    }

    function test_dispute_countedOncePerReceivable() public {
        uint256 a = _receivable(10e6);
        uint256 b = _receivable(10e6);
        vm.startPrank(owner);
        c.dispute(a, 1);
        c.dispute(a, 1);
        assertEq(c.vendorStats(netVendor).disputedCount, 1);
        c.dispute(b, 1);
        vm.stopPrank();
        assertEq(c.vendorStats(netVendor).disputedCount, 2);
    }

    // ---- settlement

    function test_settle_beforeDue_reverts() public {
        uint256 id = _receivable(10e6);
        vm.warp(_due(id) - 1);
        vm.expectRevert(IFloat402Credit.NotDue.selector);
        c.settle(id);
    }

    function test_settle_paysHolder_burns_atDueExactly() public {
        uint256 id = _receivable(10e6);
        vm.warp(_due(id));
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Credit.ReceivableSettled(id, netVendor, 10e6);
        vm.prank(stranger); // anyone may settle
        uint256 paid = c.settle(id);
        assertEq(paid, 10e6);
        assertEq(usdc.balanceOf(netVendor), 10e6);
        assertFalse(rcv.exists(id));
        vm.expectRevert();
        IERC721(address(rcv)).ownerOf(id);
        assertEq(t.encumbered(), 0);
        assertEq(t.floatBalance(), 9_990e6);
        IFloat402Credit.VendorStats memory s = c.vendorStats(netVendor);
        assertEq(s.settledCount, 1);
        assertEq(s.paidVolume, 10e6);
    }

    function test_settle_paysCurrentHolder_afterSale() public {
        uint256 id = _receivable(10e6);
        vm.prank(netVendor);
        IERC721(address(rcv)).transferFrom(netVendor, pool, id);
        vm.warp(_due(id));
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Credit.ReceivableSettled(id, pool, 10e6);
        c.settle(id);
        assertEq(usdc.balanceOf(pool), 10e6);
        assertEq(usdc.balanceOf(netVendor), 0);
    }

    function test_settle_afterDispute_paysRemainder() public {
        uint256 id = _receivable(10e6);
        vm.prank(owner);
        c.dispute(id, 1e6);
        vm.warp(_due(id));
        uint256 paid = c.settle(id);
        assertEq(paid, 9e6);
        assertEq(usdc.balanceOf(netVendor), 9e6);
        assertEq(t.encumbered(), 0);
        assertEq(t.freeAssets(), t.totalValue());
    }

    function test_settle_twice_reverts() public {
        uint256 id = _receivable(10e6);
        vm.warp(_due(id));
        c.settle(id);
        vm.expectRevert(IFloat402Credit.UnknownReceivable.selector);
        c.settle(id);
    }

    function test_settle_unknown_reverts() public {
        vm.expectRevert(IFloat402Credit.UnknownReceivable.selector);
        c.settle(99);
    }

    function test_settle_pullsShortfallFromVault() public {
        uint256 id = _receivable(10e6);
        vm.prank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 7)); // floatTarget -> 0
        vm.prank(operator);
        t.sweep(10_000e6); // all cash into the vault: the promised money earns yield
        assertEq(t.floatBalance(), 0);
        vm.warp(_due(id));
        vm.expectEmit(false, false, false, true, address(t));
        emit IFloat402Treasury.Refilled(10e6);
        c.settle(id);
        assertEq(usdc.balanceOf(netVendor), 10e6);
        assertEq(t.floatBalance(), 0);
        assertEq(t.vaultAssets(), 9_990e6);
        assertEq(t.encumbered(), 0);
    }

    function test_settle_notBlockedByPriceGateOrBrake() public {
        uint256 id = _receivable(10e6);
        feed.set(0.9e8, block.timestamp); // 10% depeg
        assertTrue(t.pokePriceGate());
        vm.prank(owner);
        t.brake(agent);
        vm.warp(_due(id));
        assertEq(c.settle(id), 10e6);
        assertEq(usdc.balanceOf(netVendor), 10e6);
    }

    // ---- payment-proven ERC-8004 reputation

    function test_setReputationRegistry_ownerOnly_emits() public {
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        c.setReputationRegistry(address(rep));
        vm.expectEmit(false, false, false, true, address(t));
        emit IFloat402Credit.ReputationRegistrySet(address(rep));
        vm.prank(owner);
        c.setReputationRegistry(address(rep));
        assertEq(c.reputationRegistry(), address(rep));
    }

    function test_settle_writesPositiveReputation() public {
        _setRegistry();
        uint256 id = _receivable(10e6);
        vm.warp(_due(id));
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Credit.ReputationWritten(netVendor, NET_AGENT_ID, 100, true);
        c.settle(id);
        assertEq(rep.calls(), 1);
        assertEq(rep.lastCaller(), address(t), "the payer itself writes");
        assertEq(rep.lastAgentId(), NET_AGENT_ID);
        assertEq(rep.lastValue(), int128(100));
        assertEq(rep.lastDecimals(), 0);
        assertEq(rep.lastTag1(), "float402");
        assertEq(rep.lastTag2(), "settled");
        assertEq(rep.lastEndpoint(), "");
        assertEq(rep.lastUri(), "");
        assertEq(rep.lastHash(), bytes32(id));
    }

    function test_dispute_writesNegativeReputationOnce_andNoPositiveLater() public {
        _setRegistry();
        uint256 id = _receivable(10e6);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Credit.ReputationWritten(netVendor, NET_AGENT_ID, -100, true);
        vm.prank(owner);
        c.dispute(id, 3e5);
        assertEq(rep.calls(), 1);
        assertEq(rep.lastValue(), int128(-100));
        assertEq(rep.lastTag2(), "disputed");
        assertEq(rep.lastHash(), bytes32(id));

        vm.prank(owner);
        c.dispute(id, 3e5);
        assertEq(rep.calls(), 1, "one score per receivable");

        vm.warp(_due(id));
        c.settle(id);
        assertEq(rep.calls(), 1, "no positive score after a dispute");
    }

    function test_reputation_registryDown_neverBlocksMoney() public {
        _setRegistry();
        rep.setBroken(true);
        uint256 id = _receivable(10e6);
        vm.warp(_due(id));
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Credit.ReputationWritten(netVendor, NET_AGENT_ID, 100, false);
        assertEq(c.settle(id), 10e6);
        assertEq(usdc.balanceOf(netVendor), 10e6);
    }

    function test_reputation_skippedWithoutRegistry() public {
        uint256 id = _receivable(10e6);
        vm.warp(_due(id));
        vm.recordLogs();
        c.settle(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, address(t), IFloat402Credit.ReputationWritten.selector), 0);
    }

    function test_reputation_skippedWithoutAgentId() public {
        _setRegistry();
        vm.prank(owner);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, HOLDBACK, 0));
        uint256 id = _receivable(10e6);
        vm.prank(owner);
        c.dispute(id, 1);
        vm.warp(_due(id));
        vm.recordLogs();
        c.settle(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, address(t), IFloat402Credit.ReputationWritten.selector), 0);
        assertEq(rep.calls(), 0);
    }

    function test_rateVendor_requiresPaymentProof() public {
        _setRegistry();
        vm.startPrank(owner);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(0, 0, 77));
        vm.expectRevert(IFloat402Credit.NoPaymentProof.selector);
        c.rateVendor(vendor, 80, "quality");
        vm.stopPrank();
    }

    function test_rateVendor_afterPayment_writesWithProof() public {
        _setRegistry();
        vm.prank(owner);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(0, 0, 77));
        _redeem(vendor, 2e6);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Credit.ReputationWritten(vendor, 77, 80, true);
        vm.prank(owner);
        c.rateVendor(vendor, 80, "quality");
        assertEq(rep.calls(), 1);
        assertEq(rep.lastAgentId(), 77);
        assertEq(rep.lastValue(), int128(80));
        assertEq(rep.lastTag1(), "float402");
        assertEq(rep.lastTag2(), "quality");
        assertEq(rep.lastHash(), keccak256(abi.encode(vendor, uint256(2e6))), "the paid receipt is the proof");
    }

    function test_rateVendor_validation() public {
        _redeem(vendor, 2e6);
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        c.rateVendor(vendor, 80, "quality");

        vm.startPrank(owner);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(0, 0, 77));
        vm.expectRevert(IFloat402Credit.InvalidAmount.selector);
        c.rateVendor(vendor, 101, "quality");
        vm.expectRevert(IFloat402Credit.InvalidAmount.selector);
        c.rateVendor(vendor, -101, "quality");
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector); // no registry yet
        c.rateVendor(vendor, 80, "quality");
        c.setReputationRegistry(address(rep));
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(0, 0, 0));
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector); // no agent id
        c.rateVendor(vendor, 80, "quality");
        vm.stopPrank();
    }

    function test_rateVendor_registryRevert_bubbles() public {
        _setRegistry();
        vm.prank(owner);
        c.setVendorTerms(vendor, IFloat402Credit.VendorTerms(0, 0, 77));
        _redeem(vendor, 2e6);
        rep.setBroken(true);
        vm.prank(owner);
        vm.expectRevert(bytes("registry down"));
        c.rateVendor(vendor, 80, "quality");
    }

    // ---- conservation: the treasury never promises a dollar twice and pays exactly what it promised

    function testFuzz_encumberedEqualsOutstanding_andSettlementPaysIt(
        uint256 a1,
        uint256 a2,
        uint256 a3,
        uint256 d1,
        uint256 d3
    ) public {
        a1 = bound(a1, 1, PER_RECEIPT);
        a2 = bound(a2, 1, PER_RECEIPT);
        a3 = bound(a3, 1, PER_RECEIPT);
        d1 = bound(d1, 0, a1 * HOLDBACK / 10_000);
        d3 = bound(d3, 0, a3 * HOLDBACK / 10_000);
        uint256 total0 = t.totalValue();

        uint256 id1 = _receivable(a1);
        uint256 id2 = _receivable(a2);
        uint256 id3 = _receivable(a3);
        vm.startPrank(owner);
        if (d1 > 0) c.dispute(id1, d1);
        if (d3 > 0) c.dispute(id3, d3);
        vm.stopPrank();

        uint256 owed = (a1 - d1) + a2 + (a3 - d3);
        assertEq(t.encumbered(), owed);
        assertEq(rcv.outstanding(id1) + rcv.outstanding(id2) + rcv.outstanding(id3), owed);
        assertEq(t.freeAssets(), total0 - owed);

        vm.warp(_due(id1));
        c.settle(id2);
        c.settle(id1);
        c.settle(id3);
        assertEq(usdc.balanceOf(netVendor), owed);
        assertEq(t.encumbered(), 0);
        assertEq(t.totalValue(), total0 - owed);
    }
}
