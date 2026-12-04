// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";

/// @notice Float402 core · card F-01 · catalog F1. Test-first (written by the chief before the code).
///         Story: a company's AI agents pay API vendors with signed cumulative x402 receipts; the treasury pays only inside the
///         rules. The spend gate is the agent version of ProofVault's price gate: when the rule breaks, money stops (the agent
///         is braked, the receipt is kept for review), and a looping agent can never drain more than one hour's limit.
contract F1_TreasuryTest is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint256 constant OTHER_KEY = 0x0B0B;
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days; // a day boundary; tests start at DAY0 + 1 hours

    MockERC20 usdc;
    TestVault vault;
    MockAggregator feed;
    Float402Treasury t;

    address owner = makeAddr("cfo");
    address operator = makeAddr("keeper");
    address sentinelAddr = makeAddr("jev");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor");
    address vendor2 = makeAddr("vendor2");
    address stranger = makeAddr("stranger");
    address agent;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        vault = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        t = new Float402Treasury(address(usdc), address(vault), owner);

        usdc.mint(company, 10_000e6);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(10_000e6);
        vm.stopPrank();

        vm.startPrank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setVendor(vendor, true);
        t.setAgentVendor(agent, vendor, true);
        t.setRoles(operator, sentinelAddr);
        t.setPriceGate(address(feed), 200, 1 days);
        vm.stopPrank();
    }

    // ---- helpers

    function _receipt(uint256 cumulative) internal view returns (IFloat402Treasury.Receipt memory r) {
        r = IFloat402Treasury.Receipt(agent, vendor, cumulative, keccak256(abi.encode(cumulative)), uint64(block.timestamp + 1 hours));
    }

    function _sign(uint256 key, IFloat402Treasury.Receipt memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, t.hashReceipt(r));
        return abi.encodePacked(rr, s, v);
    }

    function _redeem(uint256 cumulative) internal returns (uint256) {
        IFloat402Treasury.Receipt memory r = _receipt(cumulative);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.prank(vendor);
        return t.redeem(r, sig);
    }

    /// five receipts of 10 USDC inside the current hour = exactly the hourly limit
    function _spendFullHour(uint256 startCumulative) internal returns (uint256 cumulative) {
        cumulative = startCumulative;
        for (uint256 i; i < 5; i++) {
            cumulative += PER_RECEIPT;
            _redeem(cumulative);
        }
    }

    // ---- wiring

    function test_constructor_wiring() public view {
        assertEq(t.asset(), address(usdc));
        assertEq(t.vault(), address(vault));
        assertEq(t.owner(), owner);
        assertEq(t.operator(), operator);
        assertEq(t.sentinel(), sentinelAddr);
        assertEq(t.floatBalance(), 10_000e6);
        assertEq(t.encumbered(), 0);
    }

    function test_constructor_vaultAssetMismatch_reverts() public {
        MockERC20 other = new MockERC20("Other", "OTH", 6);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        new Float402Treasury(address(other), address(vault), owner);
    }

    function test_fund_pullsAndEmits() public {
        usdc.mint(stranger, 5e6);
        vm.startPrank(stranger);
        usdc.approve(address(t), 5e6);
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Treasury.Funded(stranger, 5e6);
        t.fund(5e6);
        vm.stopPrank();
        assertEq(t.floatBalance(), 10_005e6);
    }

    // ---- happy path: cumulative receipts

    function test_redeem_paysIncrementToVendor() public {
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Treasury.Redeemed(agent, vendor, 1e6, 1e6, r.requestHash);
        vm.prank(stranger); // anyone may relay; money still goes to r.vendor
        uint256 paid = t.redeem(r, sig);
        assertEq(paid, 1e6);
        assertEq(usdc.balanceOf(vendor), 1e6);
        assertEq(t.paidCumulative(agent, vendor), 1e6);
        assertEq(t.spentInDay(agent), 1e6);
        assertEq(t.spentInHour(agent), 1e6);
        assertEq(t.floatBalance(), 10_000e6 - 1e6);
    }

    function test_redeem_secondReceipt_paysOnlyDifference() public {
        _redeem(1e6);
        uint256 paid = _redeem(3_500_000);
        assertEq(paid, 2_500_000);
        assertEq(usdc.balanceOf(vendor), 3_500_000);
        assertEq(t.paidCumulative(agent, vendor), 3_500_000);
    }

    function test_redeem_latestOnly_skipsIntermediateReceipts() public {
        // the vendor holds many receipts but redeems only the last one: one transaction for many requests
        uint256 paid = _redeem(9_990_000);
        assertEq(paid, 9_990_000);
        assertEq(usdc.balanceOf(vendor), 9_990_000);
    }

    // ---- receipt validation (order matters)

    function test_redeem_sameReceiptTwice_reverts() public {
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        t.redeem(r, sig);
        vm.expectRevert(IFloat402Treasury.NothingToPay.selector);
        t.redeem(r, sig);
    }

    function test_redeem_lowerCumulative_reverts() public {
        _redeem(5e6);
        IFloat402Treasury.Receipt memory r = _receipt(4e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.NothingToPay.selector);
        t.redeem(r, sig);
    }

    function test_redeem_wrongSigner_reverts() public {
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(OTHER_KEY, r);
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r, sig);
    }

    function test_redeem_tamperedVendor_reverts() public {
        vm.prank(owner);
        t.setVendor(vendor2, true);
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        r.vendor = vendor2; // someone tries to redirect the agent's receipt
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r, sig);
    }

    function test_redeem_tamperedAmount_reverts() public {
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        r.cumulative = 9e6;
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r, sig);
    }

    function test_redeem_malformedSignature_reverts() public {
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r, hex"1234");
    }

    function test_redeem_expired_reverts() public {
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.warp(uint256(r.deadline) + 1);
        vm.expectRevert(IFloat402Treasury.ReceiptExpired.selector);
        t.redeem(r, sig);
    }

    function test_redeem_atDeadline_ok() public {
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.warp(r.deadline);
        assertEq(t.redeem(r, sig), 1e6);
    }

    function test_redeem_unknownAgent_reverts() public {
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        r.agent = vm.addr(OTHER_KEY);
        bytes memory sig = _sign(OTHER_KEY, r);
        vm.expectRevert(IFloat402Treasury.UnknownAgent.selector);
        t.redeem(r, sig);
    }

    function test_redeem_deactivatedAgent_reverts() public {
        vm.prank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 0));
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.UnknownAgent.selector);
        t.redeem(r, sig);
    }

    function test_redeem_vendorNotAllowedGlobally_reverts() public {
        vm.prank(owner);
        t.setVendor(vendor, false);
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.VendorNotAllowed.selector);
        t.redeem(r, sig);
    }

    function test_redeem_vendorNotAllowedForAgent_reverts() public {
        vm.prank(owner);
        t.setVendor(vendor2, true); // allowed globally, not for this agent
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        r.vendor = vendor2;
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.VendorNotAllowed.selector);
        t.redeem(r, sig);
        assertFalse(t.isVendorAllowed(agent, vendor2));
        assertTrue(t.isVendorAllowed(agent, vendor));
    }

    function test_redeem_overPerReceiptMax_reverts() public {
        IFloat402Treasury.Receipt memory r = _receipt(PER_RECEIPT + 1);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.OverReceiptMax.selector);
        t.redeem(r, sig);
    }

    // ---- daily limit (hard) and the spend gate (velocity brake)

    function test_dailyLimit_hardCap_reverts() public {
        uint256 c = _spendFullHour(0); // hour 1: 50
        vm.warp(block.timestamp + 1 hours);
        c = _spendFullHour(c); // hour 2: 100
        vm.warp(block.timestamp + 1 hours);
        c = _spendFullHour(c); // hour 3: 150
        vm.warp(block.timestamp + 1 hours);
        c = _spendFullHour(c); // hour 4: 200 spent, 25 left in the daily bucket (K-05: it refills 8.33 per hour)
        assertEq(t.spentInDay(agent), 175e6);
        vm.warp(block.timestamp + 1 hours); // daily bucket now holds 33.33: three receipts fit, the fourth does not
        c = _redeem(c + PER_RECEIPT) + c;
        c = _redeem(c + PER_RECEIPT) + c;
        c = _redeem(c + PER_RECEIPT) + c;
        IFloat402Treasury.Receipt memory r = _receipt(c + PER_RECEIPT);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.OverDailyLimit.selector);
        t.redeem(r, sig);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None), "daily cap is a hard stop, not a brake");
    }

    function test_dailyBucket_refillsFullyAfterADay() public {
        uint256 c = _spendFullHour(0);
        vm.warp(DAY0 + 1 days + 1 hours);
        assertEq(t.spentInDay(agent), 0);
        assertEq(t.spentInHour(agent), 0);
        assertEq(_redeem(c + PER_RECEIPT), PER_RECEIPT);
    }

    function test_hourBucket_refillsAfterAnHour() public {
        uint256 c = _spendFullHour(0);
        assertEq(t.spentInHour(agent), HOURLY);
        vm.warp(block.timestamp + 1 hours);
        assertEq(t.spentInHour(agent), 0);
        assertEq(t.spentInDay(agent), 41_666_667, "50 spent, 8.33 of the daily bucket refilled in the hour");
        assertEq(_redeem(c + PER_RECEIPT), PER_RECEIPT);
    }

    function test_spendGate_loopingAgent_brakedWithoutPayment() public {
        uint256 c = _spendFullHour(0); // 50 = hourly limit, all paid
        uint256 vendorBefore = usdc.balanceOf(vendor);
        IFloat402Treasury.Receipt memory r = _receipt(c + PER_RECEIPT);
        bytes memory sig = _sign(AGENT_KEY, r);

        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Treasury.AgentBraked(agent, IFloat402Treasury.BrakeCause.Velocity, vendor, PER_RECEIPT);
        vm.prank(vendor);
        uint256 paid = t.redeem(r, sig); // does NOT revert: the brake must stick

        assertEq(paid, 0, "nothing paid past the velocity limit");
        assertEq(usdc.balanceOf(vendor), vendorBefore);
        assertEq(t.paidCumulative(agent, vendor), c, "receipt not consumed");
        assertEq(t.spentInHour(agent), HOURLY);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Velocity));
        assertEq(t.available(agent, vendor), 0);
    }

    function test_spendGate_brakeHoldsInNextHour() public {
        uint256 c = _spendFullHour(0);
        _redeem(c + PER_RECEIPT); // trips the brake
        vm.warp(block.timestamp + 1 hours);
        IFloat402Treasury.Receipt memory r = _receipt(c + PER_RECEIPT);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(
            abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.Velocity)
        );
        t.redeem(r, sig);
    }

    function test_spendGate_afterOwnerReview_sameReceiptPays() public {
        uint256 c = _spendFullHour(0);
        _redeem(c + PER_RECEIPT); // braked, vendor's claim kept
        vm.warp(block.timestamp + 1 hours);
        vm.expectEmit(true, true, false, false, address(t));
        emit IFloat402Treasury.AgentUnbraked(agent, owner);
        vm.prank(owner);
        t.unbrake(agent);
        assertEq(_redeem(c + PER_RECEIPT), PER_RECEIPT, "vendor is paid for delivered work after review");
    }

    function test_unbrake_onlyOwner() public {
        vm.prank(sentinelAddr);
        t.brake(agent);
        vm.prank(sentinelAddr);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.unbrake(agent);
    }

    // ---- manual brake (Jev sentinel / owner)

    function test_sentinelBrake_stopsPayments() public {
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Treasury.AgentBraked(agent, IFloat402Treasury.BrakeCause.Sentinel, sentinelAddr, 0);
        vm.prank(sentinelAddr);
        t.brake(agent);
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(
            abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.Sentinel)
        );
        t.redeem(r, sig);
    }

    function test_ownerBrake_causeOwner() public {
        vm.prank(owner);
        t.brake(agent);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Owner));
    }

    function test_brake_alreadyBraked_keepsFirstCause() public {
        vm.prank(sentinelAddr);
        t.brake(agent);
        vm.prank(owner);
        t.brake(agent);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel));
    }

    function test_brake_stranger_reverts() public {
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotSentinelOrOwner.selector);
        t.brake(agent);
    }

    // ---- price gate on the payment stablecoin (Resolv lesson, fail-closed)

    function test_priceGate_depeg_blocksPayments() public {
        feed.set(0.97e8, block.timestamp); // 300 bps > 200
        (bool ok, uint256 dev) = t.priceGateStatus();
        assertFalse(ok);
        assertEq(dev, 300);
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.PaymentsArePaused.selector);
        t.redeem(r, sig);
        assertEq(t.available(agent, vendor), 0);
    }

    function test_priceGate_atLimit_ok() public {
        feed.set(0.98e8, block.timestamp); // exactly 200 bps: allowed (strict >)
        (bool ok, uint256 dev) = t.priceGateStatus();
        assertTrue(ok);
        assertEq(dev, 200);
        assertEq(_redeem(1e6), 1e6);
    }

    function test_priceGate_abovePeg_alsoCounts() public {
        feed.set(1.03e8, block.timestamp);
        (bool ok, uint256 dev) = t.priceGateStatus();
        assertFalse(ok);
        assertEq(dev, 300);
    }

    function test_priceGate_stale_failsClosed() public {
        vm.warp(block.timestamp + 1 days + 1);
        (bool ok, uint256 dev) = t.priceGateStatus();
        assertFalse(ok);
        assertEq(dev, type(uint256).max);
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.PaymentsArePaused.selector);
        t.redeem(r, sig);
    }

    function test_priceGate_feedReverts_failsClosed() public {
        feed.setBroken(true);
        (bool ok, uint256 dev) = t.priceGateStatus();
        assertFalse(ok);
        assertEq(dev, type(uint256).max);
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.PaymentsArePaused.selector);
        t.redeem(r, sig);
    }

    function test_priceGate_nonPositiveAnswer_failsClosed() public {
        feed.set(0, block.timestamp);
        (bool ok,) = t.priceGateStatus();
        assertFalse(ok);
        feed.set(-1, block.timestamp);
        (ok,) = t.priceGateStatus();
        assertFalse(ok);
    }

    function test_priceGate_disabled_noCheck() public {
        vm.prank(owner);
        t.setPriceGate(address(0), 999, 999);
        (address f, uint16 bps, uint32 st) = t.priceGate();
        assertEq(f, address(0));
        assertEq(bps, 0);
        assertEq(st, 0);
        feed.setBroken(true);
        (bool ok, uint256 dev) = t.priceGateStatus();
        assertTrue(ok);
        assertEq(dev, 0);
        assertEq(_redeem(1e6), 1e6);
    }

    function test_pokePriceGate_anyoneLatches_ownerResumes() public {
        feed.set(0.95e8, block.timestamp);
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Treasury.PaymentsPaused(stranger, 500);
        vm.prank(stranger);
        assertTrue(t.pokePriceGate());
        assertTrue(t.paymentsPaused());

        feed.set(1e8, block.timestamp); // feed recovers, but the pause is latched until a human looks
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.PaymentsArePaused.selector);
        t.redeem(r, sig);

        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.resumePayments();

        vm.expectEmit(true, false, false, false, address(t));
        emit IFloat402Treasury.PaymentsResumed(owner);
        vm.prank(owner);
        t.resumePayments();
        assertFalse(t.paymentsPaused());
        assertEq(t.redeem(r, sig), 1e6);
    }

    function test_resumePayments_whileFailing_reverts() public {
        feed.set(0.95e8, block.timestamp);
        t.pokePriceGate();
        vm.prank(owner);
        vm.expectRevert(IFloat402Treasury.GateStillFailing.selector);
        t.resumePayments();
    }

    function test_pokePriceGate_healthy_noop() public {
        vm.recordLogs();
        assertFalse(t.pokePriceGate());
        assertEq(vm.getRecordedLogs().length, 0);
        assertFalse(t.paymentsPaused());
    }

    // ---- available() = what a vendor may serve before payment (x402 verify)

    function test_available_reflectsAllRules() public {
        assertEq(t.available(agent, vendor), PER_RECEIPT, "min(daily 200, hourly 50, perReceipt 10, float)");
        _redeem(45e6 - 40e6); // 5
        _redeem(15e6); // 15
        _redeem(25e6); // 25
        _redeem(35e6); // 35
        _redeem(45e6); // 45 spent this hour
        assertEq(t.available(agent, vendor), 5e6, "hourly left");
        assertEq(t.available(agent, vendor2), 0, "vendor not allowed");
        assertEq(t.available(vm.addr(OTHER_KEY), vendor), 0, "unknown agent");
    }

    function test_available_cappedByFloat() public {
        vm.prank(owner);
        t.ownerWithdraw(owner, 10_000e6 - 3e6);
        assertEq(t.available(agent, vendor), 3e6);
    }

    // ---- config (owner only, validated)

    function test_setters_onlyOwner() public {
        vm.startPrank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 0));
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setVendor(vendor2, true);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setAgentVendor(agent, vendor2, true);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setRoles(stranger, stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setPriceGate(address(0), 0, 0);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.transferOwnership(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.ownerWithdraw(stranger, 1);
        vm.stopPrank();
    }

    function test_setAgent_invalidConfig_reverts() public {
        vm.startPrank(owner);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(100e6, 101e6, 10e6, 0)); // hourly > daily
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(100e6, 50e6, 51e6, 0)); // perReceipt > hourly
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(100e6, 50e6, 0, 0)); // perReceipt 0
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setAgent(address(0), IFloat402Treasury.AgentConfig(100e6, 50e6, 10e6, 0));
        vm.stopPrank();
    }

    function test_setAgent_storesAndEmits() public {
        address a2 = makeAddr("agent2");
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Treasury.AgentSet(a2, 100e6, 40e6, 5e6, 42);
        vm.prank(owner);
        t.setAgent(a2, IFloat402Treasury.AgentConfig(100e6, 40e6, 5e6, 42));
        IFloat402Treasury.AgentConfig memory c = t.agentConfig(a2);
        assertEq(c.dailyLimit, 100e6);
        assertEq(c.hourlyLimit, 40e6);
        assertEq(c.perReceiptMax, 5e6);
        assertEq(c.agentId, 42);
    }

    function test_setPriceGate_invalid_reverts() public {
        vm.startPrank(owner);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setPriceGate(address(feed), 0, 1 days);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setPriceGate(address(feed), 10_001, 1 days);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setPriceGate(address(feed), 200, 0);
        vm.stopPrank();
    }

    function test_transferOwnership_movesControl() public {
        address passkeyApprover = makeAddr("passkeyApprover");
        vm.expectEmit(true, true, false, false, address(t));
        emit IFloat402Treasury.OwnershipTransferred(owner, passkeyApprover);
        vm.prank(owner);
        t.transferOwnership(passkeyApprover);
        assertEq(t.owner(), passkeyApprover);
        vm.prank(owner);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setVendor(vendor2, true);
    }

    // ---- money: float target, sweep to vault, refill, owner withdraw

    function test_floatTarget_sumOfActiveDailyLimits() public {
        assertEq(t.floatTarget(), DAILY);
        address a2 = makeAddr("agent2");
        vm.startPrank(owner);
        t.setAgent(a2, IFloat402Treasury.AgentConfig(100e6, 40e6, 5e6, 0));
        assertEq(t.floatTarget(), DAILY + 100e6);
        t.setAgent(a2, IFloat402Treasury.AgentConfig(60e6, 40e6, 5e6, 0)); // update replaces, not adds
        assertEq(t.floatTarget(), DAILY + 60e6);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 0)); // deactivate
        assertEq(t.floatTarget(), 60e6);
        vm.stopPrank();
    }

    function test_sweep_keepsTodaysBudgetInCash() public {
        vm.prank(operator);
        t.sweep(10_000e6 - DAILY);
        assertEq(t.floatBalance(), DAILY);
        assertEq(t.vaultAssets(), 10_000e6 - DAILY);
        assertEq(t.totalValue(), 10_000e6);
        assertEq(t.freeAssets(), 10_000e6);
        vm.prank(operator);
        vm.expectRevert(IFloat402Treasury.BelowFloatTarget.selector);
        t.sweep(1);
    }

    function test_sweep_moreThanFloat_reverts() public {
        vm.prank(operator);
        vm.expectRevert(IFloat402Treasury.BelowFloatTarget.selector);
        t.sweep(10_000e6 + 1);
    }

    function test_sweep_emits() public {
        vm.expectEmit(false, false, false, true, address(t));
        emit IFloat402Treasury.Swept(1_000e6, 1_000e6); // empty test vault: 1 share per asset
        vm.prank(operator);
        t.sweep(1_000e6);
        assertEq(t.vaultShares(), 1_000e6);
    }

    function test_sweepAndRefill_onlyOperator() public {
        vm.prank(owner);
        vm.expectRevert(IFloat402Treasury.NotOperator.selector);
        t.sweep(1);
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOperator.selector);
        t.refill(1);
    }

    function test_refill_pullsFromVault() public {
        vm.prank(operator);
        t.sweep(9_000e6);
        vm.expectEmit(false, false, false, true, address(t));
        emit IFloat402Treasury.Refilled(500e6);
        vm.prank(operator);
        t.refill(500e6);
        assertEq(t.floatBalance(), 1_500e6);
        assertEq(t.vaultAssets(), 8_500e6);
    }

    function test_vaultLocked_todaysBudgetStillPays() public {
        // the yield side can freeze (Morpho fully borrowed); agents still spend from the float
        vm.prank(operator);
        t.sweep(10_000e6 - DAILY);
        vm.mockCallRevert(address(vault), abi.encodeWithSelector(IERC4626.withdraw.selector), "locked");
        assertEq(_redeem(PER_RECEIPT), PER_RECEIPT);
        vm.prank(operator);
        vm.expectRevert();
        t.refill(1e6);
    }

    function test_redeem_insufficientFloat_reverts() public {
        vm.prank(owner);
        t.ownerWithdraw(owner, 10_000e6 - 5e6);
        IFloat402Treasury.Receipt memory r = _receipt(PER_RECEIPT);
        bytes memory sig = _sign(AGENT_KEY, r);
        vm.expectRevert(IFloat402Treasury.InsufficientFloat.selector);
        t.redeem(r, sig);
    }

    function test_ownerWithdraw_limits() public {
        vm.prank(operator);
        t.sweep(9_000e6);
        vm.startPrank(owner);
        vm.expectRevert(IFloat402Treasury.ExceedsFree.selector);
        t.ownerWithdraw(owner, 10_000e6 + 1);
        vm.expectRevert(IFloat402Treasury.InsufficientFloat.selector);
        t.ownerWithdraw(owner, 1_000e6 + 1); // free, but in the vault: refill first
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Treasury.OwnerWithdrawn(owner, 1_000e6);
        t.ownerWithdraw(owner, 1_000e6);
        vm.stopPrank();
        assertEq(usdc.balanceOf(owner), 1_000e6);
    }

    // ---- EIP-712: one digest for Solidity and the TypeScript x402 package (card F-04 asserts the same constants)

    function test_hashReceipt_crossLanguageVector() public {
        vm.chainId(43113);
        address fixedAddr = 0x00000000000000000000000000000000f4020001;
        deployCodeTo("Float402Treasury.sol:Float402Treasury", abi.encode(address(usdc), address(vault), owner), fixedAddr);
        Float402Treasury ft = Float402Treasury(fixedAddr);

        assertEq(ft.RECEIPT_TYPEHASH(), 0xa2192c776aaf39100bf6dbc96aa23d86cf65e252e33fe64e4a3fb8cc18b42b14);
        IFloat402Treasury.Receipt memory r = IFloat402Treasury.Receipt(
            0x007563bC6eb5F66d47EF9A9a7ac220c64F8Fa8Df, // vm.addr(0xA6E47)
            0x000000000000000000000000000000000000bEEF,
            1_234_567,
            keccak256("float402-request-0"),
            1_900_000_000
        );
        assertEq(r.agent, vm.addr(AGENT_KEY));
        assertEq(ft.hashReceipt(r), 0x4736948d12fcdb96d96a97b7d05ff213b7b43bf95bd604b37a02def115e9e3f4);

        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, ft.hashReceipt(r));
        assertEq(
            abi.encodePacked(rr, s, v),
            hex"22fe06c1c35c7fa89de7c2b438ee41053779d61353b6cb40d7357ae30ada871b76ffb1256bc6828dbb158bab9dcb081b0106c1385c3838d72805257f25d499711b"
        );
    }

    function test_receipt_boundToTreasury_noCrossReplay() public {
        Float402Treasury t2 = new Float402Treasury(address(usdc), address(vault), owner);
        usdc.mint(address(t2), 100e6);
        vm.startPrank(owner);
        t2.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 0));
        t2.setVendor(vendor, true);
        t2.setAgentVendor(agent, vendor, true);
        vm.stopPrank();
        IFloat402Treasury.Receipt memory r = _receipt(1e6);
        bytes memory sig = _sign(AGENT_KEY, r); // signed for treasury t
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t2.redeem(r, sig);
    }

    // ---- invariant-style check: a looping agent loses at most one hour's limit per day-window hour, and never more than daily

    function test_fuzz_neverPaysPastLimits(uint8 steps, uint32 seed) public {
        uint256 c;
        uint256 n = bound(steps, 1, 60);
        for (uint256 i; i < n; i++) {
            uint256 inc = bound(uint256(keccak256(abi.encode(seed, i))), 1, PER_RECEIPT);
            IFloat402Treasury.Receipt memory r = _receipt(c + inc);
            bytes memory sig = _sign(AGENT_KEY, r);
            try t.redeem(r, sig) returns (uint256 paid) {
                if (paid > 0) c += inc;
            } catch {}
            if (uint256(keccak256(abi.encode(seed, i, "warp"))) % 4 == 0) vm.warp(block.timestamp + 20 minutes);
            assertLe(t.spentInHour(agent), HOURLY);
            assertLe(t.spentInDay(agent), DAILY);
        }
        assertEq(usdc.balanceOf(vendor), t.paidCumulative(agent, vendor));
        assertEq(usdc.balanceOf(vendor) + t.floatBalance(), 10_000e6);
    }
}
