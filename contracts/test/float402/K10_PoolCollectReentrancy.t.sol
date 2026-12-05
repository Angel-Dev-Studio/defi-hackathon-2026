// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC8004Reputation} from "../../src/float402/IERC8004Reputation.sol";
import {IFloat402Credit} from "../../src/float402/IFloat402Credit.sol";
import {IFloat402Receivables} from "../../src/float402/IFloat402Receivables.sol";
import {Float402ReceivablePool} from "../../src/float402/Float402ReceivablePool.sol";
import {K8_Base} from "./K8_Revenue.t.sol";

/// @dev A reputation registry that, when the treasury writes the "settled" feedback in the middle of pool.collect, reads the
///      pool's NAV and tries to buy pool shares (deposit or mint) before collect has finished.
contract ReentrantRegistry is IERC8004Reputation {
    Float402ReceivablePool public pool;
    uint8 public mode; // 0 read only, 1 deposit, 2 mint
    uint256 public amount;
    bool public fired;
    bool public ok;
    bytes public ret;
    uint256 public navDuring;
    uint256 public liquidDuring;
    uint256 public sharesGot;
    uint256 public assetsPaid;

    function arm(Float402ReceivablePool p, IERC20 asset, uint8 m, uint256 a) external {
        pool = p;
        mode = m;
        amount = a;
        asset.approve(address(p), type(uint256).max);
    }

    function giveFeedback(uint256, int128, uint8, string calldata, string calldata, string calldata, string calldata, bytes32)
        external
        override
    {
        fired = true;
        navDuring = pool.totalAssets();
        liquidDuring = pool.liquidAssets();
        if (mode == 1) {
            try pool.deposit(amount, address(this)) returns (uint256 s) {
                ok = true;
                sharesGot = s;
                assetsPaid = amount;
            } catch (bytes memory e) {
                ret = e;
            }
        } else if (mode == 2) {
            try pool.mint(amount, address(this)) returns (uint256 a) {
                ok = true;
                sharesGot = amount;
                assetsPaid = a;
            } catch (bytes memory e) {
                ret = e;
            }
        }
    }

    function cashOut() external returns (uint256) {
        uint256 s = pool.balanceOf(address(this));
        return s == 0 ? 0 : pool.redeem(s, address(this), address(this));
    }
}

/// @dev Test-only "treasury" (its own receivables token, like K8's LossyTreasury) whose settle calls out BEFORE it pays the
///      holder, e.g. a reputation write placed before the transfer. The pool accepts any treasury its owner allows, so the
///      pool must not rely on the real Float402Treasury paying first.
contract CallOutFirstTreasury {
    IERC20 public immutable asset;
    uint64 public immutable dueAt;
    uint256 public payout;
    address public hook;
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => uint256) public settledPaid;

    constructor(IERC20 a, uint64 d) {
        asset = a;
        dueAt = d;
    }

    function give(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function setPayout(uint256 x, address hook_) external {
        payout = x;
        hook = hook_;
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

    /// the receivable is gone and settledPaid is final, but the cash has not reached the holder yet when the hook runs
    function settle(uint256 id) external returns (uint256) {
        address holder = ownerOf[id];
        delete ownerOf[id];
        settledPaid[id] = payout;
        if (hook != address(0)) {
            ReentrantRegistry(hook).giveFeedback(0, 100, 0, "", "", "", "", bytes32(id));
        }
        asset.transfer(holder, payout);
        return payout;
    }
}

/// @notice Card F-23 / KARARLASTIRILACAKLAR #14 (JURI-PROVA C12): pool.collect removed the position BEFORE treasury.settle and
///         the inherited ERC-4626 deposit/mint were not nonReentrant. During settle the treasury calls the ERC-8004 registry
///         (an external contract chosen by the treasury owner); a registry that calls back into the pool saw a NAV without
///         the position, and could buy shares at it. Written BEFORE the fix (red), green after it.
contract K10_PoolCollectReentrancyTest is K8_Base {
    ReentrantRegistry evil;

    function setUp() public override {
        super.setUp();
        evil = new ReentrantRegistry();
        vm.prank(cfo);
        c.setReputationRegistry(address(evil));
        usdc.mint(address(evil), 2_000e6);
    }

    function _soldAndDue() internal returns (uint256 id) {
        _setShare(1_000); // so a protocol share is owed at collect as well
        id = _receivable(10e6);
        _sell(id);
        vm.warp(_due(id));
    }

    /// with the real treasury (pays, then writes the feedback): NAV seen inside collect == NAV before == NAV after
    function test_C12_realTreasury_navIsExactWhileCollectSettles() public {
        uint256 id = _soldAndDue();
        evil.arm(p, IERC20(address(usdc)), 0, 0);
        uint256 navBefore = p.totalAssets();
        uint256 liquidBefore = p.liquidAssets();
        p.collect(address(t), id);
        assertTrue(evil.fired(), "the treasury wrote the settled feedback during collect");
        uint256 navAfter = p.totalAssets();
        assertEq(navAfter, navBefore, "collect itself does not move the NAV (accrual is complete at due)");
        assertEq(evil.navDuring(), navAfter, "NAV read from inside collect is the true NAV");
        assertLe(evil.liquidDuring(), p.liquidAssets(), "liquid assets read inside collect never overstate");
        assertGe(p.liquidAssets(), liquidBefore);
    }

    /// with the real treasury: a deposit from inside collect is refused (it used to go through at a wrong NAV)
    function test_C12_realTreasury_depositInsideCollectIsLocked() public {
        uint256 id = _soldAndDue();
        evil.arm(p, IERC20(address(usdc)), 1, 1_000e6);
        uint256 supplyBefore = p.totalSupply();
        p.collect(address(t), id);
        assertTrue(evil.fired());
        assertFalse(evil.ok(), "deposit during collect must revert");
        assertEq(bytes4(evil.ret()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(p.totalSupply(), supplyBefore, "no shares minted during collect");
        assertEq(p.balanceOf(address(evil)), 0);
        // the treasury swallows the registry's failure: the collect itself completed normally
        assertEq(rcv.exists(id), false);
        assertEq(p.openPositions(), 0);
    }

    function test_C12_realTreasury_mintInsideCollectIsLocked() public {
        uint256 id = _soldAndDue();
        evil.arm(p, IERC20(address(usdc)), 2, 1_000e6);
        uint256 supplyBefore = p.totalSupply();
        p.collect(address(t), id);
        assertTrue(evil.fired());
        assertFalse(evil.ok(), "mint during collect must revert");
        assertEq(bytes4(evil.ret()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(p.totalSupply(), supplyBefore);
    }

    /// deposit / mint outside collect still work exactly as before (the lock is only taken for the call itself)
    function test_C12_depositAndMintStillWorkOutsideCollect() public {
        address lp2 = makeAddr("lp2");
        usdc.mint(lp2, 300e6);
        vm.startPrank(lp2);
        usdc.approve(address(p), type(uint256).max);
        uint256 s = p.deposit(100e6, lp2);
        assertEq(p.balanceOf(lp2), s);
        uint256 a = p.mint(s, lp2);
        assertEq(a, 100e6);
        assertEq(p.redeem(2 * s, lp2, lp2), 200e6);
        vm.stopPrank();
    }

    /// a treasury that calls out before paying: the attacker buys shares while the position is gone and the cash has not
    /// arrived yet (NAV low by ~the whole receivable), then cashes out after collect. Must not be profitable.
    function test_C12_callOutFirstTreasury_noSharesBelowNav() public {
        CallOutFirstTreasury ct = new CallOutFirstTreasury(IERC20(address(usdc)), uint64(block.timestamp + 30 days));
        vm.prank(poolAdmin);
        p.setTreasury(address(ct), true, 1_000e6);
        ct.give(stranger, 1);
        vm.prank(stranger);
        p.sell(address(ct), 1, 0);
        usdc.mint(address(ct), 10e6);
        ct.setPayout(10e6, address(evil));
        evil.arm(p, IERC20(address(usdc)), 1, 1_000e6);
        vm.warp(block.timestamp + 30 days);

        uint256 lpValueBefore = p.previewRedeem(p.balanceOf(lp));
        p.collect(address(ct), 1);
        assertTrue(evil.fired());
        uint256 back = evil.cashOut();
        assertLe(back, evil.assetsPaid(), "the attacker never takes out more than he put in");
        assertFalse(evil.ok(), "deposit during collect must revert");
        assertEq(bytes4(evil.ret()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertGe(p.previewRedeem(p.balanceOf(lp)), lpValueBefore, "the existing LP is not diluted");
    }
}
