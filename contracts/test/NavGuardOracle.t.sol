// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {NavGuardOracle} from "../src/NavGuardOracle.sol";

contract NavGuardOracleTest is Test {
    NavGuardOracle oracle;
    address updater = makeAddr("updater");
    address guardian = makeAddr("guardian");

    uint64 constant MAX_AGE = 1 hours;
    uint16 constant MAX_DEV = 1_000; // 10%
    uint64 constant CONFIRM = 60;

    function setUp() public {
        vm.warp(1_800_000_000);
        // loan token 6 decimals (USDC), collateral 18 decimals (receipt)
        oracle = new NavGuardOracle(guardian, 6, 18, MAX_AGE, MAX_DEV, CONFIRM);
        vm.prank(guardian);
        oracle.setUpdater(updater);
    }

    function _push(uint256 nav) internal {
        vm.prank(updater);
        oracle.pushNav(nav, uint64(block.timestamp));
    }

    function test_scale_matchesMorphoConvention() public {
        _push(1e8); // 1.00 USD per whole token
        // 1e18 collateral units * price / 1e36 must equal 1e6 loan units
        uint256 p = oracle.price();
        assertEq(1e18 * p / 1e36, 1e6);
        assertEq(uint8(oracle.status()), uint8(NavGuardOracle.Status.NORMAL));
    }

    function test_uninitialized_reverts() public {
        vm.expectRevert(NavGuardOracle.OracleNotInitialized.selector);
        oracle.price();
        assertEq(uint8(oracle.status()), uint8(NavGuardOracle.Status.STALE));
    }

    function test_onlyUpdater() public {
        vm.expectRevert(NavGuardOracle.NotUpdater.selector);
        oracle.pushNav(1e8, uint64(block.timestamp));
    }

    function test_stale_blocksPrice() public {
        _push(1e8);
        vm.warp(block.timestamp + MAX_AGE + 1);
        assertEq(uint8(oracle.status()), uint8(NavGuardOracle.Status.STALE));
        vm.expectRevert();
        oracle.price();
        // fresh update cures it
        _push(1.01e8);
        assertEq(uint8(oracle.status()), uint8(NavGuardOracle.Status.NORMAL));
    }

    function test_smallMove_accepted() public {
        _push(1e8);
        vm.warp(block.timestamp + 10);
        _push(0.95e8);
        assertEq(oracle.nav(), 0.95e8);
    }

    function test_bigMove_fuses_thenConfirmAfterDelay() public {
        _push(1e8);
        vm.warp(block.timestamp + 10);
        _push(0.75e8); // -25%
        assertEq(uint8(oracle.status()), uint8(NavGuardOracle.Status.FUSED));
        assertEq(oracle.nav(), 1e8);
        vm.expectRevert(abi.encodeWithSelector(NavGuardOracle.OracleFused.selector, 1e8, 0.75e8));
        oracle.price();

        // too-early confirmation does not unfuse and does not restart the timer
        uint64 since = oracle.pendingSince();
        vm.warp(block.timestamp + 30);
        _push(0.75e8);
        assertTrue(oracle.fused());
        assertEq(oracle.pendingSince(), since);

        vm.warp(since + CONFIRM);
        _push(0.76e8);
        assertFalse(oracle.fused());
        assertEq(oracle.nav(), 0.76e8);
        assertGt(oracle.price(), 0);
    }

    function test_bigMove_walkedBack_clearsFuse() public {
        _push(1e8);
        vm.warp(block.timestamp + 10);
        _push(3e8); // fat-finger spike
        assertTrue(oracle.fused());
        vm.warp(block.timestamp + 5);
        _push(1.02e8);
        assertFalse(oracle.fused());
        assertEq(oracle.nav(), 1.02e8);
    }

    function test_fused_thirdValue_restartsPending() public {
        _push(1e8);
        vm.warp(block.timestamp + 10);
        _push(0.5e8);
        vm.warp(block.timestamp + 10);
        _push(2e8);
        assertTrue(oracle.fused());
        assertEq(oracle.pendingNav(), 2e8);
        assertEq(oracle.pendingSince(), block.timestamp);
    }

    function test_guardianResolve() public {
        _push(1e8);
        vm.warp(block.timestamp + 10);
        _push(0.7e8);
        vm.expectRevert();
        oracle.resolveFuse(true); // not owner
        vm.prank(guardian);
        oracle.resolveFuse(true);
        assertEq(oracle.nav(), 0.7e8);
        vm.prank(guardian);
        vm.expectRevert(NavGuardOracle.NotFused.selector);
        oracle.resolveFuse(true);
    }

    function test_outOfOrder_andFuture_rejected() public {
        _push(1e8);
        vm.prank(updater);
        vm.expectRevert();
        oracle.pushNav(1e8, uint64(block.timestamp)); // same timestamp = replay
        vm.prank(updater);
        vm.expectRevert();
        oracle.pushNav(1e8, uint64(block.timestamp + 1 days));
    }

    function test_zeroNav_rejected() public {
        vm.prank(updater);
        vm.expectRevert(NavGuardOracle.ZeroNav.selector);
        oracle.pushNav(0, uint64(block.timestamp));
    }

    function test_badParams() public {
        vm.prank(guardian);
        vm.expectRevert(NavGuardOracle.BadParams.selector);
        oracle.setParams(0, 100, 0);
    }

    function testFuzz_priceLinearInNav(uint64 nav) public {
        vm.assume(nav > 0);
        _push(nav);
        assertEq(oracle.price(), uint256(nav) * 1e16);
    }
}
