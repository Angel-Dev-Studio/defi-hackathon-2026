// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {MockAggregator, TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Treasury} from "../../src/float402/IFloat402Treasury.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";
import {IPasskeyApprover} from "../../src/float402/IPasskeyApprover.sol";
import {PasskeyApprover} from "../../src/float402/PasskeyApprover.sol";

/// @notice Test-only generic target. Records who called it and with what value; if the approver ever used delegatecall, `self`
///         would be the approver and `value` would overwrite the approver's storage slot 0.
contract K4Probe {
    uint256 public value;
    address public lastSender;
    uint256 public lastValue;
    address public self;

    function set(uint256 v) external payable {
        value = v;
        lastSender = msg.sender;
        lastValue = msg.value;
        self = address(this);
    }
}

/// @notice Float402 · card K-03 · test-first (written before the code). The approver becomes M-of-N.
///         Story: one CFO passkey controlled the treasury (lose it = no recovery, steal it = drain the free assets). Now the
///         company registers three passkeys (CFO, CEO, backup). OPERATIONAL actions (lift a brake, set an agent's limits) need
///         one key so the live demo runs with one passkey; CRITICAL actions (keys, thresholds, allow-list, owner withdraw,
///         ownership, vendors/routes, timelock calls) need two. The class is derived on-chain from (target, selector); the
///         caller cannot choose it. Each key approves in its own transaction; the approval that reaches the threshold runs the
///         call. A lost key is replaced by the other two; a stolen key alone cannot do anything critical.
///         Signatures come from forge's `vm.signP256` exactly as in F5; the assertion shape is unchanged.
contract K4_MultiPasskeyTest is Test {
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551; // P-256 group order
    uint256 constant CFO = 0xCF0;
    uint256 constant CEO = 0xCE0;
    uint256 constant BACKUP = 0xBAC;
    uint256 constant NEWKEY = 0xCF0CF0;
    uint256 constant STRANGER = 0xB0B;
    uint256 constant AGENT_KEY = 0xA6E47;
    uint256 constant DAY0 = 20_000 days;
    string constant ORIGIN = "https://float402.app";

    MockERC20 usdc;
    TestVault vault;
    MockAggregator feed;
    Float402Treasury t;
    PasskeyApprover ap;
    K4Probe probe;

    address deployer = makeAddr("deployerEoa");
    address sentinelAddr = makeAddr("jev");
    address company = makeAddr("company");
    address vendor = makeAddr("vendor");
    address vendor2 = makeAddr("vendor2");
    address attacker = makeAddr("attacker");
    address relayer = makeAddr("anyRelayer");
    address agent;

    function setUp() public {
        vm.warp(DAY0 + 1 hours);
        agent = vm.addr(AGENT_KEY);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        vault = new TestVault(usdc);
        feed = new MockAggregator(8, 1e8);
        t = new Float402Treasury(address(usdc), address(vault), deployer);
        probe = new K4Probe();

        usdc.mint(company, 10_000e6);
        vm.startPrank(company);
        usdc.approve(address(t), type(uint256).max);
        t.fund(10_000e6);
        vm.stopPrank();

        vm.startPrank(deployer);
        t.setAgent(agent, IFloat402Treasury.AgentConfig(200e6, 50e6, 10e6, 7));
        t.setVendor(vendor, true);
        t.setAgentVendor(agent, vendor, true);
        t.setRoles(makeAddr("keeper"), sentinelAddr);
        t.setPriceGate(address(feed), 200, 1 days);
        vm.stopPrank();

        (bytes32 x, bytes32 y) = _pk(CFO);
        ap = new PasskeyApprover(x, y, address(t));
        vm.prank(deployer);
        t.transferOwnership(address(ap));
    }

    // ------------------------------------------------------------------ helpers

    function _pk(uint256 key) internal view returns (bytes32, bytes32) {
        (uint256 x, uint256 y) = vm.publicKeyP256(key);
        return (bytes32(x), bytes32(y));
    }

    function _challenge(address target, bytes memory data, uint256 deadline, uint256 n) internal view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(ap), n, target, keccak256(data), deadline));
    }

    /// a WebAuthn assertion exactly as a browser passkey produces it
    function _authFull(uint256 key, bytes32 challenge, bytes1 flags, uint32 counter)
        internal
        pure
        returns (IPasskeyApprover.WebAuthnAuth memory a)
    {
        a.authenticatorData = abi.encodePacked(sha256(bytes("float402.app")), flags, counter);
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

    /// user present + user verified (0x05), signed for the approver's CURRENT nonce
    function _sign(uint256 key, address target, bytes memory data, uint256 dl)
        internal
        view
        returns (IPasskeyApprover.WebAuthnAuth memory)
    {
        return _authFull(key, _challenge(target, data, dl, ap.nonce()), 0x05, 1);
    }

    function _dl() internal view returns (uint256) {
        return block.timestamp + 10 minutes;
    }

    function _hash(address target, bytes memory data, uint256 dl) internal view returns (bytes32) {
        return _challenge(target, data, dl, ap.nonce());
    }

    function _count(address target, bytes memory data, uint256 dl) internal view returns (uint256) {
        return ap.approvalCount(_hash(target, data, dl));
    }

    /// one key submits its own assertion, signed now, with a fresh deadline
    function _one(uint256 key, address target, bytes memory data) internal returns (bytes memory) {
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(key, target, data, dl);
        return ap.execute(target, data, dl, a);
    }

    /// two keys approve the same action at the same nonce, in two transactions (the second one runs it)
    function _two(uint256 k1, uint256 k2, address target, bytes memory data) internal {
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a1 = _sign(k1, target, data, dl);
        IPasskeyApprover.WebAuthnAuth memory a2 = _sign(k2, target, data, dl);
        ap.execute(target, data, dl, a1);
        ap.execute(target, data, dl, a2);
    }

    /// sign first, then expect the revert (the nonce read must not consume the expectation)
    function _fail(bytes4 err, uint256 key, address target, bytes memory data, uint256 dl) internal {
        IPasskeyApprover.WebAuthnAuth memory a = _sign(key, target, data, dl);
        vm.expectRevert(err);
        ap.execute(target, data, dl, a);
    }

    /// the company's setup, done while the approver is still 1-of-1 (CFO alone), thresholds last
    function _multi(uint256 op, uint256 crit) internal {
        (bytes32 x2, bytes32 y2) = _pk(CEO);
        (bytes32 x3, bytes32 y3) = _pk(BACKUP);
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (x2, y2)));
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (x3, y3)));
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setOperational, (address(t), IFloat402Treasury.unbrake.selector, true)));
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setOperational, (address(t), IFloat402Treasury.setAgent.selector, true)));
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setThresholds, (op, crit)));
    }

    /// expects an `ApprovalRecorded` event from the approver next (any fields): vm.expectEmit is strictly ordered
    function _expApproval() internal {
        vm.expectEmit(false, false, false, false, address(ap));
        emit IPasskeyApprover.ApprovalRecorded(bytes32(0), bytes32(0), bytes32(0), 0, 0, IPasskeyApprover.ActionClass.Critical);
    }

    function _brake() internal {
        vm.prank(sentinelAddr);
        t.brake(agent);
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel));
    }

    function _withdrawData(address to, uint256 amt) internal pure returns (bytes memory) {
        return abi.encodeCall(IFloat402Treasury.ownerWithdraw, (to, amt));
    }

    function _unbrakeData() internal view returns (bytes memory) {
        return abi.encodeCall(IFloat402Treasury.unbrake, (agent));
    }

    // ------------------------------------------------------------------ A. the 1-of-1 start and the self-administration

    function test_start_isOneOfOne_everythingCritical_behavesLikeToday() public {
        assertEq(ap.keyCount(), 1);
        assertEq(ap.opThreshold(), 1);
        assertEq(ap.critThreshold(), 1);
        assertEq(ap.MAX_KEYS(), 5);
        (bytes32 x, bytes32 y) = _pk(CFO);
        assertTrue(ap.isKey(x, y));
        (bytes32 kx, bytes32 ky) = ap.keyAt(0);
        assertEq(kx, x);
        assertEq(ky, y);
        (kx, ky) = ap.publicKey();
        assertEq(kx, x);
        // nothing is flagged operational at the start: even unbrake is critical
        assertEq(uint8(ap.classOf(address(t), _unbrakeData())), uint8(IPasskeyApprover.ActionClass.Critical));
        // one key runs a critical action alone, and the nonce moves like before
        uint256 before_ = usdc.balanceOf(company);
        _one(CFO, address(t), _withdrawData(company, 100e6));
        assertEq(usdc.balanceOf(company), before_ + 100e6);
        assertEq(ap.nonce(), 1);
    }

    function test_selfAdmin_directCalls_revertNotSelf() public {
        (bytes32 x, bytes32 y) = _pk(CEO);
        vm.startPrank(attacker);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.addKey(x, y);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.removeKey(x, y);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.replaceKey(x, y, x, y);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.rotateKey(x, y);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.setThresholds(1, 1);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.setOperational(address(t), IFloat402Treasury.unbrake.selector, true);
        vm.expectRevert(IPasskeyApprover.NotSelf.selector);
        ap.setTargetAllowed(attacker, true);
        vm.stopPrank();
    }

    function test_setup_viaExecute_emitsEvents_andStoresState() public {
        (bytes32 x, bytes32 y) = _pk(CEO);
        bytes4 sel = IFloat402Treasury.unbrake.selector;

        _expApproval();
        vm.expectEmit(false, false, false, true, address(ap));
        emit IPasskeyApprover.PublicKeySet(x, y);
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (x, y)));
        assertEq(ap.keyCount(), 2);
        assertTrue(ap.isKey(x, y));

        _expApproval();
        vm.expectEmit(true, true, false, true, address(ap));
        emit IPasskeyApprover.OperationalSet(address(t), sel, true);
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setOperational, (address(t), sel, true)));
        assertTrue(ap.isOperational(address(t), sel));
        assertFalse(ap.isOperational(address(probe), sel), "flags are per target");

        _expApproval();
        vm.expectEmit(false, false, false, true, address(ap));
        emit IPasskeyApprover.ThresholdsSet(1, 2);
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.setThresholds, (1, 2)));
        assertEq(ap.opThreshold(), 1);
        assertEq(ap.critThreshold(), 2);

        bytes memory off = abi.encodeCall(IPasskeyApprover.setOperational, (address(t), sel, false));
        _one(CFO, address(ap), off);
        _expApproval();
        vm.expectEmit(true, true, false, true, address(ap));
        emit IPasskeyApprover.OperationalSet(address(t), sel, false);
        _one(CEO, address(ap), off);
        assertFalse(ap.isOperational(address(t), sel));
    }

    function test_addKey_rules() public {
        uint256 dl = _dl();
        bytes memory bad = abi.encodeCall(IPasskeyApprover.addKey, (bytes32(uint256(1)), bytes32(uint256(2))));
        _fail(IPasskeyApprover.InvalidKey.selector, CFO, address(ap), bad, dl);
        (bytes32 x, bytes32 y) = _pk(CFO);
        _fail(IPasskeyApprover.KeyAlreadyRegistered.selector, CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (x, y)), dl);
        // fill the five slots
        uint256[4] memory extra = [CEO, BACKUP, NEWKEY, STRANGER];
        for (uint256 i; i < extra.length; i++) {
            (bytes32 ex, bytes32 ey) = _pk(extra[i]);
            _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (ex, ey)));
        }
        assertEq(ap.keyCount(), 5);
        (bytes32 sx, bytes32 sy) = _pk(0xDEAD);
        _fail(IPasskeyApprover.TooManyKeys.selector, CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (sx, sy)), _dl());
        assertEq(ap.keyCount(), 5);
    }

    function test_setThresholds_rules() public {
        _multi(1, 2);
        uint256 dl = _dl();
        // every critical self action below needs two keys; the failing one reverts on the second approval
        bytes[4] memory bads = [
            abi.encodeCall(IPasskeyApprover.setThresholds, (0, 1)), // zero op
            abi.encodeCall(IPasskeyApprover.setThresholds, (3, 2)), // op above crit
            abi.encodeCall(IPasskeyApprover.setThresholds, (1, 4)), // crit above keyCount
            abi.encodeCall(IPasskeyApprover.setThresholds, (0, 0))
        ];
        for (uint256 i; i < bads.length; i++) {
            ap.execute(address(ap), bads[i], dl, _sign(CFO, address(ap), bads[i], dl));
            _fail(IPasskeyApprover.InvalidThreshold.selector, CEO, address(ap), bads[i], dl);
        }
        assertEq(ap.critThreshold(), 2);
        _two(CFO, CEO, address(ap), abi.encodeCall(IPasskeyApprover.setThresholds, (2, 3)));
        assertEq(ap.opThreshold(), 2);
        assertEq(ap.critThreshold(), 3);
    }

    function test_setThresholds_cannotExceedKeyCount_in_oneOfOne() public {
        _fail(IPasskeyApprover.InvalidThreshold.selector, CFO, address(ap), abi.encodeCall(IPasskeyApprover.setThresholds, (1, 2)), _dl());
    }

    function _removeData(uint256 key) internal view returns (bytes memory) {
        (bytes32 x, bytes32 y) = _pk(key);
        return abi.encodeCall(IPasskeyApprover.removeKey, (x, y));
    }

    function test_removeKey_rules_andRemovedKeyIsDead() public {
        _multi(1, 2);
        uint256 dl = _dl();
        bytes memory unknown = _removeData(STRANGER);
        ap.execute(address(ap), unknown, dl, _sign(CFO, address(ap), unknown, dl));
        _fail(IPasskeyApprover.UnknownKey.selector, CEO, address(ap), unknown, dl);

        (bytes32 x1, bytes32 y1) = _pk(CFO);
        bytes memory rm = _removeData(CFO);
        _one(CEO, address(ap), rm);
        _expApproval();
        vm.expectEmit(false, false, false, true, address(ap));
        emit IPasskeyApprover.KeyRemoved(x1, y1);
        _one(BACKUP, address(ap), rm);
        assertEq(ap.keyCount(), 2);
        assertFalse(ap.isKey(x1, y1));
        // the removed key can no longer approve anything
        _fail(IPasskeyApprover.BadSignature.selector, CFO, address(t), _unbrakeData(), _dl());
        // a removal that would leave fewer keys than the critical threshold is refused
        bytes memory below = _removeData(CEO);
        dl = _dl();
        ap.execute(address(ap), below, dl, _sign(CEO, address(ap), below, dl));
        _fail(IPasskeyApprover.InvalidThreshold.selector, BACKUP, address(ap), below, dl);
        assertEq(ap.keyCount(), 2);
    }

    function test_replaceKey_rules() public {
        _multi(1, 2);
        (bytes32 cx, bytes32 cy) = _pk(CFO);
        (bytes32 nx, bytes32 ny) = _pk(NEWKEY);
        (bytes32 sx, bytes32 sy) = _pk(STRANGER);
        (bytes32 ex, bytes32 ey) = _pk(CEO);
        uint256 dl = _dl();
        bytes[4] memory bads = [
            abi.encodeCall(IPasskeyApprover.replaceKey, (sx, sy, nx, ny)), // old is not a key
            abi.encodeCall(IPasskeyApprover.replaceKey, (cx, cy, bytes32(uint256(1)), bytes32(uint256(2)))), // new is not a point
            abi.encodeCall(IPasskeyApprover.replaceKey, (cx, cy, ex, ey)), // new already registered
            abi.encodeCall(IPasskeyApprover.replaceKey, (cx, cy, cx, cy)) // replace with itself
        ];
        bytes4[4] memory errs = [
            IPasskeyApprover.UnknownKey.selector,
            IPasskeyApprover.InvalidKey.selector,
            IPasskeyApprover.KeyAlreadyRegistered.selector,
            IPasskeyApprover.KeyAlreadyRegistered.selector
        ];
        for (uint256 i; i < bads.length; i++) {
            ap.execute(address(ap), bads[i], dl, _sign(CFO, address(ap), bads[i], dl));
            _fail(errs[i], CEO, address(ap), bads[i], dl);
        }
        assertEq(ap.keyCount(), 3);
    }

    function test_replaceKey_worksWhenFull() public {
        uint256[4] memory extra = [CEO, BACKUP, NEWKEY, STRANGER];
        for (uint256 i; i < extra.length; i++) {
            (bytes32 ex, bytes32 ey) = _pk(extra[i]);
            _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (ex, ey)));
        }
        assertEq(ap.keyCount(), 5);
        (bytes32 cx, bytes32 cy) = _pk(CFO);
        (bytes32 nx, bytes32 ny) = _pk(0xDEAD);
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.replaceKey, (cx, cy, nx, ny)));
        assertEq(ap.keyCount(), 5);
        assertFalse(ap.isKey(cx, cy));
        assertTrue(ap.isKey(nx, ny));
    }

    function test_rotateKey_legacy_singleKeyOnly() public {
        // 1 key: the old single-passkey rotation still works
        (bytes32 nx, bytes32 ny) = _pk(NEWKEY);
        (bytes32 cx, bytes32 cy) = _pk(CFO);
        _one(CFO, address(ap), abi.encodeCall(IPasskeyApprover.rotateKey, (nx, ny)));
        assertEq(ap.keyCount(), 1);
        assertTrue(ap.isKey(nx, ny));
        assertFalse(ap.isKey(cx, cy));
        (bytes32 kx,) = ap.publicKey();
        assertEq(kx, nx);
        // 2 keys: use replaceKey instead
        (bytes32 ex, bytes32 ey) = _pk(CEO);
        _one(NEWKEY, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (ex, ey)));
        (bytes32 sx, bytes32 sy) = _pk(STRANGER);
        bytes memory rot = abi.encodeCall(IPasskeyApprover.rotateKey, (sx, sy));
        _fail(IPasskeyApprover.NotSingleKey.selector, NEWKEY, address(ap), rot, _dl());
    }

    function test_setOperational_rules_andClassFlip() public {
        _multi(1, 2);
        uint256 dl = _dl();
        bytes memory onSelf = abi.encodeCall(IPasskeyApprover.setOperational, (address(ap), IFloat402Treasury.unbrake.selector, true));
        bytes memory zeroSel = abi.encodeCall(IPasskeyApprover.setOperational, (address(t), bytes4(0), true));
        ap.execute(address(ap), onSelf, dl, _sign(CFO, address(ap), onSelf, dl));
        _fail(IPasskeyApprover.InvalidOperational.selector, CEO, address(ap), onSelf, dl);
        ap.execute(address(ap), zeroSel, dl, _sign(CFO, address(ap), zeroSel, dl));
        _fail(IPasskeyApprover.InvalidOperational.selector, CEO, address(ap), zeroSel, dl);
        assertEq(uint8(ap.classOf(address(ap), onSelf)), uint8(IPasskeyApprover.ActionClass.Critical));

        // unflag unbrake (a critical action): afterwards even lifting a brake needs two keys
        _two(CFO, CEO, address(ap), abi.encodeCall(IPasskeyApprover.setOperational, (address(t), IFloat402Treasury.unbrake.selector, false)));
        assertEq(uint8(ap.classOf(address(t), _unbrakeData())), uint8(IPasskeyApprover.ActionClass.Critical));
        _brake();
        _one(CEO, address(t), _unbrakeData());
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel), "one key no longer enough");
        _one(CFO, address(t), _unbrakeData()); // same action, second key: runs
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
    }

    // ------------------------------------------------------------------ B. thresholds, duplicates, replay, expiry

    function test_critical_firstApproval_isRecordedButNothingRuns() public {
        _multi(1, 2);
        uint256 n = ap.nonce();
        bytes memory d = _withdrawData(attacker, 500e6);
        uint256 dl = _dl();
        bytes32 h = _hash(address(t), d, dl);
        (bytes32 x, bytes32 y) = _pk(CFO);
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CFO, address(t), d, dl);

        vm.expectEmit(true, false, false, true, address(ap));
        emit IPasskeyApprover.ApprovalRecorded(h, x, y, 1, 2, IPasskeyApprover.ActionClass.Critical);
        bytes memory ret = ap.execute(address(t), d, dl, a);

        assertEq(ret.length, 0, "no call, no result");
        assertEq(usdc.balanceOf(attacker), 0);
        assertEq(ap.nonce(), n, "nonce untouched below threshold");
        assertEq(ap.approvalCount(h), 1);
        assertTrue(ap.hasApproved(h, x, y));
        (bytes32 ox, bytes32 oy) = _pk(CEO);
        assertFalse(ap.hasApproved(h, ox, oy));
    }

    function test_critical_secondApproval_runsTheCall() public {
        _multi(1, 2);
        uint256 n = ap.nonce();
        bytes memory d = _withdrawData(company, 500e6);
        uint256 dl = _dl();
        bytes32 h = _hash(address(t), d, dl);
        IPasskeyApprover.WebAuthnAuth memory a1 = _sign(CFO, address(t), d, dl);
        IPasskeyApprover.WebAuthnAuth memory a2 = _sign(CEO, address(t), d, dl);
        uint256 before_ = usdc.balanceOf(company);
        ap.execute(address(t), d, dl, a1);
        (bytes32 x, bytes32 y) = _pk(CEO);

        vm.expectEmit(true, false, false, true, address(ap));
        emit IPasskeyApprover.ApprovalRecorded(h, x, y, 2, 2, IPasskeyApprover.ActionClass.Critical);
        vm.expectEmit(true, true, false, true, address(ap));
        emit IPasskeyApprover.Executed(n, address(t), IFloat402Treasury.ownerWithdraw.selector);
        ap.execute(address(t), d, dl, a2);

        assertEq(usdc.balanceOf(company), before_ + 500e6);
        assertEq(ap.nonce(), n + 1);
    }

    /// forge-config: default.fuzz.runs = 12
    function testFuzz_critical_anyTwoDistinctKeys_runIt(uint8 a, uint8 b) public {
        _multi(1, 2);
        uint256[3] memory ks = [CFO, CEO, BACKUP];
        uint256 i = bound(a, 0, 2);
        uint256 j = (i + 1 + bound(b, 0, 1)) % 3;
        uint256 before_ = usdc.balanceOf(company);
        _two(ks[i], ks[j], address(t), _withdrawData(company, 1e6));
        assertEq(usdc.balanceOf(company), before_ + 1e6);
    }

    /// forge-config: default.fuzz.runs = 6
    function testFuzz_thresholdBoundary_mMinusOneNeverRuns(uint8 m_) public {
        uint256 m = bound(m_, 1, 3);
        _multi(1, m);
        uint256[3] memory ks = [CFO, CEO, BACKUP];
        bytes memory d = _withdrawData(company, 1e6);
        uint256 dl = _dl();
        uint256 before_ = usdc.balanceOf(company);
        for (uint256 k; k < m; k++) {
            IPasskeyApprover.WebAuthnAuth memory a = _sign(ks[k], address(t), d, dl);
            vm.prank(relayer);
            ap.execute(address(t), d, dl, a);
            if (k + 1 < m) assertEq(usdc.balanceOf(company), before_, "below threshold: nothing runs");
        }
        assertEq(usdc.balanceOf(company), before_ + 1e6, "threshold reached: it runs");
    }

    function test_critical_sameKeyTwice_isRefused_countStaysOne() public {
        _multi(1, 2);
        bytes memory d = _withdrawData(attacker, 500e6);
        uint256 dl = _dl();
        ap.execute(address(t), d, dl, _sign(CFO, address(t), d, dl));
        // the very same assertion again
        _fail(IPasskeyApprover.AlreadyApproved.selector, CFO, address(t), d, dl);
        // a fresh assertion of the same key (new signature counter) does not count twice either
        IPasskeyApprover.WebAuthnAuth memory again = _authFull(CFO, _hash(address(t), d, dl), 0x05, 2);
        vm.expectRevert(IPasskeyApprover.AlreadyApproved.selector);
        ap.execute(address(t), d, dl, again);
        assertEq(_count(address(t), d, dl), 1);
        assertEq(usdc.balanceOf(attacker), 0);
    }

    function test_critical_replayAfterExecution_badSignature() public {
        _multi(1, 2);
        bytes memory d = _withdrawData(company, 100e6);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a1 = _sign(CFO, address(t), d, dl);
        IPasskeyApprover.WebAuthnAuth memory a2 = _sign(CEO, address(t), d, dl);
        ap.execute(address(t), d, dl, a1);
        ap.execute(address(t), d, dl, a2);
        uint256 bal = usdc.balanceOf(company);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, a1);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, a2);
        assertEq(usdc.balanceOf(company), bal, "paid once");
    }

    function test_expiry_lateApprovalReverts_deadlineSecondIsInclusive_andDeadlinesDoNotMix() public {
        _multi(1, 2);
        bytes memory d = _withdrawData(company, 100e6);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a1 = _sign(CFO, address(t), d, dl);
        IPasskeyApprover.WebAuthnAuth memory a2 = _sign(CEO, address(t), d, dl);
        ap.execute(address(t), d, dl, a1);
        vm.warp(dl + 1);
        vm.expectRevert(IPasskeyApprover.Expired.selector);
        ap.execute(address(t), d, dl, a2);
        vm.warp(dl); // exactly the deadline is still valid
        uint256 before_ = usdc.balanceOf(company);
        ap.execute(address(t), d, dl, a2);
        assertEq(usdc.balanceOf(company), before_ + 100e6);

        // a different deadline is a different action: approvals do not carry over
        bytes memory d2 = _withdrawData(company, 7e6);
        uint256 dlA = block.timestamp + 5 minutes;
        uint256 dlB = block.timestamp + 6 minutes;
        ap.execute(address(t), d2, dlA, _sign(CFO, address(t), d2, dlA));
        ap.execute(address(t), d2, dlB, _sign(CEO, address(t), d2, dlB));
        assertEq(usdc.balanceOf(company), before_ + 100e6, "1 + 1 on different deadlines is not 2");
    }

    function test_approval_isBoundToTheExactPayload() public {
        _multi(1, 2);
        uint256 dl = _dl();
        bytes memory toCompany = _withdrawData(company, 100e6);
        bytes memory toAttacker = _withdrawData(attacker, 100e6);
        bytes memory bigger = _withdrawData(company, 101e6);
        ap.execute(address(t), toCompany, dl, _sign(CFO, address(t), toCompany, dl));
        ap.execute(address(t), toAttacker, dl, _sign(CEO, address(t), toAttacker, dl));
        ap.execute(address(t), bigger, dl, _sign(BACKUP, address(t), bigger, dl));
        assertEq(usdc.balanceOf(attacker), 0);
        assertEq(_count(address(t), toCompany, dl), 1);
        assertEq(_count(address(t), toAttacker, dl), 1);
        assertEq(_count(address(t), bigger, dl), 1);
        // an assertion for one payload cannot be presented for another
        IPasskeyApprover.WebAuthnAuth memory forCompany = _sign(CEO, address(t), toCompany, dl);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), toAttacker, dl, forCompany);
    }

    function test_unregisteredKey_isRejected_andNothingRecorded() public {
        _multi(1, 2);
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        _fail(IPasskeyApprover.BadSignature.selector, STRANGER, address(t), d, dl);
        assertEq(_count(address(t), d, dl), 0);
    }

    function test_assertionRules_stillHold_withManyKeys() public {
        _multi(1, 2);
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        bytes32 c = _hash(address(t), d, dl);
        // user-verified missing, user-present missing
        IPasskeyApprover.WebAuthnAuth memory noUv = _authFull(CEO, c, 0x01, 1);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, noUv);
        IPasskeyApprover.WebAuthnAuth memory noUp = _authFull(CEO, c, 0x04, 1);
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, noUp);
        // high-s (malleable) signature
        IPasskeyApprover.WebAuthnAuth memory hs = _authFull(CEO, c, 0x05, 1);
        hs.s = bytes32(N - uint256(hs.s));
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, hs);
        // wrong challenge index
        IPasskeyApprover.WebAuthnAuth memory wi = _authFull(CEO, c, 0x05, 1);
        wi.challengeIndex = 24;
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, wi);
        // short authenticatorData
        IPasskeyApprover.WebAuthnAuth memory sh = _authFull(CEO, c, 0x05, 1);
        sh.authenticatorData = hex"0102";
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), d, dl, sh);
        assertEq(_count(address(t), d, dl), 0);
    }

    function test_checkOrder_deadline_target_signature_stillHolds() public {
        _multi(1, 2);
        bytes memory d = abi.encodeCall(IERC20.transfer, (attacker, 1));
        IPasskeyApprover.WebAuthnAuth memory bad = _sign(STRANGER, address(usdc), d, 1);
        vm.expectRevert(IPasskeyApprover.Expired.selector);
        ap.execute(address(usdc), d, block.timestamp - 1, bad);
        vm.expectRevert(IPasskeyApprover.TargetNotAllowed.selector);
        ap.execute(address(usdc), d, _dl(), bad);
    }

    function test_pendingApprovals_dieWhenAnyCriticalActionRuns() public {
        _multi(1, 2);
        uint256 dl = _dl();
        bytes memory a = _withdrawData(company, 100e6);
        bytes memory b = abi.encodeCall(IFloat402Treasury.setVendor, (vendor2, true));
        IPasskeyApprover.WebAuthnAuth memory cfoA = _sign(CFO, address(t), a, dl);
        IPasskeyApprover.WebAuthnAuth memory ceoA = _sign(CEO, address(t), a, dl);
        ap.execute(address(t), a, dl, cfoA); // A: 1 of 2, pending

        _two(CEO, BACKUP, address(t), b); // B runs first (nonce moves)

        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), a, dl, ceoA); // CEO's old assertion for A is stale
        uint256 bal = usdc.balanceOf(company);
        // re-sign A at the new nonce: CFO's earlier approval does not count any more
        ap.execute(address(t), a, dl, _sign(CEO, address(t), a, dl));
        assertEq(usdc.balanceOf(company), bal, "CEO alone is 1 of 2");
        ap.execute(address(t), a, dl, _sign(CFO, address(t), a, dl));
        assertEq(usdc.balanceOf(company), bal + 100e6);
    }

    function test_removedKey_losesPendingApprovals_andReAddedKeyDoesNotGetThemBack() public {
        _multi(2, 2); // even operational actions need two keys here
        _brake();
        bytes memory x = _unbrakeData();
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory cfoX = _sign(CFO, address(t), x, dl);
        IPasskeyApprover.WebAuthnAuth memory ceoX = _sign(CEO, address(t), x, dl);
        bytes32 oldHash = _hash(address(t), x, dl);
        ap.execute(address(t), x, dl, cfoX); // CFO approves: 1 of 2
        assertEq(ap.approvalCount(oldHash), 1);

        (bytes32 cx, bytes32 cy) = _pk(CFO);
        _two(CEO, BACKUP, address(ap), abi.encodeCall(IPasskeyApprover.removeKey, (cx, cy)));
        // the old approval cannot be completed any more, and the removed key is dead
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), x, dl, ceoX);
        _fail(IPasskeyApprover.BadSignature.selector, CFO, address(t), x, dl);
        // the key comes back: its old approval does not come back with it
        _two(CEO, BACKUP, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (cx, cy)));
        assertEq(ap.keyCount(), 3);
        ap.execute(address(t), x, dl, _sign(CEO, address(t), x, dl));
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel), "CEO alone is 1 of 2");
        assertEq(_count(address(t), x, dl), 1);
        ap.execute(address(t), x, dl, _sign(BACKUP, address(t), x, dl));
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
    }

    // ------------------------------------------------------------------ C. operational actions (the one-passkey demo)

    function test_operational_oneKeyRunsIt_nonceDoesNotMove() public {
        _multi(1, 2);
        _brake();
        uint256 n = ap.nonce();
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        bytes32 h = _hash(address(t), d, dl);
        assertEq(uint8(ap.classOf(address(t), d)), uint8(IPasskeyApprover.ActionClass.Operational));
        (bytes32 x, bytes32 y) = _pk(CEO);
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CEO, address(t), d, dl);

        vm.expectEmit(true, false, false, true, address(ap));
        emit IPasskeyApprover.ApprovalRecorded(h, x, y, 1, 1, IPasskeyApprover.ActionClass.Operational);
        vm.expectEmit(true, true, false, true, address(ap));
        emit IPasskeyApprover.Executed(n, address(t), IFloat402Treasury.unbrake.selector);
        ap.execute(address(t), d, dl, a);

        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
        assertEq(ap.nonce(), n, "operational actions do not consume the nonce");
        assertTrue(ap.isExecuted(h));
    }

    function test_operational_replay_isRefused_newDeadlineRepeatsIt() public {
        _multi(1, 2);
        _brake();
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CEO, address(t), d, dl);
        ap.execute(address(t), d, dl, a);
        _brake();
        vm.expectRevert(IPasskeyApprover.AlreadyExecuted.selector);
        ap.execute(address(t), d, dl, a); // replay of the same assertion
        _fail(IPasskeyApprover.AlreadyExecuted.selector, BACKUP, address(t), d, dl); // same action hash, another key
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel));
        uint256 dl2 = dl + 1;
        ap.execute(address(t), d, dl2, _sign(CEO, address(t), d, dl2)); // a fresh deadline is a fresh action
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
    }

    function test_operational_doesNotVoidPendingCriticalApprovals() public {
        _multi(1, 2);
        bytes memory w = _withdrawData(company, 100e6);
        uint256 dl = _dl();
        ap.execute(address(t), w, dl, _sign(CFO, address(t), w, dl)); // critical: 1 of 2
        _brake();
        _one(BACKUP, address(t), _unbrakeData()); // an unrelated operational action in between
        uint256 bal = usdc.balanceOf(company);
        ap.execute(address(t), w, dl, _sign(CEO, address(t), w, dl)); // the pending critical action completes
        assertEq(usdc.balanceOf(company), bal + 100e6);
    }

    function test_operational_setAgentLimits_oneKey() public {
        _multi(1, 2);
        IFloat402Treasury.AgentConfig memory cfg = IFloat402Treasury.AgentConfig(300e6, 80e6, 20e6, 7);
        _one(CEO, address(t), abi.encodeCall(IFloat402Treasury.setAgent, (agent, cfg)));
        assertEq(t.agentConfig(agent).dailyLimit, 300e6);
    }

    function test_operational_threshold2_needsTwoKeys() public {
        _multi(2, 3);
        _brake();
        bytes memory d = _unbrakeData();
        uint256 dl = _dl();
        ap.execute(address(t), d, dl, _sign(CEO, address(t), d, dl));
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.Sentinel));
        ap.execute(address(t), d, dl, _sign(BACKUP, address(t), d, dl));
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
    }

    // ------------------------------------------------------------------ D. a stolen key, and the class cannot be gamed

    function test_stolenKey_cannotDoAnythingCriticalAlone() public {
        _multi(1, 2);
        (bytes32 ax, bytes32 ay) = _pk(NEWKEY); // the thief's own key
        (bytes32 ex, bytes32 ey) = _pk(CEO);
        address[10] memory targets = [
            address(t), address(t), address(t), address(t), address(ap),
            address(ap), address(ap), address(ap), address(ap), address(ap)
        ];
        bytes[10] memory datas = [
            _withdrawData(attacker, 9_000e6),
            abi.encodeCall(IFloat402Treasury.transferOwnership, (attacker)),
            abi.encodeCall(IFloat402Treasury.setVendor, (attacker, true)),
            abi.encodeCall(IFloat402Treasury.setAgentVendor, (agent, attacker, true)),
            abi.encodeCall(IPasskeyApprover.addKey, (ax, ay)),
            abi.encodeCall(IPasskeyApprover.replaceKey, (ex, ey, ax, ay)),
            abi.encodeCall(IPasskeyApprover.removeKey, (ex, ey)),
            abi.encodeCall(IPasskeyApprover.setThresholds, (1, 1)),
            abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(usdc), true)),
            abi.encodeCall(IPasskeyApprover.setOperational, (address(t), IFloat402Treasury.ownerWithdraw.selector, true))
        ];
        uint256 n = ap.nonce();
        uint256 dl = _dl();
        for (uint256 i; i < datas.length; i++) {
            assertEq(uint8(ap.classOf(targets[i], datas[i])), uint8(IPasskeyApprover.ActionClass.Critical), "classified critical");
            ap.execute(targets[i], datas[i], dl, _sign(CFO, targets[i], datas[i], dl)); // the thief submits
            assertEq(_count(targets[i], datas[i], dl), 1, "recorded, 1 of 2");
        }
        assertEq(usdc.balanceOf(attacker), 0);
        assertEq(t.owner(), address(ap));
        assertFalse(t.isVendorAllowed(agent, attacker));
        assertEq(ap.keyCount(), 3);
        assertFalse(ap.isKey(ax, ay));
        assertTrue(ap.isKey(ex, ey));
        assertEq(ap.opThreshold(), 1);
        assertEq(ap.critThreshold(), 2);
        assertFalse(ap.isTargetAllowed(address(usdc)));
        assertFalse(ap.isOperational(address(t), IFloat402Treasury.ownerWithdraw.selector));
        assertEq(ap.nonce(), n, "nothing ran, nothing consumed");
    }

    function test_stolenKey_canOnlyDoTheOperationalLimitedThings() public {
        _multi(1, 2);
        _brake();
        _one(CFO, address(t), _unbrakeData()); // a thief can lift a brake (operational): bounded damage, documented
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
        assertEq(usdc.balanceOf(attacker), 0);
        assertEq(ap.keyCount(), 3);
    }

    function test_classCannotBeDowngradedByTheCaller() public {
        _multi(1, 2);
        // unbrake on the treasury is operational; everything else the caller can build is critical
        assertEq(uint8(ap.classOf(address(t), _unbrakeData())), uint8(IPasskeyApprover.ActionClass.Operational));
        // short data never counts as operational, even if it starts like an operational selector
        bytes memory short = abi.encodePacked(bytes3(IFloat402Treasury.unbrake.selector));
        assertEq(uint8(ap.classOf(address(t), short)), uint8(IPasskeyApprover.ActionClass.Critical));
        assertEq(uint8(ap.classOf(address(t), "")), uint8(IPasskeyApprover.ActionClass.Critical));
        // the same selector on another target is critical (flags are per target)
        assertEq(uint8(ap.classOf(address(probe), _unbrakeData())), uint8(IPasskeyApprover.ActionClass.Critical));
        // a different selector on the same target is critical (withdraw, vendors, routes, ownership, resume)
        assertEq(uint8(ap.classOf(address(t), _withdrawData(company, 1))), uint8(IPasskeyApprover.ActionClass.Critical));
        assertEq(
            uint8(ap.classOf(address(t), abi.encodeCall(IFloat402Treasury.resumePayments, ()))),
            uint8(IPasskeyApprover.ActionClass.Critical)
        );
        // calls to the approver itself are critical whatever the selector
        assertEq(
            uint8(ap.classOf(address(ap), abi.encodeCall(IPasskeyApprover.setThresholds, (1, 1)))),
            uint8(IPasskeyApprover.ActionClass.Critical)
        );
        assertEq(uint8(ap.classOf(address(ap), _unbrakeData())), uint8(IPasskeyApprover.ActionClass.Critical));
        // and execution agrees with classification: a single key submitting `short` to the treasury is only recorded
        uint256 dl = _dl();
        ap.execute(address(t), short, dl, _sign(CEO, address(t), short, dl));
        assertEq(_count(address(t), short, dl), 1, "needed two keys, so it was only recorded");
    }

    // ------------------------------------------------------------------ E. recovery of a lost key

    function test_recovery_lostKeyIsReplacedByTheOtherTwo() public {
        _multi(1, 2);
        // the CFO's phone is lost: the CEO and the backup replace the CFO's key
        (bytes32 cx, bytes32 cy) = _pk(CFO);
        (bytes32 nx, bytes32 ny) = _pk(NEWKEY);
        uint256 dl = _dl();
        bytes memory rep = abi.encodeCall(IPasskeyApprover.replaceKey, (cx, cy, nx, ny));
        IPasskeyApprover.WebAuthnAuth memory staleCfo = _sign(CFO, address(t), _unbrakeData(), dl); // found later by a thief

        _one(CEO, address(ap), rep); // first approval
        _expApproval();
        vm.expectEmit(false, false, false, true, address(ap));
        emit IPasskeyApprover.KeyRemoved(cx, cy);
        vm.expectEmit(false, false, false, true, address(ap));
        emit IPasskeyApprover.PublicKeySet(nx, ny);
        _one(BACKUP, address(ap), rep);
        assertEq(ap.keyCount(), 3);
        assertFalse(ap.isKey(cx, cy));
        assertTrue(ap.isKey(nx, ny));
        assertEq(ap.opThreshold(), 1);
        assertEq(ap.critThreshold(), 2);
        // the lost key is dead for good (operational too)
        _brake();
        vm.expectRevert(IPasskeyApprover.BadSignature.selector);
        ap.execute(address(t), _unbrakeData(), dl, staleCfo);
        _fail(IPasskeyApprover.BadSignature.selector, CFO, address(t), _unbrakeData(), _dl());
        // the new key works with the others, for critical and operational actions
        uint256 bal = usdc.balanceOf(company);
        _two(NEWKEY, CEO, address(t), _withdrawData(company, 250e6));
        assertEq(usdc.balanceOf(company), bal + 250e6);
        _one(NEWKEY, address(t), _unbrakeData());
        assertEq(uint8(t.brakeCause(agent)), uint8(IFloat402Treasury.BrakeCause.None));
    }

    function test_recovery_removeThenAdd_andTheLastKeysCannotBeRemoved() public {
        _multi(1, 2);
        (bytes32 cx, bytes32 cy) = _pk(CFO);
        (bytes32 nx, bytes32 ny) = _pk(NEWKEY);
        _two(CEO, BACKUP, address(ap), abi.encodeCall(IPasskeyApprover.removeKey, (cx, cy)));
        assertEq(ap.keyCount(), 2);
        // two keys left, threshold 2: both are needed for anything critical
        _two(CEO, BACKUP, address(ap), abi.encodeCall(IPasskeyApprover.addKey, (nx, ny)));
        assertEq(ap.keyCount(), 3);
        // removing down to one key is refused (below the critical threshold)
        _two(CEO, BACKUP, address(ap), abi.encodeCall(IPasskeyApprover.removeKey, (nx, ny)));
        assertEq(ap.keyCount(), 2);
        (bytes32 ex, bytes32 ey) = _pk(CEO);
        bytes memory last = abi.encodeCall(IPasskeyApprover.removeKey, (ex, ey));
        uint256 dl = _dl();
        ap.execute(address(ap), last, dl, _sign(CEO, address(ap), last, dl));
        _fail(IPasskeyApprover.InvalidThreshold.selector, BACKUP, address(ap), last, dl);
        assertEq(ap.keyCount(), 2);
    }

    function test_recovery_oneSurvivorAlone_cannot() public {
        _multi(1, 2);
        (bytes32 cx, bytes32 cy) = _pk(CFO);
        (bytes32 nx, bytes32 ny) = _pk(NEWKEY);
        // CFO's key lost AND the backup unreachable: the CEO alone cannot replace anything (documented limit: M keys must live)
        bytes memory rep = abi.encodeCall(IPasskeyApprover.replaceKey, (cx, cy, nx, ny));
        _one(CEO, address(ap), rep);
        assertTrue(ap.isKey(cx, cy));
        assertFalse(ap.isKey(nx, ny));
    }

    function test_twoCompromisedKeys_canStillDrainFreeAssets_documentedLimit() public {
        _multi(1, 2);
        uint256 free = t.freeAssets();
        _two(CFO, CEO, address(t), _withdrawData(attacker, free));
        assertEq(usdc.balanceOf(attacker), free, "LIMITATION: M compromised keys can move the free assets");
    }

    // ------------------------------------------------------------------ F. the generic call (K-04 timelock path)

    function test_genericCall_onlyToAllowListedTargets_allowListIsCritical() public {
        _multi(1, 2);
        bytes memory d = abi.encodeCall(K4Probe.set, (9));
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a = _sign(CFO, address(probe), d, dl);
        vm.expectRevert(IPasskeyApprover.TargetNotAllowed.selector);
        ap.execute(address(probe), d, dl, a);

        bytes memory allow = abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(probe), true));
        _one(CFO, address(ap), allow); // one key alone cannot allow-list
        assertFalse(ap.isTargetAllowed(address(probe)));
        _one(CEO, address(ap), allow);
        assertTrue(ap.isTargetAllowed(address(probe)));

        // a call to an allow-listed target that is not flagged operational is critical: two keys
        assertEq(uint8(ap.classOf(address(probe), d)), uint8(IPasskeyApprover.ActionClass.Critical));
        _one(CFO, address(probe), d);
        assertEq(probe.value(), 0, "one key: recorded only");
        _one(CEO, address(probe), d);
        assertEq(probe.value(), 9);

        // taking it off the list is critical as well
        _two(CEO, BACKUP, address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(probe), false)));
        dl = _dl();
        a = _sign(CFO, address(probe), d, dl);
        vm.expectRevert(IPasskeyApprover.TargetNotAllowed.selector);
        ap.execute(address(probe), d, dl, a);
    }

    function test_genericCall_isAPlainCall_noDelegatecall_zeroValue() public {
        _multi(1, 2);
        _two(CFO, CEO, address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(probe), true)));
        uint256 n = ap.nonce();
        _two(CFO, CEO, address(probe), abi.encodeCall(K4Probe.set, (7)));
        assertEq(probe.lastSender(), address(ap), "the target sees the approver as msg.sender");
        assertEq(probe.lastValue(), 0);
        assertEq(probe.self(), address(probe), "the code ran in the target's own context");
        assertEq(probe.value(), 7);
        // the approver's own storage is untouched (a delegatecall would have written 7 into its slot 0)
        assertEq(ap.keyCount(), 3);
        assertEq(ap.critThreshold(), 2);
        assertEq(ap.nonce(), n + 1);
        assertEq(address(ap).balance, 0);
    }

    function test_genericCall_timelockPreview_forK04() public {
        _multi(1, 2);
        address[] memory proposers = new address[](1);
        proposers[0] = address(ap);
        address[] memory executors = new address[](1); // address(0): anyone may execute once the delay passed
        TimelockController tl = new TimelockController(1 days, proposers, executors, address(0));
        _two(CFO, CEO, address(ap), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(tl), true)));

        bytes memory payload = abi.encodeCall(K4Probe.set, (42));
        bytes32 salt = bytes32(uint256(1));
        bytes memory schedule = abi.encodeCall(TimelockController.schedule, (address(probe), 0, payload, bytes32(0), salt, 1 days));
        assertEq(uint8(ap.classOf(address(tl), schedule)), uint8(IPasskeyApprover.ActionClass.Critical));

        _one(CFO, address(tl), schedule); // a stolen key alone cannot even schedule
        bytes32 id = tl.hashOperation(address(probe), 0, payload, bytes32(0), salt);
        assertFalse(tl.isOperation(id));
        _one(CEO, address(tl), schedule);
        assertTrue(tl.isOperationPending(id));

        vm.expectRevert(); // not ready yet
        tl.execute(address(probe), 0, payload, bytes32(0), salt);
        vm.warp(block.timestamp + 1 days);
        vm.prank(relayer);
        tl.execute(address(probe), 0, payload, bytes32(0), salt);
        assertEq(probe.value(), 42);
        assertEq(probe.lastSender(), address(tl));
    }

    // ------------------------------------------------------------------ G. relayers do not matter

    /// forge-config: default.fuzz.runs = 8
    function testFuzz_anyRelayer_approvesAndRuns(address anyone) public {
        vm.assume(anyone != address(ap) && anyone != address(0));
        _multi(1, 2);
        bytes memory d = _withdrawData(company, 3e6);
        uint256 dl = _dl();
        IPasskeyApprover.WebAuthnAuth memory a1 = _sign(BACKUP, address(t), d, dl);
        IPasskeyApprover.WebAuthnAuth memory a2 = _sign(CEO, address(t), d, dl);
        uint256 bal = usdc.balanceOf(company);
        vm.prank(anyone);
        ap.execute(address(t), d, dl, a1);
        vm.prank(relayer);
        ap.execute(address(t), d, dl, a2);
        assertEq(usdc.balanceOf(company), bal + 3e6);
    }
}
