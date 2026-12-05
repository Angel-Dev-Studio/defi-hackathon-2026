// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {F47YieldLive} from "./F47YieldLive.s.sol";
import {PasskeyAssertion, PasskeyChains} from "./PasskeyPolicy.s.sol";
import {PasskeyPolicyGovernor} from "../src/proofvault/l2/PasskeyPolicyGovernor.sol";

interface IDispatchTeleporter {
    function blockchainID() external view returns (bytes32);
}

contract F57YieldDispatch is F47YieldLive {
    uint256 internal constant DISPATCH_CHAIN_ID = 779672;
    bytes32 internal constant DISPATCH_ID = 0x9f3be606497285d0ffbb5ac9ba24aa60346a9b1812479ed66cb329f394a4b1c7;

    function deployDispatchGovernor() external {
        _checkDispatch();
        (uint256 x, uint256 y) = vm.publicKeyP256(vm.envUint("PASSKEY_TEST_KEY"));

        vm.startBroadcast();
        PasskeyPolicyGovernor governor =
            new PasskeyPolicyGovernor(PasskeyChains.TELEPORTER, msg.sender, bytes32(x), bytes32(y));
        governor.setPeer(PasskeyChains.FUJI_C_ID, address(RECEIVER));
        vm.stopBroadcast();

        console2.log("Dispatch governor (verify both receipts)", address(governor));
    }

    function dispatchStatus() external view {
        PasskeyPolicyGovernor governor = _checkedDispatchGovernor();
        _checkPasskey(governor, vm.envUint("PASSKEY_TEST_KEY"));
        console2.log("Dispatch governor", address(governor));
        console2.log("Dispatch governor owner", governor.owner());
        console2.log("Dispatch governor nonce", governor.nonce());
    }

    function setReceiverPeerDispatch() external onlyFuji {
        _checkReceiverBase();
        require(msg.sender == RECEIVER.owner(), "sender must be receiver owner");
        address governor = address(_dispatchGovernor());
        if (RECEIVER.peer() == governor && RECEIVER.peerChainId() == DISPATCH_ID) return;

        require(
            RECEIVER.peer() == address(GOVERNOR) && RECEIVER.peerChainId() == PasskeyChains.POLICY_L1_ID,
            "unexpected previous peer"
        );
        // F-47's old nonce zero is still pending. Protect the option to restore its sequence.
        require(RECEIVER.nextNonce() == 0, "old peer has applied orders; review rollback first");
        (MarketParams memory params,) = _readDeployment();
        _checkMarket(params);

        vm.broadcast();
        RECEIVER.setPeer(DISPATCH_ID, governor);
        require(RECEIVER.nextNonce() == 0, "Dispatch receiver must start at nonce zero");
    }

    function orders() external override {
        PasskeyPolicyGovernor governor = _checkedDispatchGovernor();
        (MarketParams memory params,) = _readDeployment();
        bytes[2] memory payloads = _orderData(params);
        uint256 nonce = governor.nonce();
        require(nonce < payloads.length, "both Dispatch orders already sent");
        require(nonce == vm.envUint("F57_RECEIVER_NEXT_NONCE"), "deliver and verify earlier Dispatch order first");
        uint256 key = vm.envUint("PASSKEY_TEST_KEY");
        _checkPasskey(governor, key);
        bytes memory data = payloads[nonce];
        bytes32 challenge = governor.actionHash(address(REGISTRY), data, nonce);
        PasskeyPolicyGovernor.WebAuthnAuth memory auth = PasskeyAssertion.sign(key, challenge, "https://proofvault.app");

        // Foundry's local simulation lacks the Warp precompile. The live node runs the real send.
        _mockWarp(DISPATCH_ID);
        vm.broadcast();
        governor.submit(address(REGISTRY), data, auth);
        console2.log("Dispatch order nonce (verify receipt)", nonce);
    }

    function _checkDispatch() internal view {
        require(block.chainid == DISPATCH_CHAIN_ID, "expected Dispatch (779672)");
        require(IDispatchTeleporter(PasskeyChains.TELEPORTER).blockchainID() == DISPATCH_ID, "wrong Dispatch Warp ID");
    }

    function _dispatchGovernor() internal view returns (PasskeyPolicyGovernor governor) {
        governor = PasskeyPolicyGovernor(vm.envAddress("F57_DISPATCH_GOVERNOR"));
        require(address(governor) != address(0), "missing Dispatch governor");
    }

    function _checkedDispatchGovernor() internal view returns (PasskeyPolicyGovernor governor) {
        _checkDispatch();
        governor = _dispatchGovernor();
        require(address(governor.teleporter()) == PasskeyChains.TELEPORTER, "governor Teleporter mismatch");
        require(
            governor.peer() == address(RECEIVER) && governor.peerChainId() == PasskeyChains.FUJI_C_ID,
            "Dispatch governor peer mismatch"
        );
    }

    function _checkPasskey(PasskeyPolicyGovernor governor, uint256 key) internal view {
        (uint256 x, uint256 y) = vm.publicKeyP256(key);
        require(bytes32(x) == governor.qx() && bytes32(y) == governor.qy(), "passkey does not match Dispatch governor");
    }

    function _deploymentPath() internal pure override returns (string memory) {
        return "deployments/43113-f57.json";
    }

    function _checkReceiverBeforeMarket() internal view override {
        _checkReceiverBase();
    }

    function _checkReceiver() internal view override {
        _checkReceiverBase();
        require(
            RECEIVER.peerChainId() == DISPATCH_ID && RECEIVER.peer() == address(_dispatchGovernor()),
            "Fuji receiver is not peered to Dispatch governor"
        );
        require(RECEIVER.nextNonce() == 2, "both Dispatch orders must be delivered");
    }
}
