// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {Id, IMorpho, Market, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {MorphoBalancesLib} from "morpho-blue/libraries/periphery/MorphoBalancesLib.sol";
import {F44FixedRateIrm, F44Collateral, F44FixedOracle} from "./F44YieldRehearsal.s.sol";
import {PasskeyAssertion, PasskeyChains} from "./PasskeyPolicy.s.sol";
import {IPolicyRegistry} from "../src/proofvault/IPolicyRegistry.sol";
import {ProofVault} from "../src/proofvault/ProofVault.sol";
import {MarketConfig} from "../src/proofvault/ProofVaultTypes.sol";
import {PolicyAdminReceiver} from "../src/proofvault/l2/PolicyAdminReceiver.sol";
import {PasskeyPolicyGovernor} from "../src/proofvault/l2/PasskeyPolicyGovernor.sol";

abstract contract F47YieldSteps is Script {
    using MarketParamsLib for MarketParams;

    string internal constant DEPLOYMENT = "deployments/43113-f47.json";
    IMorpho internal constant MORPHO = IMorpho(0xA0904d796A2d3CA0C19b7b7E4B8341f2508076b9);
    ProofVault internal constant VAULT = ProofVault(0xF198486587f3847a32aF7E50d127634d55Ed518a);
    IPolicyRegistry internal constant REGISTRY = IPolicyRegistry(0x9b68e2F8E40fFF623B8e3d44C67ab9B527100690);
    PolicyAdminReceiver internal constant RECEIVER = PolicyAdminReceiver(0x1B9e73edF77CCaE2D7514d6252d8Bf9aE28C20b0);
    PasskeyPolicyGovernor internal constant GOVERNOR =
        PasskeyPolicyGovernor(0x04B4B6A230D83fD914859b00BC3d0DB53D31064b);
    address internal constant USDC = 0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a;
    address internal constant WARP = 0x0200000000000000000000000000000000000005;

    uint256 internal constant RATE = 0.2e18 / uint256(365 days);
    uint256 internal constant LLTV = 0.86e18;
    uint256 internal constant PRICE = 10e24; // 1 F44C (18 decimals) = 10 USDC (6 decimals)
    uint256 internal constant COLLATERAL = 100e18;
    uint16 internal constant CAP_BPS = 2_000;
    uint16 internal constant SHOCK_BPS = 500;
    uint16 internal constant PENALTY_BPS = 1_000;
    uint256 internal constant UTILIZATION_BPS = 8_000;
    uint256 internal constant BPS = 10_000;

    modifier onlyFuji() {
        require(block.chainid == PasskeyChains.FUJI_CHAIN_ID, "expected Fuji (43113)");
        _;
    }

    function _checkReceiverBase() internal view {
        require(REGISTRY.policyAdmin() == address(RECEIVER), "receiver is not policy admin");
        require(RECEIVER.registry() == address(REGISTRY), "receiver registry mismatch");
        require(address(RECEIVER.teleporter()) == PasskeyChains.TELEPORTER, "receiver Teleporter mismatch");
    }

    function _checkReceiver() internal view virtual {
        _checkReceiverBase();
        require(
            RECEIVER.peer() == address(GOVERNOR) && RECEIVER.peerChainId() == PasskeyChains.POLICY_L1_ID,
            "receiver peer mismatch"
        );
    }

    function _checkGovernor() internal view {
        require(block.chainid == PasskeyChains.POLICY_L1_CHAIN_ID, "expected policy L1 (161901)");
        require(
            GOVERNOR.peer() == address(RECEIVER) && GOVERNOR.peerChainId() == PasskeyChains.FUJI_C_ID,
            "governor peer mismatch"
        );
        require(address(GOVERNOR.teleporter()) == PasskeyChains.TELEPORTER, "governor Teleporter mismatch");
    }

    function _deployMarket(address borrower) internal returns (MarketParams memory params) {
        address irm = address(new F44FixedRateIrm(RATE));
        address collateral = address(new F44Collateral(borrower, 1_000e18));
        address oracle = address(new F44FixedOracle(PRICE));
        MORPHO.enableIrm(irm);
        params = MarketParams(USDC, collateral, oracle, irm, LLTV);
        MORPHO.createMarket(params);
    }

    function _orderData(MarketParams memory params) internal pure returns (bytes[2] memory data) {
        data[0] = abi.encodeCall(IPolicyRegistry.setAssetApproval, (params.collateralToken, true));
        data[1] =
            abi.encodeCall(IPolicyRegistry.approveMarket, (Id.unwrap(params.id()), CAP_BPS, SHOCK_BPS, PENALTY_BPS));
    }

    function _assertion(bytes memory data, uint256 key)
        internal
        view
        returns (uint256 nonce, PasskeyPolicyGovernor.WebAuthnAuth memory auth)
    {
        nonce = GOVERNOR.nonce();
        bytes32 challenge = GOVERNOR.actionHash(address(REGISTRY), data, nonce);
        auth = PasskeyAssertion.sign(key, challenge, "https://proofvault.app");
    }

    // Foundry runs the script in revm before broadcasting. Only the Avalanche Warp precompile is stubbed there.
    // Use --skip-simulation --slow for real submission so the real L1 estimates and executes the queued transactions.
    function _mockWarp(bytes32 blockchainId) internal {
        vm.mockCall(WARP, abi.encodeWithSignature("getBlockchainID()"), abi.encode(blockchainId));
        vm.mockCall(WARP, abi.encodePacked(bytes4(keccak256("sendWarpMessage(bytes)"))), abi.encode(bytes32(0)));
    }

    function _checkMarket(MarketParams memory params) internal view {
        require(
            MORPHO.idToMarketParams(params.id()).irm == params.irm && params.irm != address(0), "market missing on Fuji"
        );
        require(F44FixedRateIrm(params.irm).ratePerSecond() == RATE, "unexpected IRM");
        require(F44FixedOracle(params.oracle).price() == PRICE, "unexpected oracle");
    }

    function _fundingAmount(MarketParams memory params, address borrower) internal view returns (uint256 allocation) {
        Id id = params.id();
        MarketConfig memory config = REGISTRY.marketConfig(Id.unwrap(id));
        require(REGISTRY.isAssetApproved(params.collateralToken), "asset approval not applied");
        require(config.approved && !config.paused, "market approval not applied or paused");
        require(
            config.capBps == CAP_BPS && config.shockBps == SHOCK_BPS && config.liquidityPenaltyBps == PENALTY_BPS,
            "unexpected market policy"
        );
        Market memory market = MORPHO.market(id);
        require(market.totalSupplyAssets == 0 && market.totalBorrowAssets == 0, "market already funded");
        require(F44Collateral(params.collateralToken).balanceOf(borrower) >= COLLATERAL, "borrower lacks collateral");
        allocation = VAULT.totalAssets() * CAP_BPS / BPS;
        require(allocation * UTILIZATION_BPS / BPS > 0, "nothing to borrow");
    }

    function _allocate(MarketParams memory params, uint256 allocation) internal {
        VAULT.allocate(Id.unwrap(params.id()), allocation);
        console2.log("allocated (USDC base units)", allocation);
    }

    function _borrow(MarketParams memory params, address borrower, uint256 allocation) internal {
        require(F44Collateral(params.collateralToken).approve(address(MORPHO), COLLATERAL), "collateral approve failed");
        MORPHO.supplyCollateral(params, COLLATERAL, borrower, "");
        uint256 amount = allocation * UTILIZATION_BPS / BPS;
        MORPHO.borrow(params, amount, 0, borrower, borrower);
        console2.log("borrowed (USDC base units)", amount);
    }

    function _sharePrice() internal view returns (uint256) {
        // Ask ERC-4626 for a trillion shares to preserve fractional USDC precision (price scaled by 1e18).
        return VAULT.convertToAssets(10 ** (uint256(VAULT.decimals()) + 12));
    }

    function _marketStatus(MarketParams memory params) internal view {
        console2.log("market id");
        console2.logBytes32(Id.unwrap(params.id()));
        console2.log("asset approved", REGISTRY.isAssetApproved(params.collateralToken));
        console2.log("market approved", REGISTRY.isMarketApproved(Id.unwrap(params.id())));
        console2.log("market paused", REGISTRY.isMarketPaused(Id.unwrap(params.id())));
        (uint256 supplyAssets,, uint256 borrowAssets,) = MorphoBalancesLib.expectedMarketBalances(MORPHO, params);
        console2.log("market supply incl. interest (USDC base units)", supplyAssets);
        console2.log("market borrow incl. interest (USDC base units)", borrowAssets);
    }
}

contract F47YieldLive is F47YieldSteps {
    using MarketParamsLib for MarketParams;

    function _deploymentPath() internal pure virtual returns (string memory) {
        return DEPLOYMENT;
    }

    function _checkReceiverBeforeMarket() internal view virtual {
        _checkReceiver();
    }

    function deployMarket() external onlyFuji {
        _checkReceiverBeforeMarket();
        require(msg.sender == MORPHO.owner(), "sender must be Morpho owner");
        address borrower = vm.addr(vm.envUint("BORROWER_KEY"));

        vm.startBroadcast();
        MarketParams memory params = _deployMarket(borrower);
        vm.stopBroadcast();

        string memory key = "market";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeAddress(key, "irm", params.irm);
        vm.serializeAddress(key, "collateral", params.collateralToken);
        vm.serializeAddress(key, "oracle", params.oracle);
        vm.serializeAddress(key, "borrower", borrower);
        // Forge writes this during simulation. status() validates the market actually exists on Fuji.
        vm.writeJson(vm.serializeBytes32(key, "marketId", Id.unwrap(params.id())), _deploymentPath());
        _marketStatus(params);
    }

    function orders() external virtual {
        _checkGovernor();
        require(GOVERNOR.nonce() == vm.envUint("F47_RECEIVER_NEXT_NONCE"), "deliver and verify older orders first");
        (MarketParams memory params,) = _readDeployment();
        uint256 key = vm.envUint("PASSKEY_TEST_KEY");
        (uint256 x, uint256 y) = vm.publicKeyP256(key);
        require(bytes32(x) == GOVERNOR.qx() && bytes32(y) == GOVERNOR.qy(), "passkey does not match governor");

        bytes[2] memory data = _orderData(params);
        _mockWarp(PasskeyChains.POLICY_L1_ID);
        for (uint256 i; i < data.length; ++i) {
            // Read/sign the expected nonce before enabling broadcast, so only submit is queued.
            (uint256 nonce, PasskeyPolicyGovernor.WebAuthnAuth memory auth) = _assertion(data[i], key);
            vm.broadcast();
            bytes32 messageId = GOVERNOR.submit(address(REGISTRY), data[i], auth);
            console2.log("simulated PolicyOrderSent nonce (confirm in L1 receipt)", nonce);
            console2.logBytes32(messageId);
        }
    }

    function fund() external onlyFuji {
        _checkReceiver();
        (MarketParams memory params, address borrower) = _readDeployment();
        _checkMarket(params);
        require(msg.sender == REGISTRY.allocator(), "sender must be allocator");
        uint256 borrowerKey = vm.envUint("BORROWER_KEY");
        require(vm.addr(borrowerKey) == borrower, "borrower key differs from deployment");
        uint256 allocation = _fundingAmount(params, borrower);

        vm.broadcast();
        _allocate(params, allocation);
        vm.startBroadcast(borrowerKey);
        _borrow(params, borrower, allocation);
        vm.stopBroadcast();
    }

    function status() external view onlyFuji {
        console2.log("receiver nextNonce", RECEIVER.nextNonce());
        console2.log("policy admin", REGISTRY.policyAdmin());
        console2.log("vault share price (1e18)", _sharePrice());
        console2.log("vault totalAssets (USDC base units)", VAULT.totalAssets());
        string memory path = _deploymentPath();
        if (!vm.exists(path) || !vm.keyExistsJson(vm.readFile(path), ".marketId")) {
            console2.log("market deployment pending");
            return;
        }
        (MarketParams memory params,) = _readDeployment();
        _checkMarket(params);
        _marketStatus(params);
    }

    function _readDeployment() internal view returns (MarketParams memory params, address borrower) {
        string memory json = vm.readFile(_deploymentPath());
        require(vm.parseJsonUint(json, ".chainId") == PasskeyChains.FUJI_CHAIN_ID, "wrong deployment chain");
        params = MarketParams(
            USDC,
            vm.parseJsonAddress(json, ".collateral"),
            vm.parseJsonAddress(json, ".oracle"),
            vm.parseJsonAddress(json, ".irm"),
            LLTV
        );
        borrower = vm.parseJsonAddress(json, ".borrower");
        require(Id.unwrap(params.id()) == vm.parseJsonBytes32(json, ".marketId"), "deployment market id mismatch");
    }
}

contract F47YieldRehearsal is F47YieldSteps {
    struct TeleporterReceipt {
        uint256 receivedMessageNonce;
        address relayerRewardAddress;
    }

    struct TeleporterMessage {
        uint256 messageNonce;
        address originSenderAddress;
        bytes32 destinationBlockchainID;
        address destinationAddress;
        uint256 requiredGasLimit;
        address[] allowedRelayerAddresses;
        TeleporterReceipt[] receipts;
        bytes message;
    }

    bytes32 internal constant TELEPORTER_SEND = keccak256(
        "SendCrossChainMessage(bytes32,bytes32,(uint256,address,bytes32,address,uint256,address[],(uint256,address)[],bytes),(address,uint256))"
    );

    /// @notice Only fork state is modified. The existing governor's storage is preserved, with a public fixture key.
    function rehearse(string calldata l1Rpc, bytes[] calldata priorOrders) external onlyFuji {
        _checkReceiver();
        uint256 fujiFork = vm.activeFork();
        address borrower = address(0xF47B);
        console2.log("Fuji fork block", block.number);

        vm.startPrank(MORPHO.owner());
        MarketParams memory params = _deployMarket(borrower);
        vm.stopPrank();

        vm.createSelectFork(l1Rpc);
        _checkGovernor();
        console2.log("L1 fork block", block.number);
        uint256 firstNewNonce = GOVERNOR.nonce();
        bytes[2] memory payloads = _ordersOnFork(_orderData(params));

        vm.selectFork(fujiFork);
        _deliverOrders(firstNewNonce, priorOrders, payloads);
        _fundOnFork(params, borrower);
        _marketStatus(params);
        _measureYield();
    }

    function _ordersOnFork(bytes[2] memory orderData) internal returns (bytes[2] memory payloads) {
        uint256 key = uint256(keccak256("F-47 public rehearsal fixture")) >> 1;
        (uint256 x, uint256 y) = vm.publicKeyP256(key);
        PasskeyPolicyGovernor fixture =
            new PasskeyPolicyGovernor(address(GOVERNOR.teleporter()), GOVERNOR.owner(), bytes32(x), bytes32(y));
        vm.etch(address(GOVERNOR), address(fixture).code);
        _mockWarp(PasskeyChains.POLICY_L1_ID);
        for (uint256 i; i < orderData.length; ++i) payloads[i] = _sendOnFork(orderData[i], key);
    }

    function _deliverOrders(uint256 firstNewNonce, bytes[] calldata priorOrders, bytes[2] memory payloads) internal {
        // Some old orders may already have arrived at the pinned Fuji block. Replay only the backlog.
        uint256 start = RECEIVER.nextNonce();
        require(
            start <= firstNewNonce && priorOrders.length == firstNewNonce,
            "incomplete order history or mismatched forks"
        );
        for (uint256 i = start; i < firstNewNonce; ++i) _deliverOnFork(i, _payload(priorOrders[i]));
        for (uint256 i; i < payloads.length; ++i) _deliverOnFork(firstNewNonce + i, payloads[i]);
        require(RECEIVER.nextNonce() == firstNewNonce + payloads.length, "receiver did not apply both new orders");
    }

    function _sendOnFork(bytes memory data, uint256 key) internal returns (bytes memory) {
        vm.recordLogs();
        (uint256 nonce, PasskeyPolicyGovernor.WebAuthnAuth memory auth) = _assertion(data, key);
        bytes32 messageId = GOVERNOR.submit(address(REGISTRY), data, auth);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter == PasskeyChains.TELEPORTER && logs[i].topics[0] == TELEPORTER_SEND
                    && logs[i].topics[1] == messageId
            ) {
                bytes memory payload = _payload(logs[i].data);
                require(
                    keccak256(payload) == keccak256(abi.encode(nonce, address(REGISTRY), data)),
                    "wrong Teleporter payload"
                );
                console2.log("PolicyOrderSent nonce", nonce);
                console2.logBytes32(messageId);
                return payload;
            }
        }
        revert("Teleporter send event missing");
    }

    function _payload(bytes memory eventData) internal pure returns (bytes memory) {
        TeleporterMessage memory message = abi.decode(eventData, (TeleporterMessage));
        require(
            message.originSenderAddress == address(GOVERNOR) && message.destinationAddress == address(RECEIVER),
            "Teleporter peers mismatch"
        );
        require(message.destinationBlockchainID == PasskeyChains.FUJI_C_ID, "Teleporter destination mismatch");
        return message.message;
    }

    function _deliverOnFork(uint256 expectedNonce, bytes memory payload) internal {
        (uint256 nonce, address target, bytes memory data) = abi.decode(payload, (uint256, address, bytes));
        require(nonce == expectedNonce, "incorrect order history nonce");
        vm.recordLogs();
        vm.prank(PasskeyChains.TELEPORTER);
        RECEIVER.receiveTeleporterMessage(PasskeyChains.POLICY_L1_ID, address(GOVERNOR), payload);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter == address(RECEIVER)
                    && logs[i].topics[0] == PolicyAdminReceiver.PolicyOrderApplied.selector
            ) {
                require(
                    uint256(logs[i].topics[1]) == nonce && address(uint160(uint256(logs[i].topics[2]))) == target,
                    "wrong applied order"
                );
                require(abi.decode(logs[i].data, (bytes4)) == bytes4(data), "wrong applied selector");
                console2.log("PolicyOrderApplied nonce", nonce);
                return;
            }
        }
        revert("PolicyOrderApplied missing (order rejected)");
    }

    function _fundOnFork(MarketParams memory params, address borrower) internal {
        uint256 allocation = _fundingAmount(params, borrower);
        vm.prank(REGISTRY.allocator());
        _allocate(params, allocation);
        vm.startPrank(borrower);
        _borrow(params, borrower, allocation);
        vm.stopPrank();
        Market memory market = MORPHO.market(MarketParamsLib.id(params));
        require(market.totalSupplyAssets == allocation, "incorrect supply after funding");
        require(market.totalBorrowAssets == allocation * UTILIZATION_BPS / BPS, "incorrect borrow after funding");
    }

    function _measureYield() internal {
        uint256 start = block.timestamp;
        uint256 initialPrice = _sharePrice();
        console2.log("share price (1e18) t=0", initialPrice);
        console2.log("totalAssets (USDC base units) t=0", VAULT.totalAssets());
        vm.warp(start + 1 hours);
        uint256 hourlyPrice = _sharePrice();
        console2.log("share price (1e18) +1h", hourlyPrice);
        console2.log("totalAssets (USDC base units) +1h", VAULT.totalAssets());
        vm.warp(start + 24 hours);
        uint256 dailyPrice = _sharePrice();
        console2.log("share price (1e18) +24h", dailyPrice);
        console2.log("totalAssets (USDC base units) +24h", VAULT.totalAssets());
        require(initialPrice < hourlyPrice && hourlyPrice < dailyPrice, "share price did not grow");
    }
}
