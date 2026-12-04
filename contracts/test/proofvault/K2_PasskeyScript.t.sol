// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";

import {K2_PasskeyPolicyTest} from "./K2_PasskeyPolicy.t.sol";
import {IPolicyRegistry} from "../../src/proofvault/IPolicyRegistry.sol";
import {PasskeyPolicyGovernor} from "../../src/proofvault/l2/PasskeyPolicyGovernor.sol";
import {PasskeyAssertion, PasskeyChains} from "../../script/PasskeyPolicy.s.sol";

/// @notice Layer 2 · card G2-10 · shef test (test-first). The deploy/demo script for the passkey policy path
///         (L1 governor + Fuji receiver + ICM delivery) signs orders with a P256 TEST key exactly the way a browser
///         passkey does. Here we pin that signing helper (`PasskeyAssertion.sign`) against the real governor and receiver
///         (inherits the G2-09 setup: real ProofVault stack + two linked MockTeleporters), and pin the measured chain
///         constants the script uses (read 4 Dec 22:30 with `cast`, Warp precompile `getBlockchainID()`).
contract K2_PasskeyScriptTest is K2_PasskeyPolicyTest {
    string constant ORIGIN = "https://proofvault.app";

    function _slice(bytes memory b, uint256 start, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i; i < len; i++) out[i] = b[start + i];
    }

    function _signOrder(address target, bytes memory data, string memory origin)
        internal
        returns (PasskeyPolicyGovernor.WebAuthnAuth memory)
    {
        return PasskeyAssertion.sign(passkey, gov.actionHash(target, data, gov.nonce()), origin);
    }

    // ---- the script's assertion is accepted end to end (L1 governor -> ICM -> C-Chain receiver -> registry)

    function test_scriptAssertion_acceptedByGovernor_endToEnd() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4500));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signOrder(address(reg), data, ORIGIN);
        vm.prank(relayerEoa);
        gov.submit(address(reg), data, a);
        tL1.relay();
        assertEq(reg.marketConfig(LOW).capBps, 4500, "cap changed on C-Chain by a script-signed order");
        assertEq(recv.nextNonce(), 1);
    }

    function test_scriptAssertion_localhostOrigin_accepted() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signOrder(address(reg), data, "http://localhost:3000");
        vm.prank(relayerEoa);
        gov.submit(address(reg), data, a);
        tL1.relay();
        assertEq(reg.marketConfig(LOW).capBps, 4000);
    }

    function test_scriptAssertion_twoOrders_nonceAdvances() public {
        bytes memory d1 = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000));
        PasskeyPolicyGovernor.WebAuthnAuth memory a1 = _signOrder(address(reg), d1, ORIGIN);
        gov.submit(address(reg), d1, a1);
        tL1.relay();
        bytes memory d2 = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 3500));
        PasskeyPolicyGovernor.WebAuthnAuth memory a2 = _signOrder(address(reg), d2, ORIGIN);
        gov.submit(address(reg), d2, a2);
        tL1.relay();
        assertEq(reg.marketConfig(LOW).capBps, 3500);
        assertEq(gov.nonce(), 2);
        assertEq(recv.nextNonce(), 2);
    }

    /// The handover (registry admin -> receiver) is reversible through the passkey path itself:
    /// a passkey order makes the old admin pending, the old admin accepts. This is the "undo" for the Fuji handover.
    function test_handback_viaPasskeyOrder_restoresAdmin() public {
        bytes memory data = abi.encodeCall(IPolicyRegistry.transferPolicyAdmin, (admin));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _signOrder(address(reg), data, ORIGIN);
        gov.submit(address(reg), data, a);
        tL1.relay();
        assertEq(reg.pendingPolicyAdmin(), admin, "old admin is pending");
        vm.prank(admin);
        reg.acceptPolicyAdmin();
        assertEq(reg.policyAdmin(), admin, "old admin restored");
    }

    // ---- the assertion has the exact browser shape

    function test_scriptAssertion_shape() public {
        bytes32 challenge = keccak256("any challenge");
        PasskeyPolicyGovernor.WebAuthnAuth memory a = PasskeyAssertion.sign(passkey, challenge, ORIGIN);
        assertEq(a.authenticatorData.length, 37, "rpIdHash(32) + flags(1) + signCount(4)");
        assertTrue(uint8(a.authenticatorData[32]) & 0x01 != 0, "user-present flag");
        bytes memory cd = bytes(a.clientDataJSON);
        bytes memory typ = bytes('"type":"webauthn.get"');
        assertEq(_slice(cd, a.typeIndex, typ.length), typ, "typeIndex points at the type");
        bytes memory ch = bytes(string.concat('"challenge":"', _b64url(challenge), '"'));
        assertEq(_slice(cd, a.challengeIndex, ch.length), ch, "challengeIndex points at the base64url challenge");
        assertTrue(_contains(cd, bytes(string.concat('"origin":"', ORIGIN, '"'))), "origin in clientDataJSON");
    }

    function testFuzz_scriptAssertion_lowS_andVerifies(uint256 key, bytes32 challenge) public {
        key = bound(key, 1, N - 1);
        PasskeyPolicyGovernor.WebAuthnAuth memory a = PasskeyAssertion.sign(key, challenge, ORIGIN);
        assertLe(uint256(a.s), N / 2, "low-s (OZ P256 rejects high-s)");
        (uint256 qx, uint256 qy) = vm.publicKeyP256(key);
        bytes32 digest = sha256(abi.encodePacked(a.authenticatorData, sha256(bytes(a.clientDataJSON))));
        assertTrue(P256.verify(digest, a.r, a.s, bytes32(qx), bytes32(qy)), "WebAuthn digest verifies");
    }

    // ---- measured chain constants (cast, 4 Dec 22:30)

    function test_chainConstants_measured() public pure {
        assertEq(PasskeyChains.TELEPORTER, 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf);
        assertEq(PasskeyChains.FUJI_CHAIN_ID, 43113);
        assertEq(PasskeyChains.FUJI_C_ID, 0x7fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d5);
        assertEq(PasskeyChains.POLICY_L1_CHAIN_ID, 161901);
        assertEq(PasskeyChains.POLICY_L1_ID, 0xc15adb659a1a7b92fc9a159d4620865838807d588e11b22ad9aef8701d9b8723);
    }

    // ---- helpers

    function _b64url(bytes32 v) internal pure returns (string memory) {
        return Base64.encodeURL(abi.encodePacked(v));
    }

    function _contains(bytes memory hay, bytes memory needle) internal pure returns (bool) {
        if (needle.length > hay.length) return false;
        for (uint256 i; i + needle.length <= hay.length; i++) {
            bool ok = true;
            for (uint256 j; j < needle.length; j++) {
                if (hay[i + j] != needle[j]) {
                    ok = false;
                    break;
                }
            }
            if (ok) return true;
        }
        return false;
    }
}
