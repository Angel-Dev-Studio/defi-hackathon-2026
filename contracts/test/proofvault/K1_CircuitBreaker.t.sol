// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {CircuitBreaker} from "../../src/proofvault/CircuitBreaker.sol";
import {ICircuitBreaker} from "../../src/proofvault/ICircuitBreaker.sol";
import "../../src/proofvault/ProofVaultTypes.sol";
import {MockPolicyRegistry, MockMarketAdapter, MockVaultForBreaker} from "./mocks/MockProofVaultDeps.sol";

/// @notice Layer 1 · card G1-03 · catalog K06, K07. Real CircuitBreaker over mock registry / adapter / vault.
contract K1_CircuitBreakerTest is Test {
    MockPolicyRegistry reg;
    MockMarketAdapter adapter;
    MockVaultForBreaker vault;
    CircuitBreaker cb;
    address admin = makeAddr("policyAdmin");
    address keeper = makeAddr("anyKeeper");
    bytes32 constant M1 = keccak256("low");
    uint256 constant P = 10e24; // $10 per collateral, Morpho 1e36 scale (18 -> 6 decimals)

    function setUp() public {
        reg = new MockPolicyRegistry(admin);
        adapter = new MockMarketAdapter(makeAddr("usdc"));
        vault = new MockVaultForBreaker();
        cb = new CircuitBreaker(address(reg), address(adapter), address(vault));
        reg.setBreaker(address(cb));
        reg.setPolicy(Policy(2000, 300, 2000, 9000)); // trip at -20% price or >= 90% utilization
        reg.approveMarket(M1, 5000, 500, 1000);
        adapter.setPrice(M1, P);
        adapter.setAssetsIn(M1, 400_000e6);
    }

    function _viol(Violation v) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(PolicyViolation.selector, v);
    }

    function _arm() internal {
        vm.prank(admin);
        cb.arm(M1);
    }

    function test_arm_onlyPolicyAdmin_approvedMarket() public {
        vm.prank(keeper);
        vm.expectRevert(_viol(Violation.NotPolicyAdmin));
        cb.arm(M1);
        vm.prank(admin);
        vm.expectRevert(_viol(Violation.MarketNotApproved));
        cb.arm(keccak256("unknown"));
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.Armed(M1, P, admin);
        _arm();
        assertEq(cb.refPrice(M1), P);
    }

    function test_poke_noCondition_doesNothing() public {
        _arm();
        adapter.setPrice(M1, 8e24 + 1); // just under -20%
        adapter.setUtilization(M1, 8999); // just under 90%
        assertEq(uint8(cb.check(M1)), uint8(TripCause.None));
        vm.recordLogs();
        vm.prank(keeper);
        (TripCause c, uint256 w, uint256 s) = cb.poke(M1);
        assertEq(uint8(c), uint8(TripCause.None));
        assertEq(w + s, 0);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(vault.calls(), 0);
        assertFalse(reg.isMarketPaused(M1));
    }

    function test_poke_priceDrop_pausesAndPullsToReserve() public {
        _arm();
        adapter.setPrice(M1, 8e24); // exactly -20% trips
        vault.setResult(400_000e6, 0);
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.Tripped(M1, TripCause.PriceDrop, 8e24, P, 0, keeper);
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.ExitProgress(M1, 400_000e6, 0);
        vm.prank(keeper);
        (TripCause c, uint256 w, uint256 s) = cb.poke(M1);
        assertEq(uint8(c), uint8(TripCause.PriceDrop));
        assertEq(w, 400_000e6);
        assertEq(s, 0);
        assertTrue(reg.isMarketPaused(M1));
        assertEq(vault.calls(), 1);
        assertEq(vault.lastMarket(), M1);
    }

    function test_poke_utilization_partialExitRecordsShortfall() public {
        adapter.setUtilization(M1, 9000);
        vault.setResult(15_000e6, 85_000e6);
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.Tripped(M1, TripCause.Utilization, P, 0, 9000, keeper);
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.ExitProgress(M1, 15_000e6, 85_000e6);
        vm.prank(keeper);
        (TripCause c,, uint256 s) = cb.poke(M1);
        assertEq(uint8(c), uint8(TripCause.Utilization));
        assertEq(s, 85_000e6);
    }

    function test_poke_priceDropHasPriority() public {
        _arm();
        adapter.setPrice(M1, 5e24);
        adapter.setUtilization(M1, 9500);
        assertEq(uint8(cb.check(M1)), uint8(TripCause.PriceDrop));
    }

    function test_poke_unarmedIgnoresPrice() public {
        adapter.setPrice(M1, 1e24); // -90% but no reference price yet
        vm.prank(keeper);
        (TripCause c,,) = cb.poke(M1);
        assertEq(uint8(c), uint8(TripCause.None));
        assertEq(vault.calls(), 0);
    }

    function test_poke_pausedMarket_retriesExitOnly() public {
        reg.pauseMarket(M1, TripCause.Utilization); // tripped earlier, 85k still inside
        adapter.setAssetsIn(M1, 85_000e6);
        vault.setResult(85_000e6, 0);
        vm.recordLogs();
        vm.prank(keeper);
        (TripCause c, uint256 w,) = cb.poke(M1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(uint8(c), uint8(TripCause.None)); // no new trip
        assertEq(w, 85_000e6);
        assertEq(logs.length, 1); // ExitProgress only
        assertEq(logs[0].topics[0], ICircuitBreaker.ExitProgress.selector);

        adapter.setAssetsIn(M1, 0); // fully out: nothing left to do
        vm.prank(keeper);
        cb.poke(M1);
        assertEq(vault.calls(), 1);
    }
}
