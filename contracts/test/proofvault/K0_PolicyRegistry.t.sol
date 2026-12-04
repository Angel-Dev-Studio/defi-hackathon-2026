// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PolicyRegistry} from "../../src/proofvault/PolicyRegistry.sol";
import {IPolicyRegistry} from "../../src/proofvault/IPolicyRegistry.sol";
import "../../src/proofvault/ProofVaultTypes.sol";

/// @notice Layer 0 · card G0-01 · catalog K02, K07. Real PolicyRegistry, no other contract.
contract K0_PolicyRegistryTest is Test {
    PolicyRegistry reg;
    address admin = makeAddr("policyAdmin");
    address alloc = makeAddr("allocator");
    address brk = makeAddr("breaker");
    address usdc = makeAddr("usdc");
    bytes32 constant M1 = keccak256("low");

    function setUp() public {
        reg = new PolicyRegistry(admin);
    }

    function _viol(Violation v) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(PolicyViolation.selector, v);
    }

    function _p(uint16 r, uint16 b, uint16 d, uint16 u) internal pure returns (Policy memory) {
        return Policy(r, b, d, u);
    }

    function test_constructor_startsEmpty() public view {
        assertEq(reg.policyAdmin(), admin);
        assertEq(reg.allocator(), address(0));
        assertEq(reg.breaker(), address(0));
        assertEq(reg.policy().minReserveBps, 0);
        assertEq(reg.marketIds().length, 0);
    }

    function test_setPolicy_onlyPolicyAdmin() public {
        vm.prank(admin);
        reg.setAllocator(alloc);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.NotPolicyAdmin));
        reg.setPolicy(_p(0, 10_000, 0, 10_000));
    }

    function test_setPolicy_emitsOneEventPerChangedField() public {
        vm.startPrank(admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.MinReserveBps, bytes32(0), 0, 2000, admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.StressBudgetBps, bytes32(0), 0, 300, admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.PriceDropTripBps, bytes32(0), 0, 2000, admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.UtilizationTripBps, bytes32(0), 0, 9000, admin);
        reg.setPolicy(_p(2000, 300, 2000, 9000));

        // unchanged fields emit nothing: only the reserve changes here
        vm.recordLogs();
        reg.setPolicy(_p(2500, 300, 2000, 9000));
        assertEq(vm.getRecordedLogs().length, 1);
        assertEq(reg.policy().minReserveBps, 2500);
        assertEq(reg.policy().stressBudgetBps, 300);
    }

    function test_setPolicy_rejectsBpsAbove10000() public {
        vm.startPrank(admin);
        vm.expectRevert(_viol(Violation.InvalidBps));
        reg.setPolicy(_p(10_001, 300, 2000, 9000));
        vm.expectRevert(_viol(Violation.InvalidBps));
        reg.setPolicy(_p(2000, 300, 2000, 10_001));
    }

    function test_roles_setByAdmin_withEvents() public {
        vm.startPrank(admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.Allocator, bytes32(0), 0, uint160(alloc), admin);
        reg.setAllocator(alloc);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.Breaker, bytes32(0), 0, uint160(brk), admin);
        reg.setBreaker(brk);
        reg.setRiskEngine(address(0xBEEF));
        assertEq(reg.allocator(), alloc);
        assertEq(reg.breaker(), brk);
        assertEq(reg.riskEngine(), address(0xBEEF));
        vm.expectRevert(ZeroAddress.selector);
        reg.setAllocator(address(0));
    }

    function test_assetApproval_emitsAndReads() public {
        vm.prank(admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.AssetApproval, bytes32(uint256(uint160(usdc))), 0, 1, admin);
        reg.setAssetApproval(usdc, true);
        assertTrue(reg.isAssetApproved(usdc));
        assertFalse(reg.isAssetApproved(address(0xBAD)));
    }

    function test_approveMarket_listsOnce_validates_revokeKeepsList() public {
        vm.startPrank(admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.MarketApproval, M1, 0, 1, admin);
        reg.approveMarket(M1, 5000, 500, 1000);
        MarketConfig memory c = reg.marketConfig(M1);
        assertTrue(c.approved && !c.paused);
        assertEq(c.capBps, 5000);
        assertEq(c.shockBps, 500);
        assertEq(c.liquidityPenaltyBps, 1000);

        reg.revokeMarket(M1);
        assertFalse(reg.isMarketApproved(M1));
        reg.approveMarket(M1, 4000, 500, 1000);
        assertEq(reg.marketIds().length, 1); // listed once, revoked ones stay listed

        vm.expectRevert(_viol(Violation.InvalidBps));
        reg.approveMarket(keccak256("x"), 10_001, 0, 0);
    }

    function test_marketParams_changeWithEvents_unknownMarketReverts() public {
        vm.startPrank(admin);
        reg.approveMarket(M1, 5000, 500, 1000);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.MarketCapBps, M1, 5000, 4000, admin);
        reg.setMarketCap(M1, 4000);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.MarketShockBps, M1, 500, 800, admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.MarketLiquidityPenaltyBps, M1, 1000, 1500, admin);
        reg.setMarketRisk(M1, 800, 1500);
        vm.expectRevert(_viol(Violation.MarketNotApproved));
        reg.setMarketCap(keccak256("unknown"), 1000);
    }

    function test_pause_onlyBreaker_unpause_onlyAdmin() public {
        vm.startPrank(admin);
        reg.setBreaker(brk);
        reg.approveMarket(M1, 5000, 500, 1000);
        vm.expectRevert(_viol(Violation.NotBreaker));
        reg.pauseMarket(M1, TripCause.PriceDrop);
        vm.stopPrank();

        vm.prank(brk);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.MarketPaused(M1, TripCause.PriceDrop, brk);
        reg.pauseMarket(M1, TripCause.PriceDrop);
        assertTrue(reg.isMarketPaused(M1));

        vm.prank(brk);
        vm.expectRevert(_viol(Violation.NotPolicyAdmin));
        reg.unpauseMarket(M1);

        vm.prank(admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.MarketUnpaused(M1, admin);
        reg.unpauseMarket(M1);
        assertFalse(reg.isMarketPaused(M1));
    }

    function test_allocatorCannotTouchPolicy() public {
        vm.prank(admin);
        reg.setAllocator(alloc);
        vm.startPrank(alloc);
        bytes memory e = _viol(Violation.NotPolicyAdmin);
        vm.expectRevert(e);
        reg.setAllocator(alloc);
        vm.expectRevert(e);
        reg.setBreaker(alloc);
        vm.expectRevert(e);
        reg.setRiskEngine(alloc);
        vm.expectRevert(e);
        reg.setAssetApproval(usdc, true);
        vm.expectRevert(e);
        reg.approveMarket(M1, 10_000, 0, 0);
        vm.expectRevert(e);
        reg.setMarketCap(M1, 10_000);
        vm.expectRevert(e);
        reg.setMarketRisk(M1, 0, 0);
        vm.expectRevert(e);
        reg.revokeMarket(M1);
        vm.expectRevert(e);
        reg.transferPolicyAdmin(alloc);
    }

    function test_transferPolicyAdmin_twoStep() public {
        address next = makeAddr("passkeyAccount");
        vm.prank(admin);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyAdminTransferStarted(admin, next);
        reg.transferPolicyAdmin(next);
        assertEq(reg.policyAdmin(), admin);
        assertEq(reg.pendingPolicyAdmin(), next);

        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.NotPolicyAdmin));
        reg.acceptPolicyAdmin();

        vm.prank(next);
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.PolicyChanged(PolicyField.PolicyAdmin, bytes32(0), uint160(admin), uint160(next), next);
        reg.acceptPolicyAdmin();
        assertEq(reg.policyAdmin(), next);
        assertEq(reg.pendingPolicyAdmin(), address(0));
    }
}
