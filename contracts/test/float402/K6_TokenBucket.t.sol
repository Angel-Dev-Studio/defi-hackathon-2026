// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402TokenBucket} from "../../src/float402/IFloat402TokenBucket.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";

/// @notice Float402 · card K-05 · catalog K6. Test-first (written by the chief before the code).
///         The agent spend limits become TOKEN BUCKETS: the hourly bucket refills continuously at hourlyLimit per 3600 s up to
///         a cap of hourlyLimit, the daily bucket at dailyLimit per 86400 s up to dailyLimit. A redeem consumes from both.
///         K1 documented a limitation: fixed clock-hour / clock-day windows let a rogue agent drain 2x the cap across a
///         boundary (full hourly limit at :59:59, again at :00:00). These tests pin that this is gone: in ANY interval of
///         length L the agent can be paid at most (full bucket + what refilled during L), measured against the plain clock.
///         Money-stopping behavior is unchanged: hourly short -> brake(Velocity) and return 0; daily short -> revert
///         OverDailyLimit (checked first, no brake). Rounding always favors the treasury (views and checks round DOWN),
///         but no fractional refill is ever lost.
contract K6_TokenBucketTest is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint256 constant AGENT2_KEY = 0xA6E48;
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days;
    /// the suite deliberately starts mid-hour (not on a clock boundary): nothing may depend on clock alignment
    uint256 constant T0 = DAY0 + 5 hours + 777;

    MockERC20 usdc;
    TestVault vault;
    MockAggregator feed;
    Float402Treasury t;
    IFloat402TokenBucket tb;

    address owner = makeAddr("cfo");
    address operator = makeAddr("keeper");
    address sentinelAddr = makeAddr("jev");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor");
    address agent;
    address agent2;
    uint256 cum; // cumulative counter of `agent` -> `vendor`

    struct Pay {
        uint256 at;
        uint256 amount;
    }

    Pay[] pays;

    function setUp() public {
        vm.warp(T0);
        agent = vm.addr(AGENT_KEY);
        agent2 = vm.addr(AGENT2_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        vault = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        t = new Float402Treasury(address(usdc), address(vault), owner);
        tb = IFloat402TokenBucket(address(t));

        usdc.mint(company, 10_000e6);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(10_000e6);
        vm.stopPrank();

        vm.startPrank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setVendor(vendor, true);
        t.setAgentVendor(agent, vendor, true);
        t.setAgentVendor(agent2, vendor, true);
        t.setRoles(operator, sentinelAddr);
        t.setPriceGate(address(feed), 200, 100 * 365 days);
        vm.stopPrank();
    }

    // ---- helpers

    function _receiptFor(address ag, uint256 cumulative) internal view returns (IFloat402Treasury.Receipt memory) {
        return IFloat402Treasury.Receipt(ag, vendor, cumulative, keccak256(abi.encode(cumulative)), uint64(block.timestamp + 1 hours));
    }

    function _signWith(uint256 key, IFloat402Treasury.Receipt memory r) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, t.hashReceipt(r));
        return abi.encodePacked(rr, s, v);
    }

    /// raw redeem of `agent` for an absolute cumulative; reverts bubble up
    function _redeemAbs(uint256 cumulative) internal returns (uint256) {
        IFloat402Treasury.Receipt memory r = _receiptFor(agent, cumulative);
        bytes memory sig = _signWith(AGENT_KEY, r);
        vm.prank(vendor);
        return t.redeem(r, sig);
    }

    /// redeem `inc` more for `agent`; the counter only moves when something was paid
    function _pay(uint256 inc) internal returns (uint256 paid) {
        paid = _redeemAbs(cum + inc);
        if (paid != 0) cum += paid;
    }

    function _payN(uint256 n) internal {
        for (uint256 i; i < n; i++) {
            assertEq(_pay(PER_RECEIPT), PER_RECEIPT, "receipt must pay");
        }
    }

    function _expectRevertPay(bytes4 sel, uint256 inc) internal {
        IFloat402Treasury.Receipt memory r = _receiptFor(agent, cum + inc);
        bytes memory sig = _signWith(AGENT_KEY, r);
        vm.expectRevert(sel);
        vm.prank(vendor);
        t.redeem(r, sig);
    }

    function _unbrake() internal {
        vm.prank(owner);
        t.unbrake(agent);
    }

    function _braked() internal view returns (bool) {
        return t.brakeCause(agent) != IFloat402Treasury.BrakeCause.None;
    }

    function _cfg(uint128 daily, uint128 hourly, uint128 per) internal {
        vm.prank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(daily, hourly, per, 7));
    }

    /// pay receipts of PER_RECEIPT until the buckets refuse (brake -> unbrake, or OverDailyLimit); returns what was paid
    function _greedyHour() internal returns (uint256 total) {
        for (uint256 i; i < 5; i++) {
            IFloat402Treasury.Receipt memory r = _receiptFor(agent, cum + PER_RECEIPT);
            bytes memory sig = _signWith(AGENT_KEY, r);
            vm.prank(vendor);
            try t.redeem(r, sig) returns (uint256 paid) {
                if (paid == 0) {
                    _unbrake();
                    break;
                }
                cum += paid;
                total += paid;
            } catch {
                break;
            }
        }
    }

    /// spend greedily at the start of each of `hoursN` consecutive hours (first call at the current time)
    function _greedyHours(uint256 hoursN) internal returns (uint256 total) {
        for (uint256 h; h < hoursN; h++) {
            if (h != 0) vm.warp(block.timestamp + 1 hours);
            total += _greedyHour();
        }
    }

    // ================================================================== 1. the bucket exists, starts full, consumes both

    function test_bucket_startsFull() public view {
        assertEq(tb.hourlyAvailable(agent), HOURLY);
        assertEq(tb.dailyAvailable(agent), DAILY);
        assertEq(t.spentInHour(agent), 0);
        assertEq(t.spentInDay(agent), 0);
        assertEq(t.available(agent, vendor), PER_RECEIPT);
    }

    function test_views_unknownAgent_zeroNoRevert() public view {
        address nobody = address(0xBEEF);
        assertEq(tb.hourlyAvailable(nobody), 0);
        assertEq(tb.dailyAvailable(nobody), 0);
        assertEq(t.spentInHour(nobody), 0);
        assertEq(t.spentInDay(nobody), 0);
    }

    function test_redeem_consumesBothBuckets() public {
        _payN(1);
        assertEq(tb.hourlyAvailable(agent), HOURLY - PER_RECEIPT);
        assertEq(tb.dailyAvailable(agent), DAILY - PER_RECEIPT);
        // spentInHour / spentInDay keep their meaning for the keeper: limit minus what is available now
        assertEq(t.spentInHour(agent), PER_RECEIPT);
        assertEq(t.spentInDay(agent), PER_RECEIPT);
    }

    // ================================================================== 2. the old boundary attack is gone

    /// the K1 LIMITATION, fixed: a full hourly limit at the last second of a clock hour and again one second later
    function test_boundaryAttack_fullLimitTwiceAcrossClockHour_secondBurstRefused() public {
        uint256 nextHour = ((block.timestamp / 1 hours) + 1) * 1 hours;
        vm.warp(nextHour - 1);
        _payN(5); // the whole hourly limit at :59:59
        vm.warp(nextHour); // clock hour changed, bucket did not reset
        assertEq(tb.hourlyAvailable(agent), uint256(HOURLY) / 3600, "one second of refill only: 13_888 base units");
        assertEq(_pay(PER_RECEIPT), 0, "second burst refused: brake, no payment");
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Velocity));
        assertEq(usdc.balanceOf(vendor), HOURLY, "vendor got one hourly limit, not two");
    }

    /// same attack at the clock-day boundary on the daily bucket
    function test_boundaryAttack_dailyLimitAcrossMidnight_notDoubled() public {
        // 20:00-23:00 UTC then midnight: old windows allowed 400 in 8 hours; the bucket allows 250 (see the exact test below)
        vm.warp(DAY0 + 20 hours);
        uint256 total = _greedyHours(8); // hours 20..27 -> crosses midnight at the 5th attempt
        assertLt(total, 2 * uint256(DAILY), "no 2x across midnight");
        assertEq(total, 250e6, "200 bucket + 6 hours of refill (6 x 8.33) = 250, exactly");
    }

    /// at any hour of any day: a full-limit burst up to 31 s before a clock-hour boundary and a second one right after the
    /// boundary (the old fixed windows paid both); the second one is refused
    function testFuzz_boundaryAttack_anyClockHour(uint32 phase) public {
        uint256 boundary = DAY0 + 30 days + (uint256(phase) % 24 + 1) * 1 hours; // a clock-hour boundary, always in the future
        uint256 before_ = 1 + (uint256(phase) >> 8) % 31;
        vm.warp(boundary - before_);
        _payN(5);
        vm.warp(boundary + 1);
        assertEq(_pay(PER_RECEIPT), 0, "no second burst across the boundary");
        assertEq(usdc.balanceOf(vendor), HOURLY);
    }

    // ================================================================== 3. refill is linear, exact and capped

    function test_refill_isLinear_exactToTheSecond() public {
        _payN(5); // hourly bucket empty at T0
        vm.warp(T0 + 719);
        assertEq(tb.hourlyAvailable(agent), 9_986_111, "50e6 * 719 / 3600 rounded down");
        assertEq(_pay(PER_RECEIPT), 0, "719 s: not enough for a 10 USDC receipt -> brake");
        assertEq(cum, 50e6, "receipt not consumed");
        _unbrake();
        vm.warp(T0 + 720);
        assertEq(tb.hourlyAvailable(agent), 10e6, "720 s refill exactly one receipt");
        assertEq(_pay(PER_RECEIPT), PER_RECEIPT);
        assertEq(tb.hourlyAvailable(agent), 0);
        vm.warp(T0 + 721);
        assertEq(_pay(PER_RECEIPT), 0, "one second later nothing new to spend");
    }

    function test_refill_capsAtLimit_noBanking() public {
        vm.warp(T0 + 10 hours);
        assertEq(tb.hourlyAvailable(agent), HOURLY, "idle time is never banked above the hourly limit");
        _payN(5);
        assertEq(_pay(PER_RECEIPT), 0, "an idle agent still gets one hourly limit as a burst, not more");
        vm.warp(T0 + 10 days);
        assertEq(tb.dailyAvailable(agent), DAILY, "daily bucket capped at the daily limit");
    }

    function test_slidingBound_isTight_fullBucketPlusRefill() public {
        _payN(5); // 50 at T0
        for (uint256 k = 1; k <= 5; k++) {
            vm.warp(T0 + 720 * k);
            _payN(1); // 10 more every 720 s
        }
        assertEq(usdc.balanceOf(vendor), 100e6, "in [T0, T0+3600]: 50 bucket + 50 refill = the bound, reached exactly");
        assertEq(_pay(PER_RECEIPT), 0, "and not a unit more");
    }

    // ================================================================== 4. the daily bucket refills continuously too

    function test_dailyBucket_greedyTotal_isBucketPlusRefill_anyStart() public {
        // hours 0..7: 50,50,50,50 then 30 (3 receipts; the 4th is OverDailyLimit), 10, 10, 0  => 250
        assertEq(_greedyHours(8), 250e6);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None), "daily short is a revert, not a brake");
        // a day later, from an unaligned start, the same schedule gives the same total (refilled to the cap, no clock alignment)
        vm.warp(block.timestamp + 1 days + 17 minutes);
        assertEq(tb.dailyAvailable(agent), DAILY);
        assertEq(_greedyHours(8), 250e6);
    }

    function test_dailyShort_revertsOverDailyLimit_noBrake_paysNothing() public {
        _cfg(50e6, 50e6, PER_RECEIPT); // lowering takes effect now: tokens are capped to the new limits
        _payN(5); // hourly and daily both empty
        _expectRevertPay(IFloat402Treasury.OverDailyLimit.selector, PER_RECEIPT); // both short: the daily wall wins (checked first)
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
        assertEq(usdc.balanceOf(vendor), 50e6);
    }

    function test_hourlyShortOnly_brakesVelocity() public {
        _payN(5); // hourly empty, daily has 150
        assertEq(_pay(PER_RECEIPT), 0);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Velocity));
    }

    function test_dailyShortOnly_revertsEvenWhenHourlyHasRoom() public {
        _cfg(50e6, 50e6, PER_RECEIPT);
        _payN(5);
        vm.warp(block.timestamp + 30 minutes); // hourly refilled 25; daily only 50 * 1800 / 86400 = 1.04
        assertEq(tb.hourlyAvailable(agent), 25e6);
        assertEq(tb.dailyAvailable(agent), 1_041_666);
        _expectRevertPay(IFloat402Treasury.OverDailyLimit.selector, PER_RECEIPT);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
    }

    function test_brake_consumesNothing_sameReceiptPaysAfterRefill() public {
        _payN(5);
        uint256 hourlyBefore = tb.hourlyAvailable(agent);
        uint256 dailyBefore = tb.dailyAvailable(agent);
        assertEq(_pay(PER_RECEIPT), 0);
        assertEq(tb.hourlyAvailable(agent), hourlyBefore, "a brake consumes no tokens");
        assertEq(tb.dailyAvailable(agent), dailyBefore);
        _unbrake();
        vm.warp(block.timestamp + 720);
        assertEq(_redeemAbs(cum + PER_RECEIPT), PER_RECEIPT, "the receipt kept for review is still valid");
    }

    // ================================================================== 5. exactness: rounding down, no lost fractions

    function test_available_roundsDown_andIsExactlyPayable() public {
        _payN(5);
        vm.warp(block.timestamp + 1); // 13_888.88 refilled
        uint256 a = t.available(agent, vendor);
        assertEq(a, 13_888, "floor, never rounded up");
        assertEq(_pay(a), a, "available() is promised money: it pays");
        assertEq(tb.hourlyAvailable(agent), 0, "the .88 fraction stays inside, not spendable yet");
        assertEq(_pay(1), 0, "one unit more is refused");
    }

    /// no starvation: a small, frequent spender must not lose refill to rounding (refill per 4 s = 1.11 units for 1000/hour)
    function test_refill_fractionsAreNeverLost_frequentSmallSpender() public {
        _cfg(24_000, 1_000, 1_000);
        assertEq(_pay(1_000), 1_000, "drain the hourly bucket");
        uint256 start = block.timestamp;
        for (uint256 i = 1; i <= 900; i++) {
            vm.warp(start + 4 * i);
            assertEq(_pay(1), 1, "one unit every 4 s is always affordable");
        }
        // after 3600 s exactly 1000 refilled and 900 spent; a lossy per-update rounding would leave 0 here
        assertEq(tb.hourlyAvailable(agent), 100, "fractional refill preserved across 900 updates");
        assertEq(tb.dailyAvailable(agent), 23_100, "24_000 - 1_000 - 900 + 1_000 refilled in the hour");
    }

    // ================================================================== 6. setAgent never mints tokens

    function test_setAgent_sameConfig_doesNotRefill() public {
        _payN(5);
        _cfg(DAILY, HOURLY, PER_RECEIPT);
        assertEq(tb.hourlyAvailable(agent), 0, "re-applying the same config is not a refill");
        assertEq(tb.dailyAvailable(agent), DAILY - HOURLY);
        _cfg(DAILY, HOURLY, 5e6); // only perReceiptMax changes
        assertEq(tb.hourlyAvailable(agent), 0);
        assertEq(tb.dailyAvailable(agent), DAILY - HOURLY);
    }

    function test_setAgent_raise_keepsAccruedTokens_noInstantRefill_thenFasterRate() public {
        _payN(5);
        vm.warp(block.timestamp + 30 minutes); // hourly 25e6, daily 150e6 + 4_166_666 accrued under the OLD limits
        _cfg(2 * DAILY, 2 * HOURLY, PER_RECEIPT);
        assertEq(tb.hourlyAvailable(agent), 25e6, "accrued stays; no retroactive credit at the new rate, no reset");
        assertEq(tb.dailyAvailable(agent), 154_166_666);
        vm.warp(block.timestamp + 15 minutes); // now the new rate: 100e6 per hour -> +25e6; daily 400e6 per day -> +4_166_666
        assertEq(tb.hourlyAvailable(agent), 50e6);
        assertEq(tb.dailyAvailable(agent), 158_333_333);
    }

    function test_setAgent_lower_capsImmediately_onlyIfAboveNewLimit() public {
        _cfg(100e6, 20e6, PER_RECEIPT); // full buckets (50 / 200) are cut down to the new capacities now
        assertEq(tb.hourlyAvailable(agent), 20e6);
        assertEq(tb.dailyAvailable(agent), 100e6);
        // the cut is permanent: raising the limits straight back does not give the cut tokens back
        _cfg(DAILY, HOURLY, PER_RECEIPT);
        assertEq(tb.hourlyAvailable(agent), 20e6, "lower then raise back must not restore the old tokens");
        assertEq(tb.dailyAvailable(agent), 100e6);
        _cfg(100e6, 20e6, PER_RECEIPT);
        // a bucket already below the new limit is left alone
        vm.warp(block.timestamp + 1 days);
        _payN(2); // hourly 20 -> 0, daily 100 -> 80
        vm.warp(block.timestamp + 30 minutes); // hourly +10 -> 10
        _cfg(100e6, 30e6, PER_RECEIPT);
        assertEq(tb.hourlyAvailable(agent), 10e6, "raising to 30 does not top up the 10 left");
    }

    function test_setAgent_deactivate_clears_reactivateStartsFull() public {
        _payN(5);
        vm.prank(owner);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 0));
        assertEq(tb.hourlyAvailable(agent), 0);
        assertEq(tb.dailyAvailable(agent), 0);
        assertEq(t.spentInHour(agent), 0);
        _expectRevertPay(IFloat402Treasury.UnknownAgent.selector, PER_RECEIPT);
        // owner re-activates (a deliberate owner reset): the bucket starts full again (card K-05 D4)
        _cfg(DAILY, HOURLY, PER_RECEIPT);
        assertEq(tb.hourlyAvailable(agent), HOURLY);
        assertEq(tb.dailyAvailable(agent), DAILY);
    }

    function test_setAgent_newAgentLater_startsFullAtThatTime() public {
        vm.warp(block.timestamp + 3 days + 123);
        vm.prank(owner);
        t.setAgent(agent2, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 8));
        assertEq(tb.hourlyAvailable(agent2), HOURLY);
        assertEq(tb.dailyAvailable(agent2), DAILY);
    }

    function test_extremeLimits_noOverflow_noWrap() public {
        vm.prank(owner);
        t.setAgent(agent2, IFloat402Treasury.AgentConfig(type(uint128).max, type(uint128).max, type(uint128).max, 8));
        IFloat402Treasury.Receipt memory r = _receiptFor(agent2, 1e6);
        vm.prank(vendor);
        assertEq(t.redeem(r, _signWith(AGENT2_KEY, r)), 1e6);
        assertEq(tb.hourlyAvailable(agent2), uint256(type(uint128).max) - 1e6);
        vm.warp(block.timestamp + 100 * 365 days); // elapsed * limit must not overflow or wrap
        assertEq(tb.hourlyAvailable(agent2), type(uint128).max);
        assertEq(tb.dailyAvailable(agent2), type(uint128).max);
    }

    // ================================================================== 7. random timings: the sliding-window bounds

    /// random spends and waits (seconds to hours): for EVERY pair of payments no more than the full bucket plus the refill
    /// of the time between them has been paid, for the hourly bucket (windows <= 3600 s) and the daily bucket (<= 86400 s).
    /// Half of the steps are adversarial: they jump to one second before / exactly at a clock-hour or clock-day boundary and
    /// then burst up to 5 receipts, which is exactly what the old fixed windows allowed to double.
    function testFuzz_slidingWindow_neverMoreThanBucketPlusRefill(uint256 seed, uint8 stepsRaw) public {
        uint256 steps = bound(stepsRaw, 10, 60);
        for (uint256 i; i < steps; i++) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint256 mode = r % 8;
            uint256 ts = block.timestamp;
            uint256 dt;
            if (mode == 0) dt = 0;
            else if (mode == 1) dt = 1;
            else if (mode == 2) dt = 1 hours - 1 - (ts % 1 hours); // :59:59 of the clock hour
            else if (mode == 3) dt = 1 hours - (ts % 1 hours); // the next clock hour, :00:00
            else if (mode == 4) dt = 1 days - 1 - (ts % 1 days); // 23:59:59 UTC
            else if (mode == 5) dt = 1 days - (ts % 1 days); // 00:00:00 UTC
            else if (mode == 6) dt = (r >> 8) % 7200;
            else dt = 3 hours + (r >> 8) % 3 hours;
            vm.warp(ts + dt);
            uint256 burst = 1 + (r >> 20) % 5;
            for (uint256 k; k < burst; k++) {
                uint256 inc = (r >> (30 + k)) % 2 == 0 ? PER_RECEIPT : bound(r >> (40 + k), 1, PER_RECEIPT);
                IFloat402Treasury.Receipt memory rc = _receiptFor(agent, cum + inc);
                bytes memory sig = _signWith(AGENT_KEY, rc);
                vm.prank(vendor);
                try t.redeem(rc, sig) returns (uint256 paid) {
                    if (paid == 0) {
                        _unbrake();
                    } else {
                        cum += paid;
                        pays.push(Pay(block.timestamp, paid));
                    }
                } catch {}
            }
        }
        uint256 n = pays.length;
        for (uint256 i; i < n; i++) {
            uint256 sum;
            for (uint256 j = i; j < n; j++) {
                sum += pays[j].amount;
                uint256 span = pays[j].at - pays[i].at;
                if (span <= 1 hours) assertLe(sum * 1 hours, uint256(HOURLY) * 1 hours + span * HOURLY, "hourly window bound");
                if (span <= 1 days) assertLe(sum * 1 days, uint256(DAILY) * 1 days + span * DAILY, "daily window bound");
            }
        }
        assertEq(usdc.balanceOf(vendor), cum);
    }

    /// available() is exactly what a redeem can pay: redeem(available) pays it, redeem(available + 1) is refused
    function testFuzz_available_isExactlyPayable(uint256 seed, uint8 stepsRaw) public {
        uint256 steps = bound(stepsRaw, 5, 40);
        for (uint256 i; i < steps; i++) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint256 mode = r % 6;
            vm.warp(block.timestamp + (mode == 0 ? 0 : mode == 1 ? 1 : mode < 4 ? (r >> 8) % 600 : (r >> 8) % 20_000));
            uint256 a = t.available(agent, vendor);
            if (a < PER_RECEIPT) {
                IFloat402Treasury.Receipt memory over = _receiptFor(agent, cum + a + 1);
                bytes memory oversig = _signWith(AGENT_KEY, over);
                vm.prank(vendor);
                try t.redeem(over, oversig) returns (uint256 paid) {
                    assertEq(paid, 0, "a unit above available() must never be paid");
                    _unbrake();
                } catch {}
            }
            if (a != 0) assertEq(_pay(a), a, "available() must be payable in full");
            if (uint256(keccak256(abi.encode(seed, i, "spend"))) % 3 == 0) {
                // burn some capacity so both bucket sides get exercised
                uint256 burn = bound(r >> 60, 1, PER_RECEIPT);
                IFloat402Treasury.Receipt memory rc = _receiptFor(agent, cum + burn);
                bytes memory sig = _signWith(AGENT_KEY, rc);
                vm.prank(vendor);
                try t.redeem(rc, sig) returns (uint256 paid) {
                    if (paid == 0) _unbrake();
                    else cum += paid;
                } catch {}
            }
        }
    }

    // ================================================================== 8. size budget

    function test_treasury_runtimeSize_underEip170() public view {
        assertLt(address(t).code.length, 24_576, "EIP-170 runtime limit");
    }
}
