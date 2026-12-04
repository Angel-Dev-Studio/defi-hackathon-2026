// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {ICircuitBreaker} from "./ICircuitBreaker.sol";
import {IMarketAdapter} from "./IMarketAdapter.sol";
import {IPolicyRegistry} from "./IPolicyRegistry.sol";
import {IProofVault} from "./IProofVault.sol";
import {IRiskEngine} from "./IRiskEngine.sol";
import {
    BPS, MarketConfig, MoveReason, Policy, PolicyViolation, TripCause, Violation, ZeroAddress
} from "./ProofVaultTypes.sol";

/// @title ProofVault
/// @notice ERC4626 vault with policy-gated market allocations and reserve-first withdrawals.
contract ProofVault is ERC4626, ReentrancyGuard, IProofVault {
    using SafeERC20 for IERC20;

    address public immutable policyRegistry;
    address public immutable adapter;

    constructor(IERC20 asset_, address policyRegistry_, address adapter_, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        ERC4626(asset_)
    {
        if (address(asset_) == address(0) || policyRegistry_ == address(0) || adapter_ == address(0)) {
            revert ZeroAddress();
        }
        policyRegistry = policyRegistry_;
        adapter = adapter_;
    }

    function totalAssets() public view override returns (uint256 assets) {
        assets = idle();
        IPolicyRegistry registry = IPolicyRegistry(policyRegistry);
        bytes32[] memory markets = registry.marketIds();
        IMarketAdapter marketAdapter = IMarketAdapter(adapter);
        ICircuitBreaker breaker = ICircuitBreaker(registry.breaker());
        IRiskEngine risk = IRiskEngine(registry.riskEngine());
        // Unset addresses and accounts without contract code cannot provide valuation data.
        bool stressValuationAvailable = address(breaker).code.length != 0 && address(risk).code.length != 0;

        for (uint256 i; i < markets.length; ++i) {
            bytes32 marketId = markets[i];
            uint256 marketAssets = marketAdapter.assetsIn(marketId);
            if (stressValuationAvailable && marketAssets != 0) {
                marketAssets = _marketValue(registry, breaker, risk, marketId, marketAssets);
            }
            assets += marketAssets;
        }
    }

    function _marketValue(
        IPolicyRegistry registry,
        ICircuitBreaker breaker,
        IRiskEngine risk,
        bytes32 marketId,
        uint256 marketAssets
    ) private view returns (uint256) {
        try breaker.check(marketId) returns (TripCause cause) {
            if (cause == TripCause.None && !registry.isMarketPaused(marketId)) return marketAssets;
        } catch {}

        uint256 lossBps;
        try risk.stressLossBps(marketId) returns (uint256 stressBps) {
            lossBps = Math.min(BPS, stressBps);
        } catch {
            MarketConfig memory config = registry.marketConfig(marketId);
            lossBps = Math.min(BPS, uint256(config.shockBps) + config.liquidityPenaltyBps);
        }
        return Math.mulDiv(marketAssets, BPS - lossBps, BPS);
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        return Math.min(convertToAssets(balanceOf(owner)), _reachableLiquidity());
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        uint256 shares = balanceOf(owner);
        uint256 liquidity = _reachableLiquidity();
        if (previewRedeem(shares) <= liquidity) return shares;

        // Redemption rounds down. Stop one share before the first amount that exceeds liquidity.
        return previewWithdraw(liquidity + 1) - 1;
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override nonReentrant {
        super._deposit(caller, receiver, assets, shares);
        emit AuditMove(MoveReason.UserDeposit, bytes32(0), caller, assets, assets, 0, idle());
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        uint256 reserve = idle();
        if (assets > reserve) {
            uint256 shortfall = assets - reserve;
            bytes32[] memory markets = IPolicyRegistry(policyRegistry).marketIds();
            for (uint256 i; i < markets.length && shortfall != 0; ++i) {
                (, shortfall) = _pullFromMarket(markets[i], shortfall, MoveReason.WithdrawQueuePull, caller);
            }
        }

        super._withdraw(caller, receiver, owner, assets, shares);
        emit AuditMove(MoveReason.UserWithdraw, bytes32(0), caller, assets, assets, 0, idle());
    }

    function idle() public view returns (uint256) {
        return IERC20(asset()).balanceOf(address(this));
    }

    function allocation(bytes32 marketId) external view returns (uint256) {
        return IMarketAdapter(adapter).assetsIn(marketId);
    }

    function allocate(bytes32 marketId, uint256 assets) external nonReentrant {
        IPolicyRegistry registry = IPolicyRegistry(policyRegistry);
        address caller = _msgSender();
        if (caller != registry.allocator()) revert PolicyViolation(Violation.NotAllocator);

        MarketConfig memory config = registry.marketConfig(marketId);
        if (!config.approved) revert PolicyViolation(Violation.MarketNotApproved);

        IMarketAdapter marketAdapter = IMarketAdapter(adapter);
        {
            (address loanToken, address collateralToken) = marketAdapter.marketTokens(marketId);
            if (!registry.isAssetApproved(loanToken) || !registry.isAssetApproved(collateralToken)) {
                revert PolicyViolation(Violation.AssetNotApproved);
            }
        }
        if (config.paused) revert PolicyViolation(Violation.MarketPaused);
        ICircuitBreaker breaker = ICircuitBreaker(registry.breaker());
        if (address(breaker).code.length != 0 && breaker.check(marketId) != TripCause.None) {
            revert PolicyViolation(Violation.TripConditionActive);
        }

        uint256 reserve = idle();
        if (assets > reserve) revert PolicyViolation(Violation.InsufficientIdle);

        uint256 managedAssets = totalAssets();
        Policy memory policy = registry.policy();
        if (reserve - assets < Math.mulDiv(managedAssets, policy.minReserveBps, BPS)) {
            revert PolicyViolation(Violation.BelowReserve);
        }

        uint256 positionAfter = marketAdapter.assetsIn(marketId) + assets;
        if (positionAfter > Math.mulDiv(managedAssets, config.capBps, BPS)) {
            revert PolicyViolation(Violation.ExceedsPolicyCap);
        }

        IRiskEngine risk = IRiskEngine(registry.riskEngine());
        if (positionAfter > Math.mulDiv(managedAssets, risk.stressCapBps(marketId), BPS)) {
            revert PolicyViolation(Violation.ExceedsStressCap);
        }
        if (risk.stressLossAfter(marketId, assets) > Math.mulDiv(managedAssets, policy.stressBudgetBps, BPS)) {
            revert PolicyViolation(Violation.StressBudgetExceeded);
        }

        IERC20(asset()).forceApprove(adapter, assets);
        marketAdapter.supply(marketId, assets);
        emit AuditMove(MoveReason.Allocate, marketId, caller, assets, assets, 0, idle());
    }

    function deallocate(bytes32 marketId, uint256 assets) external nonReentrant returns (uint256 withdrawn) {
        address caller = _msgSender();
        if (caller != IPolicyRegistry(policyRegistry).allocator()) revert PolicyViolation(Violation.NotAllocator);
        (withdrawn,) = _pullFromMarket(marketId, assets, MoveReason.Deallocate, caller);
    }

    function breakerWithdraw(bytes32 marketId) external nonReentrant returns (uint256 withdrawn, uint256 shortfall) {
        address caller = _msgSender();
        if (caller != IPolicyRegistry(policyRegistry).breaker()) revert PolicyViolation(Violation.NotBreaker);
        uint256 assets = IMarketAdapter(adapter).assetsIn(marketId);
        return _pullFromMarket(marketId, assets, MoveReason.CircuitBreaker, caller);
    }

    function _reachableLiquidity() private view returns (uint256 liquidity) {
        liquidity = idle();
        bytes32[] memory markets = IPolicyRegistry(policyRegistry).marketIds();
        IMarketAdapter marketAdapter = IMarketAdapter(adapter);
        for (uint256 i; i < markets.length; ++i) {
            bytes32 marketId = markets[i];
            liquidity += Math.min(marketAdapter.assetsIn(marketId), marketAdapter.availableLiquidity(marketId));
        }
    }

    function _pullFromMarket(bytes32 marketId, uint256 requested, MoveReason reason, address actor)
        private
        returns (uint256 withdrawn, uint256 shortfall)
    {
        withdrawn = IMarketAdapter(adapter).withdraw(marketId, requested);
        shortfall = requested - withdrawn;
        emit AuditMove(reason, marketId, actor, requested, withdrawn, shortfall, idle());
    }
}
