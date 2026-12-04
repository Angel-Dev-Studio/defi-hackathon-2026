// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {MockReputation} from "./mocks/ReputationMocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {IFloat402ReceivablePool} from "../../src/float402/IFloat402ReceivablePool.sol";
import {IPasskeyApprover} from "../../src/float402/IPasskeyApprover.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {Float402ReceivablePool} from "../../src/float402/Float402ReceivablePool.sol";
import {PasskeyApprover} from "../../src/float402/PasskeyApprover.sol";

/// @notice Test-only ERC-4626 vault that can LOSE money (share price drop) and can become ILLIQUID, and that, like the real
///         ProofVault, reports its liquidity limit through maxWithdraw / maxRedeem.
contract LossyVault is ERC4626 {
    uint256 public maxLiquid = type(uint256).max;

    constructor(IERC20 a) ERC20("Lossy Vault Share", "lvUSDC") ERC4626(a) {}

    /// @dev the underlying disappears (bad debt): shares stay, share price falls
    function lose(uint256 assets) external {
        IERC20(asset()).transfer(address(0xdead), assets);
    }

    function setMaxLiquid(uint256 m) external {
        maxLiquid = m;
    }

    function maxWithdraw(address o) public view override returns (uint256) {
        uint256 a = super.maxWithdraw(o);
        return a < maxLiquid ? a : maxLiquid;
    }

    function maxRedeem(address o) public view override returns (uint256) {
        uint256 s = super.maxRedeem(o);
        uint256 l = convertToShares(maxLiquid);
        return s < l ? s : l;
    }

    function _withdraw(address c, address r, address o, uint256 assets, uint256 shares) internal override {
        require(assets <= maxLiquid, "vault illiquid");
        super._withdraw(c, r, o, assets, shares);
    }
}

/// @notice Float402 crisis suite (K-01). Every test is named `test_crisis_<scenario>` and proves how the system behaves when
///         something goes wrong. Tests marked `// FINDING:` show behaviour that is worse than the product promise; tests
///         marked `// LIMITATION:` pin a known, documented boundary (not a bug).
///         Real Float402Treasury + Float402ReceivablePool + Float402Receivables; vaults are LossyVault (real ERC-4626 surface).
contract K1_CrisisTest is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days;
    uint256 constant H = DAY0 + 1 hours; // start of the hour the suite begins in
    uint32 constant TERMS = 30;
    uint16 constant HOLDBACK = 1_000; // 10%
    uint256 constant LP_DEPOSIT = 5_000e6;
    uint256 constant FUND = 10_000e6;

    MockERC20 usdc;
    LossyVault tv; // the company's vault
    LossyVault pv; // the pool's vault
    MockAggregator feed;
    Float402Treasury t;
    IFloat402Credit c;
    IFloat402Receivables rcv;
    Float402ReceivablePool p;
    MockReputation rep;

    address cfo = makeAddr("cfo");
    address keeper = makeAddr("keeper");
    address sentinel = makeAddr("jev");
    address poolAdmin = makeAddr("poolAdmin");
    address poolOp = makeAddr("poolKeeper");
    address lp = makeAddr("lp");
    address lp2 = makeAddr("lp2");
    address company = makeAddr("company");
    address cashVendor = makeAddr("cashVendor");
    address netVendor = makeAddr("netVendor");
    address attacker = makeAddr("attacker");
    address stranger = makeAddr("stranger");
    address agent;
    uint256 cashCum;
    uint256 netCum;

    function setUp() public {
        vm.warp(H);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        tv = new LossyVault(usdc);
        pv = new LossyVault(usdc);
        feed = new MockAggregator(8, 1e8);
        rep = new MockReputation();
        t = new Float402Treasury(address(usdc), address(tv), cfo);
        c = IFloat402Credit(address(t));
        rcv = IFloat402Receivables(c.receivables());

        usdc.mint(company, FUND);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(FUND);
        vm.stopPrank();

        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setVendor(cashVendor, true);
        t.setAgentVendor(agent, cashVendor, true);
        t.setVendor(netVendor, true);
        t.setAgentVendor(agent, netVendor, true);
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(TERMS, HOLDBACK, 42));
        t.setRoles(keeper, sentinel);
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

    // ------------------------------------------------------------------ helpers

    function _warp(uint256 ts) internal {
        vm.warp(ts);
        feed.set(1e8, ts); // keep the price gate fresh unless a test breaks it on purpose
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

    function _expectRedeemRevert(bytes memory err, address vendor, uint256 cumulative) internal {
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _sign(vendor, cumulative);
        vm.expectRevert(err);
        t.redeem(r, sig);
    }

    /// pay `n` receipts of PER_RECEIPT to the cash vendor (the cumulative counter is kept in cashCum)
    function _payCash(uint256 n) internal {
        for (uint256 i; i < n; i++) {
            cashCum += PER_RECEIPT;
            _redeem(cashVendor, cashCum);
        }
    }

    /// spend the whole 200 daily budget on the cash vendor on the NEXT day (4 hours x 5 receipts)
    function _drainCashNextDay() internal {
        for (uint256 h; h < 4; h++) {
            _warp(DAY0 + 1 days + h * 1 hours);
            _payCash(5);
        }
    }

    function _receivable(uint256 amount) internal returns (uint256 id) {
        id = rcv.nextId();
        netCum += amount;
        _redeem(netVendor, netCum);
    }

    /// K-05: raising limits does not refill the buckets (no free tokens), so a test that wants a big FULL budget right now
    /// deactivates and re-activates the agent (the owner reset: a re-activated bucket starts full).
    function _bigAgent(uint128 cap) internal {
        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 0));
        t.setAgent(agent, IFloat402Treasury.AgentConfig(cap, cap, cap, 7));
        vm.stopPrank();
    }

    function _sweepAll() internal {
        uint256 amount = t.floatBalance() - t.floatTarget();
        vm.prank(keeper);
        t.sweep(amount);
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

    function _brakeErr(IFloat402Treasury.BrakeCause cause) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IFloat402Treasury.AgentIsBraked.selector, cause);
    }

    // ================================================================== 1. rogue / stolen agent

    function test_crisis_rogueAgent_lossBoundedByHourlyCap_thenBraked() public {
        _payCash(5); // 5 x 10 = the hourly cap of 50
        assertEq(usdc.balanceOf(cashVendor), HOURLY);

        cashCum += PER_RECEIPT; // sixth payment inside the same hour
        assertEq(_redeem(cashVendor, cashCum), 0, "refused, no revert: the brake state must persist");
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Velocity));
        assertEq(usdc.balanceOf(cashVendor), HOURLY, "nothing paid past the cap");

        // the looping agent keeps hammering for a full day: every call is refused, the loss never grows
        for (uint256 i; i < 30; i++) {
            _warp(block.timestamp + 1 hours);
            _expectRedeemRevert(_brakeErr(IFloat402Treasury.BrakeCause.Velocity), cashVendor, cashCum);
        }
        assertEq(usdc.balanceOf(cashVendor), HOURLY, "max loss = one hourly cap until a human unbrakes");
    }

    // K-05: the limits are token buckets (hourly refills 50 per 3600 s, i.e. one 10-USDC receipt per 720 s), no clock boundary.
    // Changed from the fixed-window version, which pinned "minus 1 s still brakes, the clock hour resets the window".
    function test_crisis_rogueAgent_hourBoundary_minus1_exact_plus1() public {
        _payCash(5); // bucket empty at H
        _warp(H + 719);
        cashCum += PER_RECEIPT;
        assertEq(_redeem(cashVendor, cashCum), 0, "719 s: 9.98 USDC refilled, not enough for 10 -> brake");
        assertEq(t.spentInHour(agent), HOURLY - 9_986_111);

        vm.prank(cfo);
        t.unbrake(agent);
        _warp(H + 720); // exactly one receipt of refill
        assertEq(t.spentInHour(agent), HOURLY - PER_RECEIPT);
        assertEq(_redeem(cashVendor, cashCum), PER_RECEIPT, "720 s: paid again");
        assertEq(t.spentInHour(agent), HOURLY);
        assertEq(t.spentInDay(agent), 58_333_334, "daily bucket: 200 - 60 spent + 1.67 refilled in 720 s");
        _warp(H + 721);
        cashCum += PER_RECEIPT;
        assertEq(_redeem(cashVendor, cashCum), 0, "721 s: nothing new to spend");
    }

    // K-05: the daily wall is a bucket too (it refills 8.33 per hour); midnight UTC is not a reset any more.
    function test_crisis_rogueAgent_dailyCap_neverExceeded_evenIfCfoKeepsUnbraking() public {
        // the CFO (or a buggy script) unbrakes every hour: the DAY bucket is the second wall
        for (uint256 h; h < 4; h++) {
            _warp(H + h * 1 hours);
            _payCash(5);
        }
        assertEq(usdc.balanceOf(cashVendor), DAILY);
        _warp(H + 4 hours); // 25 left + 8.33 refilled = 33.33: three receipts, then the wall
        _payCash(3);
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.OverDailyLimit.selector), cashVendor, cashCum + PER_RECEIPT);
        assertEq(usdc.balanceOf(cashVendor), DAILY + 3 * PER_RECEIPT);
        _warp(DAY0 + 1 days); // midnight is not a reset: still bounded by bucket + refill since H (22 h)
        assertGt(t.spentInDay(agent), 0, "no reset at midnight");
        assertLe(usdc.balanceOf(cashVendor) * 1 days, uint256(DAILY) * 1 days + (block.timestamp - H) * DAILY);
    }

    /// pay up to `n` receipts of PER_RECEIPT to the cash vendor; stops at the first refusal (OverDailyLimit revert, or a brake,
    /// which is cleared); returns what was paid
    function _payCashGreedy(uint256 n) internal returns (uint256 total) {
        for (uint256 i; i < n; i++) {
            (IFloat402Treasury.Receipt memory r, bytes memory sig) = _sign(cashVendor, cashCum + PER_RECEIPT);
            try t.redeem(r, sig) returns (uint256 paid) {
                if (paid == 0) {
                    vm.prank(cfo);
                    t.unbrake(agent);
                    break;
                }
                cashCum += paid;
                total += paid;
            } catch {
                break;
            }
        }
    }

    // FIXED (K-05, was LIMITATION): a full hourly cap at :59:59 and again at :00:00 used to pay 2x within 2 seconds.
    function test_crisis_rogueAgent_boundaryStraddle_noDoubleBurst() public {
        _warp(H + 1 hours - 1);
        _payCash(5);
        _warp(H + 1 hours);
        cashCum += PER_RECEIPT;
        assertEq(_redeem(cashVendor, cashCum), 0, "second burst refused: only 1 s of refill");
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Velocity));
        assertEq(usdc.balanceOf(cashVendor), HOURLY, "one hourly cap, not two");
    }

    // FIXED (K-05, was LIMITATION): across midnight UTC the old windows paid 2x the daily cap (400) in 8 hours; the bucket pays
    // the 200 cap plus 6 hours of refill (6 x 8.33) = 250 for the same greedy attack.
    function test_crisis_rogueAgent_dayStraddle_boundedByBucketPlusRefill() public {
        uint256 total;
        for (uint256 h; h < 8; h++) {
            _warp(DAY0 + 20 hours + h * 1 hours);
            total += _payCashGreedy(5);
        }
        assertEq(total, 250e6);
        assertEq(usdc.balanceOf(cashVendor), 250e6);
    }

    function test_crisis_stolenAgentKey_cannotPayItself_cannotChangeRules_sentinelStopsIt() public {
        // the thief signs a receipt to his own address
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _sign(attacker, PER_RECEIPT);
        vm.expectRevert(IFloat402Treasury.VendorNotAllowed.selector);
        t.redeem(r, sig);
        // the thief tries a huge cumulative (including max uint) to an allowed vendor
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.OverReceiptMax.selector), cashVendor, PER_RECEIPT + 1);
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.OverReceiptMax.selector), cashVendor, type(uint256).max);
        // the agent key has no admin power
        IFloat402Treasury.AgentConfig memory big = IFloat402Treasury.AgentConfig(1e15, 1e15, 1e15, 7);
        vm.startPrank(agent);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setAgent(agent, big);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setAgentVendor(agent, attacker, true);
        vm.expectRevert(IFloat402Treasury.NotSentinelOrOwner.selector);
        t.brake(agent); // not even a self-brake: only owner/sentinel
        vm.stopPrank();
        // the sentinel notices and pulls the brake: the thief is stopped on the very next call
        vm.prank(sentinel);
        t.brake(agent);
        cashCum = PER_RECEIPT;
        _expectRedeemRevert(_brakeErr(IFloat402Treasury.BrakeCause.Sentinel), cashVendor, cashCum);
        assertEq(usdc.balanceOf(cashVendor), 0);
    }

    function test_crisis_rogueAgent_isolation_otherAgentUnaffectedByBrake() public {
        uint256 key2 = 0xBEEF2;
        address agent2 = vm.addr(key2);
        vm.startPrank(cfo);
        t.setAgent(agent2, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 8));
        t.setAgentVendor(agent2, cashVendor, true);
        t.brake(agent);
        vm.stopPrank();
        IFloat402Treasury.Receipt memory r =
            IFloat402Treasury.Receipt(agent2, cashVendor, PER_RECEIPT, bytes32(uint256(1)), uint64(block.timestamp + 1 hours));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key2, t.hashReceipt(r));
        assertEq(t.redeem(r, abi.encodePacked(rr, s, v)), PER_RECEIPT);
        assertEq(t.available(agent, cashVendor), 0, "braked agent has nothing available");
        assertGt(t.available(agent2, cashVendor), 0);
    }

    // ================================================================== 2. vendors, replay, ordering, domain

    function test_crisis_vendorRemovedMidStream_unpaidUntilRestored_noLostOrDoublePay() public {
        _payCash(1); // cumulative 10
        vm.prank(cfo);
        t.setVendor(cashVendor, false);
        cashCum += PER_RECEIPT;
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.VendorNotAllowed.selector), cashVendor, cashCum);
        assertEq(t.paidCumulative(agent, cashVendor), PER_RECEIPT);
        vm.prank(cfo);
        t.setVendor(cashVendor, true);
        assertEq(_redeem(cashVendor, cashCum), PER_RECEIPT, "stream resumes from the old cumulative");
        assertEq(usdc.balanceOf(cashVendor), 2 * PER_RECEIPT);
        // removing only the agent<->vendor link has the same effect
        vm.prank(cfo);
        t.setAgentVendor(agent, cashVendor, false);
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.VendorNotAllowed.selector), cashVendor, cashCum + PER_RECEIPT);
    }

    function test_crisis_receiptReplay_lowerAndOutOfOrder_neverPaysTwice() public {
        (IFloat402Treasury.Receipt memory r1, bytes memory s1) = _sign(cashVendor, PER_RECEIPT);
        assertEq(t.redeem(r1, s1), PER_RECEIPT);
        vm.expectRevert(IFloat402Treasury.NothingToPay.selector);
        t.redeem(r1, s1); // exact replay
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.NothingToPay.selector), cashVendor, 5e6); // lower
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.NothingToPay.selector), cashVendor, 0); // zero
        (IFloat402Treasury.Receipt memory r2, bytes memory s2) = _sign(cashVendor, 2 * PER_RECEIPT);
        assertEq(t.redeem(r2, s2), PER_RECEIPT);
        vm.expectRevert(IFloat402Treasury.NothingToPay.selector);
        t.redeem(r1, s1); // the older receipt after the newer one
        // skipping ahead beyond the per-receipt cap is refused (no way to jump the counter)
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.OverReceiptMax.selector), cashVendor, 5 * PER_RECEIPT);
        assertEq(usdc.balanceOf(cashVendor), 2 * PER_RECEIPT);
    }

    function test_crisis_receipt_forOtherTreasuryOrChain_rejected() public {
        // same agent, same vendor, but signed for a second treasury deployment
        Float402Treasury other = new Float402Treasury(address(usdc), address(tv), cfo);
        IFloat402Treasury.Receipt memory r =
            IFloat402Treasury.Receipt(agent, cashVendor, PER_RECEIPT, bytes32(uint256(1)), uint64(block.timestamp + 1 hours));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, other.hashReceipt(r));
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r, abi.encodePacked(rr, s, v));

        // signed on this chain, replayed on another chain id (fork / L1 with the same address)
        (IFloat402Treasury.Receipt memory r2, bytes memory sig2) = _sign(cashVendor, PER_RECEIPT);
        vm.chainId(block.chainid + 1);
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r2, sig2);
    }

    function test_crisis_receipt_tampered_expired_wrongSigner_highS_rejected() public {
        (IFloat402Treasury.Receipt memory r, bytes memory sig) = _sign(cashVendor, PER_RECEIPT);
        // anyone may relay it, but redirecting it (vendor / amount / hash) invalidates the signature
        IFloat402Treasury.Receipt memory x =
            IFloat402Treasury.Receipt(r.agent, attacker, r.cumulative, r.requestHash, r.deadline);
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(x, sig);
        x = IFloat402Treasury.Receipt(r.agent, r.vendor, r.cumulative + 1, r.requestHash, r.deadline);
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(x, sig);
        // expired
        vm.warp(r.deadline + 1);
        feed.set(1e8, block.timestamp);
        vm.expectRevert(IFloat402Treasury.ReceiptExpired.selector);
        t.redeem(r, sig);
        // deadline is inclusive
        vm.warp(r.deadline);
        feed.set(1e8, block.timestamp);
        assertEq(t.redeem(r, sig), PER_RECEIPT);
        // wrong signer
        IFloat402Treasury.Receipt memory r2 =
            IFloat402Treasury.Receipt(agent, cashVendor, 2 * PER_RECEIPT, bytes32(0), uint64(block.timestamp + 1 hours));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(0xBAD, t.hashReceipt(r2));
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r2, abi.encodePacked(rr, s, v));
        // malleable (high-s) twin of a valid signature
        (v, rr, s) = vm.sign(AGENT_KEY, t.hashReceipt(r2));
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes32 sHigh = bytes32(n - uint256(s));
        uint8 vFlip = v == 27 ? 28 : 27;
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r2, abi.encodePacked(rr, sHigh, vFlip));
        // garbage / empty signature
        vm.expectRevert(IFloat402Treasury.InvalidSignature.selector);
        t.redeem(r2, hex"");
    }

    // ================================================================== 3. empty cash drawer, illiquid vault

    function test_crisis_cashDrawerEmpty_redeemReverts_nothingCreated_keeperRefillFixes() public {
        _sweepAll(); // cash = floatTarget (200), the rest earns yield in the vault
        for (uint256 h; h < 4; h++) {
            _warp(H + h * 1 hours);
            _payCash(5);
        }
        assertEq(t.floatBalance(), 0, "drawer empty after one day of full budget");
        _warp(DAY0 + 1 days);
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.InsufficientFloat.selector), cashVendor, cashCum + PER_RECEIPT);
        // no money was created or lost: vendor + vault claim == what was funded
        assertEq(usdc.balanceOf(cashVendor) + t.vaultAssets() + t.floatBalance(), FUND);
        // the owner cannot grab the vault money either (it is not cash)
        vm.prank(cfo);
        vm.expectRevert(IFloat402Treasury.InsufficientFloat.selector);
        t.ownerWithdraw(cfo, 1e6);
        // the keeper refills from the vault: payments resume
        vm.prank(keeper);
        t.refill(500e6);
        cashCum += PER_RECEIPT;
        assertEq(_redeem(cashVendor, cashCum), PER_RECEIPT);
    }

    function test_crisis_vaultIlliquid_refillReverts_redeemStaysSafe() public {
        _sweepAll();
        for (uint256 h; h < 4; h++) {
            _warp(H + h * 1 hours);
            _payCash(5);
        }
        _warp(DAY0 + 1 days);
        tv.setMaxLiquid(0); // ProofVault cannot return funds
        vm.prank(keeper);
        vm.expectPartialRevert(ERC4626.ERC4626ExceededMaxWithdraw.selector);
        t.refill(1e6);
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.InsufficientFloat.selector), cashVendor, cashCum + PER_RECEIPT);
        assertEq(t.vaultAssets(), FUND - DAILY, "claim is intact, only unavailable");
        // vault recovers -> everything works again
        tv.setMaxLiquid(type(uint256).max);
        vm.prank(keeper);
        t.refill(100e6);
        cashCum += PER_RECEIPT;
        assertEq(_redeem(cashVendor, cashCum), PER_RECEIPT);
    }

    function test_crisis_receivable_settle_vaultIlliquid_revertsAtomically_thenSucceeds() public {
        _sweepAll();
        uint256 id = _receivable(PER_RECEIPT);
        address holder = IERC721(address(rcv)).ownerOf(id);
        _drainCashNextDay(); // spend the drawer to zero with cash vendor payments
        assertEq(t.floatBalance(), 0);
        tv.setMaxLiquid(0);
        _warp(_due(id));
        uint256 enc = t.encumbered();
        vm.expectPartialRevert(ERC4626.ERC4626ExceededMaxWithdraw.selector);
        t.settle(id);
        // atomic: still a live claim, still owned, still encumbered
        assertTrue(rcv.exists(id));
        assertEq(IERC721(address(rcv)).ownerOf(id), holder);
        assertEq(t.encumbered(), enc);
        assertEq(usdc.balanceOf(holder), 0);
        tv.setMaxLiquid(type(uint256).max);
        assertEq(t.settle(id), PER_RECEIPT);
        assertEq(usdc.balanceOf(holder), PER_RECEIPT);
        assertEq(t.encumbered(), 0);
    }

    function test_crisis_receivable_settle_paidFromCash_evenIfVaultIlliquid() public {
        uint256 id = _receivable(PER_RECEIPT); // cash is still there (nothing was swept)
        tv.setMaxLiquid(0);
        _warp(_due(id));
        assertEq(t.settle(id), PER_RECEIPT, "cash covers it, vault is not needed");
    }

    // FINDING: the pool decides liquidity from previewRedeem of ProofVault shares and never asks the vault's
    // maxWithdraw. When the vault is illiquid, maxRedeem/maxWithdraw/liquidAssets still show the parked cash as available,
    // so ERC-4626 maxRedeem ("MUST NOT revert, must reflect limits") over-promises and a UI shows false liquidity.
    function test_crisis_FINDING_poolVaultIlliquid_maxRedeemMustReflectRealLiquidity() public {
        vm.prank(poolOp);
        p.parkIdle(LP_DEPOSIT);
        pv.setMaxLiquid(0);
        assertEq(usdc.balanceOf(address(p)), 0);
        // behaviour that is already fine: the redeem reverts cleanly and nothing is burned
        vm.startPrank(lp);
        vm.expectPartialRevert(ERC4626.ERC4626ExceededMaxRedeem.selector);
        p.redeem(1e6, lp, lp);
        vm.stopPrank();
        assertEq(p.balanceOf(lp), LP_DEPOSIT);
        // the FINDING: the pool still claims the full amount is redeemable
        assertEq(p.maxRedeem(lp), 0, "FINDING: maxRedeem should be 0 while ProofVault returns nothing");
    }

    function test_crisis_poolVaultIlliquid_sellAndCollectRevertCleanly_noStateChange() public {
        uint256 id = _receivable(PER_RECEIPT);
        vm.prank(poolOp);
        p.parkIdle(LP_DEPOSIT);
        pv.setMaxLiquid(0);
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), id);
        vm.expectRevert(IFloat402ReceivablePool.InsufficientLiquidity.selector);
        p.sell(address(t), id, 0);
        vm.stopPrank();
        assertEq(IERC721(address(rcv)).ownerOf(id), netVendor, "token stays with the vendor");
        assertEq(p.openPositions(), 0);
        assertEq(usdc.balanceOf(netVendor), 0);
        pv.setMaxLiquid(type(uint256).max);
        assertGt(_sell(id), 0);
    }

    // ================================================================== 4. ProofVault loss

    function test_crisis_vaultLoss_treasury_underwater_firstComeFirstServed_ownerTopUpRecovers() public {
        // 3000-USDC budget lets two 600 receivables exist while the vault is healthy
        _bigAgent(600e6);
        _sweepAll(); // cash = floatTarget = 600, vault = 9400
        uint256 a = _receivable(600e6);
        _warp(H + 1 days);
        uint256 b = _receivable(600e6);
        assertEq(t.encumbered(), 1_200e6);
        tv.lose(tv.totalAssets()); // the vault loses everything
        assertEq(t.vaultAssets(), 0);
        assertEq(t.totalValue(), 600e6);
        assertEq(t.freeAssets(), 0, "floors at zero, no underflow revert");
        vm.prank(cfo);
        vm.expectRevert(IFloat402Treasury.ExceedsFree.selector);
        t.ownerWithdraw(cfo, 1);
        // new credit is refused (ExceedsFree): no new promises while underwater
        _warp(H + 2 days);
        _bigAgent(600e6);
        netCum += 600e6;
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.ExceedsFree.selector), netVendor, netCum);
        // first claim to settle is paid in full from the remaining cash; the second cannot be (vault empty)
        _warp(_due(b) + 1);
        assertEq(t.settle(a), 600e6);
        vm.expectRevert(); // ERC4626ExceededMaxWithdraw: nothing left to pull
        t.settle(b);
        assertTrue(rcv.exists(b), "unpaid claim is not burned or lost");
        // the owner tops the treasury up -> the claim is honoured
        usdc.mint(company, 600e6);
        vm.prank(company);
        t.fund(600e6);
        assertEq(t.settle(b), 600e6);
    }

    function test_crisis_vaultLoss_poolStopsBuying_TreasuryUnderwater() public {
        _bigAgent(600e6);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, 10_000e6);
        _sweepAll();
        uint256 a = _receivable(600e6);
        _warp(H + 1 days);
        uint256 b = _receivable(600e6);
        assertGt(_sell(a), 0, "healthy treasury: sale works");
        tv.lose(tv.totalAssets());
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), b);
        vm.expectRevert(IFloat402ReceivablePool.TreasuryUnderwater.selector);
        p.sell(address(t), b, 0);
        vm.stopPrank();
    }

    function test_crisis_vaultLoss_pool_LPsAbsorbLoss_proRata_noDilutionForNewLP() public {
        usdc.mint(lp2, LP_DEPOSIT);
        vm.startPrank(lp2);
        usdc.approve(address(p), type(uint256).max);
        p.deposit(LP_DEPOSIT, lp2);
        vm.stopPrank();
        vm.prank(poolOp);
        p.parkIdle(2 * LP_DEPOSIT);
        pv.lose(4_000e6); // 40% of the parked 10,000 is gone
        assertEq(p.totalAssets(), 6_000e6);
        assertEq(p.convertToAssets(1e6), 600_000, "share price 1.00 -> 0.60");
        // a new LP now buys at 0.60 and is not diluted
        usdc.mint(stranger, 600e6);
        vm.startPrank(stranger);
        usdc.approve(address(p), type(uint256).max);
        uint256 shares = p.deposit(600e6, stranger);
        vm.stopPrank();
        assertApproxEqAbs(shares, 1_000e6, 1e3);
        // both old LPs take the same pro-rata loss
        uint256 out1 = p.maxWithdraw(lp);
        uint256 out2 = p.maxWithdraw(lp2);
        assertEq(out1, out2);
        assertApproxEqAbs(out1, 3_000e6, 1e3);
        uint256 lpShares = p.balanceOf(lp);
        vm.prank(lp);
        p.redeem(lpShares, lp, lp);
        assertApproxEqAbs(usdc.balanceOf(lp), 3_000e6, 1e3);
    }

    function test_crisis_vaultLoss_pool_totalAssetsFloorsAtZero_noRevert() public {
        vm.prank(poolOp);
        p.parkIdle(LP_DEPOSIT);
        pv.lose(pv.totalAssets()); // total loss
        assertEq(p.totalAssets(), 0);
        assertEq(p.liquidAssets(), 0);
        assertEq(p.maxRedeem(lp), 0);
        assertEq(p.convertToAssets(LP_DEPOSIT), 0);
        p.previewDeposit(1e6); // views do not revert
        p.previewRedeem(1e6);
    }

    function test_crisis_vaultLoss_holdbackProtectsLPs_fromDisputes_notFromVaultLoss() public {
        // dispute eats the holdback first: the LP's entitled amount is untouched
        uint256 id = _receivable(PER_RECEIPT);
        _sell(id);
        uint256 cashBefore = usdc.balanceOf(address(p));
        vm.prank(cfo);
        t.dispute(id, 1e6); // full holdback (10% of 10)
        _warp(_due(id));
        uint256 received = p.collect(address(t), id);
        assertEq(received, 9e6, "face 10 - disputed 1 = entitled 9: LP is whole");
        assertEq(usdc.balanceOf(address(p)) - cashBefore, 9e6);
        assertEq(usdc.balanceOf(netVendor) - 8_903_836, 0, "vendor got only the advance: the holdback went to the payer");
    }

    // FIXED (K-02): the pool NAV used to value an open position at accrued entitled value even when the payer treasury could not
    // pay (no write-down, first LP out was whole). Now the position is valued at accrued * min(1, totalValue / encumbered).
    function test_crisis_treasuryInsolvent_poolNavWrittenDown_collectReverts() public {
        _bigAgent(600e6);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, 10_000e6);
        _sweepAll();
        uint256 a = _receivable(600e6);
        _warp(H + 1 days);
        uint256 b = _receivable(600e6);
        _sell(b);
        tv.lose(tv.totalAssets());
        _warp(_due(b));
        uint256 navBefore = p.totalAssets();
        t.settle(a); // someone else's claim drains the remaining cash first
        vm.expectRevert();
        p.collect(address(t), b);
        assertLt(p.totalAssets(), navBefore, "K-02: the position is written down; the payer treasury has no cash left");
        assertEq(p.totalAssets(), usdc.balanceOf(address(p)), "treasury value 0: the open position is worth 0, only cash is left");
        assertEq(p.openPositions(), 1, "the position is not lost, collect is retried later");
    }

    // ================================================================== 5. disputes, score, risk premium

    function test_crisis_dispute_upToHoldback_ok_beyondHoldback_reverts() public {
        uint256 id = _receivable(PER_RECEIPT); // holdback 10% = 1,000,000
        uint256 encBefore = t.encumbered();
        vm.startPrank(cfo);
        vm.expectRevert(IFloat402Credit.OverHoldback.selector);
        t.dispute(id, 1e6 + 1);
        t.dispute(id, 400_000);
        t.dispute(id, 600_000);
        vm.expectRevert(IFloat402Credit.OverHoldback.selector);
        t.dispute(id, 1);
        vm.expectRevert(IFloat402Credit.InvalidAmount.selector);
        t.dispute(id, 0);
        vm.expectRevert(IFloat402Credit.UnknownReceivable.selector);
        t.dispute(999, 1);
        vm.stopPrank();
        assertEq(t.encumbered(), encBefore - 1e6, "disputed money is free again");
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.dispute(id, 1);
        assertEq(t.vendorStats(netVendor).disputedCount, 1, "counted once per receivable");
        // dispute window closes at the due date
        _warp(_due(id));
        vm.prank(cfo);
        vm.expectRevert(IFloat402Credit.DisputeWindowClosed.selector);
        t.dispute(id, 1);
        assertEq(t.settle(id), 9e6, "the holder gets amount - disputed");
    }

    function test_crisis_dispute_vendorScoreNegative_registryDownNeverBlocksMoney() public {
        vm.startPrank(cfo);
        t.setReputationRegistry(address(rep));
        vm.stopPrank();
        uint256 id = _receivable(PER_RECEIPT);
        vm.prank(cfo);
        t.dispute(id, 1);
        assertEq(rep.calls(), 1);
        assertEq(rep.lastValue(), -100);
        assertEq(rep.lastTag2(), "disputed");
        vm.prank(cfo);
        t.dispute(id, 1); // second dispute of the same receivable: no second penalty
        assertEq(rep.calls(), 1);
        _warp(_due(id));
        t.settle(id);
        assertEq(rep.calls(), 1, "a disputed receivable does not earn a +100 on settlement");

        rep.setBroken(true);
        uint256 id2 = _receivable(PER_RECEIPT);
        vm.prank(cfo);
        t.dispute(id2, 1); // registry reverts: dispute still succeeds
        assertEq(rcv.receivable(id2).disputed, 1);
        // registry address without code
        vm.prank(cfo);
        t.setReputationRegistry(address(0xBEEF));
        uint256 id3 = _receivable(PER_RECEIPT);
        vm.prank(cfo);
        t.dispute(id3, 1);
        assertEq(rcv.receivable(id3).disputed, 1);
    }

    function test_crisis_dispute_riskPremiumRises_advanceFalls_cleanHistoryLowersIt() public {
        uint256 first = _receivable(PER_RECEIPT);
        uint256 second = _receivable(PER_RECEIPT);
        assertEq(p.riskPremiumBps(address(t), netVendor), 500, "new vendor");
        (uint256 advClean,,,) = p.quote(address(t), second);
        vm.prank(cfo);
        t.dispute(first, 1);
        assertEq(p.riskPremiumBps(address(t), netVendor), 500 + 2_000, "one dispute: history 500 + dispute share 2000");
        (uint256 advRisky,,,) = p.quote(address(t), second);
        assertLt(advRisky, advClean, "vendor with a dispute gets a worse advance");
        // a clean settlement lowers the history term
        _warp(_due(first));
        t.settle(first);
        t.settle(second);
        // 2 settled, 1 disputed: history 500-100=400, dispute 2000*1/3
        assertEq(p.riskPremiumBps(address(t), netVendor), 400 + 666);
    }

    // ================================================================== 6. due date

    function test_crisis_settle_byAnyone_paysHolder_notCaller_andExactBoundary() public {
        uint256 id = _receivable(PER_RECEIPT);
        uint64 due = _due(id);
        _warp(due - 1);
        vm.expectRevert(IFloat402Credit.NotDue.selector);
        t.settle(id);
        _warp(due);
        vm.prank(stranger);
        assertEq(t.settle(id), PER_RECEIPT);
        assertEq(usdc.balanceOf(netVendor), PER_RECEIPT, "holder is paid");
        assertEq(usdc.balanceOf(stranger), 0, "the caller gets nothing");
        assertEq(t.settledPaid(id), PER_RECEIPT);
    }

    function test_crisis_settleTwice_reverts_noDoublePay() public {
        uint256 id = _receivable(PER_RECEIPT);
        _warp(_due(id));
        t.settle(id);
        vm.expectRevert(IFloat402Credit.UnknownReceivable.selector);
        t.settle(id);
        vm.expectRevert(IFloat402Credit.UnknownReceivable.selector);
        vm.prank(keeper);
        t.settle(id);
        assertEq(usdc.balanceOf(netVendor), PER_RECEIPT);
        assertEq(t.encumbered(), 0);
    }

    function test_crisis_settle_late_stillPays_andPauseDoesNotBlockSettlement() public {
        uint256 id = _receivable(PER_RECEIPT);
        _warp(_due(id) + 365 days);
        feed.set(1e8 - 1e7, block.timestamp); // 10% depeg: payments pause
        assertTrue(t.pokePriceGate());
        assertEq(t.settle(id), PER_RECEIPT, "holders of existing claims are paid even while new spending is paused");
    }

    function test_crisis_poolCollect_afterStrangerSettled_refundsHoldbackToVendor() public {
        uint256 id = _receivable(PER_RECEIPT);
        uint256 advance = _sell(id);
        _warp(_due(id));
        uint256 poolCashBefore = usdc.balanceOf(address(p));
        t.settle(id); // a stranger/keeper settles first; the pool is the holder, so the pool receives 10
        assertEq(usdc.balanceOf(address(p)) - poolCashBefore, PER_RECEIPT);
        // the vendor's 1.0 holdback is owed: LPs cannot withdraw it
        uint256 liquid = p.liquidAssets();
        assertEq(liquid, usdc.balanceOf(address(p)) - 1e6, "pending refund is excluded from liquid assets");
        uint256 received = p.collect(address(t), id);
        assertEq(received, PER_RECEIPT);
        assertEq(usdc.balanceOf(netVendor) - advance, 1e6, "vendor gets the holdback back (refund path)");
        vm.expectRevert(IFloat402ReceivablePool.UnknownPosition.selector);
        p.collect(address(t), id);
    }

    function test_crisis_pool_sellOrQuoteAfterDue_reverts() public {
        uint256 id = _receivable(PER_RECEIPT);
        _warp(_due(id));
        vm.expectRevert(IFloat402ReceivablePool.AlreadyDue.selector);
        p.quote(address(t), id);
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), id);
        vm.expectRevert(IFloat402ReceivablePool.AlreadyDue.selector);
        p.sell(address(t), id, 0);
        vm.stopPrank();
    }

    function test_crisis_receivable_transferred_holderIsPaid_notOriginalVendor() public {
        uint256 id = _receivable(PER_RECEIPT);
        vm.prank(netVendor);
        IERC721(address(rcv)).transferFrom(netVendor, stranger, id);
        _warp(_due(id));
        t.settle(id);
        assertEq(usdc.balanceOf(stranger), PER_RECEIPT);
        assertEq(usdc.balanceOf(netVendor), 0);
    }

    // ================================================================== 7. LP bank run

    function _bigPositions() internal returns (uint256[3] memory ids) {
        _bigAgent(3_000e6);
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, 20_000e6);
        usdc.mint(lp2, LP_DEPOSIT);
        vm.startPrank(lp2);
        usdc.approve(address(p), type(uint256).max);
        p.deposit(LP_DEPOSIT, lp2);
        vm.stopPrank();
        for (uint256 i; i < 3; i++) {
            _warp(H + i * 1 days);
            ids[i] = _receivable(3_000e6);
            _sell(ids[i]);
        }
    }

    function test_crisis_lpBankRun_redeemLimitedToLiquidCash_noOneGetsMoreThanTheirShare() public {
        uint256[3] memory ids = _bigPositions();
        uint256 liquid = p.liquidAssets();
        assertLt(liquid, p.totalAssets() / 2, "most of the pool is out in receivables");
        uint256 price = p.convertToAssets(1e6);

        uint256 max1 = p.maxRedeem(lp);
        uint256 expectOut = p.previewRedeem(max1);
        assertLt(max1, p.balanceOf(lp), "cannot redeem everything");
        uint256 all1 = p.balanceOf(lp);
        vm.startPrank(lp);
        vm.expectPartialRevert(ERC4626.ERC4626ExceededMaxRedeem.selector);
        p.redeem(all1, lp, lp);
        p.redeem(max1, lp, lp); // first mover takes all the liquidity
        vm.stopPrank();
        assertEq(p.maxRedeem(lp2), p.convertToShares(p.liquidAssets()));
        assertLe(p.maxRedeem(lp2), 1e6, "lp2 is stuck until positions mature (first-mover advantage)");
        assertApproxEqAbs(p.convertToAssets(1e6), price, 2, "redeems do not move the share price");
        assertEq(usdc.balanceOf(lp), expectOut, "paid exactly the previewed amount");

        // positions mature, everyone is paid out
        _warp(_due(ids[2]));
        for (uint256 i; i < 3; i++) p.collect(address(t), ids[i]);
        assertEq(p.openPositions(), 0);
        uint256 b1 = p.balanceOf(lp);
        uint256 b2 = p.balanceOf(lp2);
        vm.prank(lp);
        p.redeem(b1, lp, lp);
        vm.prank(lp2);
        p.redeem(b2, lp2, lp2);
        assertGt(usdc.balanceOf(lp), 0);
        assertGe(usdc.balanceOf(lp2), LP_DEPOSIT, "waiting LP earned the discount");
        assertLe(p.totalSupply(), 1e3, "nothing but dust left");
    }

    function test_crisis_lpBankRun_pendingRefundsAreNotWithdrawable() public {
        uint256[3] memory ids = _bigPositions();
        _warp(_due(ids[0]));
        t.settle(ids[0]); // stranger settles: the pool receives 3000, owes 300 holdback to the vendor
        uint256 owed = 300e6;
        assertEq(usdc.balanceOf(address(p)) - p.liquidAssets(), owed);
        // both LPs run for the exit with everything they are allowed
        uint256 m1 = p.maxRedeem(lp);
        vm.prank(lp);
        p.redeem(m1, lp, lp);
        uint256 m2 = p.maxRedeem(lp2);
        vm.prank(lp2);
        p.redeem(m2, lp2, lp2);
        assertGe(usdc.balanceOf(address(p)), owed, "the vendor's refund is still there");
        uint256 vendorBefore = usdc.balanceOf(netVendor);
        p.collect(address(t), ids[0]);
        assertEq(usdc.balanceOf(netVendor) - vendorBefore, owed);
    }

    function test_crisis_lpBankRun_zeroWithdrawAndZeroDeposit_areHarmless() public {
        vm.startPrank(lp);
        p.withdraw(0, lp, lp);
        p.deposit(0, lp);
        p.redeem(0, lp, lp);
        vm.stopPrank();
        assertEq(p.balanceOf(lp), LP_DEPOSIT);
        assertEq(p.totalAssets(), LP_DEPOSIT);
    }

    // ================================================================== 9. brake / pause / one-way door

    function test_crisis_brake_whoCanBrake_whoCanUnbrake() public {
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotSentinelOrOwner.selector);
        t.brake(agent);
        vm.prank(keeper); // the operator (treasury keeper) cannot brake
        vm.expectRevert(IFloat402Treasury.NotSentinelOrOwner.selector);
        t.brake(agent);
        vm.prank(sentinel);
        t.brake(agent);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel));
        // nobody except the owner can release it
        address[4] memory nope = [sentinel, keeper, agent, stranger];
        for (uint256 i; i < nope.length; i++) {
            vm.prank(nope[i]);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.unbrake(agent);
        }
        vm.prank(cfo);
        t.unbrake(agent);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
        // braking twice does not overwrite the first cause
        vm.prank(sentinel);
        t.brake(agent);
        vm.prank(cfo);
        t.brake(agent);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel));
    }

    function test_crisis_sentinelAndKeeper_oneWayDoor_cannotLoosenAnything() public {
        IFloat402Treasury.AgentConfig memory big = IFloat402Treasury.AgentConfig(1e15, 1e15, 1e15, 1);
        IFloat402Credit.VendorTerms memory terms = IFloat402Credit.VendorTerms(1, 0, 0);
        address[2] memory actors = [sentinel, keeper];
        for (uint256 i; i < actors.length; i++) {
            vm.startPrank(actors[i]);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.setAgent(agent, big);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.setVendor(attacker, true);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.setAgentVendor(agent, attacker, true);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.setVendorTerms(attacker, terms);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.setRoles(actors[i], actors[i]);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.setPriceGate(address(0), 0, 0);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.resumePayments();
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.ownerWithdraw(actors[i], 1);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.transferOwnership(actors[i]);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.dispute(1, 1);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.setReputationRegistry(attacker);
            vm.stopPrank();
        }
        // the keeper's money powers are boxed in: sweep keeps the float target, refill only moves vault -> treasury
        uint256 allCash = t.floatBalance();
        vm.prank(keeper);
        vm.expectRevert(IFloat402Treasury.BelowFloatTarget.selector);
        t.sweep(allCash); // would leave 0 < floatTarget
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOperator.selector);
        t.sweep(1);
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOperator.selector);
        t.refill(1);
        // pool keeper cannot touch pool admin
        vm.startPrank(poolOp);
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        p.setTreasury(attacker, true, 1e18);
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        p.setOperator(poolOp);
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        p.setParams(5_000, 365);
        vm.stopPrank();
    }

    function test_crisis_pricePause_stickyUntilOwnerResumes_anyonePokes() public {
        feed.set(97_000_000, block.timestamp); // USDC at 0.97: 300 bps > 200 allowed
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.PaymentsArePaused.selector), cashVendor, PER_RECEIPT);
        assertEq(t.available(agent, cashVendor), 0);
        vm.prank(stranger);
        assertTrue(t.pokePriceGate(), "anyone can latch the pause");
        feed.set(1e8, block.timestamp); // peg is back
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.PaymentsArePaused.selector), cashVendor, PER_RECEIPT);
        vm.prank(stranger);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.resumePayments();
        // owner cannot resume while the gate still fails
        feed.set(97_000_000, block.timestamp);
        vm.prank(cfo);
        vm.expectRevert(IFloat402Treasury.GateStillFailing.selector);
        t.resumePayments();
        feed.set(1e8, block.timestamp);
        vm.prank(cfo);
        t.resumePayments();
        assertEq(_redeem(cashVendor, PER_RECEIPT), PER_RECEIPT);
    }

    function test_crisis_priceFeed_stale_broken_negative_allFailClosed() public {
        feed.set(1e8, block.timestamp - 2 days); // stale
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.PaymentsArePaused.selector), cashVendor, PER_RECEIPT);
        feed.set(1e8, block.timestamp);
        feed.setBroken(true); // oracle reverts
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.PaymentsArePaused.selector), cashVendor, PER_RECEIPT);
        feed.setBroken(false);
        feed.set(-1, block.timestamp); // negative answer
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.PaymentsArePaused.selector), cashVendor, PER_RECEIPT);
        feed.set(1e8, block.timestamp + 1); // from the future
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.PaymentsArePaused.selector), cashVendor, PER_RECEIPT);
        feed.set(1e8, block.timestamp);
        assertEq(_redeem(cashVendor, PER_RECEIPT), PER_RECEIPT);
    }

    // ================================================================== 11. rounding, dust, extremes

    function test_crisis_dust_oneWei_zero_andMaxUint() public {
        _bigAgent(type(uint128).max); // full buckets of uint128.max (K-05: a plain raise would not refill)
        assertEq(_redeem(cashVendor, 1), 1, "1 wei is paid");
        assertEq(usdc.balanceOf(cashVendor), 1);
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.NothingToPay.selector), cashVendor, 1);
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.NothingToPay.selector), cashVendor, 0);
        // 2**256-1: the increment exceeds any uint128 cap, no overflow, clean revert
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.OverReceiptMax.selector), cashVendor, type(uint256).max);
        // 1 + uint128.max would make the day total 2**128: refused, no truncation to uint128
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.OverDailyLimit.selector), cashVendor, 1 + uint256(type(uint128).max));
        // a legal huge payment is refused for lack of cash, not by arithmetic
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.InsufficientFloat.selector), cashVendor, uint256(type(uint128).max) - 1);
        assertEq(usdc.balanceOf(cashVendor), 1);
    }

    function test_crisis_dust_batchOf100WeiReceipts_sumsExactly() public {
        uint256 sum;
        uint256 gasUsed;
        for (uint256 i = 1; i <= 100; i++) {
            sum += i; // increments of 1, 2, ... 100 wei
            (IFloat402Treasury.Receipt memory r, bytes memory sig) = _sign(cashVendor, sum);
            uint256 g = gasleft();
            assertEq(t.redeem(r, sig), i);
            gasUsed += g - gasleft();
        }
        assertEq(usdc.balanceOf(cashVendor), 5050);
        assertEq(t.paidCumulative(agent, cashVendor), 5050);
        assertEq(t.spentInHour(agent), 5050);
        assertEq(t.vendorStats(cashVendor).paidVolume, 5050);
        emit log_named_uint("avg gas per dust redeem (measured in-test, incl. cold slots)", gasUsed / 100);
    }

    function test_crisis_dust_51WeiReceivables_poolCapsAt50Positions_noDustLeak() public {
        vm.prank(poolAdmin);
        p.setTreasury(address(t), true, 1e12);
        uint256[] memory ids = new uint256[](51);
        for (uint256 i; i < 51; i++) {
            ids[i] = _receivable(i + 1); // 1..51 wei receivables
        }
        for (uint256 i; i < 50; i++) _sell(ids[i]);
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), ids[50]);
        vm.expectRevert(IFloat402ReceivablePool.TooManyPositions.selector);
        p.sell(address(t), ids[50], 0);
        vm.stopPrank();
        assertEq(p.totalAssets(), LP_DEPOSIT, "dust positions carry no phantom value");
        _warp(_due(ids[50]));
        for (uint256 i; i < 50; i++) p.collect(address(t), ids[i]);
        assertEq(p.openPositions(), 0);
        assertEq(usdc.balanceOf(address(p)), LP_DEPOSIT, "to the wei: pool holds exactly the LP deposit again");
        assertEq(p.totalAssets(), LP_DEPOSIT);
    }

    function test_crisis_zero_agentDeactivated_disputeZero_holdbackZero() public {
        vm.prank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(0, 0, 0, 0)); // zero daily limit = inactive
        assertEq(t.floatTarget(), 0);
        _expectRedeemRevert(abi.encodePacked(IFloat402Treasury.UnknownAgent.selector), cashVendor, 1);
        // active config with an inconsistent shape is refused
        vm.startPrank(cfo);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(100, 200, 50, 0)); // hourly > daily
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(100, 50, 0, 0)); // perReceipt 0
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(366, 0, 0));
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        t.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(30, 5_001, 0));
        // a vendor with 0 holdback: no dispute is ever possible
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        c.setVendorTerms(netVendor, IFloat402Credit.VendorTerms(30, 0, 0));
        vm.stopPrank();
        uint256 id = _receivable(PER_RECEIPT);
        vm.prank(cfo);
        vm.expectRevert(IFloat402Credit.OverHoldback.selector);
        t.dispute(id, 1);
        vm.prank(cfo);
        t.ownerWithdraw(cfo, 0); // zero is a harmless no-op
    }

    // FIXED (d605794): a pay-now (cash) redeem used to check only floatBalance() and ignore `encumbered`, so cash payments
    // could spend the dollars backing outstanding receivables. The cash path now also reverts ExceedsFree when
    // paid > freeAssets(); this test pins that guard: the 11th payment fits, the 12th would eat the promised 10 and reverts.
    function test_crisis_FINDING_cashVendorPayment_mustNotSpendCashThatBacksReceivables() public {
        uint256 id = _receivable(PER_RECEIPT); // 10 USDC is promised to the holder
        assertEq(t.encumbered(), PER_RECEIPT);
        vm.prank(cfo);
        t.ownerWithdraw(cfo, 9_880e6); // legal: free = 9,990. Treasury keeps 120, of which 10 is promised.
        assertEq(t.totalValue(), 120e6);
        _warp(DAY0 + 1 days);
        _payCash(5);
        _warp(DAY0 + 1 days + 1 hours);
        _payCash(5);
        _warp(DAY0 + 1 days + 2 hours);
        _payCash(1); // the 11th payment still fits inside freeAssets
        _expectRedeemRevert(abi.encodeWithSelector(IFloat402Treasury.ExceedsFree.selector), cashVendor, cashCum + PER_RECEIPT); // the 12th would take the last 10 that backs the receivable
        assertGe(t.totalValue(), t.encumbered(), "cash payments must not spend the money promised to the receivable holder");
        assertTrue(rcv.exists(id));
    }

    // ================================================================== sanity of the fixture itself

    function test_crisis_fixture_conservation_noMintNoBurn() public {
        _payCash(3);
        uint256 id = _receivable(PER_RECEIPT);
        _warp(_due(id));
        t.settle(id);
        assertEq(usdc.balanceOf(cashVendor) + usdc.balanceOf(netVendor) + t.floatBalance(), FUND + 0);
    }
}

/// @notice Crisis 8 - the CFO passkey. Real PasskeyApprover owning a real Float402Treasury; P-256 signatures from vm.signP256.
contract K1_PasskeyCrisisTest is Test {
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    uint256 constant PASSKEY = 0xCF0;
    uint256 constant NEW_PASSKEY = 0xCF0CF0;
    uint256 constant STRANGER_KEY = 0xB0B;
    uint256 constant AGENT_KEY = 0xA6E47;
    uint256 constant DAY0 = 20_000 days;
    string constant ORIGIN = "https://float402.app";

    MockERC20 usdc;
    TestVault vault;
    MockAggregator feed;
    Float402Treasury t;
    PasskeyApprover ap;

    address deployer = makeAddr("deployerEoa");
    address operator = makeAddr("keeper");
    address sentinelAddr = makeAddr("jev");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor");
    address termVendor = makeAddr("termVendor");
    address relayer = makeAddr("anyRelayer");
    address attacker = makeAddr("attacker");
    address agent;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        vault = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        t = new Float402Treasury(address(usdc), address(vault), deployer);
        usdc.mint(company, 10_000e6);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(10_000e6);
        vm.stopPrank();
        vm.startPrank(deployer);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(200e6, 50e6, 10e6, 7));
        t.setVendor(vendor, true);
        t.setAgentVendor(agent, vendor, true);
        t.setVendor(termVendor, true);
        t.setAgentVendor(agent, termVendor, true);
        IFloat402Credit(address(t)).setVendorTerms(termVendor, IFloat402Credit.VendorTerms(30, 1_000, 0));
        t.setRoles(operator, sentinelAddr);
        t.setPriceGate(address(feed), 200, 1 days);
        vm.stopPrank();
        (uint256 x, uint256 y) = vm.publicKeyP256(PASSKEY);
        ap = new PasskeyApprover(bytes32(x), bytes32(y), address(t));
        vm.prank(deployer);
        t.transferOwnership(address(ap));
    }

    function _challenge(address target, bytes memory data, uint256 deadline, uint256 n) internal view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(ap), n, target, keccak256(data), deadline));
    }

    function _auth(uint256 key, bytes32 challenge) internal pure returns (IPasskeyApprover.WebAuthnAuth memory a) {
        a.authenticatorData = abi.encodePacked(sha256(bytes("float402.app")), bytes1(0x05), uint32(1));
        a.clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(challenge)),
            '","origin":"',
            ORIGIN,
            '","crossOrigin":false}'
        );
        a.typeIndex = 1;
        a.challengeIndex = 23;
        bytes32 digest = sha256(abi.encodePacked(a.authenticatorData, sha256(bytes(a.clientDataJSON))));
        (bytes32 r, bytes32 s) = vm.signP256(key, digest);
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s));
        a.r = r;
        a.s = s;
    }

    function _sig(uint256 key, address target, bytes memory data, uint256 deadline, uint256 n)
        internal
        view
        returns (IPasskeyApprover.WebAuthnAuth memory)
    {
        return _auth(key, _challenge(target, data, deadline, n));
    }

    function _dl() internal view returns (uint256) {
        return block.timestamp + 10 minutes;
    }

    function _unbrakeData() internal view returns (bytes memory) {
        return abi.encodeCall(IFloat402Treasury.unbrake, (agent));
    }

    function _brake() internal {
        vm.prank(sentinelAddr);
        t.brake(agent);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel));
    }

    function test_crisis_passkey_wrongKey_rejected() public {
        _brake();
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sig(STRANGER_KEY, address(t), d, dl, 0);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, a);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel), "still braked");
    }

    function test_crisis_passkey_expiredDeadline_rejected_andInclusiveBoundary() public {
        _brake();
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sig(PASSKEY, address(t), d, dl, 0);
        vm.warp(dl + 1);
        vm.expectRevert(IPasskeyApprover.Expired.selector);
        ap.execute(address(t), d, dl, a);
        vm.warp(dl); // exactly the deadline is still valid
        ap.execute(address(t), d, dl, a);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
    }

    function test_crisis_passkey_replayAndNonceReuse_rejected_orderedQueueWorks() public {
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        // the CFO pre-signs two actions at nonces 0 and 1 and a conflicting action at nonce 0
        IPasskeyApprover.WebAuthnAuth memory a0 = _sig(PASSKEY, address(t), d, dl, 0);
        bytes memory d2 = abi.encodeCall(IFloat402Treasury.setVendor, (attacker, false));
        IPasskeyApprover.WebAuthnAuth memory a1 = _sig(PASSKEY, address(t), d2, dl, 1);
        bytes memory d3 = abi.encodeCall(IFloat402Treasury.brake, (agent));
        IPasskeyApprover.WebAuthnAuth memory a0b = _sig(PASSKEY, address(t), d3, dl, 0);

        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d2, dl, a1); // out of order: nonce 1 before nonce 0
        ap.execute(address(t), d, dl, a0);
        assertEq(ap.nonce(), 1);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, a0); // replay
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d3, dl, a0b); // second action signed for the same nonce
        ap.execute(address(t), d2, dl, a1); // the queued nonce-1 action is valid now
        assertEq(ap.nonce(), 2);
    }

    function test_crisis_passkey_crossChainReplay_rejected() public {
        _brake();
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sig(PASSKEY, address(t), d, dl, 0);
        vm.chainId(block.chainid + 1);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, a);
        // and a second approver at another address (same key) cannot use it either
        vm.chainId(block.chainid - 1);
        (uint256 x, uint256 y) = vm.publicKeyP256(PASSKEY);
        PasskeyApprover twin = new PasskeyApprover(bytes32(x), bytes32(y), address(t));
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        twin.execute(address(t), d, dl, a);
    }

    function test_crisis_passkey_frontRun_executesOnlyTheCfosIntendedAction() public {
        _brake();
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sig(PASSKEY, address(t), d, dl, 0);
        // the attacker sees the pending tx and tries to redirect it: every change breaks the signature
        bytes memory evil = abi.encodeCall(IFloat402Treasury.ownerWithdraw, (attacker, 9_000e6));
        vm.startPrank(attacker);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), evil, dl, a);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl + 1 days, a); // extend the deadline
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(ap), d, dl, a); // other target
        // front-running with the untouched payload does exactly what the CFO wanted, nothing more
        ap.execute(address(t), d, dl, a);
        vm.stopPrank();
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
        assertEq(usdc.balanceOf(attacker), 0);
        // the CFO's own (now duplicate) submission fails harmlessly
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, a);
    }

    function test_crisis_passkey_rotation_invalidatesOldKey_andPreSignedOldAssertions() public {
        _brake();
        (uint256 nx, uint256 ny) = vm.publicKeyP256(NEW_PASSKEY);
        bytes memory rot = abi.encodeCall(IPasskeyApprover.rotateKey, (bytes32(nx), bytes32(ny)));
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a0 = _sig(PASSKEY, address(ap), rot, dl, 0);
        // the old key also pre-signed an unbrake for nonce 1 (e.g. leaked laptop)
        bytes memory d = _unbrakeData();
        IPasskeyApprover.WebAuthnAuth memory oldA1 = _sig(PASSKEY, address(t), d, dl, 1);
        ap.execute(address(ap), rot, dl, a0);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, oldA1);
        IPasskeyApprover.WebAuthnAuth memory newA1 = _sig(NEW_PASSKEY, address(t), d, dl, 1);
        ap.execute(address(t), d, dl, newA1);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
    }

    function test_crisis_passkey_approverIsNotAGenericWallet_targetsAreAllowListed() public {
        bytes memory d = abi.encodeCall(IERC20.transfer, (attacker, 1));
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sig(PASSKEY, address(usdc), d, dl, 0);
        vm.expectRevert(IPasskeyApprover.TargetNotAllowed.selector);
        ap.execute(address(usdc), d, dl, a);
    }

    // LIMITATION of a 1-of-1 setup (the default right after deployment): if the single passkey is lost, nobody can administer
    // the treasury ever again. With M-of-N keys (card K-03) a lost key is replaced by the others: see K4_MultiPasskey.t.sol
    // test_recovery_lostKeyIsReplacedByTheOtherTwo.
    function test_crisis_passkeyLost_noRecoveryPath_paymentsContinueUnderFrozenLimits() public {
        address[5] memory actors = [deployer, operator, sentinelAddr, relayer, agent];
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory fake = _sig(STRANGER_KEY, address(t), d, dl, 0);
        for (uint256 i; i < actors.length; i++) {
            vm.startPrank(actors[i]);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.setAgent(agent, IFloat402Treasury.AgentConfig(1e15, 1e15, 1e15, 1));
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.transferOwnership(actors[i]); // not even the old deployer can take it back
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.ownerWithdraw(actors[i], 1);
            vm.expectRevert(IFloat402Treasury.NotOwner.selector);
            t.unbrake(agent);
            vm.expectRevert(IPasskeyApprover.BadSignature.selector);
            ap.execute(address(t), d, dl, fake);
            vm.expectRevert(IPasskeyApprover.NotSelf.selector);
            ap.rotateKey(bytes32(uint256(1)), bytes32(uint256(2)));
            vm.expectRevert(IPasskeyApprover.NotSelf.selector);
            ap.setTargetAllowed(actors[i], true);
            vm.stopPrank();
        }
        // consequences: (1) the agent keeps paying inside the frozen limits ...
        IFloat402Treasury.Receipt memory r =
            IFloat402Treasury.Receipt(agent, vendor, 10e6, bytes32(uint256(1)), uint64(block.timestamp + 1 hours));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        assertEq(t.redeem(r, abi.encodePacked(rr, s, v)), 10e6);
        // (2) ... the sentinel can still brake, but nobody can release the brake any more
        _brake();
        vm.prank(sentinelAddr);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.unbrake(agent);
        // (3) the treasury funds are locked for the owner: no admin withdraw exists without the passkey
        assertEq(t.owner(), address(ap));
    }

    // LIMITATION of a 1-of-1 setup: the single passkey is the root of trust. Whoever holds it can move free money (with M-of-N
    // keys a thief needs M of them: K4_MultiPasskey.t.sol test_stolenKey_cannotDoAnythingCriticalAlone). It still cannot touch money that
    // is promised to receivable holders (encumbered).
    function test_crisis_passkeyStolen_attackerCanDrainFreeAssets_butNotEncumbered() public {
        IFloat402Treasury.Receipt memory r =
            IFloat402Treasury.Receipt(agent, termVendor, 10e6, bytes32(uint256(1)), uint64(block.timestamp + 1 hours));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        t.redeem(r, abi.encodePacked(rr, s, v));
        assertEq(t.encumbered(), 10e6);
        uint256 free = t.freeAssets();
        assertEq(free, 10_000e6 - 10e6);
        bytes memory more = abi.encodeCall(IFloat402Treasury.ownerWithdraw, (attacker, free + 1));
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sig(PASSKEY, address(t), more, dl, 0);
        vm.expectRevert(IFloat402Treasury.ExceedsFree.selector);
        ap.execute(address(t), more, dl, a);
        bytes memory all = abi.encodeCall(IFloat402Treasury.ownerWithdraw, (attacker, free));
        a = _sig(PASSKEY, address(t), all, dl, 0);
        ap.execute(address(t), all, dl, a);
        assertEq(usdc.balanceOf(attacker), free, "LIMITATION: key theft = loss of all free assets");
        assertEq(t.floatBalance(), 10e6, "the promised 10 stays");
    }
}

/// @notice Test-only ERC-20 that calls back into a target while a transfer to `hookTo` is in progress (hostile token / vendor).
contract HookToken is ERC20 {
    address public hookTo;
    address public target;
    bytes public data;
    bool public armed;
    bool public fired;
    bool public lastOk;
    bytes public lastRet;

    constructor() ERC20("Hook USD", "hUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }

    function arm(address hookTo_, address target_, bytes calldata data_) external {
        hookTo = hookTo_;
        target = target_;
        data = data_;
        armed = true;
        fired = false;
        lastOk = true;
        delete lastRet;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (armed && to == hookTo && from != address(0)) {
            armed = false;
            fired = true;
            (lastOk, lastRet) = target.call(data);
        }
    }
}

/// @notice Crisis 10 - reentrancy through a hostile token callback during payment, settlement, owner withdrawal and LP exit.
contract K1_ReentrancyCrisisTest is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    uint256 constant DAY0 = 20_000 days;
    HookToken hook;
    TestVault vault;
    Float402Treasury t;
    IFloat402Credit c;
    IFloat402Receivables rcv;
    address cfo = makeAddr("cfo");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor");
    address termVendor = makeAddr("termVendor");
    address agent;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(AGENT_KEY);
        hook = new HookToken();
        vault = new TestVault(hook);
        t = new Float402Treasury(address(hook), address(vault), cfo);
        c = IFloat402Credit(address(t));
        rcv = IFloat402Receivables(c.receivables());
        hook.mint(company, 10_000e6);
        vm.startPrank(company);
        hook.approve(address(t), type(uint256).max);
        t.fund(10_000e6);
        vm.stopPrank();
        vm.startPrank(cfo);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(200e6, 50e6, 10e6, 7));
        t.setVendor(vendor, true);
        t.setAgentVendor(agent, vendor, true);
        t.setVendor(termVendor, true);
        t.setAgentVendor(agent, termVendor, true);
        c.setVendorTerms(termVendor, IFloat402Credit.VendorTerms(1, 1_000, 0));
        vm.stopPrank();
    }

    function _sign(address v, uint256 cum) internal view returns (IFloat402Treasury.Receipt memory r, bytes memory sig) {
        r = IFloat402Treasury.Receipt(agent, v, cum, bytes32(cum), uint64(block.timestamp + 1 hours));
        (uint8 vv, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        sig = abi.encodePacked(rr, s, vv);
    }

    function _assertBlocked() internal view {
        assertTrue(hook.fired(), "the hostile callback ran");
        assertFalse(hook.lastOk(), "the nested call was refused");
        assertEq(bytes4(hook.lastRet()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
    }

    function test_crisis_reentrancy_redeem_hostileTokenCannotDoublePay() public {
        (IFloat402Treasury.Receipt memory r1, bytes memory s1) = _sign(vendor, 10e6);
        (IFloat402Treasury.Receipt memory r2, bytes memory s2) = _sign(vendor, 20e6);
        hook.arm(vendor, address(t), abi.encodeCall(IFloat402Treasury.redeem, (r2, s2)));
        assertEq(t.redeem(r1, s1), 10e6);
        _assertBlocked();
        assertEq(hook.balanceOf(vendor), 10e6, "paid exactly once");
        assertEq(t.paidCumulative(agent, vendor), 10e6);
        assertEq(t.spentInDay(agent), 10e6);
    }

    function test_crisis_reentrancy_settle_hostileHolderCannotSettleTwice() public {
        (IFloat402Treasury.Receipt memory r1, bytes memory s1) = _sign(termVendor, 10e6);
        (IFloat402Treasury.Receipt memory r2, bytes memory s2) = _sign(termVendor, 20e6);
        t.redeem(r1, s1);
        t.redeem(r2, s2);
        vm.warp(block.timestamp + 1 days);
        hook.arm(termVendor, address(t), abi.encodeCall(IFloat402Credit.settle, (2)));
        assertEq(t.settle(1), 10e6);
        _assertBlocked();
        assertTrue(rcv.exists(2), "the second claim was untouched by the nested call");
        assertEq(hook.balanceOf(termVendor), 10e6);
        assertEq(t.settle(2), 10e6);
        assertEq(t.encumbered(), 0);
    }

    function test_crisis_reentrancy_ownerWithdraw_cannotReenterFund() public {
        hook.arm(vendor, address(t), abi.encodeCall(IFloat402Treasury.fund, (1)));
        vm.prank(cfo);
        t.ownerWithdraw(vendor, 1e6);
        _assertBlocked();
        assertEq(hook.balanceOf(vendor), 1e6);
    }
}

/// @notice Crisis 10 (pool side): LP exit through a hostile asset cannot re-enter the pool.
contract K1_PoolReentrancyCrisisTest is Test {
    HookToken hook;
    TestVault pv;
    Float402ReceivablePool p;
    address lp = makeAddr("lp");
    address admin = makeAddr("admin");

    function setUp() public {
        hook = new HookToken();
        pv = new TestVault(hook);
        p = new Float402ReceivablePool(address(hook), address(pv), admin);
        hook.mint(lp, 1_000e6);
        vm.startPrank(lp);
        hook.approve(address(p), type(uint256).max);
        p.deposit(1_000e6, lp);
        vm.stopPrank();
    }

    function test_crisis_reentrancy_pool_redeemCannotReenterRedeemOrWithdraw() public {
        hook.arm(lp, address(p), abi.encodeCall(ERC4626.redeem, (100e6, lp, lp)));
        vm.prank(lp);
        p.redeem(500e6, lp, lp);
        assertTrue(hook.fired());
        assertFalse(hook.lastOk());
        assertEq(bytes4(hook.lastRet()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(hook.balanceOf(lp), 500e6);
        assertEq(p.balanceOf(lp), 500e6);
        hook.arm(lp, address(p), abi.encodeCall(ERC4626.withdraw, (100e6, lp, lp)));
        vm.prank(lp);
        p.withdraw(100e6, lp, lp);
        assertFalse(hook.lastOk());
        assertEq(bytes4(hook.lastRet()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
    }

    /// share-price inflation by donation: unprofitable for the attacker (OZ virtual shares), victim loss bounded
    function test_crisis_inflationDonation_attackIsUnprofitable() public {
        Float402ReceivablePool fresh = new Float402ReceivablePool(address(hook), address(pv), admin);
        address attackerA = makeAddr("attackerA");
        address victim = makeAddr("victim");
        hook.mint(attackerA, 20_000e6);
        hook.mint(victim, 10_000e6);
        vm.startPrank(attackerA);
        hook.approve(address(fresh), type(uint256).max);
        fresh.deposit(1, attackerA); // 1 wei first deposit
        hook.transfer(address(fresh), 10_000e6); // donation to inflate the price
        vm.stopPrank();
        vm.startPrank(victim);
        hook.approve(address(fresh), type(uint256).max);
        fresh.deposit(10_000e6, victim);
        vm.stopPrank();
        uint256 attackerBack = fresh.previewRedeem(fresh.balanceOf(attackerA));
        assertLt(attackerBack, 10_000e6 + 1, "attacker gets back less than the 10,000 + 1 wei he put in");
        assertGt(fresh.previewRedeem(fresh.balanceOf(victim)), 6_000e6, "victim keeps more than 60% of his deposit");
    }
}
