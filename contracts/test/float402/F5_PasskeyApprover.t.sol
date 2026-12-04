// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {IPasskeyApprover} from "../../src/float402/IPasskeyApprover.sol";
import {PasskeyApprover} from "../../src/float402/PasskeyApprover.sol";

/// @notice Test-only target that reverts with arguments or with nothing: pins byte-for-byte revert bubbling.
contract F5RevertingTarget {
    error Boom(uint256 code, string why);

    function boom() external pure {
        revert Boom(42, "vendor list frozen");
    }

    function silent() external pure {
        revert();
    }
}

/// @notice Float402 · card F-05 · catalog F4. Test-first (written by the chief before the code).
///         Story: the CFO administers the treasury with a passkey. `PasskeyApprover` owns `Float402Treasury`; raising a budget,
///         adding a vendor, releasing a brake, resuming payments or withdrawing needs a WebAuthn (P-256) assertion over
///         keccak256(chainid, approver, nonce, target, keccak256(data), deadline). Anyone may relay it (the browser, a keeper,
///         a stranger): only the passkey is authority. The assertion shape is the one G2-09 pinned for `PasskeyPolicyGovernor`
///         (browser-identical clientDataJSON, base64url challenge, low-s). P-256 signatures come from forge's `vm.signP256`;
///         OpenZeppelin `P256.verify` uses the 0x100 precompile on Fuji and its Solidity fallback here.
///         Real `Float402Treasury` (F-01) with the same mocks as F1_TreasuryTest.
contract F5_PasskeyApproverTest is Test {
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551; // P-256 group order
    uint256 constant PASSKEY = 0xCF0; // the CFO's passkey (P-256 test key)
    uint256 constant NEW_PASSKEY = 0xCF0CF0;
    uint256 constant STRANGER_KEY = 0xB0B;
    uint256 constant AGENT_KEY = 0xA6E47;
    uint128 constant DAILY = 200e6;
    uint128 constant HOURLY = 50e6;
    uint128 constant PER_RECEIPT = 10e6;
    uint256 constant DAY0 = 20_000 days;
    string constant ORIGIN = "https://float402.app";

    MockERC20 usdc;
    TestVault vault;
    MockAggregator feed;
    Float402Treasury t;
    PasskeyApprover ap;

    address deployer = makeAddr("deployerEoa"); // owned the treasury until the passkey handover
    address operator = makeAddr("keeper");
    address sentinelAddr = makeAddr("jev");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor");
    address vendor2 = makeAddr("vendor2");
    address relayer = makeAddr("anyRelayer");
    address stranger = makeAddr("stranger");
    address agent;
    bytes32 qx;
    bytes32 qy;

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
        t.setAgent(agent, IFloat402Treasury.AgentConfig(DAILY, HOURLY, PER_RECEIPT, 7));
        t.setVendor(vendor, true);
        t.setAgentVendor(agent, vendor, true);
        t.setRoles(operator, sentinelAddr);
        t.setPriceGate(address(feed), 200, 1 days);
        vm.stopPrank();

        (uint256 x, uint256 y) = vm.publicKeyP256(PASSKEY);
        qx = bytes32(x);
        qy = bytes32(y);
        ap = new PasskeyApprover(qx, qy, address(t));
        vm.prank(deployer);
        t.transferOwnership(address(ap)); // the handover: from now on only the CFO's passkey administers the treasury
    }

    // ---- helpers (the challenge is computed here from the spec formula, independent of `actionHash`)

    function _challenge(address target, bytes memory data, uint256 deadline, uint256 n)
        internal
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(block.chainid, address(ap), n, target, keccak256(data), deadline));
    }

    /// a WebAuthn assertion exactly as a browser passkey produces it (same shape as the G2-09 tests)
    function _auth(uint256 key, bytes32 challenge, bytes1 flags)
        internal
        pure
        returns (IPasskeyApprover.WebAuthnAuth memory a)
    {
        a.authenticatorData = abi.encodePacked(sha256(bytes("float402.app")), flags, uint32(1));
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
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s)); // low-s, as OZ P256 requires
        a.r = r;
        a.s = s;
    }

    /// user present + user verified (0x05), signed for the approver's current nonce
    function _signed(uint256 key, address target, bytes memory data, uint256 deadline)
        internal
        view
        returns (IPasskeyApprover.WebAuthnAuth memory)
    {
        return _auth(key, _challenge(target, data, deadline, ap.nonce()), 0x05);
    }

    function _deadline() internal view returns (uint256) {
        return block.timestamp + 10 minutes;
    }

    function _exec(address target, bytes memory data) internal returns (bytes memory) {
        return _execWith(PASSKEY, target, data);
    }

    function _execWith(uint256 key, address target, bytes memory data) internal returns (bytes memory) {
        uint256 deadline = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(key, target, data, deadline);
        vm.prank(relayer);
        return ap.execute(target, data, deadline, a);
    }

    function _setVendor2() internal view returns (bytes memory) {
        return abi.encodeCall(IFloat402Treasury.setVendor, (vendor2, true));
    }

    function _redeem(uint256 cumulative) internal returns (uint256) {
        IFloat402Treasury.Receipt memory r = IFloat402Treasury.Receipt(
            agent, vendor, cumulative, keccak256(abi.encode(cumulative)), uint64(block.timestamp + 1 hours)
        );
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, t.hashReceipt(r));
        vm.prank(vendor);
        return t.redeem(r, abi.encodePacked(rr, s, v));
    }

    // ---- wiring

    function test_constructor_wiring() public view {
        (bytes32 x, bytes32 y) = ap.publicKey();
        assertEq(x, qx);
        assertEq(y, qy);
        assertEq(ap.nonce(), 0);
        assertTrue(ap.isTargetAllowed(address(t)), "initial target (the treasury) allowed");
        assertTrue(ap.isTargetAllowed(address(ap)), "self always allowed");
        assertFalse(ap.isTargetAllowed(address(usdc)));
        assertFalse(ap.isTargetAllowed(address(0)));
        assertEq(t.owner(), address(ap), "the approver owns the treasury");
    }

    function test_constructor_events() public {
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectEmit(false, false, false, true, predicted);
        emit IPasskeyApprover.PublicKeySet(qx, qy);
        vm.expectEmit(true, false, false, true, predicted);
        emit IPasskeyApprover.TargetAllowedSet(address(t), true);
        new PasskeyApprover(qx, qy, address(t));

        vm.recordLogs();
        PasskeyApprover none = new PasskeyApprover(qx, qy, address(0));
        assertEq(vm.getRecordedLogs().length, 1, "zero initial target: only PublicKeySet");
        assertFalse(none.isTargetAllowed(address(0)));
        assertTrue(none.isTargetAllowed(address(none)));
    }

    function test_constructor_invalidKey_reverts() public {
        vm.expectRevert(IPasskeyApprover.InvalidKey.selector);
        new PasskeyApprover(bytes32(0), bytes32(0), address(t));
        vm.expectRevert(IPasskeyApprover.InvalidKey.selector);
        new PasskeyApprover(qx, bytes32(uint256(qy) ^ 1), address(t)); // off the curve
    }

    // ---- the CFO's passkey administers the real treasury

    function test_execute_setAgent_raisesBudget() public {
        IFloat402Treasury.AgentConfig memory cfg = IFloat402Treasury.AgentConfig(400e6, 80e6, 20e6, 7);
        _exec(address(t), abi.encodeCall(IFloat402Treasury.setAgent, (agent, cfg)));
        IFloat402Treasury.AgentConfig memory got = t.agentConfig(agent);
        assertEq(got.dailyLimit, 400e6);
        assertEq(got.hourlyLimit, 80e6);
        assertEq(got.perReceiptMax, 20e6);
        assertEq(t.floatTarget(), 400e6);
        assertEq(ap.nonce(), 1);
    }

    function test_execute_addVendor_twoActionsInSequence() public {
        assertFalse(t.isVendorAllowed(agent, vendor2));
        _exec(address(t), _setVendor2());
        _exec(address(t), abi.encodeCall(IFloat402Treasury.setAgentVendor, (agent, vendor2, true)));
        assertTrue(t.isVendorAllowed(agent, vendor2));
        assertEq(ap.nonce(), 2);
    }

    function test_execute_unbrake_afterVelocityBrake() public {
        uint256 cumulative;
        for (uint256 i; i < 5; i++) {
            cumulative += PER_RECEIPT;
            _redeem(cumulative); // 5 x 10 USDC = exactly the hourly limit
        }
        cumulative += PER_RECEIPT;
        assertEq(_redeem(cumulative), 0, "spend gate: over the hourly limit pays nothing");
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Velocity));

        _exec(address(t), abi.encodeCall(IFloat402Treasury.unbrake, (agent))); // the CFO reviewed and releases
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));

        vm.warp(block.timestamp + 1 hours);
        assertEq(_redeem(cumulative), PER_RECEIPT, "next hour: the kept receipt pays");
    }

    function test_targetRevert_keepsAuthorization_resumeLater() public {
        feed.set(95e6, block.timestamp); // USDC at 0.95: 500 bps off the peg > 200
        assertTrue(t.pokePriceGate());
        bytes memory data = abi.encodeCall(IFloat402Treasury.resumePayments, ());
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(t), data, dl);

        vm.expectRevert(IFloat402Treasury.GateStillFailing.selector);
        ap.execute(address(t), data, dl, a);
        assertEq(ap.nonce(), 0, "a reverted call does not consume the nonce");
        assertTrue(t.paymentsPaused());

        feed.set(1e8, block.timestamp); // peg restored
        vm.prank(relayer);
        ap.execute(address(t), data, dl, a); // the same authorization, still before its deadline
        assertFalse(t.paymentsPaused());
        assertEq(ap.nonce(), 1);
    }

    function test_execute_ownerWithdraw_movesMoney() public {
        _exec(address(t), abi.encodeCall(IFloat402Treasury.ownerWithdraw, (company, 1_000e6)));
        assertEq(usdc.balanceOf(company), 1_000e6);
        assertEq(t.floatBalance(), 9_000e6);
    }

    function test_execute_handback_treasuryToEoa() public {
        _exec(address(t), abi.encodeCall(IFloat402Treasury.transferOwnership, (deployer)));
        assertEq(t.owner(), deployer, "the passkey can hand the treasury back (undo of the handover)");
        vm.prank(deployer);
        t.setVendor(vendor2, true);
    }

    function test_execute_nonceAdvancedBeforeCall_andReturnsResult() public {
        bytes memory result = _exec(address(ap), abi.encodeCall(IPasskeyApprover.nonce, ()));
        assertEq(abi.decode(result, (uint256)), 1, "the target already sees the consumed nonce (no re-entrant replay)");
        result = _exec(address(t), abi.encodeCall(IFloat402Treasury.isVendorAllowed, (agent, vendor)));
        assertTrue(abi.decode(result, (bool)), "the target's return data comes back unchanged");
        assertEq(ap.nonce(), 2);
    }

    function test_execute_emitsExecuted_afterTargetEvents() public {
        IFloat402Treasury.AgentConfig memory cfg = IFloat402Treasury.AgentConfig(400e6, 80e6, 20e6, 7);
        bytes memory data = abi.encodeCall(IFloat402Treasury.setAgent, (agent, cfg));
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(t), data, dl);
        vm.expectEmit(true, false, false, true, address(t));
        emit IFloat402Treasury.AgentSet(agent, 400e6, 80e6, 20e6, 7);
        vm.expectEmit(true, true, false, true, address(ap));
        emit IPasskeyApprover.Executed(0, address(t), IFloat402Treasury.setAgent.selector);
        ap.execute(address(t), data, dl, a);
    }

    // ---- the passkey is the only authority

    function test_deployerEoa_cannotAdminTreasuryAnymore() public {
        vm.startPrank(deployer);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(1_000e6, 1_000e6, 1_000e6, 7));
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.setVendor(vendor2, true);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.unbrake(agent);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.ownerWithdraw(deployer, 1e6);
        vm.expectRevert(IFloat402Treasury.NotOwner.selector);
        t.transferOwnership(deployer);
        vm.stopPrank();
    }

    function testFuzz_execute_anyRelayer(address anyone) public {
        bytes memory data = _setVendor2();
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(t), data, dl);
        vm.prank(anyone);
        ap.execute(address(t), data, dl, a);
        assertEq(ap.nonce(), 1);
    }

    function test_replay_reverts() public {
        bytes memory data = _setVendor2();
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(t), data, dl);
        ap.execute(address(t), data, dl, a);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), data, dl, a); // nonce moved: the old challenge no longer matches
    }

    function test_wrongKey_reverts() public {
        bytes memory data = _setVendor2();
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(STRANGER_KEY, address(t), data, dl);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), data, dl, a);
    }

    function test_tamperedDataTargetOrDeadline_reverts() public {
        bytes memory data = _setVendor2();
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(t), data, dl);
        bytes memory evil = abi.encodeCall(IFloat402Treasury.setVendor, (stranger, true));
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), evil, dl, a); // other data
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(ap), data, dl, a); // other target (self is allowed: the signature check refuses it)
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), data, dl + 1 days, a); // a longer window than the CFO signed
        ap.execute(address(t), data, dl, a); // the untampered original still works
        assertEq(ap.nonce(), 1);
    }

    function test_signatureOverAnotherChallenge_reverts() public {
        bytes memory data = _setVendor2();
        uint256 dl = _deadline();
        bytes32[3] memory wrong = [
            keccak256("something else"),
            keccak256(abi.encode(block.chainid + 1, address(ap), uint256(0), address(t), keccak256(data), dl)), // other chain
            _challenge(address(t), data, dl, 1) // a future nonce
        ];
        for (uint256 i; i < wrong.length; i++) {
            IPasskeyApprover.WebAuthnAuth memory a = _auth(PASSKEY, wrong[i], 0x05);
            vm.expectRevert(IPasskeyApprover.BadSignature.selector);
            ap.execute(address(t), data, dl, a);
        }
    }

    function test_otherApproverSameKey_reverts() public {
        PasskeyApprover ap2 = new PasskeyApprover(qx, qy, address(t));
        bytes memory data = _setVendor2();
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(t), data, dl); // for `ap`, nonce 0
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap2.execute(address(t), data, dl, a); // same key, same nonce, other approver: the challenge binds the contract
    }

    function test_deadline_inclusive_thenExpired() public {
        bytes memory data = _setVendor2();
        uint256 dl = block.timestamp + 60;
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(t), data, dl);
        vm.warp(dl + 1);
        vm.expectRevert(IPasskeyApprover.Expired.selector);
        ap.execute(address(t), data, dl, a);
        vm.warp(dl); // the deadline second itself is still valid
        ap.execute(address(t), data, dl, a);
        assertEq(ap.nonce(), 1);
    }

    function test_targetNotAllowed_reverts() public {
        bytes memory data = abi.encodeCall(IERC20.transfer, (stranger, 1));
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(usdc), data, dl); // a valid passkey signature ...
        vm.expectRevert(IPasskeyApprover.TargetNotAllowed.selector);
        ap.execute(address(usdc), data, dl, a); // ... is still refused for a target outside the allow-list
    }

    function test_checkOrder_deadline_target_signature() public {
        bytes memory data = abi.encodeCall(IERC20.transfer, (stranger, 1));
        uint256 dl = block.timestamp + 60;
        IPasskeyApprover.WebAuthnAuth memory bad = _auth(STRANGER_KEY, keccak256("nothing"), 0x05);
        vm.warp(dl + 1);
        vm.expectRevert(IPasskeyApprover.Expired.selector);
        ap.execute(address(usdc), data, dl, bad); // expired + target not allowed + bad signature -> Expired
        vm.warp(dl);
        vm.expectRevert(IPasskeyApprover.TargetNotAllowed.selector);
        ap.execute(address(usdc), data, dl, bad); // target not allowed + bad signature -> TargetNotAllowed
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), data, dl, bad); // allowed target + bad signature -> BadSignature
    }

    function test_flags_requireUserPresentAndVerified() public {
        bytes memory data = _setVendor2();
        uint256 dl = _deadline();
        bytes32 c = _challenge(address(t), data, dl, 0);
        IPasskeyApprover.WebAuthnAuth memory noUp = _auth(PASSKEY, c, 0x04);
        IPasskeyApprover.WebAuthnAuth memory noUv = _auth(PASSKEY, c, 0x01);
        IPasskeyApprover.WebAuthnAuth memory synced = _auth(PASSKEY, c, 0x1D); // UP + UV + backup-eligible + backed-up
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), data, dl, noUp);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), data, dl, noUv);
        ap.execute(address(t), data, dl, synced); // extra flag bits (a synced passkey) are fine
        assertEq(ap.nonce(), 1);
    }

    function test_malformedOrMalleableAuth_revertsBadSignature() public {
        bytes memory data = _setVendor2();
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth[5] memory bad;
        for (uint256 i; i < 5; i++) {
            bad[i] = _signed(PASSKEY, address(t), data, dl);
        }
        bad[0].authenticatorData = hex"05"; // shorter than 37 bytes: no out-of-bounds panic
        bad[1].typeIndex = 2; // does not point at "type":"webauthn.get"
        bad[2].challengeIndex = type(uint256).max; // out of range: a mismatch, not an overflow panic
        bad[3].typeIndex = type(uint256).max;
        bad[4].s = bytes32(N - uint256(bad[4].s)); // the high-s twin of a valid signature
        for (uint256 i; i < 5; i++) {
            vm.expectRevert(IPasskeyApprover.BadSignature.selector);
            ap.execute(address(t), data, dl, bad[i]);
        }
        IPasskeyApprover.WebAuthnAuth memory good = _signed(PASSKEY, address(t), data, dl);
        ap.execute(address(t), data, dl, good);
        assertEq(ap.nonce(), 1);
    }

    // ---- the target's revert comes back unchanged

    function test_targetRevert_bubblesTreasuryError() public {
        IFloat402Treasury.AgentConfig memory cfg = IFloat402Treasury.AgentConfig(100e6, 50e6, 0, 7); // perReceiptMax 0
        bytes memory data = abi.encodeCall(IFloat402Treasury.setAgent, (agent, cfg));
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(t), data, dl);
        vm.expectRevert(IFloat402Treasury.InvalidConfig.selector);
        ap.execute(address(t), data, dl, a);
        assertEq(ap.nonce(), 0);
    }

    function test_targetRevert_bubblesErrorDataByteForByte() public {
        F5RevertingTarget rt = new F5RevertingTarget();
        _exec(address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(rt), true)));

        bytes memory data = abi.encodeCall(F5RevertingTarget.boom, ());
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(rt), data, dl);
        vm.expectRevert(
            abi.encodeWithSelector(F5RevertingTarget.Boom.selector, uint256(42), string("vendor list frozen"))
        );
        ap.execute(address(rt), data, dl, a);

        data = abi.encodeCall(F5RevertingTarget.silent, ());
        a = _signed(PASSKEY, address(rt), data, dl);
        (bool ok, bytes memory ret) =
            address(ap).call(abi.encodeCall(IPasskeyApprover.execute, (address(rt), data, dl, a)));
        assertFalse(ok);
        assertEq(ret.length, 0, "an empty revert stays empty (no wrapper error)");
        assertEq(ap.nonce(), 1, "only the setTargetAllowed action consumed a nonce");
    }

    // ---- self-administration (only through execute(address(this), ...))

    function test_selfOnly_directCalls_revertNotSelf() public {
        vm.prank(stranger);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.setTargetAllowed(address(usdc), true);
        vm.prank(deployer);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.rotateKey(qx, qy);
        vm.prank(address(t)); // not even the treasury it administers
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.setTargetAllowed(stranger, true);
        assertFalse(ap.isTargetAllowed(address(usdc)));
        assertFalse(ap.isTargetAllowed(stranger));
    }

    function test_setTargetAllowed_viaSelfExecute_revokeAndRestore() public {
        bytes memory revoke = abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(t), false));
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(ap), revoke, dl);
        vm.expectEmit(true, false, false, true, address(ap));
        emit IPasskeyApprover.TargetAllowedSet(address(t), false);
        vm.expectEmit(true, true, false, true, address(ap));
        emit IPasskeyApprover.Executed(0, address(ap), IPasskeyApprover.setTargetAllowed.selector);
        ap.execute(address(ap), revoke, dl, a);
        assertFalse(ap.isTargetAllowed(address(t)));

        bytes memory data = _setVendor2();
        a = _signed(PASSKEY, address(t), data, dl);
        vm.expectRevert(IPasskeyApprover.TargetNotAllowed.selector);
        ap.execute(address(t), data, dl, a);

        // self stays allowed, so the passkey can always restore it
        _exec(address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(t), true)));
        assertTrue(ap.isTargetAllowed(address(t)));
        _exec(address(t), data);
        assertEq(ap.nonce(), 3);
    }

    function test_self_alwaysAllowed_and_shortDataSelectorIsZero() public {
        _exec(address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(ap), false)));
        assertTrue(ap.isTargetAllowed(address(ap)), "self can never be locked out");
        _exec(address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (stranger, true)));
        assertTrue(ap.isTargetAllowed(stranger));

        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, stranger, "", dl);
        vm.expectEmit(true, true, false, true, address(ap));
        emit IPasskeyApprover.Executed(2, stranger, bytes4(0));
        ap.execute(stranger, "", dl, a); // a plain call to an EOA: data shorter than 4 bytes -> selector 0
    }

    function test_rotateKey_viaSelfExecute_oldKeyFails_newKeyWorks() public {
        (uint256 x, uint256 y) = vm.publicKeyP256(NEW_PASSKEY);
        bytes memory rot = abi.encodeCall(IPasskeyApprover.rotateKey, (bytes32(x), bytes32(y)));
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(ap), rot, dl);
        vm.expectEmit(false, false, false, true, address(ap));
        emit IPasskeyApprover.PublicKeySet(bytes32(x), bytes32(y));
        ap.execute(address(ap), rot, dl, a);
        (bytes32 nx, bytes32 ny) = ap.publicKey();
        assertEq(nx, bytes32(x));
        assertEq(ny, bytes32(y));
        assertEq(ap.nonce(), 1);

        IFloat402Treasury.AgentConfig memory cfg = IFloat402Treasury.AgentConfig(300e6, 50e6, 10e6, 7);
        bytes memory data = abi.encodeCall(IFloat402Treasury.setAgent, (agent, cfg));
        IPasskeyApprover.WebAuthnAuth memory old = _signed(PASSKEY, address(t), data, dl);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), data, dl, old);
        IPasskeyApprover.WebAuthnAuth memory fresh = _signed(NEW_PASSKEY, address(t), data, dl);
        ap.execute(address(t), data, dl, fresh);
        assertEq(t.agentConfig(agent).dailyLimit, 300e6);
    }

    function test_rotateKey_invalidKey_bubblesAndKeepsOldKey() public {
        bytes memory rot = abi.encodeCall(IPasskeyApprover.rotateKey, (bytes32(0), bytes32(0)));
        uint256 dl = _deadline();
        IPasskeyApprover.WebAuthnAuth memory a = _signed(PASSKEY, address(ap), rot, dl);
        vm.expectRevert(IPasskeyApprover.InvalidKey.selector);
        ap.execute(address(ap), rot, dl, a);
        (bytes32 x, bytes32 y) = ap.publicKey();
        assertEq(x, qx);
        assertEq(y, qy);
        assertEq(ap.nonce(), 0);
        _exec(address(t), _setVendor2()); // the old key still works
        assertEq(ap.nonce(), 1);
    }

    function test_actionHash_matchesFormula() public view {
        bytes memory data = _setVendor2();
        assertEq(
            ap.actionHash(address(t), data, 1234, 7),
            keccak256(abi.encode(block.chainid, address(ap), uint256(7), address(t), keccak256(data), uint256(1234)))
        );
    }
}
