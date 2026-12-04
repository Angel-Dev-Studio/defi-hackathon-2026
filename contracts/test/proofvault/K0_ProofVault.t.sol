// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

import {ProofVault} from "../../src/proofvault/ProofVault.sol";
import {IProofVault} from "../../src/proofvault/IProofVault.sol";
import "../../src/proofvault/ProofVaultTypes.sol";
import {MockERC20} from "./mocks/MockTokens.sol";
import {MockPolicyRegistry, MockMarketAdapter, MockRiskEngine} from "./mocks/MockProofVaultDeps.sol";

/// @notice Layer 0 · card G0-02 · catalog K02, K03, K07. Real ProofVault; registry, adapter and risk engine
///         are mocks so this card does not wait for G0-01 or layer 1.
contract K0_ProofVaultTest is Test {
    MockERC20 usdc;
    MockERC20 colA;
    MockERC20 colBad;
    MockPolicyRegistry reg;
    MockMarketAdapter adapter;
    MockRiskEngine risk;
    ProofVault vault;

    address admin = makeAddr("policyAdmin");
    address alloc = makeAddr("allocator");
    address brk = makeAddr("breaker");
    address alice = makeAddr("institution");

    bytes32 constant M1 = keccak256("low");
    bytes32 constant M2 = keccak256("mid");
    bytes32 constant M3 = keccak256("unlisted");
    uint256 constant D = 1_000_000e6;

    function setUp() public {
        usdc = new MockERC20("USD Coin (mock)", "USDC", 6);
        colA = new MockERC20("Collateral A", "COLA", 18);
        colBad = new MockERC20("Unvetted", "BAD", 18);
        reg = new MockPolicyRegistry(admin);
        adapter = new MockMarketAdapter(address(usdc));
        risk = new MockRiskEngine();
        vault = new ProofVault(IERC20(address(usdc)), address(reg), address(adapter), "ProofVault USDC", "pvUSDC");
        adapter.setVault(address(vault));

        reg.setAllocator(alloc);
        reg.setBreaker(brk);
        reg.setRiskEngine(address(risk));
        reg.setPolicy(Policy(2000, 300, 2000, 9000));
        reg.setAssetApproval(address(usdc), true);
        reg.setAssetApproval(address(colA), true);
        reg.approveMarket(M1, 5000, 500, 1000);
        reg.approveMarket(M2, 3000, 1500, 2000);
        adapter.setMarket(M1, address(colA));
        adapter.setMarket(M2, address(colA));
        risk.set(M1, 500, 6000, 5000);
        risk.set(M2, 1500, 2000, 2000);

        usdc.mint(alice, D);
        vm.prank(alice);
        usdc.approve(address(vault), type(uint256).max);
    }

    function _viol(Violation v) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(PolicyViolation.selector, v);
    }

    function _deposit() internal {
        vm.prank(alice);
        vault.deposit(D, alice);
    }

    function _allocate(bytes32 id, uint256 a) internal {
        vm.prank(alloc);
        vault.allocate(id, a);
    }

    // ---------------------------------------------------------------- ERC-4626 and reserve

    function test_deposit_staysInReserve_emitsAudit() public {
        vm.expectEmit(address(vault));
        emit IProofVault.AuditMove(MoveReason.UserDeposit, bytes32(0), alice, D, D, 0, D);
        _deposit();
        assertEq(vault.idle(), D);
        assertEq(vault.totalAssets(), D);
        assertEq(vault.balanceOf(alice), D);
        assertEq(adapter.supplyCalls(), 0);
    }

    function test_totalAssets_countsMarketPositions() public {
        _deposit();
        _allocate(M1, 400_000e6);
        assertEq(vault.totalAssets(), D);
        assertEq(vault.idle(), 600_000e6);
        assertEq(vault.allocation(M1), 400_000e6);
    }

    function test_withdraw_servedFromReserveFirst() public {
        _deposit();
        _allocate(M1, 400_000e6);
        vm.expectEmit(address(vault));
        emit IProofVault.AuditMove(MoveReason.UserWithdraw, bytes32(0), alice, 500_000e6, 500_000e6, 0, 100_000e6);
        vm.prank(alice);
        vault.withdraw(500_000e6, alice, alice);
        assertEq(adapter.withdrawCalls(), 0);
        assertEq(vault.allocation(M1), 400_000e6);
        assertEq(usdc.balanceOf(alice), 500_000e6);
    }

    function test_withdraw_pullsFromQueueWhenReserveShort() public {
        _deposit();
        _allocate(M1, 400_000e6);
        vm.expectEmit(address(vault));
        emit IProofVault.AuditMove(MoveReason.WithdrawQueuePull, M1, alice, 100_000e6, 100_000e6, 0, 700_000e6);
        vm.expectEmit(address(vault));
        emit IProofVault.AuditMove(MoveReason.UserWithdraw, bytes32(0), alice, 700_000e6, 700_000e6, 0, 0);
        vm.prank(alice);
        vault.withdraw(700_000e6, alice, alice);
        assertEq(vault.allocation(M1), 300_000e6);
        assertEq(usdc.balanceOf(alice), 700_000e6);
    }

    function test_withdraw_revertsAboveReachableLiquidity() public {
        _deposit();
        _allocate(M1, 400_000e6);
        adapter.setLiquidity(M1, 50_000e6);
        assertEq(vault.maxWithdraw(alice), 650_000e6);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, alice, 700_000e6, 650_000e6)
        );
        vault.withdraw(700_000e6, alice, alice);
    }

    // ---------------------------------------------------------------- allocate: policy checks (K02 order)

    function test_allocate_success_movesFunds_emitsAudit() public {
        _deposit();
        vm.expectEmit(address(vault));
        emit IProofVault.AuditMove(MoveReason.Allocate, M1, alloc, 400_000e6, 400_000e6, 0, 600_000e6);
        _allocate(M1, 400_000e6);
        assertEq(adapter.assetsIn(M1), 400_000e6);
        assertEq(usdc.balanceOf(address(adapter)), 400_000e6);
    }

    function test_allocate_onlyAllocator() public {
        _deposit();
        vm.prank(alice);
        vm.expectRevert(_viol(Violation.NotAllocator));
        vault.allocate(M1, 1e6);
        vm.prank(admin); // even the policy admin cannot move money
        vm.expectRevert(_viol(Violation.NotAllocator));
        vault.allocate(M1, 1e6);
    }

    function test_allocate_unapprovedMarket_reverts() public {
        _deposit();
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.MarketNotApproved));
        vault.allocate(M3, 1e6);
        reg.revokeMarket(M1);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.MarketNotApproved));
        vault.allocate(M1, 1e6);
    }

    function test_allocate_unapprovedToken_reverts() public {
        _deposit();
        reg.approveMarket(M3, 5000, 500, 1000);
        adapter.setMarket(M3, address(colBad)); // collateral never vetted
        risk.set(M3, 500, 6000, 5000);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.AssetNotApproved));
        vault.allocate(M3, 1e6);
        reg.setAssetApproval(address(colA), false); // approval revoked after listing
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.AssetNotApproved));
        vault.allocate(M1, 1e6);
    }

    function test_allocate_pausedMarket_reverts() public {
        _deposit();
        reg.pauseMarket(M1, TripCause.PriceDrop);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.MarketPaused));
        vault.allocate(M1, 1e6);
    }

    function test_allocate_moreThanIdle_reverts() public {
        _deposit();
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.InsufficientIdle));
        vault.allocate(M1, D + 1);
    }

    function test_allocate_belowReserve_reverts() public {
        _deposit();
        reg.setMarketCap(M1, 10_000);
        risk.set(M1, 500, 10_000, 10_000);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.BelowReserve));
        vault.allocate(M1, 800_000e6 + 1); // reserve 20% of 1M = 200k must stay
        _allocate(M1, 800_000e6);
        assertEq(vault.idle(), 200_000e6);
    }

    function test_allocate_exceedsPolicyCap_countsExistingPosition() public {
        _deposit();
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.ExceedsPolicyCap));
        vault.allocate(M1, 500_000e6 + 1); // cap 50%
        _allocate(M1, 300_000e6);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.ExceedsPolicyCap));
        vault.allocate(M1, 250_000e6);
    }

    function test_allocate_exceedsDynamicStressCap_reverts() public {
        _deposit();
        risk.set(M1, 2500, 1200, 1200); // utilization rose: stress cap 12%
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.ExceedsStressCap));
        vault.allocate(M1, 120_000e6 + 1);
        _allocate(M1, 120_000e6);
    }

    function test_allocate_portfolioStressBudget_reverts() public {
        _deposit();
        risk.setLossAfter(30_000e6 + 1); // budget 3% of 1M = 30k
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.StressBudgetExceeded));
        vault.allocate(M2, 100_000e6);
        risk.setLossAfter(30_000e6);
        _allocate(M2, 100_000e6);
    }

    // ---------------------------------------------------------------- deallocate and breaker exit

    function test_deallocate_onlyAllocator() public {
        _deposit();
        _allocate(M1, 400_000e6);
        vm.prank(alice);
        vm.expectRevert(_viol(Violation.NotAllocator));
        vault.deallocate(M1, 1e6);
    }

    function test_deallocate_partialRecordsShortfall_evenWhenPaused() public {
        _deposit();
        _allocate(M1, 400_000e6);
        reg.pauseMarket(M1, TripCause.Utilization); // pulling back to the reserve is always allowed
        adapter.setLiquidity(M1, 150_000e6);
        vm.expectEmit(address(vault));
        emit IProofVault.AuditMove(MoveReason.Deallocate, M1, alloc, 400_000e6, 150_000e6, 250_000e6, 750_000e6);
        vm.prank(alloc);
        uint256 w = vault.deallocate(M1, 400_000e6);
        assertEq(w, 150_000e6);
        assertEq(vault.allocation(M1), 250_000e6);
    }

    function test_breakerWithdraw_onlyBreaker() public {
        _deposit();
        _allocate(M1, 400_000e6);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.NotBreaker));
        vault.breakerWithdraw(M1);
        vm.prank(admin);
        vm.expectRevert(_viol(Violation.NotBreaker));
        vault.breakerWithdraw(M1);
    }

    function test_breakerWithdraw_pullsAvailable_emitsCircuitBreaker() public {
        _deposit();
        _allocate(M1, 400_000e6);
        adapter.setLiquidity(M1, 100_000e6);
        vm.expectEmit(address(vault));
        emit IProofVault.AuditMove(MoveReason.CircuitBreaker, M1, brk, 400_000e6, 100_000e6, 300_000e6, 700_000e6);
        vm.prank(brk);
        (uint256 w, uint256 s) = vault.breakerWithdraw(M1);
        assertEq(w, 100_000e6);
        assertEq(s, 300_000e6);
        assertEq(vault.idle(), 700_000e6);
    }
}
