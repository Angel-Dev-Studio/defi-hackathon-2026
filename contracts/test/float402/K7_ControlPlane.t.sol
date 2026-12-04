// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockTeleporter} from "../mocks/MockTeleporter.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {IcmPeer} from "../../src/icm/IcmPeer.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {
    IFloat402ControlPlane,
    IFloat402ControlReceiver,
    Float402ControlActions as A
} from "../../src/float402/IFloat402ControlPlane.sol";
import {IFloat402TokenBucket} from "../../src/float402/IFloat402TokenBucket.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {IPasskeyApprover} from "../../src/float402/IPasskeyApprover.sol";
import {PasskeyApprover} from "../../src/float402/PasskeyApprover.sol";
import {PasskeyPolicyGovernor} from "../../src/proofvault/l2/PasskeyPolicyGovernor.sol";

/// @notice Float402 · card K-06 · "L1 control plane -> C-Chain, tighten-only, via ICM". Test-first.
///         The institution's L1 (PasskeyPolicyGovernor, passkey-signed orders) reaches the Float402 treasury on C-Chain through a
///         small receiver (Float402ControlReceiver, built on IcmPeer) that holds the treasury's single `controlPlane` role.
///         That role may ONLY tighten: brake an agent, lower an agent's limits, revoke an agent's vendor permission, write an
///         audit marker. It can never raise a limit, add a vendor, unbrake, refill a bucket or move money. Loosening and all
///         money movement stay with the owner (the M-of-N PasskeyApprover). If ICM is late or never arrives, C-Chain works as before.
///         The receiver contract does not exist yet: it is loaded with deployCode("Float402ControlReceiver.sol:...") from
///         contracts/src/float402/Float402ControlReceiver.sol, so these tests compile now and fail until the coding card lands.
abstract contract K7Base is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint256 constant AGENT2_KEY = 0xA6E48;
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days;
    uint256 constant T0 = DAY0 + 5 hours + 777;

    MockERC20 usdc;
    TestVault vault;
    MockAggregator feed;
    Float402Treasury t;
    IFloat402ControlPlane cpi;
    IFloat402TokenBucket tb;

    address owner = makeAddr("cfo");
    address operator = makeAddr("keeper");
    address sentinelAddr = makeAddr("jev");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor");
    address vendor2 = makeAddr("vendor2");
    address stranger = makeAddr("stranger");
    address agent;
    address agent2;
    address ghost = makeAddr("neverConfiguredAgent");

    mapping(address => mapping(address => uint256)) cumOf;

    function _baseSetUp() internal {
        vm.warp(T0);
        agent = vm.addr(AGENT_KEY);
        agent2 = vm.addr(AGENT2_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        vault = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        t = new Float402Treasury(address(usdc), address(vault), owner);
        cpi = IFloat402ControlPlane(address(t));
        tb = IFloat402TokenBucket(address(t));

        usdc.mint(company, 10_000e6);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(10_000e6);
        vm.stopPrank();

        vm.startPrank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setAgent(agent2, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 8));
        t.setVendor(vendor, true);
        t.setVendor(vendor2, true);
        t.setAgentVendor(agent, vendor, true);
        t.setAgentVendor(agent, vendor2, true);
        t.setAgentVendor(agent2, vendor, true);
        t.setRoles(operator, sentinelAddr);
        t.setPriceGate(address(feed), 200, 100 * 365 days);
        vm.stopPrank();
    }

    // ---- helpers

    function _keyOf(address ag) internal view returns (uint256) {
        return ag == agent ? AGENT_KEY : AGENT2_KEY;
    }

    function _receipt(address ag, address v, uint256 cumulative) internal view returns (IFloat402Treasury.Receipt memory) {
        return IFloat402Treasury.Receipt(ag, v, cumulative, keccak256(abi.encode(cumulative)), uint64(block.timestamp + 1 hours));
    }

    function _sign(address ag, IFloat402Treasury.Receipt memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(_keyOf(ag), t.hashReceipt(r));
        return abi.encodePacked(rr, s, v);
    }

    /// redeem `inc` more for (ag, v); the counter only moves when something was paid
    function _pay(address ag, address v, uint256 inc) internal returns (uint256 paid) {
        IFloat402Treasury.Receipt memory r = _receipt(ag, v, cumOf[ag][v] + inc);
        bytes memory sig = _sign(ag, r);
        vm.prank(v);
        paid = t.redeem(r, sig);
        if (paid != 0) cumOf[ag][v] += paid;
    }

    function _payN(address ag, address v, uint256 n) internal {
        for (uint256 i; i < n; i++) {
            assertEq(_pay(ag, v, PER_RECEIPT), PER_RECEIPT, "receipt must pay");
        }
    }

    function _expectPayRevert(address ag, address v, uint256 inc, bytes memory err) internal {
        IFloat402Treasury.Receipt memory r = _receipt(ag, v, cumOf[ag][v] + inc);
        bytes memory sig = _sign(ag, r);
        vm.expectRevert(err);
        vm.prank(v);
        t.redeem(r, sig);
    }

    function _cfg(address ag) internal view returns (IFloat402Treasury.AgentConfig memory) {
        return t.agentConfig(ag);
    }

    function _braked(address ag) internal view returns (bool) {
        return t.brakeCause(ag) != IFloat402Treasury.BrakeCause.None;
    }

    /// everything the control plane must never be able to increase, for 3 agents x 2 vendors (order is fixed)
    function _spendVector() internal view returns (uint256[] memory v) {
        address[3] memory ags = [agent, agent2, ghost];
        address[2] memory vs = [vendor, vendor2];
        v = new uint256[](3 * 5 + 3 * 2 * 2 + 1);
        uint256 k;
        for (uint256 i; i < 3; i++) {
            IFloat402Treasury.AgentConfig memory c = t.agentConfig(ags[i]);
            v[k++] = c.dailyLimit;
            v[k++] = c.hourlyLimit;
            v[k++] = c.perReceiptMax;
            v[k++] = tb.hourlyAvailable(ags[i]);
            v[k++] = tb.dailyAvailable(ags[i]);
            for (uint256 j; j < 2; j++) {
                v[k++] = t.available(ags[i], vs[j]);
                v[k++] = t.isVendorAllowed(ags[i], vs[j]) ? 1 : 0;
            }
        }
        v[k++] = t.floatTarget();
    }

    /// money held by everyone who matters, plus the treasury's vault shares
    function _moneyVector(address extra) internal view returns (uint256[] memory v) {
        v = new uint256[](9);
        v[0] = usdc.balanceOf(address(t));
        v[1] = usdc.balanceOf(vendor);
        v[2] = usdc.balanceOf(vendor2);
        v[3] = usdc.balanceOf(agent);
        v[4] = usdc.balanceOf(owner);
        v[5] = usdc.balanceOf(extra);
        v[6] = usdc.balanceOf(address(vault));
        v[7] = t.vaultShares();
        v[8] = t.encumbered();
    }
}

// =====================================================================================================================
// Treasury side: the `controlPlane` role and its four tighten-only functions
// =====================================================================================================================

contract K7_ControlPlaneTreasuryTest is K7Base {
    address cp = makeAddr("controlPlaneReceiver");

    function setUp() public {
        _baseSetUp();
        // low-level on purpose: against a treasury without the K-06 role this must not abort setUp, so that every test below
        // fails (or passes) on its own merit; test_controlPlane_isSetByTheOwner pins that the call itself works
        vm.prank(owner);
        address(t).call(abi.encodeCall(IFloat402ControlPlane.setControlPlane, (cp)));
    }

    function test_controlPlane_isSetByTheOwner() public view {
        assertEq(cpi.controlPlane(), cp);
    }

    // ---- the role

    function test_controlPlane_isUnsetUntilTheOwnerSetsIt() public {
        Float402Treasury fresh = new Float402Treasury(address(usdc), address(vault), owner);
        assertEq(IFloat402ControlPlane(address(fresh)).controlPlane(), address(0));
        assertEq(cpi.controlPlane(), cp);
    }

    function test_setControlPlane_ownerOnly_andEmits() public {
        address other = makeAddr("otherControlPlane");
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        cpi.setControlPlane(other);
        vm.prank(cp);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        cpi.setControlPlane(other);
        vm.prank(sentinelAddr);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        cpi.setControlPlane(other);

        vm.expectEmit(true, false, false, false, address(t));
        emit IFloat402ControlPlane.ControlPlaneSet(other);
        vm.prank(owner);
        cpi.setControlPlane(other);
        assertEq(cpi.controlPlane(), other);
    }

    function test_setControlPlane_zeroSwitchesItOff() public {
        vm.prank(owner);
        cpi.setControlPlane(address(0));
        assertEq(cpi.controlPlane(), address(0));
        vm.prank(cp);
        vm.expectRevert(IFloat402ControlPlane.NotControlPlane.selector);
        cpi.lowerAgentLimits(agent, 100e6, 30e6, 5e6);
        // and a zero-address caller can never pass the check (msg.sender is never 0)
        vm.prank(cp);
        vm.expectRevert(IFloat402Treasury.NotSentinelOrOwner.selector);
        t.brake(agent);
    }

    function test_setControlPlane_replacesTheOldOne() public {
        address other = makeAddr("otherControlPlane");
        vm.prank(owner);
        cpi.setControlPlane(other);
        vm.prank(cp);
        vm.expectRevert(IFloat402ControlPlane.NotControlPlane.selector);
        cpi.recordControl(bytes32(uint256(1)));
        vm.prank(other);
        cpi.recordControl(bytes32(uint256(1)));
    }

    function test_tightenFunctions_rejectEveryoneButTheControlPlane() public {
        address[6] memory callers = [stranger, owner, operator, sentinelAddr, agent, vendor];
        for (uint256 i; i < callers.length; i++) {
            vm.startPrank(callers[i]);
            vm.expectRevert(IFloat402ControlPlane.NotControlPlane.selector);
            cpi.lowerAgentLimits(agent, 100e6, 30e6, 5e6);
            vm.expectRevert(IFloat402ControlPlane.NotControlPlane.selector);
            cpi.revokeAgentVendor(agent, vendor);
            vm.expectRevert(IFloat402ControlPlane.NotControlPlane.selector);
            cpi.recordControl(bytes32(uint256(1)));
            vm.stopPrank();
        }
        assertEq(_cfg(agent).dailyLimit, DAILY);
        assertTrue(t.isVendorAllowed(agent, vendor));
    }

    // ---- brake

    function test_brake_byControlPlane_causeIsControlPlane() public {
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Treasury.AgentBraked(agent, IFloat402Treasury.BrakeCause.ControlPlane, cp, 0);
        vm.prank(cp);
        t.brake(agent);
        assertEq(uint256(t.brakeCause(agent)), uint256(IFloat402Treasury.BrakeCause.ControlPlane));
        assertEq(uint256(t.brakeCause(agent)), 4, "append-only enum: ControlPlane is value 4");
        assertEq(t.available(agent, vendor), 0, "a braked agent has nothing to spend");
        _expectPayRevert(agent, vendor, PER_RECEIPT, abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.ControlPlane));
        assertFalse(_braked(agent2), "other agents untouched");
    }

    function test_brake_alreadyBraked_isANoop_causeAndEventUnchanged() public {
        vm.prank(owner);
        t.brake(agent);
        vm.recordLogs();
        vm.prank(cp);
        t.brake(agent);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 0, "no event on a no-op brake");
        assertEq(uint256(t.brakeCause(agent)), uint256(IFloat402Treasury.BrakeCause.Owner), "cause stays Owner");
    }

    function test_brake_otherCallersStillRejected() public {
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotSentinelOrOwner.selector);
        t.brake(agent);
        vm.prank(operator);
        vm.expectRevert(IFloat402Treasury.NotSentinelOrOwner.selector);
        t.brake(agent);
        // the existing roles behave as before
        vm.prank(sentinelAddr);
        t.brake(agent);
        assertEq(uint256(t.brakeCause(agent)), uint256(IFloat402Treasury.BrakeCause.Sentinel));
        vm.prank(owner);
        t.brake(agent2);
        assertEq(uint256(t.brakeCause(agent2)), uint256(IFloat402Treasury.BrakeCause.Owner));
    }

    function test_unbrake_isOwnerOnly_controlPlaneCannotLiftABrake() public {
        vm.prank(cp);
        t.brake(agent);
        vm.prank(cp);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.unbrake(agent);
        assertTrue(_braked(agent));
        vm.prank(owner);
        t.unbrake(agent);
        assertFalse(_braked(agent));
        assertEq(_pay(agent, vendor, PER_RECEIPT), PER_RECEIPT, "owner unbrake restores service");
    }

    // ---- lowerAgentLimits

    function test_lower_happy_updatesConfigBucketsViewsAndFloatTarget() public {
        assertEq(t.floatTarget(), 2 * DAILY);
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Treasury.AgentSet(agent, 100e6, 30e6, 5e6, 7);
        vm.prank(cp);
        cpi.lowerAgentLimits(agent, 100e6, 30e6, 5e6);
        IFloat402Treasury.AgentConfig memory c = _cfg(agent);
        assertEq(c.dailyLimit, 100e6);
        assertEq(c.hourlyLimit, 30e6);
        assertEq(c.perReceiptMax, 5e6);
        assertEq(c.agentId, 7, "agentId is kept");
        assertEq(tb.dailyAvailable(agent), 100e6, "full bucket capped at the new capacity immediately");
        assertEq(tb.hourlyAvailable(agent), 30e6);
        assertEq(t.available(agent, vendor), 5e6);
        assertEq(t.floatTarget(), DAILY + 100e6, "floatTarget drops by the daily difference");
        assertEq(_cfg(agent2).dailyLimit, DAILY, "other agents untouched");
    }

    function test_lower_neverAddsTokens_partlySpentBucketsOnlyGetCapped() public {
        _payN(agent, vendor, 4); // hourly 10e6 left, daily 160e6 left
        assertEq(tb.hourlyAvailable(agent), 10e6);
        assertEq(tb.dailyAvailable(agent), 160e6);
        vm.prank(cp);
        cpi.lowerAgentLimits(agent, 150e6, 30e6, 10e6);
        assertEq(tb.hourlyAvailable(agent), 10e6, "hourly: min(10, 30) = 10, NOT refilled to 30");
        assertEq(tb.dailyAvailable(agent), 150e6, "daily: min(160, 150) = 150");
    }

    function test_lower_refillsWithOldRatesFirst_thenRefillsAtTheNewRate() public {
        _payN(agent, vendor, 5); // hourly empty
        assertEq(tb.hourlyAvailable(agent), 0);
        vm.warp(block.timestamp + 1800);
        assertEq(tb.hourlyAvailable(agent), 25e6, "old rate: 50e6 per hour");
        vm.prank(cp);
        cpi.lowerAgentLimits(agent, 200e6, 40e6, 10e6);
        assertEq(tb.hourlyAvailable(agent), 25e6, "what accrued under the old rate stays, nothing lost, nothing added");
        vm.warp(block.timestamp + 900);
        assertEq(tb.hourlyAvailable(agent), 35e6, "from now on 40e6 per hour: 900 s add 10e6");
        vm.warp(block.timestamp + 3600);
        assertEq(tb.hourlyAvailable(agent), 40e6, "new capacity");
    }

    function test_lower_equalValues_isAnIdempotentNoop() public {
        _payN(agent, vendor, 2);
        uint256 h = tb.hourlyAvailable(agent);
        uint256 d = tb.dailyAvailable(agent);
        vm.prank(cp);
        cpi.lowerAgentLimits(agent, DAILY, HOURLY, PER_RECEIPT);
        assertEq(tb.hourlyAvailable(agent), h);
        assertEq(tb.dailyAvailable(agent), d);
        assertEq(_cfg(agent).dailyLimit, DAILY);
        assertEq(t.floatTarget(), 2 * DAILY);
    }

    function test_lower_perReceiptOnly_andTheNewCapBitesAtRedeem() public {
        vm.prank(cp);
        cpi.lowerAgentLimits(agent, DAILY, HOURLY, 5e6);
        _expectPayRevert(agent, vendor, 6e6, abi.encodeWithSelector(IFloat402Treasury.OverReceiptMax.selector));
        assertEq(_pay(agent, vendor, 5e6), 5e6);
        assertEq(tb.hourlyAvailable(agent), HOURLY - 5e6, "no side effect on the buckets");
    }

    function test_lower_raisingAnyLimit_revertsNotLowering_andChangesNothing() public {
        uint256[] memory before = _spendVector();
        vm.startPrank(cp);
        vm.expectRevert(IFloat402ControlPlane.NotLowering.selector);
        cpi.lowerAgentLimits(agent, DAILY + 1, HOURLY, PER_RECEIPT);
        vm.expectRevert(IFloat402ControlPlane.NotLowering.selector);
        cpi.lowerAgentLimits(agent, DAILY, HOURLY + 1, PER_RECEIPT);
        vm.expectRevert(IFloat402ControlPlane.NotLowering.selector);
        cpi.lowerAgentLimits(agent, DAILY, HOURLY, PER_RECEIPT + 1);
        vm.expectRevert(IFloat402ControlPlane.NotLowering.selector);
        cpi.lowerAgentLimits(agent, 150e6, HOURLY, PER_RECEIPT + 1); // two go down, one goes up: still a raise
        vm.expectRevert(IFloat402ControlPlane.NotLowering.selector);
        cpi.lowerAgentLimits(agent, type(uint128).max, type(uint128).max, type(uint128).max);
        vm.stopPrank();
        uint256[] memory after_ = _spendVector();
        for (uint256 i; i < before.length; i++) {
            assertEq(after_[i], before[i], "a refused lowering leaves every number alone");
        }
    }

    function test_lower_invalidConfig_revertsInvalidConfig_neverDeactivates() public {
        vm.startPrank(cp);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        cpi.lowerAgentLimits(agent, 0, 0, 0); // would deactivate (and reset the buckets): the control plane uses brake instead
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        cpi.lowerAgentLimits(agent, DAILY, HOURLY, 0);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        cpi.lowerAgentLimits(agent, 40e6, 50e6, 10e6); // hourly above daily
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        cpi.lowerAgentLimits(agent, DAILY, 10e6, 11e6); // per-receipt above hourly (and above the old per-receipt): config check comes first
        vm.stopPrank();
        assertEq(_cfg(agent).dailyLimit, DAILY, "still active");
    }

    function test_lower_unknownOrInactiveAgent_revertsUnknownAgent_beforeAnyOtherCheck() public {
        vm.startPrank(cp);
        vm.expectRevert(IFloat402Treasury.UnknownAgent.selector);
        cpi.lowerAgentLimits(ghost, 1e6, 1e6, 1e6);
        vm.expectRevert(IFloat402Treasury.UnknownAgent.selector);
        cpi.lowerAgentLimits(ghost, 0, 0, 0);
        vm.stopPrank();
        vm.prank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 7));
        vm.prank(cp);
        vm.expectRevert(IFloat402Treasury.UnknownAgent.selector);
        cpi.lowerAgentLimits(agent, 1e6, 1e6, 1e6);
        assertEq(t.floatTarget(), DAILY, "inactive agent: floatTarget not touched by the refused call");
    }

    function test_lower_matchesOwnerSetAgentForTheSameNumbers_whenOnlyLowering() public {
        // the control plane's effect on a lowering equals the owner's setAgent (K-05 D3) for the same target config
        _payN(agent, vendor, 3);
        uint256 snap = vm.snapshotState();
        vm.prank(cp);
        cpi.lowerAgentLimits(agent, 120e6, 35e6, 7e6);
        uint256[] memory viaCp = _spendVector();
        vm.revertToState(snap);
        vm.prank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(120e6, 35e6, 7e6, 7));
        uint256[] memory viaOwner = _spendVector();
        for (uint256 i; i < viaCp.length; i++) {
            assertEq(viaCp[i], viaOwner[i], "same effect as setAgent");
        }
    }

    function test_owner_canLoosenAfterTheControlPlaneTightened() public {
        vm.startPrank(cp);
        t.brake(agent);
        cpi.lowerAgentLimits(agent, 100e6, 30e6, 5e6);
        cpi.revokeAgentVendor(agent, vendor);
        vm.stopPrank();
        vm.startPrank(owner);
        t.unbrake(agent);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setAgentVendor(agent, vendor, true);
        vm.stopPrank();
        assertEq(_cfg(agent).dailyLimit, DAILY);
        assertEq(_pay(agent, vendor, PER_RECEIPT), PER_RECEIPT, "loosening stays with the owner and works");
    }

    // ---- revokeAgentVendor

    function test_revoke_removesOnlyThatAgentVendorPair() public {
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Treasury.AgentVendorSet(agent, vendor, false);
        vm.prank(cp);
        cpi.revokeAgentVendor(agent, vendor);
        assertFalse(t.isVendorAllowed(agent, vendor));
        assertEq(t.available(agent, vendor), 0);
        _expectPayRevert(agent, vendor, PER_RECEIPT, abi.encodeWithSelector(IFloat402Treasury.VendorNotAllowed.selector));
        assertTrue(t.isVendorAllowed(agent, vendor2), "same agent, other vendor: untouched");
        assertTrue(t.isVendorAllowed(agent2, vendor), "other agent, same vendor: untouched");
        assertEq(_pay(agent, vendor2, PER_RECEIPT), PER_RECEIPT);
        assertEq(_pay(agent2, vendor, PER_RECEIPT), PER_RECEIPT);
    }

    function test_revoke_isIdempotent_andWorksOnNeverAllowedPairs() public {
        vm.startPrank(cp);
        cpi.revokeAgentVendor(agent, vendor);
        cpi.revokeAgentVendor(agent, vendor);
        cpi.revokeAgentVendor(agent2, vendor2); // never allowed
        cpi.revokeAgentVendor(ghost, vendor);
        vm.stopPrank();
        assertFalse(t.isVendorAllowed(agent, vendor));
        assertFalse(t.isVendorAllowed(agent2, vendor2));
    }

    function test_revoke_cannotBeUsedToAllow_ownerCanReAllow() public {
        vm.prank(cp);
        cpi.revokeAgentVendor(agent, vendor);
        // the only way back is the owner
        vm.prank(cp);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setAgentVendor(agent, vendor, true);
        vm.prank(owner);
        t.setAgentVendor(agent, vendor, true);
        assertTrue(t.isVendorAllowed(agent, vendor));
    }

    // ---- recordControl

    function test_recordControl_onlyEmits_changesNoState() public {
        uint256[] memory before = _spendVector();
        bytes32 ref = keccak256("L1 audit record 42");
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402ControlPlane.ControlRecorded(ref, cp);
        vm.prank(cp);
        cpi.recordControl(ref);
        vm.prank(cp);
        cpi.recordControl(bytes32(0)); // any value, also zero, also repeated
        uint256[] memory after_ = _spendVector();
        for (uint256 i; i < before.length; i++) {
            assertEq(after_[i], before[i]);
        }
        assertFalse(_braked(agent));
        assertEq(_cfg(agent).dailyLimit, DAILY);
    }

    // ---- what the control plane can NOT do

    function test_controlPlane_isNotOwner_noOperator_noSentinelPowers() public {
        IFloat402Treasury.AgentConfig memory big = IFloat402Treasury.AgentConfig(1_000e6, 500e6, 100e6, 7);
        bytes[16] memory calls = [
            abi.encodeCall(IFloat402Treasury.setAgent, (agent, big)),
            abi.encodeCall(IFloat402Treasury.setVendor, (vendor, false)),
            abi.encodeCall(IFloat402Treasury.setAgentVendor, (agent, vendor, true)),
            abi.encodeCall(IFloat402Treasury.setRoles, (cp, cp)),
            abi.encodeCall(IFloat402Treasury.setPriceGate, (address(0), 0, 0)),
            abi.encodeCall(IFloat402Treasury.resumePayments, ()),
            abi.encodeCall(IFloat402Treasury.transferOwnership, (cp)),
            abi.encodeCall(IFloat402ControlPlane.setControlPlane, (address(0))),
            abi.encodeCall(IFloat402Treasury.unbrake, (agent)),
            abi.encodeCall(IFloat402Treasury.ownerWithdraw, (cp, 1)),
            abi.encodeCall(IFloat402Treasury.sweep, (1)),
            abi.encodeCall(IFloat402Treasury.refill, (1)),
            abi.encodeWithSignature("setVendorTerms(address,(uint32,uint16,uint256))", vendor, uint32(30), uint16(100), uint256(1)),
            abi.encodeWithSignature("dispute(uint256,uint256)", uint256(1), uint256(1)),
            abi.encodeWithSignature("setReputationRegistry(address)", cp),
            abi.encodeWithSignature("rateVendor(address,int128,string)", vendor, int128(1), "x")
        ];
        uint256[] memory before = _spendVector();
        for (uint256 i; i < calls.length; i++) {
            vm.prank(cp);
            (bool ok, bytes memory ret) = address(t).call(calls[i]);
            assertFalse(ok, "the control plane must not be able to call this");
            bytes4 sel = bytes4(ret);
            assertTrue(
                sel == IFloat402Treasury.NotOwner.selector || sel == IFloat402Treasury.NotOperator.selector,
                "refused for lack of role, not for another reason"
            );
        }
        uint256[] memory after_ = _spendVector();
        for (uint256 i; i < before.length; i++) {
            assertEq(after_[i], before[i]);
        }
        assertEq(t.owner(), owner);
        assertEq(cpi.controlPlane(), cp);
    }

    function test_controlPlane_holdsNoMoneyAndCannotMoveAny() public {
        uint256[] memory before = _moneyVector(cp);
        vm.startPrank(cp);
        t.brake(agent);
        cpi.lowerAgentLimits(agent2, 100e6, 30e6, 5e6);
        cpi.revokeAgentVendor(agent2, vendor);
        cpi.recordControl(bytes32(uint256(9)));
        vm.stopPrank();
        uint256[] memory after_ = _moneyVector(cp);
        for (uint256 i; i < before.length; i++) {
            assertEq(after_[i], before[i], "no unit of money moved");
        }
    }

    // ---- the owner stays the approver: setControlPlane is a CRITICAL action

    uint256 constant PASSKEY = 0xCF0;
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;

    function _auth(bytes32 challenge) internal returns (IPasskeyApprover.WebAuthnAuth memory a) {
        a.authenticatorData = abi.encodePacked(sha256(bytes("float402.app")), bytes1(0x05), uint32(1));
        a.clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(challenge)),
            '","origin":"https://float402.app","crossOrigin":false}'
        );
        a.typeIndex = 1;
        a.challengeIndex = 23;
        bytes32 digest = sha256(abi.encodePacked(a.authenticatorData, sha256(bytes(a.clientDataJSON))));
        (bytes32 r, bytes32 s) = vm.signP256(PASSKEY, digest);
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s));
        a.r = r;
        a.s = s;
    }

    function test_setControlPlane_goesThroughTheApproversCriticalClass() public {
        (uint256 x, uint256 y) = vm.publicKeyP256(PASSKEY);
        PasskeyApprover ap = new PasskeyApprover(bytes32(x), bytes32(y), address(t));
        vm.prank(owner);
        t.transferOwnership(address(ap)); // production wiring: the approver owns the treasury

        address other = makeAddr("newControlPlane");
        bytes memory data = abi.encodeCall(IFloat402ControlPlane.setControlPlane, (other));
        assertEq(
            uint256(ap.classOf(address(t), data)), uint256(IPasskeyApprover.ActionClass.Critical), "setControlPlane is critical"
        );
        // not flagged operational, so it can only ever be changed at the critical threshold
        assertFalse(ap.isOperational(address(t), IFloat402ControlPlane.setControlPlane.selector));

        uint256 deadline = block.timestamp + 10 minutes;
        bytes32 challenge = keccak256(abi.encode(block.chainid, address(ap), ap.nonce(), address(t), keccak256(data), deadline));
        ap.execute(address(t), data, deadline, _auth(challenge));
        assertEq(cpi.controlPlane(), other, "executed through the approver");

        // and the old control plane is out
        vm.prank(cp);
        vm.expectRevert(IFloat402ControlPlane.NotControlPlane.selector);
        cpi.recordControl(bytes32(0));
    }
}

// =====================================================================================================================
// C-Chain receiver + full path from the L1 governor
// =====================================================================================================================

contract K7_ControlPlaneReceiverTest is K7Base {
    bytes32 constant L1_ID = keccak256("float402-control-plane-l1");
    bytes32 constant C_ID = keccak256("fuji-c-chain");
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;

    MockTeleporter tL1;
    MockTeleporter tC;
    PasskeyPolicyGovernor gov;
    IFloat402ControlReceiver recv;
    IcmPeer recvPeer;

    uint256 passkey = 0xA11CE;
    address relayerEoa = makeAddr("anyRelayer");
    address institution = makeAddr("institutionOwner");
    uint256 nextNonce; // test-side counter for direct deliveries

    event ControlOrderApplied(uint256 indexed nonce, uint8 indexed action, address indexed agent);

    function setUp() public {
        _baseSetUp();
        tL1 = new MockTeleporter(L1_ID);
        tC = new MockTeleporter(C_ID);
        tL1.link(tC);
        tC.link(tL1);

        (uint256 qx, uint256 qy) = vm.publicKeyP256(passkey);
        gov = new PasskeyPolicyGovernor(address(tL1), institution, bytes32(qx), bytes32(qy));
        address r = deployCode(
            "Float402ControlReceiver.sol:Float402ControlReceiver", abi.encode(address(tC), institution, address(t))
        );
        recv = IFloat402ControlReceiver(r);
        recvPeer = IcmPeer(r);
        vm.startPrank(institution);
        gov.setPeer(C_ID, r);
        recvPeer.setPeer(L1_ID, address(gov));
        vm.stopPrank();
        vm.prank(owner);
        IFloat402ControlPlane(address(t)).setControlPlane(r);
    }

    // ---- helpers

    function _data(uint8 action, bytes memory payload) internal pure returns (bytes memory) {
        return abi.encode(action, payload);
    }

    function _msg(uint256 n, address target, bytes memory data) internal pure returns (bytes memory) {
        return abi.encode(n, target, data);
    }

    function _deliverRaw(bytes32 src, address sender, bytes memory m) internal {
        vm.prank(address(tC));
        recvPeer.receiveTeleporterMessage(src, sender, m);
    }

    /// a message exactly as the governor emits it, delivered by the (mock) Teleporter for the configured peer
    function _deliver(uint256 n, uint8 action, bytes memory payload) internal {
        _deliverRaw(L1_ID, address(gov), _msg(n, address(recv), _data(action, payload)));
    }

    function _brakeP(address ag) internal pure returns (bytes memory) {
        return abi.encode(ag);
    }

    function _lowerP(address ag, uint128 d, uint128 h, uint128 p) internal pure returns (bytes memory) {
        return abi.encode(ag, d, h, p);
    }

    function _revokeP(address ag, address v) internal pure returns (bytes memory) {
        return abi.encode(ag, v);
    }

    /// a WebAuthn assertion exactly as a browser passkey produces it (same shape as the G2-09 tests)
    function _auth(uint256 key, bytes32 challenge, bytes1 flags)
        internal
        returns (PasskeyPolicyGovernor.WebAuthnAuth memory a)
    {
        a.authenticatorData = abi.encodePacked(keccak256("float402.l1"), flags, uint32(1));
        a.clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(challenge)),
            '","origin":"https://float402.app","crossOrigin":false}'
        );
        a.typeIndex = 1;
        a.challengeIndex = 23;
        bytes32 digest = sha256(abi.encodePacked(a.authenticatorData, sha256(bytes(a.clientDataJSON))));
        (bytes32 r, bytes32 s) = vm.signP256(key, digest);
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s)); // low-s, as OZ P256 requires
        a.r = r;
        a.s = s;
    }

    /// the L1 step: a passkey-signed order submitted to the governor on the L1 (not yet delivered)
    function _l1Order(PasskeyPolicyGovernor g, uint256 key, address target, bytes memory data) internal {
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _auth(key, g.actionHash(target, data, g.nonce()), 0x05);
        vm.prank(relayerEoa);
        g.submit(target, data, a);
    }

    function _l1Order(uint8 action, bytes memory payload) internal {
        _l1Order(gov, passkey, address(recv), _data(action, payload));
    }

    /// L1 order + relay to C-Chain
    function _send(uint8 action, bytes memory payload) internal {
        _l1Order(action, payload);
        tL1.relay();
    }

    // ---- wiring

    function test_wiring() public {
        assertEq(recv.treasury(), address(t));
        assertEq(address(recvPeer.teleporter()), address(tC));
        assertEq(recvPeer.peerChainId(), L1_ID);
        assertEq(recvPeer.peer(), address(gov));
        assertEq(recvPeer.owner(), institution);
        assertEq(cpi.controlPlane(), address(recv), "the receiver IS the treasury's control plane");
        assertEq(usdc.balanceOf(address(recv)), 0);
    }

    function test_constructor_zeroTreasury_reverts() public {
        vm.expectRevert(IFloat402ControlReceiver.ZeroAddress.selector);
        deployCode("Float402ControlReceiver.sol:Float402ControlReceiver", abi.encode(address(tC), institution, address(0)));
    }

    function test_setPeer_ownerOnly() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        recvPeer.setPeer(L1_ID, stranger);
    }

    // ---- the demo: a passkey-signed order on the L1 reaches the treasury on C-Chain

    function test_demo_passkeyFreezeOrder_brakesTheAgentOnCChain() public {
        bytes memory data = _data(A.BRAKE, _brakeP(agent));
        _l1Order(gov, passkey, address(recv), data);
        assertEq(gov.nonce(), 1, "the L1 order is recorded on the L1");
        assertFalse(_braked(agent), "nothing happens on C-Chain until ICM delivers");
        vm.expectEmit(true, true, true, false, address(recv));
        emit ControlOrderApplied(0, A.BRAKE, agent);
        tL1.relay();
        assertEq(uint256(t.brakeCause(agent)), uint256(IFloat402Treasury.BrakeCause.ControlPlane));
        assertEq(t.available(agent, vendor), 0);
        _expectPayRevert(agent, vendor, PER_RECEIPT, abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.ControlPlane));
        assertTrue(recv.orderApplied(0));
        assertFalse(_braked(agent2));
    }

    function test_fullPath_lowerLimits() public {
        _payN(agent, vendor, 2); // hourly 30 left
        _l1Order(A.LOWER_LIMITS, _lowerP(agent, 100e6, 25e6, 5e6));
        vm.expectEmit(true, true, true, false, address(recv));
        emit ControlOrderApplied(0, A.LOWER_LIMITS, agent);
        tL1.relay();
        IFloat402Treasury.AgentConfig memory c = _cfg(agent);
        assertEq(c.dailyLimit, 100e6);
        assertEq(c.hourlyLimit, 25e6);
        assertEq(c.perReceiptMax, 5e6);
        assertEq(tb.hourlyAvailable(agent), 25e6, "min(30, 25)");
        assertEq(tb.dailyAvailable(agent), 100e6, "min(180, 100)");
        assertEq(t.floatTarget(), DAILY + 100e6);
    }

    function test_fullPath_revokeVendor() public {
        _l1Order(A.REVOKE_VENDOR, _revokeP(agent, vendor));
        vm.expectEmit(true, true, true, false, address(recv));
        emit ControlOrderApplied(0, A.REVOKE_VENDOR, agent);
        tL1.relay();
        assertFalse(t.isVendorAllowed(agent, vendor));
        assertTrue(t.isVendorAllowed(agent, vendor2));
        assertEq(t.available(agent, vendor), 0);
    }

    function test_fullPath_recordControl() public {
        bytes32 ref = keccak256("audit record on the L1");
        _l1Order(A.RECORD, abi.encode(ref));
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402ControlPlane.ControlRecorded(ref, address(recv));
        tL1.relay();
        assertTrue(recv.orderApplied(0));
        assertFalse(_braked(agent));
        assertEq(_cfg(agent).dailyLimit, DAILY);
    }

    function test_fullPath_fourOrdersInSequence() public {
        _send(A.RECORD, abi.encode(bytes32(uint256(1))));
        _send(A.REVOKE_VENDOR, _revokeP(agent2, vendor));
        _send(A.LOWER_LIMITS, _lowerP(agent, 80e6, 40e6, 10e6));
        _send(A.BRAKE, _brakeP(agent));
        assertEq(gov.nonce(), 4);
        for (uint256 i; i < 4; i++) {
            assertTrue(recv.orderApplied(i));
        }
        assertFalse(recv.orderApplied(4));
        assertFalse(t.isVendorAllowed(agent2, vendor));
        assertEq(_cfg(agent).dailyLimit, 80e6);
        assertTrue(_braked(agent));
    }

    function test_fullPath_noOrderMovesMoney() public {
        uint256[] memory before = _moneyVector(address(recv));
        _send(A.BRAKE, _brakeP(agent));
        _send(A.LOWER_LIMITS, _lowerP(agent2, 100e6, 30e6, 5e6));
        _send(A.REVOKE_VENDOR, _revokeP(agent2, vendor));
        _send(A.RECORD, abi.encode(bytes32(uint256(7))));
        uint256[] memory after_ = _moneyVector(address(recv));
        for (uint256 i; i < before.length; i++) {
            assertEq(after_[i], before[i], "no unit of money moved");
        }
    }

    function test_l1OrderEncoding_roundTrip() public {
        _l1Order(A.LOWER_LIMITS, _lowerP(agent, 100e6, 30e6, 5e6));
        (bytes32 dst, address destination, address sender, bytes memory message, uint256 gasLimit) = tL1.outbox(0);
        assertEq(dst, C_ID);
        assertEq(destination, address(recv), "ICM destination is the receiver");
        assertEq(sender, address(gov), "ICM origin sender is the governor");
        assertEq(gasLimit, recvPeer.requiredGasLimit());
        (uint256 n, address target, bytes memory data) = abi.decode(message, (uint256, address, bytes));
        assertEq(n, 0);
        assertEq(target, address(recv));
        (uint8 action, bytes memory payload) = abi.decode(data, (uint8, bytes));
        assertEq(action, A.LOWER_LIMITS);
        (address ag, uint128 d, uint128 h, uint128 p) = abi.decode(payload, (address, uint128, uint128, uint128));
        assertEq(ag, agent);
        assertEq(d, 100e6);
        assertEq(h, 30e6);
        assertEq(p, 5e6);
        assertEq(gov.actionHash(address(recv), data, 0), gov.actionHash(address(recv), _data(A.LOWER_LIMITS, _lowerP(agent, 100e6, 30e6, 5e6)), 0));
    }

    function test_governorOrder_withoutTheCorrectPasskey_neverLeavesTheL1() public {
        bytes memory data = _data(A.BRAKE, _brakeP(agent));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _auth(0xB0B, gov.actionHash(address(recv), data, 0), 0x05);
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov.submit(address(recv), data, a);
        assertEq(tL1.pending(), 0);
    }

    function test_worstOrder_fitsTheDefaultRequiredGasLimit() public {
        _l1Order(A.LOWER_LIMITS, _lowerP(agent, 100e6, 30e6, 5e6));
        uint256 g = gasleft();
        tL1.relay(); // the mock calls the receiver with gas = requiredGasLimit (300_000 by default)
        uint256 used = g - gasleft();
        assertLt(used, 250_000, "well inside the 300k ICM gas limit");
        assertEq(_cfg(agent).dailyLimit, 100e6);
    }

    // ---- rejections: who may speak

    function test_reject_callerIsNotTheTeleporter() public {
        bytes memory m = _msg(0, address(recv), _data(A.BRAKE, _brakeP(agent)));
        vm.prank(stranger);
        vm.expectRevert(IcmPeer.NotTeleporter.selector);
        recvPeer.receiveTeleporterMessage(L1_ID, address(gov), m);
        MockTeleporter evil = new MockTeleporter(C_ID); // another messenger instance, right payload, right origin
        vm.prank(address(evil));
        vm.expectRevert(IcmPeer.NotTeleporter.selector);
        recvPeer.receiveTeleporterMessage(L1_ID, address(gov), m);
        vm.prank(address(gov)); // even the governor address itself, calling directly
        vm.expectRevert(IcmPeer.NotTeleporter.selector);
        recvPeer.receiveTeleporterMessage(L1_ID, address(gov), m);
        assertFalse(_braked(agent));
    }

    function test_reject_wrongSourceChain() public {
        bytes32 other = keccak256("some-other-l1");
        bytes memory m = _msg(0, address(recv), _data(A.BRAKE, _brakeP(agent)));
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, other, address(gov)));
        _deliverRaw(other, address(gov), m);
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, C_ID, address(gov)));
        _deliverRaw(C_ID, address(gov), m); // a message "from C-Chain itself"
        assertFalse(_braked(agent));
    }

    function test_reject_wrongOriginSender() public {
        bytes memory m = _msg(0, address(recv), _data(A.BRAKE, _brakeP(agent)));
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, L1_ID, stranger));
        _deliverRaw(L1_ID, stranger, m);
        // a second governor on the same L1 (e.g. an attacker's copy with its own passkey) is not the peer either
        PasskeyPolicyGovernor evilGov = new PasskeyPolicyGovernor(address(tL1), stranger, bytes32(uint256(1)), bytes32(uint256(2)));
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, L1_ID, address(evilGov)));
        _deliverRaw(L1_ID, address(evilGov), m);
        assertFalse(_braked(agent));
    }

    function test_reject_peerNotConfigured() public {
        address r2 = deployCode(
            "Float402ControlReceiver.sol:Float402ControlReceiver", abi.encode(address(tC), institution, address(t))
        );
        vm.prank(address(tC));
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, L1_ID, address(gov)));
        IcmPeer(r2).receiveTeleporterMessage(L1_ID, address(gov), _msg(0, r2, _data(A.BRAKE, _brakeP(agent))));
        vm.prank(address(tC));
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, bytes32(0), address(0)));
        IcmPeer(r2).receiveTeleporterMessage(bytes32(0), address(0), _msg(0, r2, _data(A.BRAKE, _brakeP(agent))));
    }

    function test_reject_orderAddressedToAnotherContract() public {
        // a signed order for a different target (e.g. for the treasury itself, or for the PolicyAdminReceiver) is not ours
        bytes memory raw = abi.encodeCall(IFloat402Treasury.unbrake, (agent));
        vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.WrongTarget.selector, address(t)));
        _deliverRaw(L1_ID, address(gov), _msg(0, address(t), raw));
        vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.WrongTarget.selector, stranger));
        _deliverRaw(L1_ID, address(gov), _msg(0, stranger, _data(A.BRAKE, _brakeP(agent))));
        // end to end: the governor happily signs and sends it, the receiver refuses to execute it
        _l1Order(gov, passkey, address(t), raw);
        vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.WrongTarget.selector, address(t)));
        tL1.relay();
        assertEq(tL1.pending(), 1, "still queued, never applied");
    }

    function test_reject_rawCalldataOrder_receiverDoesNotForwardArbitraryCalls() public {
        // the receiver understands action codes only; it must not execute calldata aimed at itself
        vm.prank(owner);
        t.brake(agent);
        bytes memory rawUnbrake = abi.encodeCall(IFloat402Treasury.unbrake, (agent));
        vm.expectRevert();
        _deliverRaw(L1_ID, address(gov), _msg(0, address(recv), rawUnbrake));
        assertTrue(_braked(agent), "no way to unbrake from the L1");
    }

    // ---- rejections: what may be said

    function test_reject_unknownActionCodes() public {
        uint8[4] memory codes = [0, 5, 6, 255];
        for (uint256 i; i < codes.length; i++) {
            vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.UnknownAction.selector, codes[i]));
            _deliver(i, codes[i], _brakeP(agent));
            assertFalse(recv.orderApplied(i), "a refused order does not burn its nonce");
        }
        assertFalse(_braked(agent));
    }

    function test_reject_malformedPayloads() public {
        vm.expectRevert();
        _deliver(0, A.BRAKE, hex"1234"); // not an address
        vm.expectRevert();
        _deliver(0, A.LOWER_LIMITS, abi.encode(agent)); // payload too short
        vm.expectRevert();
        _deliver(0, A.LOWER_LIMITS, abi.encode(agent, uint256(type(uint128).max) + 1, uint256(1), uint256(1))); // does not fit uint128
        vm.expectRevert();
        _deliver(0, A.REVOKE_VENDOR, abi.encode(agent)); // vendor missing
        vm.expectRevert();
        _deliver(0, A.RECORD, hex""); // no ref
        vm.expectRevert();
        _deliverRaw(L1_ID, address(gov), hex"deadbeef"); // not even a message
        assertFalse(recv.orderApplied(0));
        assertFalse(_braked(agent));
    }

    function test_reject_loweringThatRaises_bubblesNotLowering_nonceNotBurnt() public {
        vm.expectRevert(IFloat402ControlPlane.NotLowering.selector);
        _deliver(0, A.LOWER_LIMITS, _lowerP(agent, DAILY + 1, HOURLY, PER_RECEIPT));
        assertEq(_cfg(agent).dailyLimit, DAILY);
        assertFalse(recv.orderApplied(0));
        _deliver(0, A.LOWER_LIMITS, _lowerP(agent, 100e6, 30e6, 5e6)); // the same nonce is still usable
        assertEq(_cfg(agent).dailyLimit, 100e6);
    }

    function test_reject_unknownAgentAndInvalidConfig_bubble() public {
        vm.expectRevert(IFloat402Treasury.UnknownAgent.selector);
        _deliver(0, A.LOWER_LIMITS, _lowerP(ghost, 1e6, 1e6, 1e6));
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        _deliver(0, A.LOWER_LIMITS, _lowerP(agent, 0, 0, 0));
        assertEq(_cfg(agent).dailyLimit, DAILY);
    }

    function test_staleLoweringOrder_cannotLoosen() public {
        // signed while the daily limit was 200 (a legal lowering to 150); the owner has since tightened it to 100 on C-Chain
        // before the message arrives: the late order must not raise it back up to 150
        _l1Order(A.LOWER_LIMITS, _lowerP(agent, 150e6, 50e6, 10e6));
        vm.prank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(100e6, 40e6, 8e6, 7));
        vm.expectRevert(IFloat402ControlPlane.NotLowering.selector);
        tL1.relay();
        assertEq(_cfg(agent).dailyLimit, 100e6, "the owner's tighter limit stands");
    }

    function test_controlPlaneSwitchedOffByTheOwner_ordersRevert_untilTheOwnerSwitchesItOn() public {
        vm.prank(owner);
        cpi.setControlPlane(address(0));
        vm.expectRevert(IFloat402ControlPlane.NotControlPlane.selector);
        _deliver(0, A.RECORD, abi.encode(bytes32(uint256(1))));
        vm.expectRevert(IFloat402Treasury.NotSentinelOrOwner.selector);
        _deliver(0, A.BRAKE, _brakeP(agent));
        assertFalse(recv.orderApplied(0));
        vm.prank(owner);
        cpi.setControlPlane(address(recv));
        _deliver(0, A.BRAKE, _brakeP(agent));
        assertTrue(_braked(agent), "the same nonce works once the owner re-enables the receiver");
    }

    // ---- replay safety

    function test_replay_sameNonceTwice_reverts_evenWithDifferentContent() public {
        _deliver(0, A.RECORD, abi.encode(bytes32(uint256(1))));
        vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.OrderAlreadyApplied.selector, 0));
        _deliver(0, A.RECORD, abi.encode(bytes32(uint256(1))));
        vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.OrderAlreadyApplied.selector, 0));
        _deliver(0, A.BRAKE, _brakeP(agent)); // same nonce, different order: still refused
        assertFalse(_braked(agent));
    }

    function test_replay_viaTheRealGovernorMessage() public {
        _send(A.BRAKE, _brakeP(agent));
        (,,, bytes memory message,) = tL1.outbox(0);
        vm.prank(owner);
        t.unbrake(agent); // CFO deliberately lifts the freeze on C-Chain
        vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.OrderAlreadyApplied.selector, 0));
        _deliverRaw(L1_ID, address(gov), message); // a malicious relayer replays the old freeze
        assertFalse(_braked(agent), "an old order cannot re-freeze after a deliberate unbrake");
    }

    function test_unordered_laterNonceFirst_noOrderBlocksAnother() public {
        // ICM does not promise order: nonce 3 arrives first, 0 and 2 later, nonce 1 never arrives
        _deliver(3, A.RECORD, abi.encode(bytes32(uint256(3))));
        _deliver(0, A.BRAKE, _brakeP(agent));
        _deliver(2, A.REVOKE_VENDOR, _revokeP(agent2, vendor));
        assertTrue(recv.orderApplied(3));
        assertTrue(recv.orderApplied(0));
        assertTrue(recv.orderApplied(2));
        assertFalse(recv.orderApplied(1), "a lost order stays lost and blocks nobody");
        vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.OrderAlreadyApplied.selector, 3));
        _deliver(3, A.RECORD, abi.encode(bytes32(uint256(3))));
        _deliver(1, A.RECORD, abi.encode(bytes32(uint256(1)))); // and a late straggler still works
        assertTrue(recv.orderApplied(1));
    }

    function test_hugeNonce_isFine() public {
        _deliver(type(uint256).max, A.BRAKE, _brakeP(agent));
        assertTrue(recv.orderApplied(type(uint256).max));
    }

    // ---- peer rotation (new governor / new passkey)

    function test_peerChange_oldGovernorOut_newGovernorStartsAtNonceZero_oldNoncesStayConsumed() public {
        (uint256 qx2, uint256 qy2) = vm.publicKeyP256(0xA11CE2);
        PasskeyPolicyGovernor gov2 = new PasskeyPolicyGovernor(address(tL1), institution, bytes32(qx2), bytes32(qy2));
        vm.prank(institution);
        gov2.setPeer(C_ID, address(recv));

        _send(A.BRAKE, _brakeP(agent)); // old governor, nonce 0, applied
        _l1Order(A.RECORD, abi.encode(bytes32(uint256(5)))); // old governor, nonce 1, in flight during the rotation

        vm.prank(institution);
        recvPeer.setPeer(L1_ID, address(gov2));

        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, L1_ID, address(gov)));
        tL1.relay(); // the old governor's in-flight order is refused
        assertFalse(recv.orderApplied(1), "new peer: nothing applied yet");
        assertFalse(recv.orderApplied(0), "orderApplied is per current peer: the new governor's nonce 0 is free");

        // the new governor's nonce 0 works although the old governor already used its nonce 0
        bytes memory data = _data(A.BRAKE, _brakeP(agent2));
        _deliverRaw(L1_ID, address(gov2), _msg(0, address(recv), data));
        assertTrue(_braked(agent2));
        assertTrue(recv.orderApplied(0));

        // rotate back: the old governor's nonce 0 is STILL consumed (the replay set is keyed by chain, peer and nonce)
        vm.prank(institution);
        recvPeer.setPeer(L1_ID, address(gov));
        assertTrue(recv.orderApplied(0));
        vm.expectRevert(abi.encodeWithSelector(IFloat402ControlReceiver.OrderAlreadyApplied.selector, 0));
        _deliver(0, A.BRAKE, _brakeP(agent));
        _deliver(1, A.RECORD, abi.encode(bytes32(uint256(5)))); // and its in-flight nonce 1 can still land
        assertTrue(recv.orderApplied(1));
    }

    // ---- liveness: the L1 / ICM is never on the critical path

    function test_icmNeverDelivers_cchainKeepsWorking() public {
        _l1Order(A.BRAKE, _brakeP(agent)); // the freeze order exists on the L1 but never arrives
        _l1Order(A.LOWER_LIMITS, _lowerP(agent, 50e6, 20e6, 5e6));
        assertEq(tL1.pending(), 2);

        // nothing on C-Chain depends on it: payments, the CFO's own brake/unbrake, config, funding, price gate
        assertEq(_pay(agent, vendor, PER_RECEIPT), PER_RECEIPT);
        assertEq(t.available(agent, vendor), PER_RECEIPT);
        vm.startPrank(owner);
        t.brake(agent);
        t.unbrake(agent);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(300e6, 100e6, 20e6, 7));
        t.setAgentVendor(agent, vendor2, false);
        vm.stopPrank();
        vm.prank(sentinelAddr);
        t.brake(agent2);
        assertEq(_cfg(agent).dailyLimit, 300e6);
        assertEq(_pay(agent, vendor, 20e6), 20e6);
    }

    function test_icmDelaysForDays_lateOrderStillApplies() public {
        _l1Order(A.LOWER_LIMITS, _lowerP(agent, 100e6, 30e6, 5e6));
        _payN(agent, vendor, 3);
        vm.warp(block.timestamp + 3 days);
        tL1.relay();
        assertEq(_cfg(agent).dailyLimit, 100e6, "a late tightening order is applied, not expired");
        assertEq(tb.dailyAvailable(agent), 100e6);
    }

    function test_icmRelayFailing_doesNotBlockLaterOrders() public {
        // order 0 is addressed wrongly and keeps failing at the destination; order 1 is fine and is delivered by hand
        _l1Order(gov, passkey, address(t), abi.encodeCall(IFloat402Treasury.unbrake, (agent)));
        _l1Order(A.BRAKE, _brakeP(agent));
        (,,, bytes memory second,) = tL1.outbox(1);
        _deliverRaw(L1_ID, address(gov), second);
        assertTrue(_braked(agent), "order 1 applied although order 0 never could");
    }

    // ---- PROPERTY: no sequence of control-plane messages can increase what anyone can spend, or move money

    function _prepWorld() internal {
        _payN(agent, vendor, 3);
        _payN(agent2, vendor, 2);
        vm.warp(block.timestamp + 700);
    }

    function _agentAt(uint256 i) internal view returns (address) {
        i = i % 3;
        return i == 0 ? agent : i == 1 ? agent2 : ghost;
    }

    function _vendorAt(uint256 i) internal view returns (address) {
        i = i % 3;
        return i == 0 ? vendor : i == 1 ? vendor2 : address(0xBEEF);
    }

    function _h(uint256 r, uint256 salt) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(r, salt)));
    }

    function _randomLowerPayload(uint256 r, address ag) internal view returns (bytes memory) {
        IFloat402Treasury.AgentConfig memory c = t.agentConfig(ag);
        uint128 d;
        uint128 h;
        uint128 p;
        if (_h(r, 3) % 2 == 0) {
            // mostly-valid lowering built from the current config (may still hit 0, or the unknown agent)
            d = uint128(uint256(c.dailyLimit) * (1 + _h(r, 4) % 100) / 100);
            h = uint128(uint256(c.hourlyLimit) * (1 + _h(r, 5) % 100) / 100);
            p = uint128(uint256(c.perReceiptMax) * (1 + _h(r, 6) % 100) / 100);
            if (h > d) h = d;
            if (p > h) p = h;
        } else {
            // arbitrary numbers, usually raises
            d = uint128(_h(r, 4) % 400e6);
            h = uint128(_h(r, 5) % 400e6);
            p = uint128(_h(r, 6) % 400e6);
        }
        return abi.encode(ag, d, h, p);
    }

    /// builds one pseudo-random control message (also invalid ones) and tries to deliver it; failures are ignored
    function _randomOrder(uint256 r) internal returns (bool ok) {
        uint8 action = uint8(_h(r, 1) % 7); // 0, 5, 6 are unknown codes
        address ag = _agentAt(_h(r, 2));
        bytes memory payload;
        if (action == A.BRAKE) {
            payload = abi.encode(ag);
        } else if (action == A.LOWER_LIMITS) {
            payload = _randomLowerPayload(r, ag);
        } else if (action == A.REVOKE_VENDOR) {
            payload = abi.encode(ag, _vendorAt(_h(r, 7)));
        } else if (action == A.RECORD) {
            payload = abi.encode(bytes32(_h(r, 8)));
        } else {
            payload = abi.encode(ag);
        }
        // fresh nonce 2/3 of the time, an already used one otherwise
        uint256 n = _h(r, 9) % 3 == 0 ? _h(r, 10) % (nextNonce + 1) : nextNonce++;
        vm.prank(address(tC));
        (ok,) = address(recv).call(
            abi.encodeCall(
                IcmPeer.receiveTeleporterMessage, (L1_ID, address(gov), _msg(n, address(recv), _data(action, payload)))
            )
        );
    }

    function _assertNotIncreased(uint256[] memory before, uint256[] memory after_, string memory what) internal pure {
        require(before.length == after_.length, "vector length");
        for (uint256 i; i < before.length; i++) {
            assertLe(after_[i], before[i], what);
        }
    }

    /// per step: limits, bucket contents, available(), allowed flags, floatTarget never go UP; a brake never goes away or
    /// changes cause; money vector identical. Between steps time passes and the OWNER keeps loosening things (which is legal
    /// and not measured), so the control plane is checked against states with plenty of room to "accidentally" loosen.
    function _ownerLoosens(uint256 r) internal {
        address ag = _agentAt(r >> 8);
        vm.startPrank(owner); // the CFO loosens: raise limits, unbrake, re-allow vendors
        t.unbrake(ag);
        if (ag != ghost) {
            t.setAgent(ag, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
            t.setAgentVendor(ag, _vendorAt(r >> 16), true);
        }
        vm.stopPrank();
    }

    function _causes() internal view returns (uint256[3] memory c) {
        c = [uint256(t.brakeCause(agent)), uint256(t.brakeCause(agent2)), uint256(t.brakeCause(ghost))];
    }

    function _checkedOrder(uint256 r) internal {
        uint256[] memory before = _spendVector();
        uint256[] memory moneyBefore = _moneyVector(address(recv));
        uint256[3] memory causeBefore = _causes();
        _randomOrder(r);
        // limits, bucket contents, available(), allowed flags, floatTarget: bigger = looser, none may grow
        _assertNotIncreased(before, _spendVector(), "a control order increased something spendable");
        uint256[] memory moneyAfter = _moneyVector(address(recv));
        for (uint256 k; k < moneyBefore.length; k++) {
            assertEq(moneyAfter[k], moneyBefore[k], "a control order moved money");
        }
        uint256[3] memory causeAfter = _causes();
        for (uint256 k; k < 3; k++) {
            if (causeBefore[k] != 0) assertEq(causeAfter[k], causeBefore[k], "a brake was lifted or re-labelled");
        }
    }

    /// per step the property holds against the state right before the message (same block). Between steps time passes and the
    /// OWNER keeps loosening things (legal, not measured), so the control plane is tested from states with plenty of room.
    function testFuzz_property_noControlSequenceCanIncreaseSpendableOrMoveMoney(uint256 seed) public {
        _prepWorld();
        for (uint256 i; i < 16; i++) {
            uint256 r = _h(seed, i);
            if (r % 6 == 5) _ownerLoosens(r);
            else _checkedOrder(r);
            vm.warp(block.timestamp + _h(r, 11) % 4000);
        }
    }

    /// the same property over time: after ANY sequence of control orders, at any later moment, nobody can spend more than in
    /// the world where the orders never arrived (two worlds from one snapshot, same clock).
    function testFuzz_property_futureSpendableNeverExceedsTheNoOrdersWorld(uint256 seed, uint32 horizon) public {
        _prepWorld();
        uint256 snap = vm.snapshotState();
        uint256 t0 = block.timestamp;
        uint256 h = uint256(horizon) % 3 days;
        for (uint256 i; i < 10; i++) {
            _randomOrder(_h(seed, i));
            vm.warp(block.timestamp + _h(seed, 100 + i) % 600); // orders trickle in over time
        }
        uint256 readAt = t0 + 6001 + h; // every order has arrived by t0 + 6000; same absolute reading time in both worlds
        vm.warp(readAt);
        uint256[] memory withOrders = _spendVector();
        vm.revertToState(snap);
        vm.warp(readAt);
        uint256[] memory without = _spendVector();
        _assertNotIncreased(without, withOrders, "orders made the future spendable amount larger");
    }

    /// money view of the same idea: whatever the orders did, the total an agent can still pull through redeem in one go is
    /// bounded by what it could pull without them (single receipt, same moment).
    function testFuzz_property_payableNowNeverExceedsWithoutOrders(uint256 seed) public {
        _prepWorld();
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < 10; i++) {
            _randomOrder(_h(seed, i));
        }
        uint256 vWith = t.available(agent, vendor);
        uint256 payableWith = vWith == 0 ? 0 : _pay(agent, vendor, vWith);
        vm.revertToState(snap);
        uint256 vWithout = t.available(agent, vendor);
        assertLe(vWith, vWithout);
        assertLe(payableWith, vWithout);
    }
}
