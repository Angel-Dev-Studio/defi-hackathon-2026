// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {IPolicyRegistry} from "../src/proofvault/IPolicyRegistry.sol";
import {PasskeyPolicyGovernor} from "../src/proofvault/l2/PasskeyPolicyGovernor.sol";
import {PolicyAdminReceiver} from "../src/proofvault/l2/PolicyAdminReceiver.sol";

library PasskeyChains {
    address internal constant TELEPORTER = 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf;
    uint256 internal constant FUJI_CHAIN_ID = 43113;
    bytes32 internal constant FUJI_C_ID = 0x7fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d5;
    uint256 internal constant POLICY_L1_CHAIN_ID = 161901;
    bytes32 internal constant POLICY_L1_ID = 0xc15adb659a1a7b92fc9a159d4620865838807d588e11b22ad9aef8701d9b8723;
}

library PasskeyAssertion {
    uint256 private constant N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551;
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function sign(uint256 key, bytes32 challenge, string memory origin)
        internal
        pure
        returns (PasskeyPolicyGovernor.WebAuthnAuth memory auth)
    {
        auth.authenticatorData = abi.encodePacked(sha256(bytes("proofvault.app")), bytes1(0x05), uint32(0));
        auth.clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(challenge)),
            '","origin":"',
            origin,
            '","crossOrigin":false}'
        );
        auth.typeIndex = 1;
        auth.challengeIndex = 23;
        bytes32 digest = sha256(abi.encodePacked(auth.authenticatorData, sha256(bytes(auth.clientDataJSON))));
        (auth.r, auth.s) = VM.signP256(key, digest);
        if (uint256(auth.s) > N / 2) auth.s = bytes32(N - uint256(auth.s));
    }
}

contract PasskeyPolicy is Script {
    string private constant FUJI_DEPLOYMENT = "deployments/43113.json";

    modifier onlyFuji() {
        require(block.chainid == PasskeyChains.FUJI_CHAIN_ID, "expected Fuji C-Chain (43113)");
        _;
    }

    modifier onlyPolicyL1() {
        require(block.chainid == PasskeyChains.POLICY_L1_CHAIN_ID, "expected policy L1 (161901)");
        _;
    }

    function deployReceiver() external onlyFuji {
        string memory fuji = vm.readFile(FUJI_DEPLOYMENT);
        address registry = vm.parseJsonAddress(fuji, ".PolicyRegistry");
        address breaker = vm.parseJsonAddress(fuji, ".CircuitBreaker");
        address governor;
        if (vm.exists(_governorPath())) governor = address(_governor());
        address me = msg.sender;

        vm.startBroadcast();
        PolicyAdminReceiver receiver = new PolicyAdminReceiver(PasskeyChains.TELEPORTER, me, registry, breaker);
        if (governor != address(0)) receiver.setPeer(PasskeyChains.POLICY_L1_ID, governor);
        vm.stopBroadcast();

        console2.log("deployer", me);
        console2.log("PolicyAdminReceiver", address(receiver));
        _writeReceiver(receiver);
    }

    function deployGovernor() external onlyPolicyL1 {
        (bytes32 qx, bytes32 qy) = _publicKey();
        address receiver;
        if (vm.exists(_receiverPath())) receiver = address(_receiver());
        address me = msg.sender;

        vm.startBroadcast();
        PasskeyPolicyGovernor governor = new PasskeyPolicyGovernor(PasskeyChains.TELEPORTER, me, qx, qy);
        if (receiver != address(0)) governor.setPeer(PasskeyChains.FUJI_C_ID, receiver);
        vm.stopBroadcast();

        console2.log("deployer", me);
        console2.log("PasskeyPolicyGovernor", address(governor));
        _writeGovernor(governor);
    }

    function wireReceiver() external onlyFuji {
        PolicyAdminReceiver receiver = _receiver();
        address governor = address(_governor());
        if (receiver.peer() != governor || receiver.peerChainId() != PasskeyChains.POLICY_L1_ID) {
            vm.startBroadcast();
            receiver.setPeer(PasskeyChains.POLICY_L1_ID, governor);
            vm.stopBroadcast();
        }
        _writeReceiver(receiver);
        console2.log("receiver peer", receiver.peer());
    }

    function wireGovernor() external onlyPolicyL1 {
        PasskeyPolicyGovernor governor = _governor();
        address receiver = address(_receiver());
        if (governor.peer() != receiver || governor.peerChainId() != PasskeyChains.FUJI_C_ID) {
            vm.startBroadcast();
            governor.setPeer(PasskeyChains.FUJI_C_ID, receiver);
            vm.stopBroadcast();
        }
        _writeGovernor(governor);
        console2.log("governor peer", governor.peer());
    }

    function handover() external onlyFuji {
        PolicyAdminReceiver receiver = _receiver();
        require(
            receiver.peer() == address(_governor()) && receiver.peerChainId() == PasskeyChains.POLICY_L1_ID,
            "wire first"
        );
        IPolicyRegistry registry = IPolicyRegistry(receiver.registry());
        address oldAdmin = registry.policyAdmin();
        require(msg.sender == oldAdmin, "sender must be policyAdmin");

        vm.startBroadcast();
        registry.transferPolicyAdmin(address(receiver));
        receiver.acceptRegistryAdmin();
        vm.stopBroadcast();

        console2.log("old policyAdmin", oldAdmin);
        console2.log("new policyAdmin", registry.policyAdmin());
    }

    function submitOrder() external onlyPolicyL1 {
        string memory fuji = vm.readFile(FUJI_DEPLOYMENT);
        address target = vm.envOr("ORDER_TARGET", vm.parseJsonAddress(fuji, ".PolicyRegistry"));
        bytes memory data;
        if (vm.envExists("ORDER_DATA")) {
            data = vm.envBytes("ORDER_DATA");
        } else {
            uint256 cap = vm.envOr("ORDER_CAP_BPS", uint256(4500));
            require(cap <= type(uint16).max, "ORDER_CAP_BPS exceeds uint16");
            data = abi.encodeCall(
                IPolicyRegistry.setMarketCap, (vm.parseJsonBytes32(fuji, ".markets.low.id"), uint16(cap))
            );
        }
        _submit(target, data, "submitOrder");
    }

    function orderHandback() external onlyPolicyL1 {
        string memory fuji = vm.readFile(FUJI_DEPLOYMENT);
        address nextAdmin = vm.envOr("HANDBACK_TO", vm.parseJsonAddress(fuji, ".deployer"));
        _submit(
            vm.parseJsonAddress(fuji, ".PolicyRegistry"),
            abi.encodeCall(IPolicyRegistry.transferPolicyAdmin, (nextAdmin)),
            "orderHandback"
        );
    }

    function status() external view {
        if (block.chainid == PasskeyChains.POLICY_L1_CHAIN_ID) {
            PasskeyPolicyGovernor governor = _governor();
            console2.log("governor nonce", governor.nonce());
            console2.log("governor peer", governor.peer());
            console2.log("governor peer chain");
            console2.logBytes32(governor.peerChainId());
            return;
        }
        require(block.chainid == PasskeyChains.FUJI_CHAIN_ID, "expected Fuji C-Chain (43113) or policy L1 (161901)");
        PolicyAdminReceiver receiver = _receiver();
        IPolicyRegistry registry = IPolicyRegistry(receiver.registry());
        console2.log("receiver nextNonce", receiver.nextNonce());
        console2.log("receiver peer", receiver.peer());
        console2.log("receiver peer chain");
        console2.logBytes32(receiver.peerChainId());
        console2.log("policyAdmin", registry.policyAdmin());
        console2.log("pendingPolicyAdmin", registry.pendingPolicyAdmin());
    }

    function _submit(address target, bytes memory data, string memory step) private {
        PasskeyPolicyGovernor governor = _governor();
        uint256 nonce = governor.nonce();
        bytes32 challenge = governor.actionHash(target, data, nonce);
        PasskeyPolicyGovernor.WebAuthnAuth memory auth =
            PasskeyAssertion.sign(vm.envUint("PASSKEY_TEST_KEY"), challenge, "https://proofvault.app");

        vm.startBroadcast();
        governor.submit(target, data, auth);
        vm.stopBroadcast();

        console2.log("order nonce", nonce);
        console2.log("actionHash");
        console2.logBytes32(challenge);
        console2.log("selector");
        console2.logBytes4(data.length >= 4 ? bytes4(data) : bytes4(0));
        // The CLI writes the broadcast hash after the Solidity script exits.
        console2.log(
            string.concat(
                "node ../relayer/passkey-order.mjs ((Get-Content -Raw broadcast/PasskeyPolicy.s.sol/161901/",
                step,
                "-latest.json | ConvertFrom-Json).receipts[-1].transactionHash)"
            )
        );
    }

    function _publicKey() private view returns (bytes32, bytes32) {
        if (vm.envExists("PASSKEY_QX") && vm.envExists("PASSKEY_QY")) {
            return (bytes32(vm.envUint("PASSKEY_QX")), bytes32(vm.envUint("PASSKEY_QY")));
        }
        (uint256 qx, uint256 qy) = vm.publicKeyP256(vm.envUint("PASSKEY_TEST_KEY"));
        return (bytes32(qx), bytes32(qy));
    }

    function _receiverPath() private view returns (string memory) {
        return string.concat("deployments/43113-passkey", vm.envOr("DEPLOY_TAG", string("")), ".json");
    }

    function _governorPath() private view returns (string memory) {
        return string.concat("deployments/161901", vm.envOr("DEPLOY_TAG", string("")), ".json");
    }

    function _receiver() private view returns (PolicyAdminReceiver) {
        return PolicyAdminReceiver(vm.parseJsonAddress(vm.readFile(_receiverPath()), ".PolicyAdminReceiver"));
    }

    function _governor() private view returns (PasskeyPolicyGovernor) {
        return PasskeyPolicyGovernor(vm.parseJsonAddress(vm.readFile(_governorPath()), ".PasskeyPolicyGovernor"));
    }

    function _writeReceiver(PolicyAdminReceiver receiver) private {
        string memory key = "receiver";
        vm.serializeAddress(key, "PolicyAdminReceiver", address(receiver));
        vm.serializeAddress(key, "owner", receiver.owner());
        vm.serializeAddress(key, "registry", receiver.registry());
        vm.serializeAddress(key, "breaker", receiver.breaker());
        vm.serializeBytes32(key, "peerChain", PasskeyChains.POLICY_L1_ID);
        vm.writeJson(vm.serializeAddress(key, "peer", receiver.peer()), _receiverPath());
    }

    function _writeGovernor(PasskeyPolicyGovernor governor) private {
        string memory key = "governor";
        vm.serializeAddress(key, "PasskeyPolicyGovernor", address(governor));
        vm.serializeAddress(key, "owner", governor.owner());
        vm.serializeBytes32(key, "qx", governor.qx());
        vm.serializeBytes32(key, "qy", governor.qy());
        vm.serializeBytes32(key, "peerChain", PasskeyChains.FUJI_C_ID);
        vm.writeJson(vm.serializeAddress(key, "peer", governor.peer()), _governorPath());
    }
}
