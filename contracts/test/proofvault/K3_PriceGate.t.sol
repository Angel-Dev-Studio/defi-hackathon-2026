// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {K1_ProofVaultIntegrationTest} from "./K1_ProofVaultIntegration.t.sol";
import {MockOracle} from "./mocks/MockTokens.sol";
import "../../src/proofvault/ProofVaultTypes.sol";

/// @dev Reference feed that is down (reverts on every read).
contract RevertingOracle {
    function price() external pure returns (uint256) {
        revert("feed down");
    }
}

/// @notice Layer 2 · card G2-06 · "Price Gate" (oracle risk firewall).
///         Problem (Resolv USR, 22 Mar 2026): USR fell to cents on the market, but lending-market oracles were hardcoded
///         at $1. Vaults kept supplying USDC into those markets and borrowers drained it against worthless collateral.
///         The existing PriceDrop trip compares the market oracle with its OWN past value, so a stuck oracle never trips it.
///         Rule: the policy admin binds an independent reference feed + max deviation to a market. If the market oracle and
///         the reference disagree by more than the limit (or the reference is down / zero), the breaker condition is
///         OracleDeviation: allocate is refused (fail-closed) and anyone can poke to pause the market and pull the funds.
///         General rule added with it: allocate is refused whenever cb.check(market) != None (trigger met, not yet poked).
///         Real stack (Morpho Blue + all ProofVault contracts); inherits K1 setUp, so the K1 flows also run here.
contract K3_PriceGateTest is K1_ProofVaultIntegrationTest {
    MockOracle refFeed;

    function _bindRef(uint256 refPrice, uint16 maxDevBps) internal {
        refFeed = new MockOracle(refPrice);
        vm.prank(admin);
        cb.setReferenceOracle(LOW, address(refFeed), maxDevBps);
    }

    // ---- admin surface

    function test_setReference_onlyPolicyAdmin() public {
        refFeed = new MockOracle(10e24);
        vm.prank(keeper);
        vm.expectRevert(_viol(Violation.NotPolicyAdmin));
        cb.setReferenceOracle(LOW, address(refFeed), 200);
    }

    function test_setReference_invalidBps() public {
        refFeed = new MockOracle(10e24);
        vm.startPrank(admin);
        vm.expectRevert(_viol(Violation.InvalidBps));
        cb.setReferenceOracle(LOW, address(refFeed), 0);
        vm.expectRevert(_viol(Violation.InvalidBps));
        cb.setReferenceOracle(LOW, address(refFeed), 10_001);
        vm.stopPrank();
    }

    function test_setReference_marketMustBeApproved() public {
        refFeed = new MockOracle(10e24);
        vm.prank(admin);
        vm.expectRevert(_viol(Violation.MarketNotApproved));
        cb.setReferenceOracle(bytes32(uint256(0xdead)), address(refFeed), 200);
    }

    function test_setReference_storedAndEmitted() public {
        refFeed = new MockOracle(10e24);
        vm.expectEmit(true, false, false, true, address(cb));
        emit ReferenceOracleSetMirror(LOW, address(refFeed), 200, admin);
        vm.prank(admin);
        cb.setReferenceOracle(LOW, address(refFeed), 200);
        (address o, uint16 bps) = cb.referenceOracle(LOW);
        assertEq(o, address(refFeed));
        assertEq(bps, 200);
    }

    event ReferenceOracleSetMirror(bytes32 indexed marketId, address oracle, uint16 maxDeviationBps, address indexed by);

    // ---- the problem, reproduced: no gate -> money goes into a market whose oracle lies

    function test_problem_withoutGate_stuckOracleStillReceivesMoney() public {
        // market oracle stays at the armed price (hardcoded), the "real" price is -90%: nothing on-chain knows
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.None), "old breaker cannot see a stuck oracle");
        _allocate(LOW, 100_000e6);
        assertApproxEqAbs(vault.allocation(LOW), 100_000e6, 1, "unprotected vault sends the money");
    }

    // ---- the gate

    function test_gate_stuckOracle_allocateRefused() public {
        _bindRef(10e24, 200); // 2% max deviation
        refFeed.setPrice(1e24); // independent price -90%, market oracle still 10e24
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.OracleDeviation));
        assertEq(cb.oracleDeviationBps(LOW), 90_000, "|10-1|/1 = 900%");
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.TripConditionActive));
        vault.allocate(LOW, 100_000e6);
    }

    function test_gate_withinLimit_allocateWorks() public {
        _bindRef(10e24, 200);
        refFeed.setPrice(9.9e24); // market 1.01% above reference: inside 2%
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.None));
        assertEq(cb.oracleDeviationBps(LOW), 101);
        _allocate(LOW, 100_000e6);
        assertApproxEqAbs(vault.allocation(LOW), 100_000e6, 1);
    }

    function test_gate_limitBoundary() public {
        _bindRef(10e24, 200);
        refFeed.setPrice(10.2e24); // |10-10.2|/10.2 = 196 bps < 200
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.None));
        refFeed.setPrice(9.8e24); // |10-9.8|/9.8 = 204 bps > 200
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.OracleDeviation));
    }

    function test_gate_referenceDown_failClosed() public {
        RevertingOracle down = new RevertingOracle();
        vm.prank(admin);
        cb.setReferenceOracle(LOW, address(down), 200);
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.OracleDeviation), "cannot verify the price -> no money");
        assertEq(cb.oracleDeviationBps(LOW), type(uint256).max);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.TripConditionActive));
        vault.allocate(LOW, 1e6);
    }

    function test_gate_referenceZero_failClosed() public {
        _bindRef(10e24, 200);
        refFeed.setPrice(0);
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.OracleDeviation));
        assertEq(cb.oracleDeviationBps(LOW), type(uint256).max);
    }

    function test_gate_anyonePokes_pausesAndPullsMoney() public {
        _allocate(LOW, 400_000e6); // money already in before the crisis
        _bindRef(10e24, 200);
        refFeed.setPrice(1e24);

        vm.expectEmit(true, false, false, true, address(cb));
        emit TrippedMirror(LOW, TripCause.OracleDeviation, 10e24, 1e24, 0, keeper);
        vm.prank(keeper);
        (TripCause c, uint256 w, uint256 s) = cb.poke(LOW);
        assertEq(uint8(c), uint8(TripCause.OracleDeviation));
        assertTrue(reg.isMarketPaused(LOW));
        assertApproxEqAbs(w, 400_000e6, 2, "no borrowers yet: everything comes back");
        assertLe(s, 2);
        assertLe(vault.allocation(LOW), 2);
    }

    event TrippedMirror(
        bytes32 indexed marketId,
        TripCause cause,
        uint256 price,
        uint256 refPrice,
        uint256 utilizationBps,
        address indexed caller
    );

    function test_gate_priorityOverPriceDrop() public {
        _bindRef(10e24, 200);
        oracles[0].setPrice(7.5e24); // market oracle -25% (PriceDrop) AND 25% away from the reference
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.OracleDeviation));
    }

    function test_gate_disable_withZeroAddress() public {
        _bindRef(10e24, 200);
        refFeed.setPrice(1e24);
        vm.prank(admin);
        cb.setReferenceOracle(LOW, address(0), 0);
        (address o,) = cb.referenceOracle(LOW);
        assertEq(o, address(0));
        assertEq(uint8(cb.check(LOW)), uint8(TripCause.None));
        assertEq(cb.oracleDeviationBps(LOW), 0, "no reference bound: 0");
    }

    function test_gate_otherMarketsUnaffected() public {
        _bindRef(10e24, 200);
        refFeed.setPrice(1e24);
        _allocate(MID, 50_000e6);
        assertApproxEqAbs(vault.allocation(MID), 50_000e6, 1);
    }

    // ---- general rule: a met trigger blocks new money even before anyone pokes

    function test_allocate_refusedWhileTriggerMet_beforePoke() public {
        _allocate(LOW, 100_000e6);
        oracles[0].setPrice(7.5e24); // PriceDrop met, not poked
        assertFalse(reg.isMarketPaused(LOW));
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.TripConditionActive));
        vault.allocate(LOW, 1e6);
    }
}
