// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {K1_ProofVaultIntegrationTest} from "./K1_ProofVaultIntegration.t.sol";
import {MockTeleporter} from "../mocks/MockTeleporter.sol";
import {MockOracle} from "./mocks/MockTokens.sol";
import {IcmPeer} from "../../src/icm/IcmPeer.sol";
import {IPolicyRegistry} from "../../src/proofvault/IPolicyRegistry.sol";
import {ICircuitBreaker} from "../../src/proofvault/ICircuitBreaker.sol";
import {PasskeyPolicyGovernor} from "../../src/proofvault/l2/PasskeyPolicyGovernor.sol";
import {PolicyAdminReceiver} from "../../src/proofvault/l2/PolicyAdminReceiver.sol";
import "../../src/proofvault/ProofVaultTypes.sol";

/// @notice Layer 2 · card G2-09 · passkey-approved policy on the institution's own L1, delivered to C-Chain over ICM.
///         L1 side `PasskeyPolicyGovernor`: the only authority is a WebAuthn (passkey, secp256r1 / ACP-204 precompile) signature
///         over actionHash(target, data, nonce). Anyone may relay a signed order; the owner can only wire the ICM peer.
///         C-Chain side `PolicyAdminReceiver`: is the registry's policy admin (and so the breaker's admin); applies an order only
///         from the governor on the policy L1, in nonce order, and only to the registry or the breaker. A disallowed target or a
///         failing call is rejected (event, nonce consumed), never reverted: a deterministic failure would block the queue.
///         Measured 4 Dec 22:05: P256 precompile 0x100 returns 1 on Fuji C-Chain AND on our L1 (161901); TeleporterMessenger
///         0x253b…5fcf has code on both. Real stack (Morpho Blue + all ProofVault contracts) + two linked MockTeleporters.
contract K2_PasskeyPolicyTest is K1_ProofVaultIntegrationTest {
    bytes32 constant L1_ID = keccak256("proofvault-policy-l1");
    bytes32 constant C_ID = keccak256("fuji-c-chain");
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;

    MockTeleporter tL1;
    MockTeleporter tC;
    PasskeyPolicyGovernor gov;
    PolicyAdminReceiver recv;

    uint256 passkey = 0xA11CE;
    uint256 stranger = 0xB0B;
    address relayerEoa = makeAddr("anyRelayer");
    address institution = makeAddr("institutionOwner");

    function setUp() public override {
        super.setUp();
        tL1 = new MockTeleporter(L1_ID);
        tC = new MockTeleporter(C_ID);
        tL1.link(tC);
        tC.link(tL1);

        (uint256 qx, uint256 qy) = vm.publicKeyP256(passkey);
        gov = new PasskeyPolicyGovernor(address(tL1), institution, bytes32(qx), bytes32(qy));
        recv = new PolicyAdminReceiver(address(tC), institution, address(reg), address(cb));

        vm.startPrank(institution);
        gov.setPeer(C_ID, address(recv));
        recv.setPeer(L1_ID, address(gov));
        vm.stopPrank();

        vm.prank(admin);
        reg.transferPolicyAdmin(address(recv));
        vm.prank(institution);
        recv.acceptRegistryAdmin();
        assertEq(reg.policyAdmin(), address(recv), "receiver is the policy admin");
    }

    // ---- helpers: a WebAuthn assertion exactly as a browser passkey produces it

    function _auth(uint256 key, bytes32 challenge, bytes1 flags)
        internal
        returns (PasskeyPolicyGovernor.WebAuthnAuth memory a)
    {
        a.authenticatorData = abi.encodePacked(keccak256("proofvault.app"), flags, uint32(1));
        a.clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(challenge)),
            '","origin":"https://proofvault.app","crossOrigin":false}'
        );
        a.typeIndex = 1;
        a.challengeIndex = 23;
        bytes32 digest = sha256(abi.encodePacked(a.authenticatorData, sha256(bytes(a.clientDataJSON))));
        (bytes32 r, bytes32 s) = vm.signP256(key, digest);
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s)); // low-s, as OZ P256 requires
        a.r = r;
        a.s = s;
    }

    function _signed(address target, bytes memory data) internal returns (PasskeyPolicyGovernor.WebAuthnAuth memory) {
        return _auth(passkey, gov.actionHash(target, data, gov.nonce()), 0x05);
    }

    function _send(address target, bytes memory data) internal {
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(target, data);
        vm.prank(relayerEoa);
        gov.submit(target, data, a);
        tL1.relay();
    }

    // ---- happy path

    function test_passkeyOrder_changesPolicyOnCChain() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        _send(address(reg), data);
        assertEq(reg.marketConfig(LOW).capBps, 4000, "cap changed on C-Chain");
        assertEq(gov.nonce(), 1);
        assertEq(recv.nextNonce(), 1);
    }

    function test_passkeyOrder_breakerTarget_setReferenceOracle() public {
        MockOracle refFeed = new MockOracle(10e24);
        bytes memory data = abi.encodeCall(ICircuitBreaker.setReferenceOracle, (LOW, address(refFeed), 300));
        _send(address(cb), data);
        (address o, uint16 bps) = cb.referenceOracle(LOW);
        assertEq(o, address(refFeed));
        assertEq(bps, 300);
    }

    function test_twoOrders_inSequence() public {
        _send(address(reg), abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000)));
        _send(address(reg), abi.encodeCall(IPolicyRegistry.setMarketCap, (MID, 2500)));
        assertEq(reg.marketConfig(LOW).capBps, 4000);
        assertEq(reg.marketConfig(MID).capBps, 2500);
        assertEq(recv.nextNonce(), 2);
    }

    function test_submit_emitsOrderSent() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(address(reg), data);
        bytes32 h = gov.actionHash(address(reg), data, 0);
        vm.expectEmit(true, true, false, false, address(gov));
        emit PasskeyPolicyGovernor.PolicyOrderSent(0, address(reg), IPolicyRegistry.setMarketCap.selector, h, bytes32(0));
        gov.submit(address(reg), data, a);
    }

    // ---- the passkey is the only authority

    function test_wrongKey_reverts() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _auth(stranger, gov.actionHash(address(reg), data, 0), 0x05);
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov.submit(address(reg), data, a);
    }

    function test_tamperedData_reverts() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(address(reg), data);
        bytes memory evil = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 10_000));
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov.submit(address(reg), evil, a);
    }

    function test_tamperedTarget_reverts() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(address(reg), data);
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov.submit(address(cb), data, a);
    }

    function test_replay_reverts() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(address(reg), data);
        gov.submit(address(reg), data, a);
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov.submit(address(reg), data, a); // nonce moved: the old signature no longer matches
    }

    function test_challengeNotThisAction_reverts() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _auth(passkey, keccak256("something else"), 0x05);
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov.submit(address(reg), data, a);
    }

    function test_userNotPresent_reverts() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _auth(passkey, gov.actionHash(address(reg), data, 0), 0x04); // UP bit off
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov.submit(address(reg), data, a);
    }

    function test_wrongType_reverts() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(address(reg), data);
        a.typeIndex = 2; // points inside the type field: must not match '"type":"webauthn.get"'
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov.submit(address(reg), data, a);
    }

    function test_actionHash_bindsChainAndGovernor() public view {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        assertEq(
            gov.actionHash(address(reg), data, 7),
            keccak256(abi.encode(block.chainid, address(gov), uint256(7), address(reg), data))
        );
    }

    // ---- C-Chain side

    function test_oldAdmin_cannotChangePolicyAnymore() public {
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(PolicyViolation.selector, Violation.NotPolicyAdmin));
        reg.setMarketCap(LOW, 4000);
    }

    function test_receiver_rejectsUnknownSender() public {
        vm.prank(address(tC));
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, L1_ID, address(this)));
        recv.receiveTeleporterMessage(L1_ID, address(this), abi.encode(uint256(0), address(reg), bytes("")));
    }

    function test_receiver_rejectsNonTeleporter() public {
        vm.expectRevert(IcmPeer.NotTeleporter.selector);
        recv.receiveTeleporterMessage(L1_ID, address(gov), abi.encode(uint256(0), address(reg), bytes("")));
    }

    function test_receiver_targetNotAllowed_rejectedNotStuck() public {
        bytes memory data = abi.encodeWithSignature("transfer(address,uint256)", relayerEoa, 1);
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(address(vault), data);
        gov.submit(address(vault), data, a); // the L1 side signs anything the passkey approved ...
        vm.expectEmit(true, true, false, true, address(recv));
        emit PolicyAdminReceiver.PolicyOrderRejected(
            0, address(vault), abi.encodeWithSelector(PolicyAdminReceiver.TargetNotAllowed.selector, address(vault))
        );
        tL1.relay(); // ... but the C-Chain side only touches the registry and the breaker
        assertEq(recv.nextNonce(), 1, "rejected order consumes its nonce: the queue never gets stuck");
        _send(address(reg), abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000)));
        assertEq(reg.marketConfig(LOW).capBps, 4000, "next order still works");
    }

    function test_receiver_outOfOrderNonce_reverts() public {
        vm.prank(address(tC));
        vm.expectRevert(abi.encodeWithSelector(PolicyAdminReceiver.BadNonce.selector, 0, 5));
        recv.receiveTeleporterMessage(
            L1_ID, address(gov), abi.encode(uint256(5), address(reg), abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 1)))
        );
    }

    function test_receiver_failedPolicyCall_rejectedNotStuck() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 20_000)); // > BPS: registry reverts InvalidBps
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(address(reg), data);
        gov.submit(address(reg), data, a);
        vm.expectEmit(true, true, false, true, address(recv));
        emit PolicyAdminReceiver.PolicyOrderRejected(
            0, address(reg), abi.encodeWithSelector(PolicyViolation.selector, Violation.InvalidBps)
        );
        tL1.relay();
        assertEq(recv.nextNonce(), 1, "a failing order would fail on every retry: consume it, log it, move on");
        assertEq(reg.marketConfig(LOW).capBps, 5000, "policy unchanged");
    }

    function test_applied_emitsEvent() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signed(address(reg), data);
        gov.submit(address(reg), data, a);
        vm.expectEmit(true, true, false, true, address(recv));
        emit PolicyAdminReceiver.PolicyOrderApplied(0, address(reg), IPolicyRegistry.setMarketCap.selector);
        tL1.relay();
    }

    function test_onlyOwner_acceptsRegistryAdmin() public {
        PolicyAdminReceiver r2 = new PolicyAdminReceiver(address(tC), institution, address(reg), address(cb));
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        r2.acceptRegistryAdmin();
    }
}
