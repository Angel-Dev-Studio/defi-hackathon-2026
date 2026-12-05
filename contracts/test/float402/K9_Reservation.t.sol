// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator} from "./mocks/Float402Mocks.sol";
import {LossyVault} from "./K1_Crisis.t.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Collateral} from "../../src/float402/IFloat402Collateral.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {IFloat402Reservation} from "../../src/float402/IFloat402Reservation.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";

/// @notice Card F-23: vendor reservations (x402 session holds) and the 110% coverage rule at mint / reserve.
///         Fixture: 100 USDC funded, agent daily 300 / hourly 200 / perReceipt 100 (floatTarget 300), two pay-now vendors
///         (A, B) and one term vendor (T, 1 day, 10% holdback). No price gate unless a test sets one.
contract K9_ReservationTest is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint256 constant OTHER_KEY = 0xB0B;
    uint128 constant DAILY = 300e6;
    uint128 constant HOURLY = 200e6;
    uint128 constant PER = 100e6;
    uint256 constant DAY0 = 20_000 days;
    uint256 constant FUND = 100e6;
    uint64 constant TTL = 1 hours;

    MockERC20 usdc;
    LossyVault tv;
    Float402Treasury t;
    IFloat402Reservation rv;
    IFloat402Credit c;
    IFloat402Receivables rcv;

    address cfo = makeAddr("cfo");
    address keeper = makeAddr("keeper");
    address company = makeAddr("company");
    address vendorA = makeAddr("vendorA");
    address vendorB = makeAddr("vendorB");
    address vendorT = makeAddr("vendorT");
    address stranger = makeAddr("stranger");
    address feeTo = makeAddr("feeTo");
    address agent;
    uint256 nonce;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        tv = new LossyVault(usdc);
        t = new Float402Treasury(address(usdc), address(tv), cfo);
        rv = IFloat402Reservation(address(t));
        c = IFloat402Credit(address(t));
        rcv = IFloat402Receivables(c.receivables());
        _fund(FUND);
        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER, 7));
        t.setVendor(vendorA, true);
        t.setAgentVendor(agent, vendorA, true);
        t.setVendor(vendorB, true);
        t.setAgentVendor(agent, vendorB, true);
        t.setVendor(vendorT, true);
        t.setAgentVendor(agent, vendorT, true);
        c.setVendorTerms(vendorT, IFloat402Credit.VendorTerms(1, 1_000, 0));
        t.setRoles(keeper, address(0));
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ helpers

    function _fund(uint256 amount) internal {
        usdc.mint(company, amount);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(amount);
        vm.stopPrank();
    }

    function _signRes(uint256 key, address ag, address vendor, uint256 amount, uint64 expiry)
        internal
        returns (IFloat402Reservation.Reservation memory r, bytes memory sig)
    {
        r = IFloat402Reservation.Reservation(ag, vendor, amount, expiry, nonce++);
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, rv.hashReservation(r));
        sig = abi.encodePacked(rr, s, v);
    }

    function _reserve(address vendor, uint256 amount) internal returns (IFloat402Reservation.Reservation memory r) {
        bytes memory sig;
        (r, sig) = _signRes(AGENT_KEY, agent, vendor, amount, uint64(block.timestamp) + TTL);
        vm.prank(vendor);
        rv.reserve(r, sig);
    }

    function _receipt(address vendor, uint256 increment)
        internal
        view
        returns (IFloat402Treasury.Receipt memory r, bytes memory sig)
    {
        uint256 cum = t.paidCumulative(agent, vendor) + increment;
        r = IFloat402Treasury.Receipt(agent, vendor, cum, keccak256(abi.encode(vendor, cum)), uint64(block.timestamp + 1 hours));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        sig = abi.encodePacked(rr, s, v);
    }

    function _redeem(address vendor, uint256 increment) internal returns (uint256) {
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _receipt(vendor, increment);
        vm.prank(vendor);
        return t.redeem(r, sig);
    }

    function _expectRedeemRevert(address vendor, uint256 increment, bytes memory err) internal {
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _receipt(vendor, increment);
        vm.prank(vendor);
        vm.expectRevert(err);
        t.redeem(r, sig);
    }

    function _expectReserveRevert(address vendor, uint256 amount, uint64 expiry, bytes memory err) internal {
        (IFloat402Reservation.Reservation memory r, bytes memory sig) = _signRes(AGENT_KEY, agent, vendor, amount, expiry);
        vm.prank(vendor);
        vm.expectRevert(err);
        rv.reserve(r, sig);
    }

    function _now() internal view returns (uint64) {
        return uint64(block.timestamp);
    }

    // ------------------------------------------------------------------ hashing

    function test_typehash_andDigest_matchEip712() public view {
        bytes32 th = keccak256("Reservation(address agent,address vendor,uint256 amount,uint64 expiry,uint256 nonce)");
        assertEq(rv.RESERVATION_TYPEHASH(), th);
        assertEq(rv.MAX_RESERVATION_TTL(), 1 hours);
        IFloat402Reservation.Reservation memory r = IFloat402Reservation.Reservation(agent, vendorA, 5e6, 123, 9);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Float402"),
                keccak256("1"),
                block.chainid,
                address(t)
            )
        );
        bytes32 structHash = keccak256(abi.encode(th, r.agent, r.vendor, r.amount, r.expiry, r.nonce));
        assertEq(rv.hashReservation(r), keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
    }

    // ------------------------------------------------------------------ reserve: happy path and accounting

    function test_reserve_holdsMoney_andEmits() public {
        (IFloat402Reservation.Reservation memory r, bytes memory sig) =
            _signRes(AGENT_KEY, agent, vendorA, 80e6, _now() + TTL);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Reservation.Reserved(agent, vendorA, 80e6, _now() + TTL, r.nonce, true);
        vm.prank(stranger); // anyone holding the signature may submit
        rv.reserve(r, sig);
        assertEq(rv.reservedTotal(), 80e6);
        assertEq(rv.reservedPayNow(), 80e6);
        assertEq(t.freeAssets(), 20e6);
        IFloat402Reservation.Hold memory h = rv.reservation(agent, vendorA);
        assertEq(h.amount, 80e6);
        assertEq(h.expiry, _now() + TTL);
        assertTrue(h.payNow);
        assertTrue(rv.reservationNonceUsed(agent, r.nonce));
        assertEq(usdc.balanceOf(address(t)), FUND, "a reservation moves no money");
    }

    function test_reserve_termVendor_notCountedAsCash() public {
        _reserve(vendorT, 60e6);
        assertEq(rv.reservedTotal(), 60e6);
        assertEq(rv.reservedPayNow(), 0);
        assertFalse(rv.reservation(agent, vendorT).payNow);
        assertEq(t.freeAssets(), 40e6);
    }

    function test_reserve_debitsBothBuckets() public {
        _reserve(vendorA, 80e6);
        assertEq(t.hourlyAvailable(agent), HOURLY - 80e6);
        assertEq(t.dailyAvailable(agent), DAILY - 80e6);
        assertEq(t.spentInHour(agent), 80e6);
        assertEq(t.spentInDay(agent), 80e6);
    }

    // ------------------------------------------------------------------ the race the card fixes

    function test_race_payNow_secondVendorFails_reservedVendorPaid() public {
        _reserve(vendorA, 80e6);
        _expectRedeemRevert(vendorB, 80e6, abi.encodeWithSelector(IFloat402Treasury.InsufficientFloat.selector));
        assertEq(_redeem(vendorA, 80e6), 80e6);
        assertEq(usdc.balanceOf(vendorA), 80e6);
        assertEq(rv.reservedTotal(), 0);
        assertEq(rv.reservedPayNow(), 0);
        assertEq(_redeem(vendorB, 20e6), 20e6, "the unreserved 20 was always B's to take");
    }

    function test_race_termVendor_secondVendorFails_reservedVendorPaid() public {
        _reserve(vendorA, 80e6);
        _expectRedeemRevert(vendorT, 80e6, abi.encodeWithSelector(IFloat402Treasury.ExceedsFree.selector));
        assertEq(_redeem(vendorA, 80e6), 80e6);
    }

    function test_race_termReservation_blocksPayNowVendor() public {
        _reserve(vendorT, 80e6);
        _expectRedeemRevert(vendorA, 80e6, abi.encodeWithSelector(IFloat402Treasury.ExceedsFree.selector));
        uint256 id = rcv.nextId();
        assertEq(_redeem(vendorT, 80e6), 80e6);
        assertEq(rcv.receivable(id).amount, 80e6);
        assertEq(t.encumbered(), 80e6);
        assertEq(rv.reservedTotal(), 0);
    }

    // ------------------------------------------------------------------ redeem against a hold

    function test_redeem_insideHold_noDoubleDebit_emitsUsed() public {
        _reserve(vendorA, 80e6);
        uint256 hourBefore = t.hourlyAvailable(agent);
        uint256 dayBefore = t.dailyAvailable(agent);
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _receipt(vendorA, 50e6);
        vm.expectEmit(true, true, false, true, address(t));
        emit IFloat402Reservation.ReservationUsed(agent, vendorA, 50e6, 30e6);
        vm.prank(vendorA);
        assertEq(t.redeem(r, sig), 50e6);
        assertEq(t.hourlyAvailable(agent), hourBefore, "no second hourly debit");
        assertEq(t.dailyAvailable(agent), dayBefore, "no second daily debit");
        assertEq(rv.reservation(agent, vendorA).amount, 30e6);
        assertEq(rv.reservedTotal(), 30e6);
        assertEq(rv.reservedPayNow(), 30e6);
        assertEq(t.paidCumulative(agent, vendorA), 50e6);
    }

    function test_redeem_excessAboveHold_debitsOnlyExcess() public {
        _reserve(vendorA, 30e6);
        uint256 hourBefore = t.hourlyAvailable(agent);
        assertEq(_redeem(vendorA, 50e6), 50e6);
        assertEq(t.hourlyAvailable(agent), hourBefore - 20e6);
        assertEq(rv.reservation(agent, vendorA).amount, 0);
        assertEq(rv.reservedTotal(), 0);
    }

    function test_redeem_excess_cannotUseOtherVendorsHold() public {
        _reserve(vendorB, 70e6); // 30 left for everybody else
        _reserve(vendorA, 10e6); // 20 left
        _expectRedeemRevert(vendorA, 31e6, abi.encodeWithSelector(IFloat402Treasury.InsufficientFloat.selector));
        assertEq(_redeem(vendorA, 30e6), 30e6, "own 10 + 20 free");
        assertEq(rv.reservedTotal(), 70e6);
    }

    function test_redeem_noHold_behavesAsBefore() public {
        assertEq(_redeem(vendorA, 40e6), 40e6);
        assertEq(t.hourlyAvailable(agent), HOURLY - 40e6);
        assertEq(rv.reservedTotal(), 0);
    }

    function test_redeem_withFee_drawsGross() public {
        t.setProtocolFee(100, feeTo); // the test contract deployed the treasury: it is the protocol
        _reserve(vendorA, 50e6);
        assertEq(_redeem(vendorA, 50e6), 50e6);
        assertEq(usdc.balanceOf(vendorA), 49.5e6);
        assertEq(usdc.balanceOf(feeTo), 0.5e6);
        assertEq(rv.reservedTotal(), 0);
    }

    function test_termsChangedAfterReserve_countersStayConsistent() public {
        _reserve(vendorA, 40e6); // pay-now hold (cash)
        vm.prank(cfo);
        c.setVendorTerms(vendorA, IFloat402Credit.VendorTerms(1, 0, 0));
        uint256 id = rcv.nextId();
        assertEq(_redeem(vendorA, 40e6), 40e6);
        assertEq(rcv.receivable(id).amount, 40e6, "paid by the CURRENT terms");
        assertEq(rv.reservedPayNow(), 0, "the counter follows the flag frozen at reserve time");
        assertEq(rv.reservedTotal(), 0);
    }

    // ------------------------------------------------------------------ brake and price gate

    function test_braked_cannotReserve() public {
        vm.prank(cfo);
        t.brake(agent);
        _expectReserveRevert(
            vendorA,
            10e6,
            _now() + TTL,
            abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.Owner)
        );
    }

    function test_braked_insideHold_stillPays_excessBlocked() public {
        _reserve(vendorA, 80e6);
        vm.prank(cfo);
        t.brake(agent);
        assertEq(_redeem(vendorA, 50e6), 50e6, "vendor protection inside the hold");
        _expectRedeemRevert(
            vendorA,
            31e6,
            abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.Owner)
        );
        assertEq(_redeem(vendorA, 30e6), 30e6);
        _expectRedeemRevert(
            vendorB,
            1e6,
            abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, IFloat402Treasury.BrakeCause.Owner)
        );
    }

    function test_pausedGate_cannotReserve_butHoldPays() public {
        MockAggregator feed = new MockAggregator(8, 1e8);
        vm.prank(cfo);
        t.setPriceGate(address(feed), 200, 1 days);
        _reserve(vendorA, 50e6);
        feed.set(0.9e8, block.timestamp); // depeg
        t.pokePriceGate();
        _expectReserveRevert(vendorB, 10e6, _now() + TTL, abi.encodeWithSelector(IFloat402Treasury.PaymentsArePaused.selector));
        assertEq(_redeem(vendorA, 50e6), 50e6, "an accepted hold is honoured like a receivable");
        _expectRedeemRevert(vendorA, 1e6, abi.encodeWithSelector(IFloat402Treasury.PaymentsArePaused.selector));
    }

    function test_revokedVendor_holdNotPaid() public {
        _reserve(vendorA, 50e6);
        vm.prank(cfo);
        t.setAgentVendor(agent, vendorA, false);
        _expectRedeemRevert(vendorA, 10e6, abi.encodeWithSelector(IFloat402Treasury.VendorNotAllowed.selector));
    }

    // ------------------------------------------------------------------ expiry, release, one hold per pair

    function test_release_byVendor_anyTime_noBucketRefund() public {
        _reserve(vendorA, 80e6);
        uint256 hourAfterReserve = t.hourlyAvailable(agent);
        vm.expectEmit(true, true, true, true, address(t));
        emit IFloat402Reservation.ReservationReleased(agent, vendorA, 80e6, vendorA);
        vm.prank(vendorA);
        assertEq(rv.release(agent, vendorA), 80e6);
        assertEq(rv.reservedTotal(), 0);
        assertEq(rv.reservedPayNow(), 0);
        assertEq(t.freeAssets(), FUND);
        assertEq(t.hourlyAvailable(agent), hourAfterReserve, "buckets are not refunded");
    }

    function test_release_strangerOnlyAfterExpiry() public {
        _reserve(vendorA, 80e6);
        vm.prank(stranger);
        vm.expectRevert(IFloat402Reservation.NotReleasable.selector);
        rv.release(agent, vendorA);
        vm.warp(block.timestamp + TTL); // expiry itself is still live
        vm.prank(stranger);
        vm.expectRevert(IFloat402Reservation.NotReleasable.selector);
        rv.release(agent, vendorA);
        vm.warp(block.timestamp + 1);
        vm.prank(stranger);
        assertEq(rv.release(agent, vendorA), 80e6);
        vm.prank(stranger);
        vm.expectRevert(IFloat402Reservation.NoReservation.selector);
        rv.release(agent, vendorA);
    }

    function test_expiredHold_notUsedByRedeem_releasedOnTheWay() public {
        _reserve(vendorA, 80e6);
        vm.warp(block.timestamp + TTL + 1);
        uint256 hourBefore = t.hourlyAvailable(agent);
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _receipt(vendorA, 50e6);
        vm.expectEmit(true, true, true, true, address(t));
        emit IFloat402Reservation.ReservationReleased(agent, vendorA, 80e6, vendorA);
        vm.prank(vendorA);
        assertEq(t.redeem(r, sig), 50e6);
        assertEq(rv.reservedTotal(), 0);
        assertEq(t.hourlyAvailable(agent), hourBefore - 50e6, "an expired hold is not pre-approved budget");
    }

    function test_onePerPair_liveRejected_expiredReplaced() public {
        _reserve(vendorA, 40e6);
        _expectReserveRevert(vendorA, 10e6, _now() + TTL, abi.encodeWithSelector(IFloat402Reservation.ReservationExists.selector));
        _reserve(vendorB, 10e6); // another vendor is fine
        vm.warp(block.timestamp + TTL + 1);
        _reserve(vendorA, 20e6); // expired one is released first
        assertEq(rv.reservation(agent, vendorA).amount, 20e6);
        assertEq(rv.reservedTotal(), 30e6);
        assertEq(rv.reservedPayNow(), 30e6);
    }

    function test_fullyUsedHold_allowsNewReservation() public {
        _reserve(vendorA, 40e6);
        _redeem(vendorA, 40e6);
        _reserve(vendorA, 20e6);
        assertEq(rv.reservedTotal(), 20e6);
    }

    // ------------------------------------------------------------------ reserve: every rejection

    function test_reserve_badExpiry() public {
        _expectReserveRevert(vendorA, 10e6, _now(), abi.encodeWithSelector(IFloat402Reservation.BadReservationExpiry.selector));
        _expectReserveRevert(
            vendorA, 10e6, _now() + TTL + 1, abi.encodeWithSelector(IFloat402Reservation.BadReservationExpiry.selector)
        );
        (IFloat402Reservation.Reservation memory r, bytes memory sig) = _signRes(AGENT_KEY, agent, vendorA, 10e6, _now() + TTL);
        rv.reserve(r, sig);
    }

    function test_reserve_nonceReplay_rejected() public {
        (IFloat402Reservation.Reservation memory r, bytes memory sig) = _signRes(AGENT_KEY, agent, vendorA, 10e6, _now() + TTL);
        rv.reserve(r, sig);
        vm.prank(vendorA);
        rv.release(agent, vendorA);
        vm.expectRevert(IFloat402Reservation.ReservationNonceUsed.selector);
        rv.reserve(r, sig);
    }

    function test_reserve_wrongSigner_rejected() public {
        (IFloat402Reservation.Reservation memory r, bytes memory sig) = _signRes(OTHER_KEY, agent, vendorA, 10e6, _now() + TTL);
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        rv.reserve(r, sig);
        r.amount = 11e6; // tampered after signing
        (, sig) = _signRes(AGENT_KEY, agent, vendorA, 10e6, _now() + TTL);
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        rv.reserve(r, sig);
    }

    function test_reserve_unknownAgent_vendorNotAllowed_amountRules() public {
        uint256 otherKey = 0xC0FFEE;
        address other = vm.addr(otherKey);
        (IFloat402Reservation.Reservation memory r, bytes memory sig) = _signRes(otherKey, other, vendorA, 10e6, _now() + TTL);
        vm.expectRevert(IFloat402Treasury.UnknownAgent.selector);
        rv.reserve(r, sig);
        _expectReserveRevert(stranger, 10e6, _now() + TTL, abi.encodeWithSelector(IFloat402Treasury.VendorNotAllowed.selector));
        _expectReserveRevert(vendorA, 0, _now() + TTL, abi.encodeWithSelector(IFloat402Credit.InvalidAmount.selector));
        _expectReserveRevert(vendorA, PER + 1, _now() + TTL, abi.encodeWithSelector(IFloat402Treasury.OverReceiptMax.selector));
    }

    function test_reserve_overHourly_revertsWithoutBrake() public {
        _fund(1_000e6);
        _redeem(vendorB, 100e6);
        _redeem(vendorB, 50e6); // 50 left this hour, 150 today
        _expectReserveRevert(vendorA, 80e6, _now() + TTL, abi.encodeWithSelector(IFloat402Reservation.OverHourlyLimit.selector));
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
        _reserve(vendorA, 50e6);
    }

    function test_reserve_overDaily() public {
        _fund(1_000e6);
        _redeem(vendorB, 100e6);
        _redeem(vendorB, 100e6);
        vm.warp(block.timestamp + 1 hours);
        _redeem(vendorB, 50e6); // 300 - 250 + 12.5 refilled in the hour = 62.5 left today
        _expectReserveRevert(vendorA, 70e6, _now() + TTL, abi.encodeWithSelector(IFloat402Treasury.OverDailyLimit.selector));
    }

    function test_reserve_exceedsFree_and_payNowNeedsCash() public {
        _reserve(vendorT, 70e6);
        _expectReserveRevert(vendorA, 31e6, _now() + TTL, abi.encodeWithSelector(IFloat402Treasury.ExceedsFree.selector));
        // free assets in the vault but no free cash: pay-now hold refused, term hold accepted
        _fund(1_000e6); // cash 1,100
        vm.prank(keeper);
        t.sweep(800e6); // cash 300 = floatTarget
        _reserve(vendorA, 100e6);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 7));
        vm.prank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER, 7)); // starts full again
        vm.prank(cfo);
        t.ownerWithdraw(company, 120e6); // cash 180: 100 held for A, 80 spare
        _expectReserveRevert(vendorB, 81e6, _now() + TTL, abi.encodeWithSelector(IFloat402Treasury.InsufficientFloat.selector));
        _reserve(vendorB, 80e6);
    }

    // ------------------------------------------------------------------ owner and operator cannot touch held money

    function test_ownerWithdraw_cannotTakeReserved() public {
        _reserve(vendorA, 80e6);
        vm.prank(cfo);
        vm.expectRevert(IFloat402Treasury.ExceedsFree.selector);
        t.ownerWithdraw(cfo, 21e6);
        vm.prank(cfo);
        t.ownerWithdraw(cfo, 20e6);
        assertEq(_redeem(vendorA, 80e6), 80e6);
    }

    function test_ownerWithdraw_keepsPayNowHoldInCash() public {
        _fund(1_000e6); // cash 1,100
        vm.prank(keeper);
        t.sweep(800e6); // cash 300
        _reserve(vendorA, 100e6);
        // free = 1,000 but only 200 cash is not held
        vm.prank(cfo);
        vm.expectRevert(IFloat402Treasury.InsufficientFloat.selector);
        t.ownerWithdraw(cfo, 201e6);
        vm.prank(cfo);
        t.ownerWithdraw(cfo, 200e6);
        assertEq(_redeem(vendorA, 100e6), 100e6);
    }

    function test_sweep_keepsPayNowHoldInCash() public {
        _reserve(vendorA, 80e6);
        vm.prank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 7)); // floatTarget 0, hold stays
        assertEq(t.floatTarget(), 0);
        vm.prank(keeper);
        vm.expectRevert(IFloat402Treasury.BelowFloatTarget.selector);
        t.sweep(21e6);
        vm.prank(keeper);
        t.sweep(20e6);
        assertEq(t.floatBalance(), 80e6);
    }

    function test_settle_refillsInsteadOfUsingHeldCash() public {
        _fund(1_000e6); // cash 1,100
        uint256 id = rcv.nextId();
        _redeem(vendorT, 100e6); // receivable 100, due in 1 day
        vm.warp(block.timestamp + 1 days - 10 minutes);
        _reserve(vendorA, 80e6);
        vm.prank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(100e6, 100e6, 100e6, 7)); // floatTarget 100
        uint256 toSweep = t.floatBalance() - 100e6; // leaves cash 100 (>= target and >= held 80)
        vm.prank(keeper);
        t.sweep(toSweep);
        vm.warp(block.timestamp + 10 minutes);
        uint256 paid = c.settle(id);
        assertEq(paid, 100e6);
        assertGe(t.floatBalance(), rv.reservedPayNow(), "held cash is still there");
        assertEq(_redeem(vendorA, 80e6), 80e6);
    }

    // ------------------------------------------------------------------ 110% coverage at mint and at reserve

    /// cash 300, vault 800, then one 1,000 receivable: E 1,000, CV 700, 800 >= 770 -> healthy (old and new rule alike).
    function _coverageFixture() internal {
        _fund(1_000e6); // cash 1,100
        vm.prank(keeper);
        t.sweep(800e6); // cash 300, vault 800
        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 7));
        t.setAgent(agent, IFloat402Treasury.AgentConfig(5_000e6, 5_000e6, 1_000e6, 7));
        vm.stopPrank();
        assertEq(_redeem(vendorT, 1_000e6), 1_000e6);
        assertEq(t.encumbered(), 1_000e6);
    }

    function test_coverageAtMint_reverts_whenVaultCollateralUnder110() public {
        _coverageFixture();
        // free = 100, but a 60 receivable would leave CV 760 with V 800 < 836
        assertEq(t.freeAssets(), 100e6);
        _expectRedeemRevert(vendorT, 60e6, abi.encodeWithSelector(IFloat402Collateral.CollateralBuffer.selector));
        assertEq(_redeem(vendorT, 20e6), 20e6, "CV 720, 800 >= 792");
    }

    function test_coverageAtReserve_reverts_whenVaultCollateralUnder110() public {
        _coverageFixture();
        _expectReserveRevert(vendorT, 60e6, _now() + TTL, abi.encodeWithSelector(IFloat402Collateral.CollateralBuffer.selector));
        _reserve(vendorT, 20e6);
        assertEq(IFloat402Collateral(address(t)).collateralInVault(), 720e6, "holds count like encumbered");
        // fully reserved draw: coverage unchanged, no second check needed
        assertEq(_redeem(vendorT, 20e6), 20e6);
    }

    function test_coverageAtMint_noVaultCollateral_unchanged() public {
        // everything in cash: the rule is trivially healthy, a term redeem up to free works as before
        assertEq(_redeem(vendorT, 100e6), 100e6);
        assertEq(t.encumbered(), 100e6);
    }

    function test_fujiDemoSizes_stillWork() public {
        // Fuji demo (DeployFloat402.s.sol): agent 2.0/0.1/0.1, L1 agent 0.05 -> cash target 2.05, ~98 in the vault,
        // receivables ~0.03 -> the collateral sits in cash, the coverage rule is trivially healthy
        MockERC20 u = new MockERC20("USD Coin", "USDC", 6);
        LossyVault v = new LossyVault(u);
        Float402Treasury d = new Float402Treasury(address(u), address(v), cfo);
        u.mint(company, 100e6);
        vm.startPrank(company);
        u.approve(address(d), type(uint256).max);
        d.fund(100e6);
        vm.stopPrank();
        vm.startPrank(cfo);
        d.setAgent(agent, IFloat402Treasury.AgentConfig(2e6, 0.1e6, 0.1e6, 0));
        d.setAgent(makeAddr("l1Agent"), IFloat402Treasury.AgentConfig(0.05e6, 0.05e6, 0.05e6, 0));
        d.setVendor(vendorT, true);
        d.setAgentVendor(agent, vendorT, true);
        IFloat402Credit(address(d)).setVendorTerms(vendorT, IFloat402Credit.VendorTerms(1, 1_000, 0));
        d.setVendor(vendorA, true);
        d.setAgentVendor(agent, vendorA, true);
        d.setRoles(keeper, address(0));
        vm.stopPrank();
        assertEq(d.floatTarget(), 2.05e6);
        vm.prank(keeper);
        d.sweep(97.95e6);
        IFloat402Treasury.Receipt memory r =
            IFloat402Treasury.Receipt(agent, vendorT, 0.03e6, keccak256("demo"), uint64(block.timestamp + 1 hours));
        (uint8 vv, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, d.hashReceipt(r));
        assertEq(d.redeem(r, abi.encodePacked(rr, s, vv)), 0.03e6);
        IFloat402Reservation.Reservation memory res =
            IFloat402Reservation.Reservation(agent, vendorA, 0.05e6, uint64(block.timestamp + 30 minutes), 1);
        (vv, rr, s) = vm.sign(AGENT_KEY, IFloat402Reservation(address(d)).hashReservation(res));
        IFloat402Reservation(address(d)).reserve(res, abi.encodePacked(rr, s, vv));
        r = IFloat402Treasury.Receipt(agent, vendorA, 0.02e6, keccak256("demo2"), uint64(block.timestamp + 1 hours));
        (vv, rr, s) = vm.sign(AGENT_KEY, d.hashReceipt(r));
        assertEq(d.redeem(r, abi.encodePacked(rr, s, vv)), 0.02e6);
        assertEq(IFloat402Reservation(address(d)).reservedTotal(), 0.03e6);
        assertEq(d.hourlyAvailable(agent), 0.1e6 - 0.03e6 - 0.05e6, "term 0.03 + hold 0.05, the draw is not debited again");
    }

    // ------------------------------------------------------------------ available() view

    function test_available_includesOwnHold_excludesOthers() public {
        _reserve(vendorA, 30e6);
        assertEq(t.available(agent, vendorB), 70e6, "others see free cash minus holds");
        assertEq(t.available(agent, vendorA), 100e6, "own 30 + 70 free, capped at perReceiptMax");
        vm.prank(cfo);
        t.brake(agent);
        assertEq(t.available(agent, vendorA), 30e6, "braked: only the hold");
        assertEq(t.available(agent, vendorB), 0);
    }
}
