// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IFloat402Collateral, IFloat402PoolCoverage} from "./IFloat402Collateral.sol";
import {IFloat402Credit} from "./IFloat402Credit.sol";
import {IFloat402ReceivablePool} from "./IFloat402ReceivablePool.sol";
import {IFloat402Receivables} from "./IFloat402Receivables.sol";
import {IFloat402PoolRevenue} from "./IFloat402Revenue.sol";
import {IFloat402Settlement} from "./IFloat402Settlement.sol";
import {IFloat402Treasury} from "./IFloat402Treasury.sol";

/// @notice ERC-4626 pool that buys delivered vendor receivables at a discount and parks idle cash in ProofVault.
contract Float402ReceivablePool is ERC4626, ReentrancyGuard, IFloat402ReceivablePool, IFloat402PoolCoverage, IFloat402PoolRevenue {
    using SafeERC20 for IERC20;

    uint256 public constant override MAX_OPEN = 50;
    uint256 private constant BPS = 10_000;
    uint16 public constant override MAX_PROTOCOL_SHARE_BPS = 2_000;

    address public immutable override proofVault;
    address public override owner;
    address public override operator;
    uint16 public override baseRateBps;
    uint16 public override maxTenorDays;
    // K-07: protocol share of the realized discount (owner = timelock sets it; snapshotted per position at sell)
    uint16 public override protocolShareBps;
    address public override feeRecipient;

    mapping(address => bool) public override treasuryAllowed;
    mapping(address => uint256) public override maxExposure;
    mapping(address => uint256) public override exposure;

    struct OpenKey {
        address treasury;
        uint256 id;
    }

    struct QuoteData {
        uint256 advance;
        uint256 entitled;
        uint256 discount;
        uint256 holdbackRoom;
        uint256 face;
        uint256 tenorDays;
    }

    OpenKey[] private _openKeys;
    mapping(address => mapping(uint256 => uint256)) private _openIndexPlusOne;
    mapping(address => mapping(uint256 => Position)) private _positions;
    mapping(address => mapping(uint256 => uint16)) public override positionShareBps;

    constructor(address asset_, address proofVault_, address owner_)
        ERC20("Float402 Receivable Pool", "f402LP")
        ERC4626(IERC20(asset_))
    {
        if (
            asset_ == address(0) || proofVault_ == address(0) || owner_ == address(0)
                || IERC4626(proofVault_).asset() != asset_
        ) {
            revert InvalidConfig();
        }
        proofVault = proofVault_;
        owner = owner_;
        baseRateBps = 800;
        maxTenorDays = 90;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    function transferOwnership(address newOwner) external override onlyOwner {
        if (newOwner == address(0)) revert InvalidConfig();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    function setOperator(address operator_) external override onlyOwner {
        operator = operator_;
        emit OperatorSet(operator_);
    }

    function setTreasury(address treasury, bool allowed, uint256 maxExposure_) external override onlyOwner {
        treasuryAllowed[treasury] = allowed;
        maxExposure[treasury] = maxExposure_;
        emit TreasurySet(treasury, allowed, maxExposure_);
    }

    function setParams(uint16 baseRateBps_, uint16 maxTenorDays_) external override onlyOwner {
        if (baseRateBps_ > 5_000 || maxTenorDays_ == 0 || maxTenorDays_ > 365) revert InvalidConfig();
        baseRateBps = baseRateBps_;
        maxTenorDays = maxTenorDays_;
        emit ParamsSet(baseRateBps_, maxTenorDays_);
    }

    function setProtocolShare(uint16 shareBps, address feeRecipient_) external override onlyOwner {
        if (shareBps > MAX_PROTOCOL_SHARE_BPS || feeRecipient_ == address(0)) revert InvalidConfig();
        protocolShareBps = shareBps;
        feeRecipient = feeRecipient_;
        emit ProtocolShareSet(shareBps, feeRecipient_);
    }

    function openPositions() external view override returns (uint256) {
        return _openKeys.length;
    }

    function position(address treasury, uint256 id) external view override returns (Position memory) {
        if (_openIndexPlusOne[treasury][id] == 0) revert UnknownPosition();
        return _positions[treasury][id];
    }

    function riskPremiumBps(address treasury, address vendor) public view override returns (uint256) {
        IFloat402Credit.VendorStats memory stats = IFloat402Credit(treasury).vendorStats(vendor);
        uint256 s = stats.settledCount;
        uint256 d = stats.disputedCount;
        uint256 historyTerm = s >= 10 ? 0 : 500 - 50 * s;
        uint256 total = s + d;
        uint256 disputeTerm = total > 0 ? (2_000 * d) / total : 0;
        return historyTerm + disputeTerm;
    }

    function quote(address treasury, uint256 id)
        external
        view
        override
        returns (uint256 advance, uint256 entitled, uint256 discount, uint256 holdbackRoom)
    {
        address rcvAddr = IFloat402Credit(treasury).receivables();
        if (!IFloat402Receivables(rcvAddr).exists(id)) revert UnknownReceivable();
        IFloat402Receivables.Receivable memory r = IFloat402Receivables(rcvAddr).receivable(id);
        if (r.dueAt <= block.timestamp) revert AlreadyDue();
        QuoteData memory q = _price(treasury, r);
        return (q.advance, q.entitled, q.discount, q.holdbackRoom);
    }

    function sell(address treasury, uint256 id, uint256 minAdvance)
        external
        override
        nonReentrant
        returns (uint256 advance)
    {
        if (!treasuryAllowed[treasury]) revert TreasuryNotAllowed();
        address rcvAddr = IFloat402Credit(treasury).receivables();
        if (!IFloat402Receivables(rcvAddr).exists(id)) revert UnknownReceivable();
        if (IERC721(rcvAddr).ownerOf(id) != msg.sender) revert NotTokenOwner();

        IFloat402Receivables.Receivable memory r = IFloat402Receivables(rcvAddr).receivable(id);
        if (r.dueAt <= block.timestamp) revert AlreadyDue();

        QuoteData memory q = _price(treasury, r);
        if (q.tenorDays > maxTenorDays) revert TenorTooLong();
        if (IFloat402Treasury(treasury).encumbered() > IFloat402Treasury(treasury).totalValue()) {
            revert TreasuryUnderwater();
        }
        uint256 newExposure = exposure[treasury] + q.entitled;
        if (newExposure > maxExposure[treasury]) revert ExposureExceeded();
        if (_openKeys.length >= MAX_OPEN) revert TooManyPositions();
        if (q.advance < minAdvance) revert SlippageExceeded();
        if (q.advance > liquidAssets()) revert InsufficientLiquidity();

        _recordPosition(treasury, id, q, r.dueAt, newExposure);
        uint16 shareBps = protocolShareBps; // K-07 D7: snapshot, a later change never reprices this position
        if (shareBps != 0) positionShareBps[treasury][id] = shareBps;

        IERC721(rcvAddr).transferFrom(msg.sender, address(this), id);
        if (q.advance != 0) {
            _ensureCash(q.advance);
            IERC20(asset()).safeTransfer(msg.sender, q.advance);
        }

        emit Bought(treasury, id, msg.sender, q.face, q.entitled, q.advance);
        return q.advance;
    }

    function collect(address treasury, uint256 id) external override nonReentrant returns (uint256 received) {
        if (_openIndexPlusOne[treasury][id] == 0) revert UnknownPosition();
        Position memory pos = _positions[treasury][id];
        address rcvAddr = IFloat402Credit(treasury).receivables();

        // F-23 C12: settle FIRST, while the position is still open. settle calls out (the treasury's ERC-8004 registry);
        // until it returns, totalAssets() keeps counting this position (as a settled one once settledPaid is set), so
        // nothing read during the call sees a NAV without it. deposit/mint are nonReentrant as well (see _deposit).
        received = IFloat402Receivables(rcvAddr).exists(id)
            ? IFloat402Credit(treasury).settle(id)
            : IFloat402Settlement(treasury).settledPaid(id);

        _removePosition(treasury, id);
        exposure[treasury] -= pos.entitled;

        uint256 shareBps = positionShareBps[treasury][id];
        if (shareBps != 0) delete positionShareBps[treasury][id];

        uint256 refund = received > pos.entitled ? received - pos.entitled : 0;
        if (refund != 0) {
            _ensureCash(refund);
            IERC20(asset()).safeTransfer(pos.seller, refund);
        }

        emit Collected(treasury, id, received, refund);

        // K-07 D8: protocol share of the realized discount, never on a loss (kept = received - refund)
        uint256 profit = received - refund > pos.advance ? received - refund - pos.advance : 0;
        uint256 share = profit * shareBps / BPS;
        if (share != 0) {
            _ensureCash(share);
            IERC20(asset()).safeTransfer(feeRecipient, share);
            emit ProtocolShareCharged(treasury, id, profit, share);
        }
    }

    /// @dev K-07 D9: the protocol share still owed on a position settled on the treasury but not collected yet.
    function _owedShare(Position storage pos, uint256 paid, uint256 shareBps) private view returns (uint256) {
        if (shareBps == 0) return 0;
        uint256 kept = Math.min(paid, pos.entitled);
        return kept > pos.advance ? (kept - pos.advance) * shareBps / BPS : 0;
    }

    function parkIdle(uint256 assets) external override nonReentrant onlyOperator {
        IERC20(asset()).forceApprove(proofVault, assets);
        IERC4626(proofVault).deposit(assets, address(this));
        emit Parked(assets);
    }

    function unpark(uint256 assets) external override nonReentrant onlyOperator {
        IERC4626(proofVault).withdraw(assets, address(this), address(this));
        emit Unparked(assets);
    }

    function treasuryCoverage(address treasury) public view override returns (uint256) {
        uint256 e = IFloat402Treasury(treasury).encumbered();
        if (e == 0) return 1e18;
        uint256 value = IFloat402Treasury(treasury).totalValue();
        return value >= e ? 1e18 : Math.mulDiv(value, 1e18, e);
    }

    function totalAssets() public view override returns (uint256) {
        uint256 gross = _cashAndParked();
        uint256 pendingRefunds;
        uint256 len = _openKeys.length;
        address lastTreasury;
        address lastRcv;
        uint256 lastCoverage;

        for (uint256 i; i < len; ++i) {
            OpenKey storage k = _openKeys[i];
            address tr = k.treasury;
            uint256 id = k.id;
            if (tr != lastTreasury) {
                lastTreasury = tr;
                lastRcv = IFloat402Credit(tr).receivables();
                lastCoverage = treasuryCoverage(tr);
            }

            Position storage pos = _positions[tr][id];
            uint256 shareBps = positionShareBps[tr][id];
            if (IFloat402Receivables(lastRcv).exists(id)) {
                uint256 accrued = _accruedValue(pos, shareBps);
                gross += lastCoverage == 1e18 ? accrued : Math.mulDiv(accrued, lastCoverage, 1e18);
            } else {
                uint256 paid = IFloat402Settlement(tr).settledPaid(id);
                uint256 entitled = pos.entitled;
                if (paid > entitled) {
                    pendingRefunds += paid - entitled;
                }
                pendingRefunds += _owedShare(pos, paid, shareBps);
            }
        }

        return gross > pendingRefunds ? gross - pendingRefunds : 0;
    }

    function liquidAssets() public view override returns (uint256) {
        uint256 grossLiquid = _cashAndLiquidParked();
        uint256 pendingRefunds;
        uint256 len = _openKeys.length;
        address lastTreasury;
        address lastRcv;

        for (uint256 i; i < len; ++i) {
            OpenKey storage k = _openKeys[i];
            address tr = k.treasury;
            uint256 id = k.id;
            if (tr != lastTreasury) {
                lastTreasury = tr;
                lastRcv = IFloat402Credit(tr).receivables();
            }

            if (!IFloat402Receivables(lastRcv).exists(id)) {
                uint256 paid = IFloat402Settlement(tr).settledPaid(id);
                Position storage pos = _positions[tr][id];
                uint256 entitled = pos.entitled;
                if (paid > entitled) {
                    pendingRefunds += paid - entitled;
                }
                pendingRefunds += _owedShare(pos, paid, positionShareBps[tr][id]);
            }
        }

        return grossLiquid > pendingRefunds ? grossLiquid - pendingRefunds : 0;
    }

    function maxWithdraw(address owner_) public view override returns (uint256) {
        return Math.min(convertToAssets(balanceOf(owner_)), liquidAssets());
    }

    function maxRedeem(address owner_) public view override returns (uint256) {
        return Math.min(balanceOf(owner_), convertToShares(liquidAssets()));
    }

    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        if (assets != 0) {
            _ensureCash(assets);
        }
        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    /// @dev F-23 C12: deposit and mint take the same lock as withdraw/redeem/sell/collect, so no share can be bought from
    ///      inside a collect (or any other pool call) while the NAV is between two states.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        super._deposit(caller, receiver, assets, shares);
    }

    function _price(address treasury, IFloat402Receivables.Receivable memory r)
        private
        view
        returns (QuoteData memory q)
    {
        uint256 amount = r.amount;
        uint256 disputed = r.disputed;
        uint256 holdbackCap = (amount * r.holdbackBps) / BPS;
        q.face = amount - disputed;
        q.holdbackRoom = holdbackCap - disputed;
        q.entitled = q.face - q.holdbackRoom;
        q.tenorDays = Math.ceilDiv(uint256(r.dueAt) - block.timestamp, 1 days);
        uint256 rateBps = uint256(baseRateBps) + riskPremiumBps(treasury, r.vendor);
        q.discount = (q.entitled * rateBps * q.tenorDays) / (365 * BPS);
        q.advance = q.entitled - q.discount;
    }

    /// @dev K-07 D9: accrues from advance to netEntitled = entitled - floor((entitled - advance) * shareBps / 10_000), the
    ///      value the LPs keep after the protocol share (shareBps 0: exactly the pre-K-07 formula).
    function _accruedValue(Position storage pos, uint256 shareBps) private view returns (uint256) {
        uint256 entitled = pos.entitled;
        uint256 advance = pos.advance;
        if (shareBps != 0) entitled -= (entitled - advance) * shareBps / BPS;
        uint64 dueAt = pos.dueAt;
        if (block.timestamp >= dueAt) return entitled;
        uint256 boughtAt = pos.boughtAt;
        if (block.timestamp <= boughtAt) return advance;
        return advance + ((entitled - advance) * (block.timestamp - boughtAt)) / (uint256(dueAt) - boughtAt);
    }

    function _cashAndParked() private view returns (uint256) {
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        uint256 pvShares = IERC4626(proofVault).balanceOf(address(this));
        uint256 parked = pvShares == 0 ? 0 : IERC4626(proofVault).previewRedeem(pvShares);
        return cash + parked;
    }

    function _cashAndLiquidParked() private view returns (uint256) {
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        uint256 pvShares = IERC4626(proofVault).balanceOf(address(this));
        if (pvShares == 0) return cash;
        uint256 parked = IERC4626(proofVault).previewRedeem(pvShares);
        uint256 withdrawable = IERC4626(proofVault).maxWithdraw(address(this));
        return cash + Math.min(parked, withdrawable);
    }

    function _ensureCash(uint256 needed) private {
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        if (cash < needed) {
            uint256 shortfall = needed - cash;
            IERC4626(proofVault).withdraw(shortfall, address(this), address(this));
            emit Unparked(shortfall);
        }
    }

    function _recordPosition(address treasury, uint256 id, QuoteData memory q, uint64 dueAt, uint256 newExposure)
        private
    {
        _positions[treasury][id] = Position({
            seller: msg.sender,
            face: uint128(q.face),
            entitled: uint128(q.entitled),
            advance: uint128(q.advance),
            boughtAt: uint64(block.timestamp),
            dueAt: dueAt
        });
        _openKeys.push(OpenKey({treasury: treasury, id: id}));
        _openIndexPlusOne[treasury][id] = _openKeys.length;
        exposure[treasury] = newExposure;
    }

    function _removePosition(address treasury, uint256 id) private {
        uint256 idx = _openIndexPlusOne[treasury][id] - 1;
        uint256 lastIdx = _openKeys.length - 1;
        if (idx != lastIdx) {
            OpenKey memory moved = _openKeys[lastIdx];
            _openKeys[idx] = moved;
            _openIndexPlusOne[moved.treasury][moved.id] = idx + 1;
        }
        _openKeys.pop();
        delete _openIndexPlusOne[treasury][id];
        delete _positions[treasury][id];
    }
}
