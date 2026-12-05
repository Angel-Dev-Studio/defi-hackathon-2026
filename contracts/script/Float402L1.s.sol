// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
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
///           L1_AGENT_ADDRESS       freezeCalldata(): the agent to freeze (the dedicated L1-demo agent, never the main demo agent)
///           TELEPORTER_ADDRESS     default 0x253b…5fcf
///         Usage (from contracts/):
///           forge script script/Float402L1.s.sol --sig "deployGovernor()" --rpc-url <L1 rpc> --broadcast
///           forge script script/Float402L1.s.sol --sig "freezeCalldata()" --rpc-url <L1 rpc>      (NO --broadcast: it sends nothing)
///           forge script script/Float402L1.s.sol --sig "deployCfoGovernor()" --rpc-url <L1 rpc> --broadcast   (F-12, CFO passkey)
///         Why the order is not broadcast by forge: `submit` calls TeleporterMessenger.sendCrossChainMessage, which calls the
///         Avalanche Warp precompile 0x0200…0005. Foundry's EVM (revm) has no such precompile, so forge's LOCAL execution of
///         `submit` always reverts (measured on 5 Dec: StackUnderflow inside sendWarpMessage). freezeCalldata() therefore only
///         signs the WebAuthn assertion and writes the ready `submit` calldata to deployments/<chainId>-float402-freeze.json;
///         scripts/f402-fuji-run.mjs l1 sends it as a plain transaction, so the REAL L1 node executes (and gas-estimates) it.
contract Float402L1 is Script {
    address constant TELEPORTER = 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf;
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551; // P-256 group order
    uint8 constant BRAKE = 1; // Float402ControlActions.BRAKE
    string constant ORIGIN = "https://float402.app";

    function _expectL1() internal view {
        require(block.chainid == vm.envOr("L1_EXPECTED_CHAIN_ID", uint256(161901)), "not the expected L1 chain");
        if (vm.envExists("F402_LOCAL_DEPLOYMENT_DIR")) require(block.chainid == 161902, "local ICM requires L1 161902");
    }

    function _deploymentDir() internal view returns (string memory) {
        return vm.envOr("F402_LOCAL_DEPLOYMENT_DIR", string("./deployments"));
    }

    function _l1Path() internal view returns (string memory) {
        return string.concat(_deploymentDir(), "/", vm.toString(block.chainid), "-float402.json");
    }

    function _governor() internal view returns (PasskeyPolicyGovernor) {
        return PasskeyPolicyGovernor(vm.parseJsonAddress(vm.readFile(_l1Path()), ".PasskeyPolicyGovernor"));
    }

    function deployGovernor() external {
        (bytes32 qx, bytes32 qy) = _publicKey();
        _deployGovernor(qx, qy, _l1Path());
    }

    /// @notice F-12: governor #3, keyed to the CFO's REAL browser passkey (L1_PASSKEY_QX / L1_PASSKEY_QY, the public key from
    ///         /panel/passkey), so the panel can sign the L1 freeze order with the passkey itself (no software key, no CLI
    ///         signature). Same contract and peer (the Float402ControlReceiver) as governor #2; written to
    ///         deployments/<chainId>-float402-cfo.json, so governor #2's file and governor #1 stay untouched. The key is an
    ///         immutable of PasskeyPolicyGovernor, hence a new contract instead of a key rotation.
    ///         scripts/f402-fuji-run.mjs l1-cfo runs this, then allow-lists the L1 relayer and re-points the receiver.
    function deployCfoGovernor() external {
        require(vm.envExists("L1_PASSKEY_QX") && vm.envExists("L1_PASSKEY_QY"), "L1_PASSKEY_QX / L1_PASSKEY_QY (CFO passkey) required");
        bytes32 qx = vm.envBytes32("L1_PASSKEY_QX");
        bytes32 qy = vm.envBytes32("L1_PASSKEY_QY");
        require(P256.isValidPublicKey(qx, qy), "CFO passkey: not a valid P-256 public key");
        if (vm.envExists("PASSKEY_TEST_KEY")) {
            (uint256 sx,) = vm.publicKeyP256(vm.envUint("PASSKEY_TEST_KEY"));
            require(bytes32(sx) != qx, "that is the software test key, not the CFO passkey");
        }
        _deployGovernor(qx, qy, string.concat("./deployments/", vm.toString(block.chainid), "-float402-cfo.json"));
    }

    function _deployGovernor(bytes32 qx, bytes32 qy, string memory outPath) internal {
        _expectL1();
        string memory cPath = vm.envOr("FLOAT402_DEPLOYMENT", string("./deployments/43113-float402.json"));
        address receiver = vm.parseJsonAddress(vm.readFile(cPath), ".Float402ControlReceiver");
        bytes32 cId = vm.envBytes32("C_BLOCKCHAIN_ID");
        require(cId != bytes32(0) && receiver != address(0), "C_BLOCKCHAIN_ID / receiver");
        address teleporter = vm.envOr("TELEPORTER_ADDRESS", TELEPORTER);
        require(teleporter.code.length > 0, "no TeleporterMessenger on this L1");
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
        vm.writeJson(vm.serializeAddress(k, "peer", receiver), outPath);
    }

    /// @notice The demo L1 transaction, PREPARED (not sent): a passkey-signed "freeze agent X" order to the C-Chain receiver.
    ///         Reads the governor's nonce / peer / actionHash from the L1, signs the WebAuthn assertion with PASSKEY_TEST_KEY and
    ///         writes the complete `submit(target, data, auth)` calldata to deployments/<chainId>-float402-freeze.json. Nothing is
    ///         broadcast (see the contract NatSpec: forge cannot execute the Warp precompile call inside `submit`).
    function freezeCalldata() external {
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
        bytes memory callData = abi.encodeCall(PasskeyPolicyGovernor.submit, (target, data, auth));

        console2.log("order nonce", n);
        console2.log("frozen agent", agent);
        console2.log("target (receiver)", target);
        console2.log("actionHash");
        console2.logBytes32(challenge);
        console2.log("submit calldata bytes", callData.length);

        string memory k = "freeze";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "governor", address(governor));
        vm.serializeAddress(k, "target", target);
        vm.serializeAddress(k, "agent", agent);
        vm.serializeUint(k, "nonce", n);
        vm.serializeBytes32(k, "actionHash", challenge);
        vm.writeJson(
            vm.serializeBytes(k, "calldata", callData),
            string.concat(_deploymentDir(), "/", vm.toString(block.chainid), "-float402-freeze.json")
        );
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
