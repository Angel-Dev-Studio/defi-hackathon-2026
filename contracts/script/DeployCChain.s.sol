// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IMorpho, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {NavGuardOracle} from "../src/NavGuardOracle.sol";
import {LienReceiver} from "../src/LienReceiver.sol";
import {TestUSDC} from "../src/mocks/TestUSDC.sol";

/// @notice Deploys the C-Chain half of LienLink to Fuji:
///   NavGuardOracle, LienReceiver, Morpho Blue, AdaptiveCurveIrm, one market.
/// Usage: forge script script/DeployCChain.s.sol --rpc-url fuji --broadcast
contract DeployCChain is Script {
    using MarketParamsLib for MarketParams;

    address constant TELEPORTER = 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf;
    uint256 constant LLTV = 0.77e18;
    address constant HACKATHON_USDC = 0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a;

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);

        // Loan asset: the hackathon's own Fuji test USDC (6 decimals, faucet 0x68Eb…b539, 1,000/day per wallet).
        // Set LOAN_TOKEN=0 to deploy our TestUSDC mock instead.
        address loan = vm.envOr("LOAN_TOKEN", HACKATHON_USDC);

        vm.startBroadcast(pk);
        if (loan == address(0)) loan = address(new TestUSDC());
        TestUSDC usdc = TestUSDC(loan);
        // maxAge 6h, fuse on a single move > 10%, confirmation window 60s (demo-sized; production: hours)
        NavGuardOracle oracle = new NavGuardOracle(deployer, 6, 18, 6 hours, 1_000, 60);
        LienReceiver receiver = new LienReceiver(TELEPORTER, deployer, "LienLink Receipt tBOND", "llBOND");
        oracle.setUpdater(address(receiver));
        receiver.setOracle(address(oracle));

        address morpho = deployCode("Morpho.sol:Morpho", abi.encode(deployer));
        address irm = deployCode("AdaptiveCurveIrm.sol:AdaptiveCurveIrm", abi.encode(morpho));
        IMorpho(morpho).enableIrm(irm);
        IMorpho(morpho).enableLltv(LLTV);
        MarketParams memory mp = MarketParams({
            loanToken: address(usdc),
            collateralToken: address(receiver),
            oracle: address(oracle),
            irm: irm,
            lltv: LLTV
        });
        IMorpho(morpho).createMarket(mp);
        receiver.setMarket(morpho);
        vm.stopBroadcast();

        bytes32 marketId = bytes32(abi.encode(mp.id()));
        string memory o = "c";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "LoanToken", address(usdc));
        vm.serializeAddress(o, "NavGuardOracle", address(oracle));
        vm.serializeAddress(o, "LienReceiver", address(receiver));
        vm.serializeAddress(o, "Morpho", morpho);
        vm.serializeAddress(o, "AdaptiveCurveIrm", irm);
        vm.serializeAddress(o, "Teleporter", TELEPORTER);
        vm.serializeUint(o, "lltv", LLTV);
        string memory json = vm.serializeBytes32(o, "marketId", marketId);
        vm.writeJson(json, string.concat("./deployments/", vm.toString(block.chainid), ".json"));
        console2.log("marketId");
        console2.logBytes32(marketId);
    }
}
