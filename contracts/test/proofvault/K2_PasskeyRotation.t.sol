// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {K2_PasskeyPolicyTest} from "./K2_PasskeyPolicy.t.sol";
import {IcmPeer} from "../../src/icm/IcmPeer.sol";
import {IPolicyRegistry} from "../../src/proofvault/IPolicyRegistry.sol";
import {PasskeyPolicyGovernor} from "../../src/proofvault/l2/PasskeyPolicyGovernor.sol";
import {PolicyAdminReceiver} from "../../src/proofvault/l2/PolicyAdminReceiver.sol";

/// @notice Layer 2 · card G2-14 · shef test (test-first, red: event + hook missing).
///         Lost / rotated passkey: the recovery is "deploy a new governor with the new passkey, the receiver's owner re-points
///         the peer". Bug found 4 Dec 22:36: the receiver keeps `nextNonce` across a peer change while the new governor starts
///         at nonce 0, so every order from the new governor reverts `BadNonce` forever (the policy path is bricked).
///         Rule: a peer change to a DIFFERENT (chain, address) resets `nextNonce` to 0 and emits `PeerNonceReset`;
///         re-setting the SAME peer keeps the nonce (otherwise a harmless owner call would brick the live governor).
contract K2_PasskeyRotationTest is K2_PasskeyPolicyTest {
    uint256 newPasskey = 0xC0FFEE;

    function _authFor(PasskeyPolicyGovernor g, uint256 key, address target, bytes memory data)
        internal
        returns (PasskeyPolicyGovernor.WebAuthnAuth memory)
    {
        return _auth(key, g.actionHash(target, data, g.nonce()), 0x05);
    }

    function _twoOrdersOnOldGovernor() internal {
        _send(address(reg), abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 4000)));
        _send(address(reg), abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 3500)));
        assertEq(recv.nextNonce(), 2);
    }

    function _rotate() internal returns (PasskeyPolicyGovernor gov2) {
        (uint256 qx, uint256 qy) = vm.publicKeyP256(newPasskey);
        gov2 = new PasskeyPolicyGovernor(address(tL1), institution, bytes32(qx), bytes32(qy));
        vm.prank(institution);
        gov2.setPeer(C_ID, address(recv));
        vm.prank(institution);
        recv.setPeer(L1_ID, address(gov2));
    }

    function test_rotation_newGovernor_ordersApply() public {
        _twoOrdersOnOldGovernor();
        PasskeyPolicyGovernor gov2 = _rotate();
        assertEq(recv.nextNonce(), 0, "peer change resets the receiver nonce");

        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 2500));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _authFor(gov2, newPasskey, address(reg), data);
        gov2.submit(address(reg), data, a);
        tL1.relay();
        assertEq(reg.marketConfig(LOW).capBps, 2500, "new governor's first order applies");
        assertEq(recv.nextNonce(), 1);
    }

    function test_rotation_oldPasskeyCannotSignForNewGovernor() public {
        _twoOrdersOnOldGovernor();
        PasskeyPolicyGovernor gov2 = _rotate();
        bytes memory data = abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 2500));
        PasskeyPolicyGovernor.WebAuthnAuth memory a = _authFor(gov2, passkey, address(reg), data); // old key
        vm.expectRevert(PasskeyPolicyGovernor.InvalidPasskeySignature.selector);
        gov2.submit(address(reg), data, a);
    }

    function test_rotation_oldGovernor_isUnknownSource() public {
        _twoOrdersOnOldGovernor();
        _rotate();
        bytes memory msg_ = abi.encode(uint256(0), address(reg), abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 100)));
        vm.prank(address(tC));
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, L1_ID, address(gov)));
        recv.receiveTeleporterMessage(L1_ID, address(gov), msg_);
    }

    function test_peerChange_emitsNonceReset() public {
        _twoOrdersOnOldGovernor();
        address gov2 = makeAddr("gov2");
        vm.expectEmit(true, true, false, true, address(recv));
        emit PolicyAdminReceiver.PeerNonceReset(L1_ID, gov2, 2);
        vm.prank(institution);
        recv.setPeer(L1_ID, gov2);
        assertEq(recv.nextNonce(), 0);
        assertEq(recv.peer(), gov2);
    }

    function test_samePeer_keepsNonce_liveGovernorKeepsWorking() public {
        _twoOrdersOnOldGovernor();
        vm.prank(institution);
        recv.setPeer(L1_ID, address(gov)); // same peer again
        assertEq(recv.nextNonce(), 2, "same peer: nonce kept");
        _send(address(reg), abi.encodeCall(IPolicyRegistry.setMarketCap, (LOW, 3000)));
        assertEq(reg.marketConfig(LOW).capBps, 3000, "live governor still works");
        assertEq(recv.nextNonce(), 3);
    }

    function test_sameAddressOtherChain_resets() public {
        _twoOrdersOnOldGovernor();
        vm.prank(institution);
        recv.setPeer(keccak256("another-l1"), address(gov));
        assertEq(recv.nextNonce(), 0, "a different chain is a different peer");
    }

    function test_setPeer_onlyOwner_stillEnforced() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert();
        recv.setPeer(L1_ID, makeAddr("evil"));
        assertEq(recv.peer(), address(gov));
    }
}
