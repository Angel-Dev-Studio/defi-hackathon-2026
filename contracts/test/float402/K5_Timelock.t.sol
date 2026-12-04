// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {IFloat402ReceivablePool} from "../../src/float402/IFloat402ReceivablePool.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {Float402ReceivablePool} from "../../src/float402/Float402ReceivablePool.sol";
import {IPasskeyApprover} from "../../src/float402/IPasskeyApprover.sol";
import {PasskeyApprover} from "../../src/float402/PasskeyApprover.sol";

/// @notice Float402 · card K-04 · test-first (written before the code). Pool governance by timelock.
///         Story: until now the pool owner was one address. It could allow a fake "treasury" instantly and drain what the
///         liquidity providers (LPs) lent (documented limit in K1). Now the pool owner is an OpenZeppelin TimelockController.
///         Its only proposer and canceller is the M-of-N PasskeyApprover (K-03): scheduling is a CRITICAL call, so it needs two
///         passkeys (a stolen single passkey cannot schedule). Anything that changes what LPs are exposed to (allow a
///         treasury, raise its exposure cap, change the rate or tenor, change the operator, hand the pool to a new owner) can
///         only run after the delay, and the schedule is a public on-chain event (CallScheduled), so an LP can redeem before
///         it runs. Day-to-day keeper actions (park/unpark idle cash in the pool's own ProofVault) stay instant.
///         The only production change is the missing `transferOwnership` on the pool (the treasury already had it), so the
///         deployer can hand the pool to the timelock after setup. The deployment recipe of the card is the fixture below.
contract K5_TimelockTest is Test {
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551; // P-256 group order
    uint256 constant CFO = 0xCF0;
    uint256 constant CEO = 0xCE0;
    uint256 constant BACKUP = 0xBAC;
    uint256 constant NEWKEY = 0xCF0CF0;
    uint256 constant DAY0 = 20_000 days;
    uint256 constant DELAY = 2 days; // production value; the demo deploys 120 seconds (constructor parameter)
    uint256 constant LP_DEPOSIT = 5_000e6;
    string constant ORIGIN = "https://float402.app";
    bytes32 constant SALT = bytes32(uint256(0x5a17));

    MockERC20 usdc;
    TestVault tVault; // the company's ProofVault
    TestVault pv; // the pool's ProofVault
    Float402Treasury t;
    Float402ReceivablePool p;
    PasskeyApprover ap;
    TimelockController tl;

    address deployer = makeAddr("deployerEoa");
    address keeper = makeAddr("poolKeeper");
    address sentinelAddr = makeAddr("jev");
    address lp = makeAddr("lp");
    address lp2 = makeAddr("lp2");
    address stranger = makeAddr("stranger");
    address relayer = makeAddr("anyRelayer");
    address fakeTreasury = makeAddr("fakeTreasury");
    address newOperator = makeAddr("newOperator");
    address newOwner = makeAddr("newOwner");

    // ------------------------------------------------------------------ the deploy recipe (F-08 follows exactly this order)

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        tVault = new TestVault(usdc);
        pv = new TestVault(usdc);

        // 0. the contracts, owned by the deployer for now
        vm.startPrank(deployer);
        t = new Float402Treasury(address(usdc), address(tVault), deployer);
        p = new Float402ReceivablePool(address(usdc), address(pv), deployer);
        vm.stopPrank();

        // 1. the approver, 1-of-1 (CFO), the treasury is its first allowed target
        (bytes32 x, bytes32 y) = _pk(CFO);
        ap = new PasskeyApprover(x, y, address(t));

        // initial configuration while the deployer is still the owner (nobody has deposited yet)
        vm.startPrank(deployer);
        t.setRoles(keeper, sentinelAddr);
        p.setOperator(keeper);
        p.setTreasury(address(t), true, 1_000e6);
        t.transferOwnership(address(ap));
        vm.stopPrank();

        // 2. keys, then the day-to-day (operational) selectors; thresholds come last
        (bytes32 x2, bytes32 y2) = _pk(CEO);
        (bytes32 x3, bytes32 y3) = _pk(BACKUP);
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (x2, y2)));
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (x3, y3)));
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setOperational, (address(t), IFloat402Treasury.unbrake.selector, true)));
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setOperational, (address(t), IFloat402Treasury.setAgent.selector, true)));

        // 3. the timelock: delay, proposers = [approver], executors = [anyone], no admin (the timelock administers itself)
        address[] memory proposers = new address[](1);
        proposers[0] = address(ap);
        address[] memory executors = new address[](1); // address(0) = open executor
        tl = new TimelockController(DELAY, proposers, executors, address(0));

        // 4. the approver may call the timelock
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(tl), true)));

        // 5. the deployer hands the pool to the timelock (the last thing the deployer can do)
        vm.prank(deployer);
        p.transferOwnership(address(tl));

        // 6. thresholds last: 1 for operational, 2 for critical
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setThresholds, (1, 2)));

        usdc.mint(lp, LP_DEPOSIT);
        vm.startPrank(lp);
        usdc.approve(address(p), type(uint256).max);
        p.deposit(LP_DEPOSIT, lp);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ helpers

    function _pk(uint256 key) internal view returns (bytes32, bytes32) {
        (uint256 x, uint256 y) = vm.publicKeyP256(key);
        return (bytes32(x), bytes32(y));
    }

    function _challenge(address target, bytes memory data, uint256 deadline, uint256 n) internal view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(ap), n, target, keccak256(data), deadline));
    }

    /// a WebAuthn assertion exactly as a browser passkey produces it (same shape as K4/F5)
    function _sign(uint256 key, address target, bytes memory data, uint256 dl)
        internal
        view
        returns (IPasskeyApprover.WebAuthnAuth memory a)
    {
        bytes32 challenge = _challenge(target, data, dl, ap.nonce());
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

    function _dl() internal view returns (uint256) {
        return block.timestamp + 10 minutes;
    }

    function _one(uint256 key, address target, bytes memory data) internal returns (bytes memory) {
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(key, target, data, dl);
        return ap.execute(target, data, dl, a);
    }

    function _two(uint256 k1, uint256 k2, address target, bytes memory data) internal {
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a1 = _sign(k1, target, data, dl);
        IPasskeyApprover.WebAuthnAuth memory a2 = _sign(k2, target, data, dl);
        ap.execute(target, data, dl, a1);
        ap.execute(target, data, dl, a2);
    }

    function _scheduleData(bytes memory payload, bytes32 salt, uint256 delay) internal view returns (bytes memory) {
        return abi.encodeCall(TimelockController.schedule, (address(p), 0, payload, bytes32(0), salt, delay));
    }

    function _id(bytes memory payload, bytes32 salt) internal view returns (bytes32) {
        return tl.hashOperation(address(p), 0, payload, bytes32(0), salt);
    }

    /// the company's two passkeys schedule a pool change (full delay)
    function _schedule(bytes memory payload, bytes32 salt) internal returns (bytes32 id) {
        _two(CFO, CEO, address(tl), _scheduleData(payload, salt, DELAY));
        id = _id(payload, salt);
    }

    function _exec(bytes memory payload, bytes32 salt) internal {
        vm.prank(relayer);
        tl.execute(address(p), 0, payload, bytes32(0), salt);
    }

    function _allow(address treasury_, bool allowed, uint256 cap) internal pure returns (bytes memory) {
        return abi.encodeCall(IFloat402ReceivablePool.setTreasury, (treasury_, allowed, cap));
    }

    // ------------------------------------------------------------------ A. the recipe result

    function test_recipe_endState() public view {
        // ownership: the pool belongs to the timelock, the treasury to the approver, the deployer holds nothing
        assertEq(p.owner(), address(tl));
        assertEq(t.owner(), address(ap));
        assertEq(p.operator(), keeper);
        // timelock: delay, roles
        assertEq(tl.getMinDelay(), DELAY);
        assertTrue(tl.hasRole(tl.PROPOSER_ROLE(), address(ap)));
        assertTrue(tl.hasRole(tl.CANCELLER_ROLE(), address(ap)));
        assertTrue(tl.hasRole(tl.EXECUTOR_ROLE(), address(0))); // open executor
        assertTrue(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), address(tl))); // self-administered
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), deployer));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), deployer));
        assertFalse(tl.hasRole(tl.CANCELLER_ROLE(), deployer));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), address(this)));
        // approver: 3 keys, 1/2, the timelock is allowed, scheduling is critical
        assertEq(ap.keyCount(), 3);
        assertEq(ap.opThreshold(), 1);
        assertEq(ap.critThreshold(), 2);
        assertTrue(ap.isTargetAllowed(address(tl)));
        assertFalse(ap.isTargetAllowed(address(p))); // the approver can NOT call the pool directly
    }

    function test_recipe_thresholdsFirst_isRejected_orderMatters() public {
        (bytes32 x, bytes32 y) = _pk(CFO);
        PasskeyApprover fresh = new PasskeyApprover(x, y, address(0));
        // a 1-of-1 approver cannot raise the critical threshold to 2 before the second key exists
        vm.prank(address(fresh)); // the approver calls itself, as an executed critical action would
        vm.expectRevert(IPasskeyApprover.InvalidThreshold.selector);
        fresh.setThresholds(1, 2);
    }

    // ------------------------------------------------------------------ B. pool ownership transfer (the one src change)

    function test_transferOwnership_onlyOwner() public {
        vm.prank(stranger);
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        p.transferOwnership(stranger);
        vm.prank(deployer); // the former owner has no power left
        vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
        p.transferOwnership(deployer);
    }

    function test_transferOwnership_zeroAddress_reverts_andEventIsEmitted() public {
        Float402ReceivablePool q = new Float402ReceivablePool(address(usdc), address(pv), deployer);
        vm.startPrank(deployer);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        q.transferOwnership(address(0));
        vm.expectEmit(true, true, false, false, address(q));
        emit IFloat402ReceivablePool.OwnershipTransferred(deployer, address(tl));
        q.transferOwnership(address(tl));
        vm.stopPrank();
        assertEq(q.owner(), address(tl));
    }

    // ------------------------------------------------------------------ C. nobody can change the pool instantly

    function test_directOwnerCalls_byEveryone_revert() public {
        address[4] memory who = [deployer, stranger, address(ap), keeper];
        for (uint256 i; i < who.length; ++i) {
            vm.startPrank(who[i]);
            vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
            p.setTreasury(fakeTreasury, true, 1_000_000e6);
            vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
            p.setOperator(who[i]);
            vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
            p.setParams(100, 30);
            vm.expectRevert(IFloat402ReceivablePool.NotOwner.selector);
            p.transferOwnership(who[i]);
            vm.stopPrank();
        }
        assertFalse(p.treasuryAllowed(fakeTreasury));
    }

    function test_approver_cannotCallThePoolDirectly_evenWithTwoKeys() public {
        bytes memory d = _allow(fakeTreasury, true, 1_000e6);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CFO, address(p), d, dl);
        vm.expectRevert(IPasskeyApprover.TargetNotAllowed.selector); // the pool is not on the approver's allow-list
        ap.execute(address(p), d, dl, a);
    }

    // ------------------------------------------------------------------ D. the full flow

    function test_fullFlow_twoPasskeys_schedule_wait_execute_allowsTreasury() public {
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        bytes32 id = _id(payload, SALT);
        bytes memory sched = _scheduleData(payload, SALT, DELAY);

        // the first passkey alone does not schedule
        _one(CFO, address(tl), sched);
        assertFalse(tl.isOperation(id));

        // the second one does: CallScheduled is the public warning to the LPs
        vm.expectEmit(true, true, false, true, address(tl));
        emit TimelockController.CallScheduled(id, 0, address(p), 0, payload, bytes32(0), DELAY);
        _one(CEO, address(tl), sched);
        assertTrue(tl.isOperationPending(id));
        assertEq(tl.getTimestamp(id), block.timestamp + DELAY);
        assertFalse(p.treasuryAllowed(fakeTreasury)); // nothing changed yet

        vm.warp(block.timestamp + DELAY);
        assertTrue(tl.isOperationReady(id));
        vm.expectEmit(true, true, false, true, address(tl));
        emit TimelockController.CallExecuted(id, 0, address(p), 0, payload);
        _exec(payload, SALT); // anyone may execute (open executor)

        assertTrue(tl.isOperationDone(id));
        assertTrue(p.treasuryAllowed(fakeTreasury));
        assertEq(p.maxExposure(fakeTreasury), 500e6);
    }

    function test_fullFlow_poolEmitsItsOwnEvent_atExecution() public {
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        _schedule(payload, SALT);
        vm.warp(block.timestamp + DELAY);
        vm.expectEmit(true, false, false, true, address(p));
        emit IFloat402ReceivablePool.TreasurySet(fakeTreasury, true, 500e6);
        _exec(payload, SALT);
    }

    function test_scheduling_consumesTheApproverNonce_andFiresApproverEvent() public {
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        uint256 n = ap.nonce();
        vm.recordLogs();
        _schedule(payload, SALT);
        assertEq(ap.nonce(), n + 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool sawExecuted;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(ap) && logs[i].topics[0] == IPasskeyApprover.Executed.selector) sawExecuted = true;
        }
        assertTrue(sawExecuted);
    }

    // ------------------------------------------------------------------ E. the delay is real

    function test_tooEarly_execute_reverts_untilTheLastSecond() public {
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        bytes32 id = _schedule(payload, SALT);
        vm.warp(block.timestamp + DELAY - 1);
        assertFalse(tl.isOperationReady(id));
        vm.prank(relayer);
        vm.expectPartialRevert(TimelockController.TimelockUnexpectedOperationState.selector);
        tl.execute(address(p), 0, payload, bytes32(0), SALT);
        assertFalse(p.treasuryAllowed(fakeTreasury));
        vm.warp(block.timestamp + 1);
        _exec(payload, SALT);
        assertTrue(p.treasuryAllowed(fakeTreasury));
    }

    function testFuzz_executeBeforeDelay_reverts_atOrAfterDelay_works(uint256 waited) public {
        waited = bound(waited, 0, 30 days);
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        _schedule(payload, SALT);
        vm.warp(block.timestamp + waited);
        if (waited < DELAY) {
            vm.prank(relayer);
            vm.expectPartialRevert(TimelockController.TimelockUnexpectedOperationState.selector);
            tl.execute(address(p), 0, payload, bytes32(0), SALT);
            assertFalse(p.treasuryAllowed(fakeTreasury));
        } else {
            _exec(payload, SALT);
            assertTrue(p.treasuryAllowed(fakeTreasury));
        }
    }

    function test_schedule_withDelayBelowMinimum_reverts_evenWithTwoKeys() public {
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        bytes memory sched = _scheduleData(payload, SALT, DELAY - 1);
        _one(CFO, address(tl), sched);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CEO, address(tl), sched, dl);
        vm.expectPartialRevert(TimelockController.TimelockInsufficientDelay.selector);
        ap.execute(address(tl), sched, dl, a);
        assertFalse(tl.isOperation(_id(payload, SALT)));
    }

    function test_executedOperation_cannotRunTwice_andSameOperationCannotBeScheduledTwice() public {
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        _schedule(payload, SALT);
        // a second schedule of the very same operation (same salt) reverts at the second approval
        bytes memory sched = _scheduleData(payload, SALT, DELAY);
        _one(CFO, address(tl), sched);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CEO, address(tl), sched, dl);
        vm.expectPartialRevert(TimelockController.TimelockUnexpectedOperationState.selector);
        ap.execute(address(tl), sched, dl, a);

        vm.warp(block.timestamp + DELAY);
        _exec(payload, SALT);
        vm.prank(relayer);
        vm.expectPartialRevert(TimelockController.TimelockUnexpectedOperationState.selector);
        tl.execute(address(p), 0, payload, bytes32(0), SALT);
    }

    // ------------------------------------------------------------------ F. a stolen single passkey

    function test_singleKey_cannotSchedule_evenIfWaitingForever() public {
        bytes memory payload = _allow(fakeTreasury, true, 1_000_000e6);
        bytes32 id = _id(payload, SALT);
        _one(CFO, address(tl), _scheduleData(payload, SALT, DELAY)); // one approval is recorded, nothing is scheduled
        assertFalse(tl.isOperation(id));
        vm.warp(block.timestamp + 365 days);
        vm.prank(relayer);
        vm.expectPartialRevert(TimelockController.TimelockUnexpectedOperationState.selector);
        tl.execute(address(p), 0, payload, bytes32(0), SALT);
        assertFalse(p.treasuryAllowed(fakeTreasury));
    }

    function test_schedulingAndCancelling_areCritical_dayToDayStaysOperational() public view {
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        bytes memory sched = _scheduleData(payload, SALT, DELAY);
        assertEq(uint8(ap.classOf(address(tl), sched)), uint8(IPasskeyApprover.ActionClass.Critical));
        assertEq(
            uint8(ap.classOf(address(tl), abi.encodeCall(TimelockController.cancel, (bytes32(uint256(1)))))),
            uint8(IPasskeyApprover.ActionClass.Critical)
        );
        assertEq(
            uint8(ap.classOf(address(tl), abi.encodeCall(TimelockController.updateDelay, (0)))),
            uint8(IPasskeyApprover.ActionClass.Critical)
        );
        assertEq(
            uint8(ap.classOf(address(t), abi.encodeCall(IFloat402Treasury.unbrake, (address(1))))),
            uint8(IPasskeyApprover.ActionClass.Operational)
        );
    }

    function test_dayToDay_treasuryAgentLimits_stillRunWithOnePasskey() public {
        address agent = makeAddr("agent");
        _one(CFO, address(t), abi.encodeCall(IFloat402Treasury.setAgent, (agent, IFloat402Treasury.AgentConfig(200e6, 50e6, 10e6, 7))));
        assertEq(t.agentConfig(agent).dailyLimit, 200e6);
    }

    // ------------------------------------------------------------------ G. the LP can leave while a change is pending

    function test_lp_canRedeemEverything_betweenScheduleAndExecute() public {
        bytes memory payload = _allow(fakeTreasury, true, 4_000e6);
        vm.recordLogs();
        bytes32 id = _schedule(payload, SALT);

        // the LP's watcher finds CallScheduled on-chain and decodes what is coming
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(tl) && logs[i].topics[0] == TimelockController.CallScheduled.selector) {
                assertEq(logs[i].topics[1], id);
                (address target,, bytes memory data,, uint256 delay) =
                    abi.decode(logs[i].data, (address, uint256, bytes, bytes32, uint256));
                assertEq(target, address(p));
                assertEq(data, payload);
                assertEq(delay, DELAY);
                found = true;
            }
        }
        assertTrue(found);

        // the LP exits in full before the change can run
        vm.warp(block.timestamp + DELAY - 1 hours);
        uint256 shares = p.balanceOf(lp);
        assertEq(p.maxRedeem(lp), shares);
        vm.prank(lp);
        uint256 got = p.redeem(shares, lp, lp);
        assertEq(got, LP_DEPOSIT);
        assertEq(usdc.balanceOf(lp), LP_DEPOSIT);
        assertEq(p.totalAssets(), 0);

        // only then the change runs; the leaver lost nothing
        vm.warp(block.timestamp + 1 hours);
        _exec(payload, SALT);
        assertTrue(p.treasuryAllowed(fakeTreasury));
    }

    function test_lp_depositsAndRedeems_remainOpen_whileAnythingIsPending() public {
        _schedule(_allow(fakeTreasury, true, 4_000e6), SALT);
        usdc.mint(lp2, 1_000e6);
        vm.startPrank(lp2);
        usdc.approve(address(p), type(uint256).max);
        uint256 shares = p.deposit(1_000e6, lp2);
        assertEq(p.redeem(shares, lp2, lp2), 1_000e6);
        vm.stopPrank();
    }

    function test_fakeTreasury_isNotAllowedUntilTheDelayEnds() public {
        // the K1 documented limit, closed: before the delay the pool refuses the fake treasury
        _schedule(_allow(fakeTreasury, true, 4_000e6), SALT);
        assertFalse(p.treasuryAllowed(fakeTreasury));
        vm.expectRevert(IFloat402ReceivablePool.TreasuryNotAllowed.selector);
        p.sell(fakeTreasury, 1, 0);
    }

    // ------------------------------------------------------------------ H. cancel

    function test_cancel_byTwoPasskeys_afterwardsItNeverRuns() public {
        bytes memory payload = _allow(fakeTreasury, true, 4_000e6);
        bytes32 id = _schedule(payload, SALT);
        bytes memory cancelData = abi.encodeCall(TimelockController.cancel, (id));
        _one(CFO, address(tl), cancelData); // one key cannot cancel either
        assertTrue(tl.isOperationPending(id));

        vm.expectEmit(true, false, false, false, address(tl));
        emit TimelockController.Cancelled(id);
        _one(BACKUP, address(tl), cancelData);
        assertFalse(tl.isOperation(id));

        vm.warp(block.timestamp + DELAY + 1);
        vm.prank(relayer);
        vm.expectPartialRevert(TimelockController.TimelockUnexpectedOperationState.selector);
        tl.execute(address(p), 0, payload, bytes32(0), SALT);
        assertFalse(p.treasuryAllowed(fakeTreasury));
    }

    function test_cancel_andSchedule_byAnyoneElse_revert() public {
        bytes memory payload = _allow(fakeTreasury, true, 4_000e6);
        bytes32 id = _schedule(payload, SALT);
        address[3] memory who = [stranger, deployer, lp];
        for (uint256 i; i < who.length; ++i) {
            vm.startPrank(who[i]);
            vm.expectRevert(
                abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, who[i], tl.CANCELLER_ROLE())
            );
            tl.cancel(id);
            vm.expectRevert(
                abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, who[i], tl.PROPOSER_ROLE())
            );
            tl.schedule(address(p), 0, payload, bytes32(0), bytes32(uint256(2)), DELAY);
            vm.stopPrank();
        }
        assertTrue(tl.isOperationPending(id));
    }

    // ------------------------------------------------------------------ I. what else is behind the delay

    function test_everyLpRiskChange_isBehindTheDelay() public {
        bytes[4] memory payloads = [
            _allow(fakeTreasury, true, 500e6), // allow a treasury / raise a cap
            abi.encodeCall(IFloat402ReceivablePool.setParams, (4_000, 365)), // rate and tenor
            abi.encodeCall(IFloat402ReceivablePool.setOperator, (newOperator)), // who may move idle cash
            abi.encodeCall(IFloat402ReceivablePool.transferOwnership, (newOwner)) // the pool itself
        ];
        for (uint256 i; i < payloads.length; ++i) {
            bytes32 salt = bytes32(i + 100);
            bytes32 id = _schedule(payloads[i], salt);
            assertTrue(tl.isOperationPending(id));
        }
        // nothing changed yet
        assertFalse(p.treasuryAllowed(fakeTreasury));
        assertEq(p.baseRateBps(), 800);
        assertEq(p.operator(), keeper);
        assertEq(p.owner(), address(tl));

        vm.warp(block.timestamp + DELAY);
        for (uint256 i; i < payloads.length; ++i) {
            _exec(payloads[i], bytes32(i + 100));
        }
        assertTrue(p.treasuryAllowed(fakeTreasury));
        assertEq(p.baseRateBps(), 4_000);
        assertEq(p.maxTenorDays(), 365);
        assertEq(p.operator(), newOperator);
        assertEq(p.owner(), newOwner); // the timelock can hand the pool on, after the delay too
    }

    function test_badParams_failAtExecution_andStayReady() public {
        bytes memory payload = abi.encodeCall(IFloat402ReceivablePool.setParams, (9_000, 30)); // > 5000 bps
        bytes32 id = _schedule(payload, SALT);
        vm.warp(block.timestamp + DELAY);
        vm.prank(relayer);
        vm.expectRevert(IFloat402ReceivablePool.InvalidConfig.selector);
        tl.execute(address(p), 0, payload, bytes32(0), SALT);
        assertTrue(tl.isOperationReady(id));
        assertEq(p.baseRateBps(), 800);
    }

    function test_operatorActions_parkAndUnpark_stayInstant() public {
        // the keeper moves idle cash in and out of the pool's OWN ProofVault without any delay
        vm.startPrank(keeper);
        p.parkIdle(3_000e6);
        assertEq(usdc.balanceOf(address(p)), LP_DEPOSIT - 3_000e6);
        p.unpark(3_000e6);
        vm.stopPrank();
        assertEq(usdc.balanceOf(address(p)), LP_DEPOSIT);

        vm.prank(stranger);
        vm.expectRevert(IFloat402ReceivablePool.NotOperator.selector);
        p.parkIdle(1e6);
    }

    // ------------------------------------------------------------------ J. the delay and the roles are governed by the delay

    function test_updateDelay_directByApprover_reverts_butScheduledChangeWorks() public {
        // the approver is the proposer, not the timelock itself: a direct call cannot change the delay
        bytes memory upd = abi.encodeCall(TimelockController.updateDelay, (0));
        _one(CFO, address(tl), upd);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CEO, address(tl), upd, dl);
        vm.expectPartialRevert(TimelockController.TimelockUnauthorizedCaller.selector);
        ap.execute(address(tl), upd, dl, a);
        assertEq(tl.getMinDelay(), DELAY);

        // the proper way: schedule it ON the timelock, wait the full delay
        _two(CFO, CEO, address(tl), abi.encodeCall(TimelockController.schedule, (address(tl), 0, upd, bytes32(0), SALT, DELAY)));
        bytes32 id = tl.hashOperation(address(tl), 0, upd, bytes32(0), SALT);
        vm.warp(block.timestamp + DELAY);
        tl.execute(address(tl), 0, upd, bytes32(0), SALT);
        assertTrue(tl.isOperationDone(id));
        assertEq(tl.getMinDelay(), 0);
    }

    function test_roleChanges_neverInstant() public {
        bytes32 proposer = tl.PROPOSER_ROLE();
        bytes memory grant = abi.encodeCall(IAccessControl.grantRole, (proposer, stranger));
        _one(CFO, address(tl), grant);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CEO, address(tl), grant, dl);
        vm.expectPartialRevert(IAccessControl.AccessControlUnauthorizedAccount.selector); // the approver holds no admin role
        ap.execute(address(tl), grant, dl, a);
        assertFalse(tl.hasRole(proposer, stranger));

        vm.prank(deployer);
        vm.expectPartialRevert(IAccessControl.AccessControlUnauthorizedAccount.selector);
        tl.grantRole(proposer, deployer);
    }

    // ------------------------------------------------------------------ K. recovery still works with the timelock in place

    function test_lostPasskey_replacedByTheOtherTwo_newKeyCanSchedule() public {
        (bytes32 nx, bytes32 ny) = _pk(NEWKEY);
        (bytes32 ox, bytes32 oy) = _pk(CFO);
        _two(CEO, BACKUP, address(ap), abi.encodeCall(IPasskeyApprover.replaceKey, (ox, oy, nx, ny)));
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        _two(NEWKEY, CEO, address(tl), _scheduleData(payload, SALT, DELAY)); // new key + CEO
        assertTrue(tl.isOperationPending(_id(payload, SALT)));

        // the old (lost) key can no longer approve
        bytes memory other = _scheduleData(payload, bytes32(uint256(9)), DELAY);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CFO, address(tl), other, dl);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(tl), other, dl, a);
    }

    function test_pendingOperation_survivesApproverKeyChanges() public {
        bytes memory payload = _allow(fakeTreasury, true, 500e6);
        _schedule(payload, SALT);
        (bytes32 nx, bytes32 ny) = _pk(NEWKEY);
        (bytes32 ox, bytes32 oy) = _pk(CFO);
        _two(CEO, BACKUP, address(ap), abi.encodeCall(IPasskeyApprover.replaceKey, (ox, oy, nx, ny)));
        vm.warp(block.timestamp + DELAY);
        _exec(payload, SALT); // the timelock does not care who signed
        assertTrue(p.treasuryAllowed(fakeTreasury));
    }

    // ------------------------------------------------------------------ L. the alternative executor setting and the demo delay

    function test_variant_executorIsTheApprover_strangerCannotExecute() public {
        address[] memory proposers = new address[](1);
        proposers[0] = address(ap);
        address[] memory executors = new address[](1);
        executors[0] = address(ap);
        TimelockController strict = new TimelockController(DELAY, proposers, executors, address(0));
        assertFalse(strict.hasRole(strict.EXECUTOR_ROLE(), address(0)));
        assertTrue(strict.hasRole(strict.EXECUTOR_ROLE(), address(ap)));
        bytes32 executorRole = strict.EXECUTOR_ROLE();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, executorRole));
        strict.execute(address(p), 0, "", bytes32(0), SALT);
    }

    function test_demoDelay_120seconds_isEnough_forALiveDemo() public {
        address[] memory proposers = new address[](1);
        proposers[0] = address(ap);
        address[] memory executors = new address[](1);
        TimelockController demo = new TimelockController(120, proposers, executors, address(0));
        assertEq(demo.getMinDelay(), 120);
        // the pool is owned by the production timelock; this only pins that a 120 s timelock constructs and schedules
        _two(CFO, CEO, address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(demo), true)));
        bytes memory sched = abi.encodeCall(
            TimelockController.schedule, (address(p), 0, _allow(fakeTreasury, true, 1e6), bytes32(0), SALT, 120)
        );
        _two(CFO, CEO, address(demo), sched);
        bytes32 id = demo.hashOperation(address(p), 0, _allow(fakeTreasury, true, 1e6), bytes32(0), SALT);
        vm.warp(block.timestamp + 120);
        assertTrue(demo.isOperationReady(id));
    }
}
