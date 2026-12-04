// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {IFloat402ReceivablePool} from "../../src/float402/IFloat402ReceivablePool.sol";
import {IFloat402Settlement} from "../../src/float402/IFloat402Settlement.sol";
import {IPasskeyApprover} from "../../src/float402/IPasskeyApprover.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {Float402ReceivablePool} from "../../src/float402/Float402ReceivablePool.sol";
import {PasskeyApprover} from "../../src/float402/PasskeyApprover.sol";

/// @notice Random-sequence driver for treasury + pool. Every action is wrapped in try/catch: reverts are legal outcomes.
///         It never makes the system lose money (no vault loss) and never changes admin state except what the CFO may do
///         (unbrake, dispute). A run has at most ~60 calls of <=10 USDC each, so the 10,000 float always covers it (the invariant is conditional on a funded treasury).
contract K2_Handler is Test {
    uint256 constant AGENT_KEY = 0xA6E47;
    Float402Treasury public t;
    Float402ReceivablePool public p;
    MockERC20 public usdc;
    TestVault public tv;
    TestVault public pv;
    MockAggregator public feed;
    IFloat402Receivables public rcv;
    address public agent;
    address public cashVendor;
    address public netVendor;
    address public cfo;
    address public keeper;
    address public poolOp;
    address[3] public lps;

    uint256[] public ids;
    uint256 public startDay;
    uint256 public elapsed;
    uint256 public spentTotal;
    uint256 public maxHourPaid;
    uint256 public maxDayPaid;
    uint256 public minted;
    uint256 public okPay;
    uint256 public okSettle;
    uint256 public okDispute;
    uint256 public okSell;
    uint256 public okCollect;
    uint256 public okRedeem;
    uint256 public okPark;
    mapping(uint256 => uint256) public hourPaid;
    mapping(uint256 => uint256) public dayPaid;

    constructor(
        Float402Treasury t_,
        Float402ReceivablePool p_,
        MockERC20 usdc_,
        TestVault tv_,
        TestVault pv_,
        MockAggregator feed_,
        address cashVendor_,
        address netVendor_,
        address cfo_,
        address keeper_,
        address poolOp_
    ) {
        t = t_;
        p = p_;
        usdc = usdc_;
        tv = tv_;
        pv = pv_;
        feed = feed_;
        rcv = IFloat402Receivables(t_.receivables());
        agent = vm.addr(AGENT_KEY);
        cashVendor = cashVendor_;
        netVendor = netVendor_;
        cfo = cfo_;
        keeper = keeper_;
        poolOp = poolOp_;
        lps[0] = address(0x1001);
        lps[1] = address(0x1002);
        lps[2] = address(0x1003);
        startDay = block.timestamp / 1 days;
    }

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    function _record(uint256 paid) private {
        spentTotal += paid;
        uint256 hr = block.timestamp / 1 hours;
        uint256 dy = block.timestamp / 1 days;
        hourPaid[hr] += paid;
        dayPaid[dy] += paid;
        if (hourPaid[hr] > maxHourPaid) maxHourPaid = hourPaid[hr];
        if (dayPaid[dy] > maxDayPaid) maxDayPaid = dayPaid[dy];
    }

    function pay(uint256 sel, uint256 amtSeed) external {
        address v = sel % 2 == 0 ? cashVendor : netVendor;
        uint256 amount = bound(amtSeed, 1, 10e6);
        uint256 cum = t.paidCumulative(agent, v) + amount;
        IFloat402Treasury.Receipt memory r =
            IFloat402Treasury.Receipt(agent, v, cum, keccak256(abi.encode(cum, v)), uint64(block.timestamp + 1 hours));
        (uint8 vv, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        uint256 nextId = rcv.nextId();
        try t.redeem(r, abi.encodePacked(rr, s, vv)) returns (uint256 paid) {
            if (paid != 0) {
                okPay++;
                _record(paid);
                if (v == netVendor) ids.push(nextId);
            }
        } catch {}
    }

    function warp(uint256 dt) external {
        dt = bound(dt, 1, 8 hours);
        if (elapsed + dt > 10 days) return;
        elapsed += dt;
        vm.warp(block.timestamp + dt);
        feed.set(1e8, block.timestamp);
    }

    function warpToDue(uint256 i) external {
        if (ids.length == 0) return;
        uint256 id = ids[i % ids.length];
        if (!rcv.exists(id)) return;
        uint256 due = rcv.receivable(id).dueAt;
        if (due <= block.timestamp) return;
        elapsed += due - block.timestamp;
        vm.warp(due);
        feed.set(1e8, block.timestamp);
    }

    function settle(uint256 i) external {
        if (ids.length == 0) return;
        try t.settle(ids[i % ids.length]) {okSettle++;} catch {}
    }

    function dispute(uint256 i, uint256 amt) external {
        if (ids.length == 0) return;
        uint256 id = ids[i % ids.length];
        amt = bound(amt, 1, 1e6);
        vm.prank(cfo);
        try t.dispute(id, amt) {okDispute++;} catch {}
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

    function poolDeposit(uint256 lpSel, uint256 amt) external {
        address lp = lps[lpSel % 3];
        amt = bound(amt, 1, 1_000e6);
        usdc.mint(lp, amt);
        minted += amt;
        vm.startPrank(lp);
        usdc.approve(address(p), type(uint256).max);
        try p.deposit(amt, lp) {} catch {}
        vm.stopPrank();
    }

    function poolRedeem(uint256 lpSel, uint256 pct) external {
        address lp = lps[lpSel % 3];
        uint256 shares = p.maxRedeem(lp) * (pct % 101) / 100;
        if (shares == 0) return;
        vm.prank(lp);
        try p.redeem(shares, lp, lp) {okRedeem++;} catch {}
    }

    function poolSell(uint256 i) external {
        if (ids.length == 0) return;
        uint256 id = ids[i % ids.length];
        if (!rcv.exists(id) || IERC721(address(rcv)).ownerOf(id) != netVendor) return;
        vm.startPrank(netVendor);
        IERC721(address(rcv)).approve(address(p), id);
        try p.sell(address(t), id, 0) {okSell++;} catch {}
        vm.stopPrank();
    }

    function poolCollect(uint256 i) external {
        if (ids.length == 0) return;
        try p.collect(address(t), ids[i % ids.length]) {okCollect++;} catch {}
    }

    function poolPark(uint256 a, bool park) external {
        vm.startPrank(poolOp);
        if (park) {
            try p.parkIdle(bound(a, 0, usdc.balanceOf(address(p)))) {okPark++;} catch {}
        } else {
            try p.unpark(bound(a, 0, pv.previewRedeem(pv.balanceOf(address(p))))) {} catch {}
        }
        vm.stopPrank();
    }
}

contract K2_InvariantsTest is StdInvariant, Test {
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days;
    uint256 constant FUND = 10_000e6;

    MockERC20 usdc;
    TestVault tv;
    TestVault pv;
    MockAggregator feed;
    Float402Treasury t;
    Float402ReceivablePool p;
    IFloat402Receivables rcv;
    K2_Handler h;

    address cfo = makeAddr("cfo");
    address keeper = makeAddr("keeper");
    address poolAdmin = makeAddr("poolAdmin");
    address poolOp = makeAddr("poolKeeper");
    address cashVendor = makeAddr("cashVendor");
    address netVendor = makeAddr("netVendor");
    address agent;
    address seedLp = makeAddr("seedLp");
    address company = makeAddr("company");

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(0xA6E47);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        tv = new TestVault(usdc);
        pv = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        t = new Float402Treasury(address(usdc), address(tv), cfo);
        rcv = IFloat402Receivables(t.receivables());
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
        IFloat402Credit(address(t)).setVendorTerms(netVendor, IFloat402Credit.VendorTerms(30, 1_000, 0));
        t.setRoles(keeper, address(0));
        t.setPriceGate(address(feed), 200, 1 days);
        vm.stopPrank();
        p = new Float402ReceivablePool(address(usdc), address(pv), poolAdmin);
        vm.startPrank(poolAdmin);
        p.setOperator(poolOp);
        p.setTreasury(address(t), true, 1e12);
        vm.stopPrank();
        usdc.mint(seedLp, 5_000e6);
        vm.startPrank(seedLp);
        usdc.approve(address(p), type(uint256).max);
        p.deposit(5_000e6, seedLp);
        vm.stopPrank();

        h = new K2_Handler(t, p, usdc, tv, pv, feed, cashVendor, netVendor, cfo, keeper, poolOp);
        bytes4[] memory sel = new bytes4[](12);
        sel[0] = K2_Handler.pay.selector;
        sel[1] = K2_Handler.warp.selector;
        sel[2] = K2_Handler.warpToDue.selector;
        sel[3] = K2_Handler.settle.selector;
        sel[4] = K2_Handler.dispute.selector;
        sel[5] = K2_Handler.unbrake.selector;
        sel[6] = K2_Handler.sweepRefill.selector;
        sel[7] = K2_Handler.poolDeposit.selector;
        sel[8] = K2_Handler.poolRedeem.selector;
        sel[9] = K2_Handler.poolSell.selector;
        sel[10] = K2_Handler.poolCollect.selector;
        sel[11] = K2_Handler.poolPark.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: sel}));
        targetContract(address(h));
    }

    /// coverage check: the sequences really reach the interesting paths (visible with -vv)
    function afterInvariant() public {
        emit log_named_uint("ok pay", h.okPay());
        emit log_named_uint("ok settle", h.okSettle());
        emit log_named_uint("ok dispute", h.okDispute());
        emit log_named_uint("ok pool sell", h.okSell());
        emit log_named_uint("ok pool collect", h.okCollect());
        emit log_named_uint("ok pool redeem", h.okRedeem());
        emit log_named_uint("ok pool park", h.okPark());
    }

    function _accrued(IFloat402ReceivablePool.Position memory pos) internal view returns (uint256) {
        if (block.timestamp >= pos.dueAt) return pos.entitled;
        if (block.timestamp <= pos.boughtAt) return pos.advance;
        return pos.advance
            + (uint256(pos.entitled) - pos.advance) * (block.timestamp - pos.boughtAt) / (uint256(pos.dueAt) - pos.boughtAt);
    }

    /// cash + vault claim >= encumbered receivables (the treasury is funded well above its budgets, see handler)
    /// forge-config: default.invariant.runs = 24
    /// forge-config: default.invariant.depth = 60
    function invariant_K2_treasuryCashPlusVaultCoversEncumbered() public view {
        assertGe(t.floatBalance() + t.vaultAssets(), t.encumbered());
    }

    /// encumbered == sum over live receivables of (amount - disputed), to the wei
    /// forge-config: default.invariant.runs = 24
    /// forge-config: default.invariant.depth = 60
    function invariant_K2_encumberedEqualsLiveReceivables() public view {
        uint256 sum;
        uint256 n = h.idsLength();
        for (uint256 i; i < n; i++) {
            uint256 id = h.ids(i);
            if (rcv.exists(id)) sum += rcv.outstanding(id);
        }
        assertEq(t.encumbered(), sum);
    }

    /// no hour above the hourly cap, no day above the daily cap, and total spend <= budget x days touched
    /// forge-config: default.invariant.runs = 24
    /// forge-config: default.invariant.depth = 60
    function invariant_K2_spendNeverExceedsBudgets() public view {
        assertLe(h.maxHourPaid(), HOURLY);
        assertLe(h.maxDayPaid(), DAILY);
        assertLe(t.spentInHour(agent), HOURLY);
        assertLe(t.spentInDay(agent), DAILY);
        uint256 days_ = block.timestamp / 1 days - h.startDay() + 1;
        assertLe(h.spentTotal(), uint256(DAILY) * days_);
    }

    /// pool NAV == cash + parked + sum(accrued open positions) - pending refunds (independent recomputation)
    /// forge-config: default.invariant.runs = 24
    /// forge-config: default.invariant.depth = 60
    function invariant_K2_poolTotalAssetsEqualsParts() public view {
        uint256 gross = usdc.balanceOf(address(p)) + pv.previewRedeem(pv.balanceOf(address(p)));
        uint256 pending;
        uint256 live;
        uint256 n = h.idsLength();
        for (uint256 i; i < n; i++) {
            uint256 id = h.ids(i);
            try p.position(address(t), id) returns (IFloat402ReceivablePool.Position memory pos) {
                live++;
                if (rcv.exists(id)) {
                    gross += _accrued(pos);
                } else {
                    uint256 paid = IFloat402Settlement(address(t)).settledPaid(id);
                    if (paid > pos.entitled) pending += paid - pos.entitled;
                }
            } catch {}
        }
        assertEq(p.openPositions(), live, "the pool's open list matches the live positions");
        uint256 expected = gross > pending ? gross - pending : 0;
        assertApproxEqAbs(p.totalAssets(), expected, n + 1);
        assertLe(p.liquidAssets(), p.totalAssets() + n + 1);
    }

    /// LP share price never drops below par: nothing in this system (no vault loss) can make LPs lose
    /// forge-config: default.invariant.runs = 24
    /// forge-config: default.invariant.depth = 60
    function invariant_K2_poolSharePriceNeverBelowPar() public view {
        assertGe(p.totalAssets() + 1, p.totalSupply(), "share price >= 1.00 (virtual-share rounding of 1 wei)");
        assertLe(p.maxRedeem(address(0x1001)), p.balanceOf(address(0x1001)));
    }

    /// every token is where it should be: no money created, none sent to an unknown address
    /// forge-config: default.invariant.runs = 24
    /// forge-config: default.invariant.depth = 60
    function invariant_K2_tokenConservation() public view {
        uint256 sum = usdc.balanceOf(address(t)) + usdc.balanceOf(address(tv)) + usdc.balanceOf(address(p))
            + usdc.balanceOf(address(pv)) + usdc.balanceOf(cashVendor) + usdc.balanceOf(netVendor)
            + usdc.balanceOf(address(h)) + usdc.balanceOf(address(0x1001)) + usdc.balanceOf(address(0x1002))
            + usdc.balanceOf(address(0x1003)) + usdc.balanceOf(seedLp) + usdc.balanceOf(company);
        assertEq(sum, usdc.totalSupply());
    }
}

/// @notice Attackers calling every admin entry point of the treasury / approver / pool (and a few forged passkey assertions).
contract K2_AdminAttacker is Test {
    Float402Treasury public t;
    PasskeyApprover public ap;
    Float402ReceivablePool public p;
    address[6] public actors;
    address public victimAgent;

    constructor(Float402Treasury t_, PasskeyApprover ap_, Float402ReceivablePool p_, address[6] memory actors_, address a) {
        t = t_;
        ap = ap_;
        p = p_;
        actors = actors_;
        victimAgent = a;
    }

    function _actor(uint256 s) private view returns (address) {
        return actors[s % actors.length];
    }

    function treasuryAdmin(uint256 who, uint256 which, uint256 x) external {
        address a = _actor(who);
        address other = _actor(who + 1);
        vm.startPrank(a);
        which = which % 12;
        if (which == 0) {
            try t.setAgent(a, IFloat402Treasury.AgentConfig(1e15, 1e15, 1e15, x)) {} catch {}
        } else if (which == 1) {
            try t.setVendor(other, true) {} catch {}
        } else if (which == 2) {
            try t.setAgentVendor(victimAgent, a, true) {} catch {}
        } else if (which == 3) {
            try t.setVendorTerms(a, IFloat402Credit.VendorTerms(uint32(x % 400), uint16(x % 6_000), x)) {} catch {}
        } else if (which == 4) {
            try t.setRoles(a, a) {} catch {}
        } else if (which == 5) {
            try t.setPriceGate(address(0), 0, 0) {} catch {}
        } else if (which == 6) {
            try t.setReputationRegistry(a) {} catch {}
        } else if (which == 7) {
            try t.transferOwnership(a) {} catch {}
        } else if (which == 8) {
            try t.ownerWithdraw(a, x % 1e12) {} catch {}
        } else if (which == 9) {
            try t.resumePayments() {} catch {}
        } else if (which == 10) {
            try t.unbrake(victimAgent) {} catch {}
        } else {
            try t.dispute(1, x % 1e6) {} catch {}
        }
        vm.stopPrank();
    }

    function approverAdmin(uint256 who, uint256 which, uint256 x) external {
        address a = _actor(who);
        vm.startPrank(a);
        which = which % 3;
        if (which == 0) {
            try ap.rotateKey(bytes32(x), bytes32(x + 1)) {} catch {}
        } else if (which == 1) {
            try ap.setTargetAllowed(a, true) {} catch {}
        } else {
            // forged assertion: random bytes, deadline in the future, targeted at the treasury
            IPasskeyApprover.WebAuthnAuth memory fake;
            fake.authenticatorData = abi.encodePacked(bytes32(x), bytes1(0x05), uint32(1));
            fake.clientDataJSON = '{"type":"webauthn.get","challenge":"AAAA","origin":"https://float402.app"}';
            fake.typeIndex = 1;
            fake.challengeIndex = 23;
            fake.r = bytes32(x | 1);
            fake.s = bytes32((x >> 1) | 1);
            try ap.execute(address(t), abi.encodeCall(IFloat402Treasury.setVendor, (a, true)), block.timestamp + 1 hours, fake) {}
                catch {}
        }
        vm.stopPrank();
    }

    function poolAdmin(uint256 who, uint256 which, uint256 x) external {
        address a = _actor(who);
        vm.startPrank(a);
        which = which % 4;
        if (which == 0) {
            try p.setOperator(a) {} catch {}
        } else if (which == 1) {
            try p.setTreasury(a, true, x) {} catch {}
        } else if (which == 2) {
            try p.setParams(uint16(x % 5_000), uint16(1 + x % 365)) {} catch {}
        } else {
            try p.parkIdle(x % 1e9) {} catch {}
        }
        vm.stopPrank();
    }
}

/// @notice Invariant: nobody except the CFO passkey changes admin state of the treasury, the approver or the pool.
contract K2_AdminInvariantTest is StdInvariant, Test {
    uint256 constant DAY0 = 20_000 days;
    MockERC20 usdc;
    TestVault vault;
    TestVault pv;
    Float402Treasury t;
    PasskeyApprover ap;
    Float402ReceivablePool p;
    K2_AdminAttacker atk;
    address[6] actors;
    address agent;
    address vendorA = makeAddr("vendor");
    address companyA = makeAddr("company");
    bytes32 snapshot;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(0xA6E47);
        actors = [makeAddr("deployer"), makeAddr("keeper"), makeAddr("jev"), makeAddr("agentOwner"), agent, makeAddr("stranger")];
        usdc = new MockERC20("USD Coin", "USDC", 6);
        vault = new TestVault(usdc);
        pv = new TestVault(usdc);
        t = new Float402Treasury(address(usdc), address(vault), actors[0]);
        usdc.mint(companyA, 1_000e6);
        vm.startPrank(companyA);
        usdc.approve(address(t), type(uint256).max);
        t.fund(1_000e6);
        vm.stopPrank();
        vm.startPrank(actors[0]);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(200e6, 50e6, 10e6, 7));
        t.setVendor(vendorA, true);
        t.setAgentVendor(agent, vendorA, true);
        IFloat402Credit(address(t)).setVendorTerms(vendorA, IFloat402Credit.VendorTerms(30, 1_000, 5));
        t.setRoles(actors[1], actors[2]);
        (uint256 x, uint256 y) = vm.publicKeyP256(0xCF0);
        ap = new PasskeyApprover(bytes32(x), bytes32(y), address(t));
        t.transferOwnership(address(ap));
        vm.stopPrank();
        p = new Float402ReceivablePool(address(usdc), address(pv), address(ap));
        atk = new K2_AdminAttacker(t, ap, p, actors, agent);
        snapshot = _state();
        targetContract(address(atk));
    }

    function _state() internal view returns (bytes32) {
        address v = vendorA;
        IFloat402Treasury.AgentConfig memory cfg = t.agentConfig(agent);
        IFloat402Credit.VendorTerms memory terms = IFloat402Credit(address(t)).vendorTerms(v);
        (bytes32 qx, bytes32 qy) = ap.publicKey();
        bytes memory a = abi.encode(t.owner(), t.operator(), t.sentinel(), t.floatTarget(), t.reputationRegistry());
        bytes memory b = abi.encode(cfg.dailyLimit, cfg.hourlyLimit, cfg.perReceiptMax, cfg.agentId, terms.termsDays, terms.holdbackBps, terms.agentId);
        (address feed,,) = t.priceGate();
        bytes memory c = abi.encode(feed, qx, qy, ap.nonce());
        bytes memory d;
        for (uint256 i; i < actors.length; i++) {
            d = abi.encodePacked(d, t.isVendorAllowed(agent, actors[i]), t.isVendorAllowed(actors[i], v), ap.isTargetAllowed(actors[i]));
        }
        bytes memory e = abi.encode(p.owner(), p.operator(), p.baseRateBps(), p.maxTenorDays(), p.treasuryAllowed(actors[3]), p.treasuryAllowed(actors[5]), p.treasuryAllowed(address(t)));
        return keccak256(abi.encode(a, b, c, d, e));
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 40
    function invariant_K2_onlyPasskeyChangesAdminState() public view {
        assertEq(_state(), snapshot);
        assertEq(t.owner(), address(ap));
        for (uint256 i; i < actors.length; i++) {
            assertEq(usdc.balanceOf(actors[i]), 0, "no attacker ever received money");
        }
    }
}
