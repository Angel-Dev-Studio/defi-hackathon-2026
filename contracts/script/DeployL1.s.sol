// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {PermissionedRWA} from "../src/l1/PermissionedRWA.sol";
import {LienEscrow} from "../src/l1/LienEscrow.sol";

/// @notice Deploys the issuer-L1 half of LienLink and points it at the C-Chain LienReceiver.
/// Env: PRIVATE_KEY, C_RECEIVER (LienReceiver on C-Chain), C_BLOCKCHAIN_ID (bytes32, Fuji C-Chain by default),
///      optional DEMO_ALLOW (comma-separated addresses to allowlist), DEMO_MINT_TO + DEMO_MINT_AMOUNT.
/// Usage: forge script script/DeployL1.s.sol --rpc-url $L1_RPC_URL --broadcast
contract DeployL1 is Script {
    address constant TELEPORTER = 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf;
    bytes32 constant FUJI_C = 0x7fc93d85c6d62c5b2ac0b519c87010ea5294012d1e407030d6acd0021cac10d5;

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address receiver = vm.envAddress("C_RECEIVER");
        bytes32 cId = vm.envOr("C_BLOCKCHAIN_ID", FUJI_C);
        address[] memory allow = vm.envOr("DEMO_ALLOW", ",", new address[](0));

        vm.startBroadcast(pk);
        PermissionedRWA rwa = new PermissionedRWA(deployer, "Tokenized T-Bond 2027 (test)", "tBOND");
        LienEscrow escrow = new LienEscrow(TELEPORTER, deployer, address(rwa), deployer);
        rwa.setAllowed(address(escrow), true);
        for (uint256 i; i < allow.length; i++) rwa.setAllowed(allow[i], true);
        escrow.setPeer(cId, receiver);
        address mintTo = vm.envOr("DEMO_MINT_TO", address(0));
        if (mintTo != address(0)) rwa.mint(mintTo, vm.envOr("DEMO_MINT_AMOUNT", uint256(100_000e18)));
        vm.stopBroadcast();

        string memory o = "l1";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "PermissionedRWA", address(rwa));
        vm.serializeAddress(o, "LienEscrow", address(escrow));
        string memory json = vm.serializeBytes32(o, "peerChain", cId);
        vm.writeJson(json, string.concat("./deployments/", vm.toString(block.chainid), ".json"));
        console2.log("PermissionedRWA", address(rwa));
        console2.log("LienEscrow", address(escrow));
    }
}
