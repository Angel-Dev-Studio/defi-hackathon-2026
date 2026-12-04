// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IMorpho, MarketParams, Id} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {PolicyRegistry} from "../src/proofvault/PolicyRegistry.sol";
import {ProofVault} from "../src/proofvault/ProofVault.sol";
import {MorphoMarketAdapter} from "../src/proofvault/MorphoMarketAdapter.sol";
import {RiskEngine} from "../src/proofvault/RiskEngine.sol";
import {CircuitBreaker} from "../src/proofvault/CircuitBreaker.sol";
import {ProofVaultLens} from "../src/proofvault/ProofVaultLens.sol";
import {Policy, MarketConfig} from "../src/proofvault/ProofVaultTypes.sol";
import {TestUSDC} from "../src/mocks/TestUSDC.sol";
// MOCK collateral / oracle live in the demo script file: forge allows one concrete contract per script file
// without --tc. Circular import is fine here (no inheritance cycle).
import {DemoMockCollateral, DemoMockOracle} from "./DemoProofVault.s.sol";

/// @notice Shared deploy logic (catalog K10 order). Used by `DeployProofVault` and by `DemoProofVault.runFresh()`.
abstract contract ProofVaultDeployer is Script {
    using MarketParamsLib for MarketParams;

    address internal constant HACKATHON_USDC = 0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a;
    uint256 internal constant LLTV = 0.86e18;
    uint256 internal constant START_PRICE = 10e24; // 1 collateral = 10 USDC

    // K05 example set (same values as K1_ProofVaultIntegrationTest).
    uint16 internal constant MIN_RESERVE_BPS = 2000; // 20% idle reserve
    uint16 internal constant STRESS_BUDGET_BPS = 300; // 3% max portfolio stressed loss
    uint16 internal constant PRICE_DROP_TRIP_BPS = 2000; // breaker at -20% collateral price
    uint16 internal constant UTILIZATION_TRIP_BPS = 9000; // breaker at 90% utilization
    uint16 internal constant MAX_DEVIATION_BPS = 200; // 2% versus the independent feed

    struct Tier {
        string key; // "low" | "mid" | "high"
        string name;
        string symbol;
        uint16 capBps;
        uint16 shockBps;
        uint16 penaltyBps;
    }

    struct MarketOut {
        bytes32 id;
        address collateral;
        address oracle;
        address referenceOracle;
    }

    struct Deployment {
        address deployer;
        address allocator;
        address loanToken;
        bool loanTokenIsMock;
        address morpho;
        address registry;
        address adapter;
        address vault;
        address risk;
        address breaker;
        address lens;
        MarketOut[3] markets;
    }

    function _tiers() internal pure returns (Tier[3] memory t) {
        t[0] = Tier("low", "ProofVault Low-risk Collateral (MOCK)", "mLOW", 5000, 500, 1000);
        t[1] = Tier("mid", "ProofVault Mid-risk Collateral (MOCK)", "mMID", 3000, 1500, 2000);
        t[2] = Tier("high", "ProofVault High-risk Collateral (MOCK)", "mHIGH", 1500, 3000, 3000);
    }

    /// @dev Everything inside one broadcast from `pk`. Deployer = Morpho owner = policy admin (= allocator unless
    ///      ALLOCATOR is set). Interest-free markets (IRM address(0)) keep the demo numbers whole.
    function _deploy(uint256 pk) internal returns (Deployment memory d) {
        d.deployer = vm.addr(pk);
        d.allocator = vm.envOr("ALLOCATOR", d.deployer);
        // LOAN_TOKEN unset -> hackathon Fuji USDC (6 dec); LOAN_TOKEN=0 -> src/mocks/TestUSDC (MOCK, faucet).
        d.loanToken = vm.envOr("LOAN_TOKEN", HACKATHON_USDC);
        Tier[3] memory tiers = _tiers();

        vm.startBroadcast(pk);
        if (d.loanToken == address(0)) {
            d.loanToken = address(new TestUSDC());
            d.loanTokenIsMock = true;
        }

        // 1. Morpho Blue + enable IRM / LLTV
        d.morpho = deployCode("Morpho.sol:Morpho", abi.encode(d.deployer));
        IMorpho(d.morpho).enableIrm(address(0));
        IMorpho(d.morpho).enableLltv(LLTV);

        // 2. three markets with MOCK collateral and separate MOCK market and reference feeds
        for (uint256 i; i < 3; i++) {
            address col = address(new DemoMockCollateral(tiers[i].name, tiers[i].symbol));
            address orc = address(new DemoMockOracle(START_PRICE));
            address referenceOracle = address(new DemoMockOracle(START_PRICE));
            MarketParams memory mp = MarketParams(d.loanToken, col, orc, address(0), LLTV);
            IMorpho(d.morpho).createMarket(mp);
            d.markets[i] = MarketOut(Id.unwrap(mp.id()), col, orc, referenceOracle);
        }

        // 3. ProofVault stack
        d.registry = address(new PolicyRegistry(d.deployer));
        d.adapter = address(new MorphoMarketAdapter(d.morpho, d.loanToken));
        d.vault = address(new ProofVault(IERC20(d.loanToken), d.registry, d.adapter, "ProofVault USDC", "pvUSDC"));
        MorphoMarketAdapter(d.adapter).setVault(d.vault);
        d.risk = address(new RiskEngine(d.registry, d.adapter));
        d.breaker = address(new CircuitBreaker(d.registry, d.adapter, d.vault));
        d.lens = address(new ProofVaultLens(d.vault, d.registry, d.adapter, d.risk, d.breaker));

        // 4. registry settings (K05 example values)
        PolicyRegistry reg = PolicyRegistry(d.registry);
        reg.setPolicy(Policy(MIN_RESERVE_BPS, STRESS_BUDGET_BPS, PRICE_DROP_TRIP_BPS, UTILIZATION_TRIP_BPS));
        reg.setAllocator(d.allocator);
        reg.setBreaker(d.breaker);
        reg.setRiskEngine(d.risk);
        reg.setAssetApproval(d.loanToken, true);
        for (uint256 i; i < 3; i++) {
            reg.setAssetApproval(d.markets[i].collateral, true);
            reg.approveMarket(d.markets[i].id, tiers[i].capBps, tiers[i].shockBps, tiers[i].penaltyBps);
        }

        // 5. arm the breaker on all three markets using the current market prices as snapshots
        CircuitBreaker cb = CircuitBreaker(d.breaker);
        for (uint256 i; i < 3; i++) {
            cb.arm(d.markets[i].id);
        }
        for (uint256 i; i < 3; i++) {
            cb.setReferenceOracle(d.markets[i].id, d.markets[i].referenceOracle, MAX_DEVIATION_BPS);
        }
        vm.stopBroadcast();
    }

    /// @dev Checks the deployed policy, armed snapshots and independent feed bindings.
    function _verify(Deployment memory d) internal view {
        PolicyRegistry reg = PolicyRegistry(d.registry);
        CircuitBreaker cb = CircuitBreaker(d.breaker);
        Policy memory p = reg.policy();
        require(p.minReserveBps == MIN_RESERVE_BPS && p.stressBudgetBps == STRESS_BUDGET_BPS, "verify: policy");
        require(
            p.priceDropTripBps == PRICE_DROP_TRIP_BPS && p.utilizationTripBps == UTILIZATION_TRIP_BPS, "verify: trips"
        );
        require(reg.allocator() == d.allocator && reg.breaker() == d.breaker, "verify: roles");
        require(reg.riskEngine() == d.risk && reg.policyAdmin() == d.deployer, "verify: roles");
        require(reg.isAssetApproved(d.loanToken), "verify: loan asset");
        require(MorphoMarketAdapter(d.adapter).vault() == d.vault, "verify: adapter vault");
        require(reg.marketIds().length == 3, "verify: market count");
        Tier[3] memory tiers = _tiers();
        for (uint256 i; i < 3; i++) {
            MarketConfig memory m = reg.marketConfig(d.markets[i].id);
            require(m.approved && !m.paused, "verify: market state");
            require(
                m.capBps == tiers[i].capBps && m.shockBps == tiers[i].shockBps
                    && m.liquidityPenaltyBps == tiers[i].penaltyBps,
                "verify: market risk"
            );
            require(reg.isAssetApproved(d.markets[i].collateral), "verify: collateral");
            require(cb.refPrice(d.markets[i].id) == START_PRICE, "verify: not armed");
            (address oracle, uint16 maxDeviationBps) = cb.referenceOracle(d.markets[i].id);
            require(
                oracle == d.markets[i].referenceOracle && maxDeviationBps == MAX_DEVIATION_BPS,
                "verify: reference feed"
            );
        }
        console2.log("verify: K05 policy, 3 approved markets, 3 armed, 3 reference feeds: OK");
    }

    function _deploymentsPath() internal view returns (string memory) {
        return string.concat("./deployments/", vm.toString(block.chainid), ".json");
    }

    function _writeJson(Deployment memory d) internal returns (string memory path) {
        Tier[3] memory tiers = _tiers();
        string memory marketsJson;
        for (uint256 i; i < 3; i++) {
            string memory k = string.concat("m_", tiers[i].key);
            vm.serializeBytes32(k, "id", d.markets[i].id);
            vm.serializeAddress(k, "collateral", d.markets[i].collateral);
            vm.serializeAddress(k, "oracle", d.markets[i].oracle);
            vm.serializeAddress(k, "referenceOracle", d.markets[i].referenceOracle);
            vm.serializeUint(k, "maxDeviationBps", MAX_DEVIATION_BPS);
            vm.serializeUint(k, "capBps", tiers[i].capBps);
            vm.serializeUint(k, "shockBps", tiers[i].shockBps);
            string memory one = vm.serializeUint(k, "liquidityPenaltyBps", tiers[i].penaltyBps);
            marketsJson = vm.serializeString("markets", tiers[i].key, one);
        }

        string memory p = "policy";
        vm.serializeUint(p, "minReserveBps", MIN_RESERVE_BPS);
        vm.serializeUint(p, "stressBudgetBps", STRESS_BUDGET_BPS);
        vm.serializeUint(p, "priceDropTripBps", PRICE_DROP_TRIP_BPS);
        string memory policyJson = vm.serializeUint(p, "utilizationTripBps", UTILIZATION_TRIP_BPS);

        string memory o = "pv";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "deployer", d.deployer);
        vm.serializeAddress(o, "policyAdmin", d.deployer);
        vm.serializeAddress(o, "allocator", d.allocator);
        vm.serializeAddress(o, "LoanToken", d.loanToken);
        vm.serializeBool(o, "loanTokenIsMock", d.loanTokenIsMock);
        vm.serializeAddress(o, "Morpho", d.morpho);
        vm.serializeAddress(o, "irm", address(0));
        vm.serializeUint(o, "lltv", LLTV);
        vm.serializeAddress(o, "PolicyRegistry", d.registry);
        vm.serializeAddress(o, "MorphoMarketAdapter", d.adapter);
        vm.serializeAddress(o, "ProofVault", d.vault);
        vm.serializeAddress(o, "RiskEngine", d.risk);
        vm.serializeAddress(o, "CircuitBreaker", d.breaker);
        vm.serializeAddress(o, "ProofVaultLens", d.lens);
        vm.serializeString(o, "policy", policyJson);
        string memory json = vm.serializeString(o, "markets", marketsJson);

        vm.createDir("./deployments", true);
        path = _deploymentsPath();
        vm.writeJson(json, path);
    }

    function _logDeployment(Deployment memory d, string memory path) internal pure {
        console2.log("ProofVault stack deployed. JSON:", path);
        console2.log("  LoanToken      ", d.loanToken, d.loanTokenIsMock ? "(MOCK TestUSDC)" : "(hackathon USDC)");
        console2.log("  Morpho         ", d.morpho);
        console2.log("  PolicyRegistry ", d.registry);
        console2.log("  Adapter        ", d.adapter);
        console2.log("  ProofVault     ", d.vault);
        console2.log("  RiskEngine     ", d.risk);
        console2.log("  CircuitBreaker ", d.breaker);
        console2.log("  ProofVaultLens ", d.lens);
        Tier[3] memory tiers = _tiers();
        for (uint256 i; i < 3; i++) {
            console2.log("  market", tiers[i].key, "id:");
            console2.logBytes32(d.markets[i].id);
            console2.log("    referenceOracle", d.markets[i].referenceOracle, "maxDeviationBps", MAX_DEVIATION_BPS);
        }
    }
}

/// @notice Deploys ProofVault to Fuji (catalog K10): Morpho Blue, 3 risk-tiered markets with MOCK collateral and
///         MOCK market and reference feeds, PolicyRegistry, adapter, vault, RiskEngine, CircuitBreaker, Lens.
///         Writes ./deployments/<chainId>.json.
/// Simulate: PRIVATE_KEY=0x01 LOAN_TOKEN=0x0000000000000000000000000000000000000000 forge script script/DeployProofVault.s.sol
/// Fuji (Serdar only): forge script script/DeployProofVault.s.sol --rpc-url fuji --broadcast   (key from .env)
contract DeployProofVault is ProofVaultDeployer {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        Deployment memory d = _deploy(pk);
        _verify(d);
        string memory path = _writeJson(d);
        _logDeployment(d, path);
    }
}
