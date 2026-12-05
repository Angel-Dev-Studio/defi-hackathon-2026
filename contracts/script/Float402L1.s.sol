// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {PasskeyPolicyGovernor} from "../src/proofvault/l2/PasskeyPolicyGovernor.sol";

/// @notice F-08b / K-06: the L1 half of the Float402 control plane, on our permissioned L1 (chain 161901).
///         The existing ProofVault governor 0x04B4…064b is NOT touched: it stays peered to the ProofVault PolicyAdminReceiver.
///         This script deploys a SECOND PasskeyPolicyGovernor (same contract, same software P-256 key as the first one,
///         PASSKEY_TEST_KEY) whose peer is the Float402ControlReceiver on Fuji C-Chain, and submits the demo order
///         "freeze the L1-demo agent": submit(target = receiver, data = abi.encode(uint8(1), abi.encode(agent)), auth).
///
///         Every value comes from environment variable NAMES (scripts/f402-fuji-run.mjs l1 sets them):
///           DEPLOYER_PRIVATE_KEY   the L1 deployer (tx allow-list admin on our L1; pays PVLT gas)
///           PASSKEY_TEST_KEY       software P-256 scalar (the governor key); or L1_PASSKEY_QX / L1_PASSKEY_QY for deploy only
///           C_BLOCKCHAIN_ID        bytes32 blockchainID of the C-Chain, READ by the runner with eth_call blockchainID() on the
///                                  C-Chain TeleporterMessenger (never typed in by hand)
///           FLOAT402_DEPLOYMENT    C-Chain deployment JSON (default deployments/43113-float402.json): the receiver address
///           L1_EXPECTED_CHAIN_ID   default 161901 (a local rehearsal passes its anvil chain id)
///           L1_AGENT_ADDRESS       freeze(): the agent to freeze (the dedicated L1-demo agent, never the main demo agent)
///           TELEPORTER_ADDRESS     default 0x253b…5fcf
///         Usage (from contracts/):
///           forge script script/Float402L1.s.sol --sig "deployGovernor()" --rpc-url <L1 rpc> --broadcast
///           forge script script/Float402L1.s.sol --sig "freeze()"         --rpc-url <L1 rpc> --broadcast
contract Float402L1 is Script {
    address constant TELEPORTER = 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf;
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551; // P-256 group order
    uint8 constant BRAKE = 1; // Float402ControlActions.BRAKE
    string constant ORIGIN = "https://float402.app";

    function _expectL1() internal view {
        require(block.chainid == vm.envOr("L1_EXPECTED_CHAIN_ID", uint256(161901)), "not the expected L1 chain");
    }

    function _l1Path() internal view returns (string memory) {
        return string.concat("./deployments/", vm.toString(block.chainid), "-float402.json");
    }

    function _governor() internal view returns (PasskeyPolicyGovernor) {
        return PasskeyPolicyGovernor(vm.parseJsonAddress(vm.readFile(_l1Path()), ".PasskeyPolicyGovernor"));
    }

    function deployGovernor() external {
        _expectL1();
        string memory cPath = vm.envOr("FLOAT402_DEPLOYMENT", string("./deployments/43113-float402.json"));
        address receiver = vm.parseJsonAddress(vm.readFile(cPath), ".Float402ControlReceiver");
        bytes32 cId = vm.envBytes32("C_BLOCKCHAIN_ID");
        require(cId != bytes32(0) && receiver != address(0), "C_BLOCKCHAIN_ID / receiver");
        address teleporter = vm.envOr("TELEPORTER_ADDRESS", TELEPORTER);
        require(teleporter.code.length > 0, "no TeleporterMessenger on this L1");
        (bytes32 qx, bytes32 qy) = _publicKey();
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address me = vm.addr(pk);

        vm.startBroadcast(pk);
        PasskeyPolicyGovernor governor = new PasskeyPolicyGovernor(teleporter, me, qx, qy);
        governor.setPeer(cId, receiver);
        vm.stopBroadcast();

        require(governor.peer() == receiver && governor.peerChainId() == cId, "peer");
        require(governor.nonce() == 0 && governor.owner() == me, "fresh governor");
        console2.log("PasskeyPolicyGovernor", address(governor));
        console2.log("peer (Float402ControlReceiver on C-Chain)", receiver);

        string memory k = "l1";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "PasskeyPolicyGovernor", address(governor));
        vm.serializeAddress(k, "owner", me);
        vm.serializeAddress(k, "teleporter", teleporter);
        vm.serializeBytes32(k, "qx", qx);
        vm.serializeBytes32(k, "qy", qy);
        vm.serializeBytes32(k, "peerChain", cId);
        vm.writeJson(vm.serializeAddress(k, "peer", receiver), _l1Path());
    }

    /// @notice The demo L1 transaction: a passkey-signed "freeze agent X" order to the C-Chain receiver.
    function freeze() external {
        _expectL1();
        PasskeyPolicyGovernor governor = _governor();
        address agent = vm.envAddress("L1_AGENT_ADDRESS");
        require(agent != address(0), "L1_AGENT_ADDRESS");
        address target = governor.peer(); // the order is addressed to the receiver itself (K-06 D5)
        require(target != address(0), "governor peer not set");
        bytes memory data = abi.encode(BRAKE, abi.encode(agent));
        uint256 n = governor.nonce();
        bytes32 challenge = governor.actionHash(target, data, n);
        PasskeyPolicyGovernor.WebAuthnAuth memory auth = _sign(vm.envUint("PASSKEY_TEST_KEY"), challenge);

        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        governor.submit(target, data, auth);
        vm.stopBroadcast();

        require(governor.nonce() == n + 1, "nonce did not advance");
        console2.log("order nonce", n);
        console2.log("frozen agent", agent);
        console2.log("target (receiver)", target);
        console2.log("actionHash");
        console2.logBytes32(challenge);
    }

    function _publicKey() internal view returns (bytes32, bytes32) {
        if (vm.envExists("L1_PASSKEY_QX") && vm.envExists("L1_PASSKEY_QY")) {
            return (vm.envBytes32("L1_PASSKEY_QX"), vm.envBytes32("L1_PASSKEY_QY"));
        }
        (uint256 x, uint256 y) = vm.publicKeyP256(vm.envUint("PASSKEY_TEST_KEY"));
        return (bytes32(x), bytes32(y));
    }

    /// @dev The assertion shape a browser passkey returns (the governor checks UP flag, type, challenge and the P-256 signature).
    function _sign(uint256 key, bytes32 challenge) internal pure returns (PasskeyPolicyGovernor.WebAuthnAuth memory a) {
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
}
