// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {IFloat402Reservation} from "../../src/float402/IFloat402Reservation.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";

/// @notice Card F-23: the K2 invariant style extended with reservations. Random sequences of reserve / pay / pay inside a
///         hold / release / warp / brake / unbrake / sweep / refill / settle / owner withdraw over two pay-now vendors and one
///         term vendor. No vault loss (the "unless the vault lost value" clause is therefore never exercised here).
contract K9_ResHandler is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint128 public constant DAILY = 200e6;
    uint128 public constant HOURLY = 50e6;
    uint128 public constant PER = 10e6;

    Float402Treasury public t;
    IFloat402Reservation public rv;
    MockERC20 public usdc;
    MockAggregator public feed;
    IFloat402Receivables public rcv;
    address public agent;
    address[3] public vendors; // [0], [1] pay-now, [2] term
    address public cfo;
    address public keeper;
    uint256 public nonce;
    uint256 public start;

    uint256[] public ids;
    uint256 public debitedTotal; // what went through the buckets (reserve amounts + redeem excess)
    uint256 public reservedEver;
    uint256 public coveredTotal; // paid out of holds (no second debit)
    uint256 public holdPayFailures;
    uint256 public okReserve;
    uint256 public okHoldPay;
    uint256 public okPay;
    uint256 public okRelease;
    uint256 public okSettle;

    constructor(Float402Treasury t_, MockERC20 usdc_, MockAggregator feed_, address[3] memory vendors_, address cfo_, address keeper_) {
        t = t_;
        rv = IFloat402Reservation(address(t_));
        usdc = usdc_;
        feed = feed_;
        rcv = IFloat402Receivables(t_.receivables());
        agent = vm.addr(AGENT_KEY);
        vendors = vendors_;
        cfo = cfo_;
        keeper = keeper_;
        start = block.timestamp;
    }

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    function _liveHold(address v) internal view returns (uint256) {
        IFloat402Reservation.Hold memory h = rv.reservation(agent, v);
        return block.timestamp > h.expiry ? 0 : h.amount;
    }

    function _redeem(address v, uint256 amount) internal returns (bool ok, uint256 paid) {
        uint256 cum = t.paidCumulative(agent, v) + amount;
        IFloat402Treasury.Receipt memory r =
            IFloat402Treasury.Receipt(agent, v, cum, keccak256(abi.encode(cum, v)), uint64(block.timestamp + 1 hours));
        (uint8 vv, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        uint256 nextId = rcv.nextId();
        vm.prank(v);
        try t.redeem(r, abi.encodePacked(rr, s, vv)) returns (uint256 p) {
            ok = true;
            paid = p;
            if (p != 0 && v == vendors[2]) ids.push(nextId);
        } catch {}
    }

    function reserve(uint256 sel, uint256 amtSeed, uint256 ttlSeed) external {
        address v = vendors[sel % 3];
        uint256 amount = bound(amtSeed, 1, PER);
        uint64 expiry = uint64(block.timestamp + bound(ttlSeed, 1, 1 hours));
        IFloat402Reservation.Reservation memory r = IFloat402Reservation.Reservation(agent, v, amount, expiry, nonce++);
        (uint8 vv, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, rv.hashReservation(r));
        vm.prank(v);
        try rv.reserve(r, abi.encodePacked(rr, s, vv)) {
            okReserve++;
            reservedEver += amount;
            debitedTotal += amount;
        } catch {}
    }

    function pay(uint256 sel, uint256 amtSeed) external {
        address v = vendors[sel % 3];
        uint256 amount = bound(amtSeed, 1, PER);
        uint256 held = _liveHold(v);
        uint256 covered = amount < held ? amount : held;
        (bool ok, uint256 paid) = _redeem(v, amount);
        if (ok && paid != 0) {
            okPay++;
            coveredTotal += covered;
            debitedTotal += paid - covered;
        }
    }

    /// a vendor that stays inside its live hold must always be paid (brake, gate and other vendors notwithstanding)
    function payInsideHold(uint256 sel, uint256 amtSeed) external {
        address v = vendors[sel % 3];
        uint256 held = _liveHold(v);
        if (held == 0) return;
        uint256 amount = bound(amtSeed, 1, held);
        (bool ok, uint256 paid) = _redeem(v, amount);
        if (!ok || paid != amount) {
            holdPayFailures++;
            return;
        }
        okHoldPay++;
        coveredTotal += amount;
    }

    function release(uint256 sel, bool asVendor) external {
        address v = vendors[sel % 3];
        vm.prank(asVendor ? v : address(0xBEEF));
        try rv.release(agent, v) {okRelease++;} catch {}
    }

    function warp(uint256 dt) external {
        dt = bound(dt, 1, 2 hours);
        if (block.timestamp + dt > start + 10 days) return;
        vm.warp(block.timestamp + dt);
        feed.set(1e8, block.timestamp);
    }

    /// rare on purpose (1 in 5): a braked agent makes most other actions no-ops
    function brake(uint256 seed) external {
        if (seed % 5 != 0) return;
        vm.prank(cfo);
        t.brake(agent);
    }

    function unbrake() external {
        vm.prank(cfo);
        t.unbrake(agent);
    }

    function sweepRefill(uint256 a, bool sweep) external {
        vm.startPrank(keeper);
        if (sweep) {
            try t.sweep(bound(a, 0, t.floatBalance())) {} catch {}
        } else {
            try t.refill(bound(a, 0, t.vaultAssets())) {} catch {}
        }
        vm.stopPrank();
    }

    function settle(uint256 i) external {
        if (ids.length == 0) return;
        uint256 id = ids[i % ids.length];
        if (!rcv.exists(id)) return;
        uint256 due = rcv.receivable(id).dueAt;
        if (due > block.timestamp) {
            if (due > start + 10 days) return;
            vm.warp(due);
            feed.set(1e8, block.timestamp);
        }
        try IFloat402Credit(address(t)).settle(id) {okSettle++;} catch {}
    }

    function ownerWithdraw(uint256 a) external {
        vm.prank(cfo);
        try t.ownerWithdraw(cfo, bound(a, 0, 20e6)) {} catch {}
    }
}

contract K9_ReservationInvariantsTest is StdInvariant, Test {
    uint256 constant DAY0 = 20_000 days;
    uint256 constant FUND = 1_000e6;

    MockERC20 usdc;
    TestVault tv;
    MockAggregator feed;
    Float402Treasury t;
    IFloat402Reservation rv;
    K9_ResHandler h;
    address cfo = makeAddr("cfo");
    address keeper = makeAddr("keeper");
    address company = makeAddr("company");
    address[3] vendors;
    address agent;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(0xA6E47);
        vendors = [makeAddr("payNowA"), makeAddr("payNowB"), makeAddr("termT")];
        usdc = new MockERC20("USD Coin", "USDC", 6);
        tv = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        t = new Float402Treasury(address(usdc), address(tv), cfo);
        rv = IFloat402Reservation(address(t));
        usdc.mint(company, FUND);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(FUND);
        vm.stopPrank();
        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(200e6, 50e6, 10e6, 7));
        for (uint256 i; i < 3; i++) {
            t.setVendor(vendors[i], true);
            t.setAgentVendor(agent, vendors[i], true);
        }
        IFloat402Credit(address(t)).setVendorTerms(vendors[2], IFloat402Credit.VendorTerms(1, 1_000, 0));
        t.setRoles(keeper, address(0));
        t.setPriceGate(address(feed), 200, 1 days);
        vm.stopPrank();

        h = new K9_ResHandler(t, usdc, feed, vendors, cfo, keeper);
        bytes4[] memory sel = new bytes4[](11);
        sel[0] = K9_ResHandler.reserve.selector;
        sel[1] = K9_ResHandler.pay.selector;
        sel[2] = K9_ResHandler.payInsideHold.selector;
        sel[3] = K9_ResHandler.release.selector;
        sel[4] = K9_ResHandler.warp.selector;
        sel[5] = K9_ResHandler.brake.selector;
        sel[6] = K9_ResHandler.unbrake.selector;
        sel[7] = K9_ResHandler.sweepRefill.selector;
        sel[8] = K9_ResHandler.settle.selector;
        sel[9] = K9_ResHandler.ownerWithdraw.selector;
        sel[10] = K9_ResHandler.reserve.selector; // reserve twice as likely
        targetSelector(FuzzSelector({addr: address(h), selectors: sel}));
        targetContract(address(h));
    }

    function afterInvariant() public {
        emit log_named_uint("ok reserve", h.okReserve());
        emit log_named_uint("ok pay inside hold", h.okHoldPay());
        emit log_named_uint("ok pay", h.okPay());
        emit log_named_uint("ok release", h.okRelease());
        emit log_named_uint("ok settle", h.okSettle());
    }

    /// cash + vault >= encumbered + held: freeAssets() is a true remainder, never an underflow hidden by the floor
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 100
    function invariant_F23_committedMoneyIsCovered() public view {
        assertGe(t.floatBalance() + t.vaultAssets(), t.encumbered() + rv.reservedTotal());
        assertEq(t.freeAssets(), t.floatBalance() + t.vaultAssets() - t.encumbered() - rv.reservedTotal());
    }

    /// reservedTotal == sum of every hold remainder; reservedPayNow == the pay-now part of it
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 100
    function invariant_F23_reservedTotalEqualsHolds() public view {
        uint256 total;
        uint256 payNow;
        for (uint256 i; i < 3; i++) {
            IFloat402Reservation.Hold memory hold = rv.reservation(agent, vendors[i]);
            total += hold.amount;
            if (hold.payNow) payNow += hold.amount;
        }
        assertEq(rv.reservedTotal(), total);
        assertEq(rv.reservedPayNow(), payNow);
    }

    /// pay-now holds always sit in cash
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 100
    function invariant_F23_cashCoversPayNowHolds() public view {
        assertGe(t.floatBalance(), rv.reservedPayNow());
    }

    /// a vendor inside its live hold was always paid (no vault loss in this run)
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 100
    function invariant_F23_liveHoldsAlwaysRedeemable() public view {
        assertEq(h.holdPayFailures(), 0);
    }

    /// no free money and no double debit: everything paid from holds was reserved first, and all budget debits stay inside
    /// the token-bucket envelope (capacity + refill over the elapsed time)
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 100
    function invariant_F23_holdsNeverBypassBudgets() public view {
        assertLe(h.coveredTotal() + rv.reservedTotal(), h.reservedEver());
        uint256 elapsed = block.timestamp - h.start();
        assertLe(h.debitedTotal(), uint256(h.DAILY()) + elapsed * h.DAILY() / 1 days);
        assertLe(h.debitedTotal(), uint256(h.HOURLY()) + elapsed * h.HOURLY() / 1 hours);
        assertLe(t.spentInDay(agent), h.DAILY());
        assertLe(t.spentInHour(agent), h.HOURLY());
    }
}
