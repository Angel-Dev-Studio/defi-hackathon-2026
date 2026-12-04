// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {PolicyRegistry} from "../../src/proofvault/PolicyRegistry.sol";
import {IPolicyRegistry} from "../../src/proofvault/IPolicyRegistry.sol";
import {ProofVault} from "../../src/proofvault/ProofVault.sol";
import {IProofVault} from "../../src/proofvault/IProofVault.sol";
import {CircuitBreaker} from "../../src/proofvault/CircuitBreaker.sol";
import {ICircuitBreaker} from "../../src/proofvault/ICircuitBreaker.sol";
import {ICircuitBreakerSentinel} from "../../src/proofvault/ICircuitBreakerSentinel.sol";
import {JevSentinel} from "../../src/proofvault/JevSentinel.sol";
import {IJevSentinel, JevAction, JevReason, JevRecord} from "../../src/proofvault/IJevSentinel.sol";
import "../../src/proofvault/ProofVaultTypes.sol";
import {MockERC20} from "./mocks/MockTokens.sol";
import {MockMarketAdapter, MockVaultForBreaker} from "./mocks/MockProofVaultDeps.sol";

/// @notice Layer 2 · card G2-02 · catalog K11, K06, K07. Real PolicyRegistry (access control is the point here),
///         real CircuitBreaker + JevSentinel; adapter and vault are mocks. No network.
///         One-way door: the AI analyst can only pause + pull to reserve; it can never allocate, unpause or loosen policy.
contract K2_JevSentinelTest is Test {
    MockERC20 usdc;
    PolicyRegistry reg;
    MockMarketAdapter adapter;
    MockVaultForBreaker vault;
    CircuitBreaker cb;
    JevSentinel jev;

    address admin = makeAddr("policyAdmin");
    address alloc = makeAddr("allocator");
    address analyst = makeAddr("jevKeeper");
    address stranger = makeAddr("stranger");

    bytes32 constant M1 = keccak256("low");
    bytes32 constant M2 = keccak256("mid");
    bytes32 constant UNKNOWN = keccak256("unknown");
    uint256 constant P = 10e24; // $10 per collateral, Morpho 1e36 scale
    uint16 constant MIN = 7000; // minConfidenceBps used in the demo
    bytes32 constant MODEL = bytes32("jev-latest");
    bytes32 constant HASH = keccak256("M1 Exit 0.81: collateral -18%, utilization 84%, liquidity thin");

    function setUp() public {
        usdc = new MockERC20("USD Coin (mock)", "USDC", 6);
        reg = new PolicyRegistry(admin);
        adapter = new MockMarketAdapter(address(usdc));
        vault = new MockVaultForBreaker();
        cb = new CircuitBreaker(address(reg), address(adapter), address(vault));
        jev = new JevSentinel(address(reg), address(cb));

        adapter.setPrice(M1, P);
        adapter.setPrice(M2, P);
        adapter.setAssetsIn(M1, 400_000e6);
        vault.setResult(400_000e6, 0);

        vm.startPrank(admin);
        reg.setBreaker(address(cb));
        reg.setAllocator(alloc);
        reg.setPolicy(Policy(2000, 300, 2000, 9000));
        reg.approveMarket(M1, 5000, 500, 1000);
        reg.approveMarket(M2, 3000, 1500, 2000);
        cb.arm(M1);
        cb.arm(M2);
        cb.setSentinel(address(jev));
        jev.setAnalyst(analyst);
        jev.setMinConfidenceBps(MIN);
        vm.stopPrank();
    }

    function _viol(Violation v) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(PolicyViolation.selector, v);
    }

    function _submit(bytes32 m, JevAction a, uint16 conf) internal returns (bool, JevReason) {
        vm.prank(analyst);
        return jev.submitDecision(m, a, conf, MODEL, HASH);
    }

    /// @dev Exactly one log, the JevDecision, with every field byte-for-byte.
    function _assertOnlyDecision(Vm.Log[] memory logs, bytes32 m, uint16 conf, JevAction a, bool ex, JevReason r)
        internal
        view
    {
        assertEq(logs.length, 1, "advisory decision must emit only JevDecision");
        assertEq(logs[0].emitter, address(jev));
        assertEq(logs[0].topics[0], IJevSentinel.JevDecision.selector);
        assertEq(logs[0].topics[1], m);
        assertEq(logs[0].topics[2], MODEL);
        assertEq(logs[0].data, abi.encode(conf, HASH, a, ex, r));
    }

    /// @dev True if the 4 selector bytes appear anywhere in the runtime code (PUSH4 or folded PUSH32 alike).
    function _has(bytes memory code, bytes4 sel) internal pure returns (bool) {
        if (code.length < 4) return false;
        for (uint256 i = 0; i + 4 <= code.length; i++) {
            if (code[i] == sel[0] && code[i + 1] == sel[1] && code[i + 2] == sel[2] && code[i + 3] == sel[3]) {
                return true;
            }
        }
        return false;
    }

    // ---------------------------------------------------------------- config

    function test_defaults_freshSentinelStartsClosed() public {
        vm.expectRevert(ZeroAddress.selector);
        new JevSentinel(address(0), address(cb));
        vm.expectRevert(ZeroAddress.selector);
        new JevSentinel(address(reg), address(0));

        JevSentinel fresh = new JevSentinel(address(reg), address(cb));
        assertEq(fresh.policyRegistry(), address(reg));
        assertEq(fresh.breaker(), address(cb));
        assertEq(fresh.analyst(), address(0));
        assertEq(fresh.minConfidenceBps(), 10_000);
        assertEq(fresh.decisionCount(), 0);
    }

    function test_config_onlyPolicyAdmin_withEvents() public {
        assertEq(jev.analyst(), analyst);
        assertEq(jev.minConfidenceBps(), MIN);
        assertEq(cb.sentinel(), address(jev));

        address[3] memory others = [analyst, stranger, address(jev)];
        for (uint256 i; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(_viol(Violation.NotPolicyAdmin));
            jev.setMinConfidenceBps(0); // Jev cannot lower its own gate
            vm.prank(others[i]);
            vm.expectRevert(_viol(Violation.NotPolicyAdmin));
            jev.setAnalyst(others[i]);
            vm.prank(others[i]);
            vm.expectRevert(_viol(Violation.NotPolicyAdmin));
            cb.setSentinel(others[i]);
        }

        vm.expectEmit(address(jev));
        emit IJevSentinel.MinConfidenceSet(MIN, 8000, admin);
        vm.prank(admin);
        jev.setMinConfidenceBps(8000);
        assertEq(jev.minConfidenceBps(), 8000);

        vm.expectEmit(address(jev));
        emit IJevSentinel.AnalystSet(analyst, stranger, admin);
        vm.prank(admin);
        jev.setAnalyst(stranger);
        assertEq(jev.analyst(), stranger);

        vm.expectEmit(address(cb));
        emit ICircuitBreakerSentinel.SentinelSet(address(jev), address(0), admin);
        vm.prank(admin);
        cb.setSentinel(address(0)); // 0 allowed: AI path off
        assertEq(cb.sentinel(), address(0));
    }

    function test_bpsAbove10000_invalid() public {
        vm.prank(admin);
        vm.expectRevert(_viol(Violation.InvalidBps));
        jev.setMinConfidenceBps(10_001);

        vm.prank(analyst);
        vm.expectRevert(_viol(Violation.InvalidBps));
        jev.submitDecision(M1, JevAction.Exit, 10_001, MODEL, HASH);

        (bool ex, JevReason r) = _submit(M1, JevAction.Exit, 10_000); // the bound itself is valid
        assertTrue(ex);
        assertEq(uint8(r), uint8(JevReason.Exited));
    }

    // ---------------------------------------------------------------- submitDecision

    function test_submit_onlyAnalyst_checkOrder() public {
        vm.prank(stranger);
        vm.expectRevert(_viol(Violation.NotAnalyst));
        jev.submitDecision(M1, JevAction.Exit, 9000, MODEL, HASH);
        vm.prank(admin); // the policy admin is not the analyst either
        vm.expectRevert(_viol(Violation.NotAnalyst));
        jev.submitDecision(M1, JevAction.Hold, 9000, MODEL, HASH);
        vm.prank(stranger); // NotAnalyst before InvalidBps
        vm.expectRevert(_viol(Violation.NotAnalyst));
        jev.submitDecision(M1, JevAction.Exit, 10_001, MODEL, HASH);
        vm.prank(analyst); // InvalidBps before MarketNotApproved
        vm.expectRevert(_viol(Violation.InvalidBps));
        jev.submitDecision(UNKNOWN, JevAction.Exit, 10_001, MODEL, HASH);
        vm.prank(analyst);
        vm.expectRevert(_viol(Violation.MarketNotApproved));
        jev.submitDecision(UNKNOWN, JevAction.Exit, 9000, MODEL, HASH);

        vm.prank(admin);
        jev.setAnalyst(address(0)); // Jev switched off
        vm.prank(analyst);
        vm.expectRevert(_viol(Violation.NotAnalyst));
        jev.submitDecision(M1, JevAction.Hold, 9000, MODEL, HASH);

        assertEq(jev.decisionCount(), 0);
        assertEq(vault.calls(), 0);
    }

    function test_hold_recordsOnly_fieldsExact() public {
        vm.warp(1_765_000_000);
        vm.recordLogs();
        (bool ex, JevReason r) = _submit(M1, JevAction.Hold, 9500);
        _assertOnlyDecision(vm.getRecordedLogs(), M1, 9500, JevAction.Hold, false, JevReason.HoldAction);
        assertFalse(ex);
        assertEq(uint8(r), uint8(JevReason.HoldAction));
        assertFalse(reg.isMarketPaused(M1));
        assertEq(vault.calls(), 0);

        assertEq(jev.decisionCount(), 1);
        JevRecord memory d = jev.lastDecision(M1);
        assertEq(d.modelId, MODEL);
        assertEq(d.summaryHash, HASH);
        assertEq(d.confidenceBps, 9500);
        assertEq(uint8(d.action), uint8(JevAction.Hold));
        assertFalse(d.executed);
        assertEq(uint8(d.reason), uint8(JevReason.HoldAction));
        assertEq(d.timestamp, 1_765_000_000);
    }

    function test_exit_belowThreshold_isAdvisoryOnly() public {
        vm.recordLogs();
        (bool ex, JevReason r) = _submit(M1, JevAction.Exit, MIN - 1);
        _assertOnlyDecision(vm.getRecordedLogs(), M1, MIN - 1, JevAction.Exit, false, JevReason.BelowConfidence);
        assertFalse(ex);
        assertEq(uint8(r), uint8(JevReason.BelowConfidence));
        assertFalse(reg.isMarketPaused(M1));
        assertEq(vault.calls(), 0);
        assertEq(jev.decisionCount(), 1);
        assertFalse(jev.lastDecision(M1).executed);
    }

    function test_reduce_isAdvisory_evenWhenConfident() public {
        vm.recordLogs();
        (bool ex, JevReason r) = _submit(M1, JevAction.Reduce, 10_000);
        _assertOnlyDecision(vm.getRecordedLogs(), M1, 10_000, JevAction.Reduce, false, JevReason.ReduceAdvisory);
        assertFalse(ex);
        assertEq(uint8(r), uint8(JevReason.ReduceAdvisory));

        (, r) = _submit(M2, JevAction.Reduce, MIN - 1); // below threshold wins over ReduceAdvisory
        assertEq(uint8(r), uint8(JevReason.BelowConfidence));

        assertFalse(reg.isMarketPaused(M1));
        assertFalse(reg.isMarketPaused(M2));
        assertEq(vault.calls(), 0);
        assertEq(jev.decisionCount(), 2);
    }

    function test_exit_atThreshold_pausesAndPullsToReserve() public {
        vm.expectEmit(address(reg));
        emit IPolicyRegistry.MarketPaused(M1, TripCause.AiSignal, address(cb));
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.Tripped(M1, TripCause.AiSignal, P, P, 0, address(jev));
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.ExitProgress(M1, 400_000e6, 0);
        vm.expectEmit(address(jev));
        emit IJevSentinel.JevDecision(M1, MODEL, MIN, HASH, JevAction.Exit, true, JevReason.Exited);
        (bool ex, JevReason r) = _submit(M1, JevAction.Exit, MIN); // threshold is inclusive

        assertTrue(ex);
        assertEq(uint8(r), uint8(JevReason.Exited));
        assertTrue(reg.isMarketPaused(M1));
        assertFalse(reg.isMarketPaused(M2));
        assertEq(vault.calls(), 1); // breakerWithdraw: Morpho -> vault reserve
        assertEq(vault.lastMarket(), M1);
        JevRecord memory d = jev.lastDecision(M1);
        assertTrue(d.executed);
        assertEq(uint8(d.reason), uint8(JevReason.Exited));
        assertEq(d.confidenceBps, MIN);
    }

    function test_exit_alreadyPaused_retriesThenNothingToDo() public {
        vault.setResult(150_000e6, 250_000e6); // thin liquidity: partial exit
        (bool ex, JevReason r) = _submit(M1, JevAction.Exit, 9000);
        assertTrue(ex);
        assertEq(uint8(r), uint8(JevReason.Exited));

        adapter.setAssetsIn(M1, 250_000e6);
        vault.setResult(0, 250_000e6); // no liquidity at all: the pull was still attempted -> executed
        (ex, r) = _submit(M1, JevAction.Exit, 9000);
        assertTrue(ex);
        assertEq(uint8(r), uint8(JevReason.ExitRetried));
        assertEq(vault.calls(), 2);

        vault.setResult(250_000e6, 0);
        vm.recordLogs();
        (ex, r) = _submit(M1, JevAction.Exit, 9000);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(ex);
        assertEq(uint8(r), uint8(JevReason.ExitRetried));
        assertEq(logs.length, 2, "no second Tripped: ExitProgress + JevDecision");
        assertEq(logs[0].topics[0], ICircuitBreaker.ExitProgress.selector);
        assertEq(logs[1].topics[0], IJevSentinel.JevDecision.selector);
        assertEq(vault.calls(), 3);

        adapter.setAssetsIn(M1, 0); // fully out
        vm.recordLogs();
        (ex, r) = _submit(M1, JevAction.Exit, 9000);
        _assertOnlyDecision(vm.getRecordedLogs(), M1, 9000, JevAction.Exit, false, JevReason.NothingToDo);
        assertFalse(ex);
        assertEq(vault.calls(), 3);
        assertEq(jev.decisionCount(), 4);
    }

    function test_sentinelTrip_direct_returnsLikePoke() public {
        // (a) not paused: trips without any price/utilization condition, cause AiSignal
        assertEq(uint8(cb.check(M1)), uint8(TripCause.None));
        vault.setResult(150_000e6, 250_000e6);
        vm.prank(address(jev));
        (TripCause c, uint256 w, uint256 s) = cb.sentinelTrip(M1);
        assertEq(uint8(c), uint8(TripCause.AiSignal));
        assertEq(w, 150_000e6);
        assertEq(s, 250_000e6);
        assertTrue(reg.isMarketPaused(M1));

        // (b) paused + funds left: pull again, cause None
        adapter.setAssetsIn(M1, 250_000e6);
        vault.setResult(250_000e6, 0);
        vm.prank(address(jev));
        (c, w, s) = cb.sentinelTrip(M1);
        assertEq(uint8(c), uint8(TripCause.None));
        assertEq(w, 250_000e6);
        assertEq(s, 0);
        assertEq(vault.calls(), 2);

        // (c) paused + empty: no state change, no event
        adapter.setAssetsIn(M1, 0);
        vm.recordLogs();
        vm.prank(address(jev));
        (c, w, s) = cb.sentinelTrip(M1);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(uint8(c), uint8(TripCause.None));
        assertEq(w + s, 0);
        assertEq(vault.calls(), 2);

        // a market already paused by the rule (poke) is only retried by the sentinel, never re-tripped
        adapter.setPrice(M2, 8e24);
        adapter.setAssetsIn(M2, 100_000e6);
        vm.prank(stranger);
        cb.poke(M2);
        vm.recordLogs();
        vm.prank(address(jev));
        (c,,) = cb.sentinelTrip(M2);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(uint8(c), uint8(TripCause.None));
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], ICircuitBreaker.ExitProgress.selector);
    }

    // ---------------------------------------------------------------- one-way door

    function test_sentinelTrip_onlySentinel() public {
        address[3] memory others = [stranger, analyst, admin];
        for (uint256 i; i < others.length; i++) {
            vm.prank(others[i]);
            vm.expectRevert(_viol(Violation.NotSentinel));
            cb.sentinelTrip(M1);
        }

        vm.prank(admin);
        cb.setSentinel(address(0)); // AI path cut at the breaker
        vm.prank(address(jev));
        vm.expectRevert(_viol(Violation.NotSentinel));
        cb.sentinelTrip(M1);
        vm.prank(analyst); // Jev's Exit now reverts as a whole: nothing recorded, nothing moved
        vm.expectRevert(_viol(Violation.NotSentinel));
        jev.submitDecision(M1, JevAction.Exit, 9000, MODEL, HASH);

        assertFalse(reg.isMarketPaused(M1));
        assertEq(vault.calls(), 0);
        assertEq(jev.decisionCount(), 0);
    }

    /// @dev GPT review P0 (hazirlik/GPT-INCELEME-1747.md #1): a reverting exit must not undo the pause. The breaker
    ///      catches the failure, keeps the market paused, logs ExitProgress(m, 0, assetsIn) (whole position = shortfall)
    ///      and the next poke retries. Same for the sentinel path. Interfaces unchanged.
    function test_exitReverts_marketStaysPaused_nextPokeRetries() public {
        vault.setWithdrawReverts(true);
        adapter.setPrice(M1, 7e24); // -30% >= 20% trigger

        vm.expectEmit(address(cb));
        emit ICircuitBreaker.ExitProgress(M1, 0, 400_000e6);
        vm.prank(stranger);
        (TripCause c, uint256 w, uint256 s) = cb.poke(M1);
        assertEq(uint8(c), uint8(TripCause.PriceDrop));
        assertEq(w, 0);
        assertEq(s, 400_000e6);
        assertTrue(reg.isMarketPaused(M1), "pause must survive a reverting exit");
        assertEq(vault.calls(), 0);

        // still failing: the retry branch must not revert either
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.ExitProgress(M1, 0, 400_000e6);
        vm.prank(stranger);
        (c, w, s) = cb.poke(M1);
        assertEq(uint8(c), uint8(TripCause.None));
        assertEq(w, 0);
        assertEq(s, 400_000e6);

        // exit works again: the next poke pulls the funds
        vault.setWithdrawReverts(false);
        vm.prank(stranger);
        (c, w, s) = cb.poke(M1);
        assertEq(uint8(c), uint8(TripCause.None));
        assertEq(w, 400_000e6);
        assertEq(s, 0);
        assertEq(vault.calls(), 1);

        // sentinel path: same guarantee (Jev's confident Exit pauses even if the exit reverts)
        adapter.setAssetsIn(M2, 100_000e6);
        vault.setWithdrawReverts(true);
        (bool ex, JevReason r) = _submit(M2, JevAction.Exit, 9000);
        assertTrue(reg.isMarketPaused(M2), "sentinel pause must survive a reverting exit");
        assertTrue(ex);
        assertEq(uint8(r), uint8(JevReason.Exited));
        assertEq(jev.decisionCount(), 1);
    }

    function test_oneWayDoor_cannotAllocateUnpauseOrLoosenPolicy() public {
        _submit(M1, JevAction.Exit, 9000);
        assertTrue(reg.isMarketPaused(M1));

        ProofVault pv = new ProofVault(IERC20(address(usdc)), address(reg), address(adapter), "PV", "pv");
        address[3] memory jevSide = [analyst, address(jev), address(cb)];
        for (uint256 i; i < jevSide.length; i++) {
            address who = jevSide[i];
            vm.prank(who);
            vm.expectRevert(_viol(Violation.NotAllocator));
            pv.allocate(M2, 1e6); // money never goes to a market via Jev
            vm.prank(who);
            vm.expectRevert(_viol(Violation.NotPolicyAdmin));
            reg.unpauseMarket(M1);
            vm.prank(who);
            vm.expectRevert(_viol(Violation.NotPolicyAdmin));
            reg.setPolicy(Policy(0, 10_000, 10_000, 10_000)); // loosest possible policy
            vm.prank(who);
            vm.expectRevert(_viol(Violation.NotPolicyAdmin));
            reg.setMarketCap(M2, 10_000);
            vm.prank(who);
            vm.expectRevert(_viol(Violation.NotPolicyAdmin));
            reg.setAllocator(who);
            vm.prank(who);
            vm.expectRevert(_viol(Violation.NotPolicyAdmin));
            jev.setMinConfidenceBps(0);
        }
        assertTrue(reg.isMarketPaused(M1));

        // Structural: neither contract even contains a call to these functions.
        bytes4[17] memory forbidden = [
            IProofVault.allocate.selector,
            IProofVault.deallocate.selector,
            IERC4626.deposit.selector,
            IERC4626.mint.selector,
            IPolicyRegistry.setPolicy.selector,
            IPolicyRegistry.unpauseMarket.selector,
            IPolicyRegistry.setMarketCap.selector,
            IPolicyRegistry.setMarketRisk.selector,
            IPolicyRegistry.approveMarket.selector,
            IPolicyRegistry.setAssetApproval.selector,
            IPolicyRegistry.setAllocator.selector,
            IPolicyRegistry.setBreaker.selector,
            IPolicyRegistry.setRiskEngine.selector,
            IPolicyRegistry.transferPolicyAdmin.selector,
            IERC20.transfer.selector,
            IERC20.transferFrom.selector,
            IERC20.approve.selector
        ];
        bytes memory jevCode = address(jev).code;
        bytes memory cbCode = address(cb).code;
        for (uint256 i; i < forbidden.length; i++) {
            assertFalse(_has(jevCode, forbidden[i]), "JevSentinel references a forbidden selector");
            assertFalse(_has(cbCode, forbidden[i]), "CircuitBreaker references a forbidden selector");
        }
        assertFalse(_has(jevCode, ICircuitBreaker.arm.selector));
        assertFalse(_has(jevCode, ICircuitBreakerSentinel.setSentinel.selector));
    }

    // ---------------------------------------------------------------- rule fallback

    function test_ruleFallback_pokeWorksWithoutJev() public {
        // Jev says Hold with full confidence; the on-chain rule still trips on its own.
        _submit(M1, JevAction.Hold, 10_000);
        adapter.setPrice(M1, 8e24); // -20%
        vm.expectEmit(address(cb));
        emit ICircuitBreaker.Tripped(M1, TripCause.PriceDrop, 8e24, P, 0, stranger);
        vm.prank(stranger);
        (TripCause c, uint256 w,) = cb.poke(M1);
        assertEq(uint8(c), uint8(TripCause.PriceDrop));
        assertEq(w, 400_000e6);
        assertTrue(reg.isMarketPaused(M1));

        // Jev switched off everywhere: poke is unaffected.
        vm.startPrank(admin);
        jev.setAnalyst(address(0));
        cb.setSentinel(address(0));
        vm.stopPrank();
        adapter.setAssetsIn(M2, 100_000e6);
        adapter.setUtilization(M2, 9000);
        vault.setResult(100_000e6, 0);
        assertEq(uint8(cb.check(M2)), uint8(TripCause.Utilization)); // check never yields AiSignal
        vm.prank(stranger);
        (c,,) = cb.poke(M2);
        assertEq(uint8(c), uint8(TripCause.Utilization));
        assertTrue(reg.isMarketPaused(M2));
        assertEq(vault.calls(), 2);
    }
}
