// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IPolicyRegistry} from "../../../src/proofvault/IPolicyRegistry.sol";
import {IMarketAdapter} from "../../../src/proofvault/IMarketAdapter.sol";
import {IRiskEngine} from "../../../src/proofvault/IRiskEngine.sol";
import {Policy, MarketConfig, TripCause} from "../../../src/proofvault/ProofVaultTypes.sol";

/// @notice Test double of the policy registry: plain storage, NO access control, no events.
///         Lets vault / breaker / risk / lens tests run without the real PolicyRegistry (card independence).
contract MockPolicyRegistry is IPolicyRegistry {
    address public policyAdmin;
    address public pendingPolicyAdmin;
    address public allocator;
    address public breaker;
    address public riskEngine;
    Policy internal _policy;
    mapping(address => bool) public isAssetApproved;
    mapping(bytes32 => MarketConfig) internal _cfg;
    bytes32[] internal _ids;
    mapping(bytes32 => bool) internal _listed;

    constructor(address admin) {
        policyAdmin = admin;
    }

    function policy() external view returns (Policy memory) {
        return _policy;
    }

    function marketConfig(bytes32 id) external view returns (MarketConfig memory) {
        return _cfg[id];
    }

    function isMarketApproved(bytes32 id) external view returns (bool) {
        return _cfg[id].approved;
    }

    function isMarketPaused(bytes32 id) external view returns (bool) {
        return _cfg[id].paused;
    }

    function marketIds() external view returns (bytes32[] memory) {
        return _ids;
    }

    function setPolicy(Policy calldata p) external {
        _policy = p;
    }

    function setAllocator(address a) external {
        allocator = a;
    }

    function setBreaker(address b) external {
        breaker = b;
    }

    function setRiskEngine(address r) external {
        riskEngine = r;
    }

    function setAssetApproval(address token, bool approved) external {
        isAssetApproved[token] = approved;
    }

    function approveMarket(bytes32 id, uint16 capBps, uint16 shockBps, uint16 penaltyBps) external {
        _cfg[id] = MarketConfig(true, false, capBps, shockBps, penaltyBps);
        if (!_listed[id]) {
            _listed[id] = true;
            _ids.push(id);
        }
    }

    function revokeMarket(bytes32 id) external {
        _cfg[id].approved = false;
    }

    function setMarketCap(bytes32 id, uint16 capBps) external {
        _cfg[id].capBps = capBps;
    }

    function setMarketRisk(bytes32 id, uint16 shockBps, uint16 penaltyBps) external {
        _cfg[id].shockBps = shockBps;
        _cfg[id].liquidityPenaltyBps = penaltyBps;
    }

    function unpauseMarket(bytes32 id) external {
        _cfg[id].paused = false;
    }

    function transferPolicyAdmin(address p) external {
        pendingPolicyAdmin = p;
    }

    function acceptPolicyAdmin() external {
        policyAdmin = pendingPolicyAdmin;
        pendingPolicyAdmin = address(0);
    }

    function pauseMarket(bytes32 id, TripCause) external {
        _cfg[id].paused = true;
    }
}

/// @notice Test double of a market adapter: holds USDC per market, liquidity / utilization / price are knobs.
///         supply pulls with transferFrom like the real adapter; withdraw pays min(assets, balance, liquidity).
contract MockMarketAdapter is IMarketAdapter {
    address public immutable asset;
    address public vault;
    mapping(bytes32 => uint256) public assetsIn;
    mapping(bytes32 => uint256) public availableLiquidity;
    mapping(bytes32 => uint256) public utilizationBps;
    mapping(bytes32 => uint256) public collateralPrice;
    mapping(bytes32 => address) internal _collateral;
    uint256 public withdrawCalls;
    uint256 public supplyCalls;

    constructor(address asset_) {
        asset = asset_;
    }

    function setVault(address v) external {
        vault = v;
    }

    function setMarket(bytes32 id, address collateral) external {
        _collateral[id] = collateral;
        availableLiquidity[id] = type(uint256).max;
    }

    function setAssetsIn(bytes32 id, uint256 a) external {
        assetsIn[id] = a;
    }

    function setLiquidity(bytes32 id, uint256 l) external {
        availableLiquidity[id] = l;
    }

    function setUtilization(bytes32 id, uint256 u) external {
        utilizationBps[id] = u;
    }

    function setPrice(bytes32 id, uint256 p) external {
        collateralPrice[id] = p;
    }

    function marketTokens(bytes32 id) external view returns (address, address) {
        return (asset, _collateral[id]);
    }

    function supply(bytes32 id, uint256 assets) external {
        supplyCalls++;
        IERC20(asset).transferFrom(msg.sender, address(this), assets);
        assetsIn[id] += assets;
    }

    function withdraw(bytes32 id, uint256 assets) external returns (uint256 w) {
        withdrawCalls++;
        w = assets;
        if (w > assetsIn[id]) w = assetsIn[id];
        if (w > availableLiquidity[id]) w = availableLiquidity[id];
        assetsIn[id] -= w;
        if (availableLiquidity[id] != type(uint256).max) availableLiquidity[id] -= w;
        IERC20(asset).transfer(msg.sender, w);
    }
}

/// @notice Test double of the risk engine: every output is a knob.
contract MockRiskEngine is IRiskEngine {
    mapping(bytes32 => uint256) public stressLossBps;
    mapping(bytes32 => uint256) public stressCapBps;
    mapping(bytes32 => uint256) public effectiveCapBps;
    uint256 public lossAfter;

    function set(bytes32 id, uint256 lossBps, uint256 stressCap, uint256 effectiveCap) external {
        stressLossBps[id] = lossBps;
        stressCapBps[id] = stressCap;
        effectiveCapBps[id] = effectiveCap;
    }

    function setLossAfter(uint256 v) external {
        lossAfter = v;
    }

    function stressLossAfter(bytes32, uint256) external view returns (uint256) {
        return lossAfter;
    }
}

/// @notice Vault double for breaker and lens tests: records breakerWithdraw calls, returns configured amounts.
contract MockVaultForBreaker {
    uint256 public totalAssets;
    uint256 public totalSupply;
    uint256 public idle;
    uint256 public calls;
    bytes32 public lastMarket;
    uint256 internal _w;
    uint256 internal _s;

    function setBalances(uint256 total, uint256 supply_, uint256 idle_) external {
        totalAssets = total;
        totalSupply = supply_;
        idle = idle_;
    }

    function setResult(uint256 withdrawn, uint256 shortfall) external {
        _w = withdrawn;
        _s = shortfall;
    }

    /// @dev K2 (GPT P0): simulate a reverting exit (e.g. Morpho/adapter failure) inside breakerWithdraw.
    bool public withdrawReverts;

    function setWithdrawReverts(bool r) external {
        withdrawReverts = r;
    }

    function breakerWithdraw(bytes32 id) external returns (uint256, uint256) {
        require(!withdrawReverts, "MockVault: exit reverts");
        calls++;
        lastMarket = id;
        return (_w, _s);
    }
}

/// @notice Breaker double for lens tests.
contract MockBreakerView {
    mapping(bytes32 => uint256) public refPrice;
    mapping(bytes32 => TripCause) public check;

    function set(bytes32 id, uint256 ref, TripCause c) external {
        refPrice[id] = ref;
        check[id] = c;
    }
}
