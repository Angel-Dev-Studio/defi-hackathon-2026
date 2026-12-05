// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Float402Receivables} from "./Float402Receivables.sol";
import {IERC8004Reputation} from "./IERC8004Reputation.sol";
import {IFloat402Collateral} from "./IFloat402Collateral.sol";
import {IFloat402ControlPlane} from "./IFloat402ControlPlane.sol";
import {IFloat402Credit} from "./IFloat402Credit.sol";
import {IFloat402Receivables} from "./IFloat402Receivables.sol";
import {IFloat402Reservation} from "./IFloat402Reservation.sol";
import {IFloat402Revenue} from "./IFloat402Revenue.sol";
import {IFloat402Settlement} from "./IFloat402Settlement.sol";
import {IFloat402TokenBucket} from "./IFloat402TokenBucket.sol";
import {IFloat402Treasury} from "./IFloat402Treasury.sol";

interface IFloat402PriceFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @notice Pays agent receipts in cash or issues transferable claims backed by cash and ERC-4626 shares.
contract Float402Treasury is IFloat402Treasury, IFloat402Credit, IFloat402Settlement, IFloat402Collateral, IFloat402TokenBucket, IFloat402ControlPlane, IFloat402Revenue, IFloat402Reservation, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 private constant BPS = 10_000;
    uint256 public constant override MIN_VAULT_COVERAGE_BPS = 11_000;
    uint16 public constant override MAX_FEE_BPS = 100;
    uint32 public constant override MIN_TERM_UNIT = 60;
    uint32 public constant override MAX_TERM_UNIT = 1 days;
    bytes32 public constant override RECEIPT_TYPEHASH =
        keccak256("Receipt(address agent,address vendor,uint256 cumulative,bytes32 requestHash,uint64 deadline)");
    bytes32 public constant override RESERVATION_TYPEHASH =
        keccak256("Reservation(address agent,address vendor,uint256 amount,uint64 expiry,uint256 nonce)");
    uint64 public constant override MAX_RESERVATION_TTL = 1 hours;

    address public immutable override asset;
    address public immutable override vault;
    address public immutable override receivables;
    address public override reputationRegistry;
    address public override owner;
    address public override operator;
    address public override sentinel;
    address public override controlPlane;
    uint256 public override floatTarget;
    uint256 public override encumbered;
    bool public override paymentsPaused;
    // K-07: the Float402 operator (the deployer), its settlement fee and the term unit share one slot (one SLOAD in redeem)
    address public override protocol;
    uint16 public override feeBps;
    uint32 public override termUnit;
    address public override feeRecipient;

    struct PriceGateConfig {
        address feed;
        uint16 maxDeviationBps;
        uint32 maxStaleness;
    }

    /// @dev Token buckets in scaled units: hourScaled = tokens * 3600, dayScaled = tokens * 86400, so a refill of
    ///      elapsedSeconds * limit is exact (no rounding loss).
    struct Bucket {
        uint256 hourScaled;
        uint256 dayScaled;
        uint64 last;
    }

    PriceGateConfig public override priceGate;
    mapping(address => AgentConfig) private _agents;
    mapping(address => bool) private _vendors;
    mapping(address => mapping(address => bool)) private _agentVendors;
    mapping(address => BrakeCause) public override brakeCause;
    mapping(address => mapping(address => uint256)) public override paidCumulative;
    mapping(address => Bucket) private _bucket;
    mapping(address => VendorTerms) private _vendorTerms;
    mapping(address => VendorStats) private _vendorStats;
    mapping(uint256 => uint256) public override settledPaid;
    // F-23 vendor reservations (IFloat402Reservation). Both totals share one slot: one SLOAD in redeem.
    uint128 public override reservedTotal;
    uint128 public override reservedPayNow;
    mapping(address => mapping(address => Hold)) private _holds;
    mapping(address => mapping(uint256 => bool)) public override reservationNonceUsed;

    constructor(address asset_, address vault_, address owner_) EIP712("Float402", "1") {
        if (owner_ == address(0) || IERC4626(vault_).asset() != asset_) revert InvalidConfig();
        asset = asset_;
        vault = vault_;
        receivables = address(new Float402Receivables(address(this), asset_));
        owner = owner_;
        protocol = msg.sender;
        termUnit = 1 days;
        emit OwnershipTransferred(address(0), owner_);
        emit ProtocolTransferred(address(0), msg.sender);
    }

    // F-23 (contract size): modifiers call one private check each instead of inlining it at every use
    modifier onlyOwner() {
        _onlyOwner();
        _;
    }

    function _onlyOwner() private view {
        if (msg.sender != owner) revert NotOwner();
    }

    modifier onlyControlPlane() {
        _onlyControlPlane();
        _;
    }

    function _onlyControlPlane() private view {
        if (msg.sender != controlPlane) revert NotControlPlane();
    }

    modifier onlyOperator() {
        _onlyOperator();
        _;
    }

    function _onlyOperator() private view {
        if (msg.sender != operator) revert NotOperator();
    }

    function transferOwnership(address newOwner) external override onlyOwner {
        if (newOwner == address(0)) revert InvalidConfig();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    // ---- K-07 protocol revenue (IFloat402Revenue): only the protocol role (the deployer), never the company owner

    modifier onlyProtocol() {
        _onlyProtocol();
        _;
    }

    function _onlyProtocol() private view {
        if (msg.sender != protocol) revert NotProtocol();
    }

    function setProtocolFee(uint16 feeBps_, address feeRecipient_) external override onlyProtocol {
        if (feeBps_ > MAX_FEE_BPS || feeRecipient_ == address(0)) revert InvalidConfig();
        feeBps = feeBps_;
        feeRecipient = feeRecipient_;
        emit ProtocolFeeSet(feeBps_, feeRecipient_);
    }

    /// @dev Frozen by the first receivable ever minted (nextId starts at 1), so one treasury never mixes term units.
    function setTermUnit(uint32 unit) external override onlyProtocol {
        if (unit < MIN_TERM_UNIT || unit > MAX_TERM_UNIT) revert InvalidConfig();
        if (Float402Receivables(receivables).nextId() != 1) revert TermUnitLocked();
        termUnit = unit;
        emit TermUnitSet(unit);
    }

    function transferProtocol(address newProtocol) external override onlyProtocol {
        if (newProtocol == address(0)) revert InvalidConfig();
        emit ProtocolTransferred(protocol, newProtocol);
        protocol = newProtocol;
    }

    function setRoles(address operator_, address sentinel_) external override onlyOwner {
        operator = operator_;
        sentinel = sentinel_;
        emit RolesSet(operator_, sentinel_);
    }

    /// @notice Sets an agent's limits. Never mints tokens (K-05 D3/D4): the buckets are first refilled to now with the
    ///         OLD limits, then each is capped at the new capacity; raising a limit does not refill. dailyLimit == 0
    ///         deactivates and clears the buckets; the next activation starts full.
    function setAgent(address agent, AgentConfig calldata cfg) external override onlyOwner {
        if (agent == address(0)) revert InvalidConfig();
        if (cfg.dailyLimit != 0 && !_validLimits(cfg.dailyLimit, cfg.hourlyLimit, cfg.perReceiptMax)) revert InvalidConfig();
        _applyLimits(agent, cfg.dailyLimit, cfg.hourlyLimit, cfg.perReceiptMax, cfg.agentId);
    }

    function _validLimits(uint128 daily, uint128 hourly, uint128 perReceipt) private pure returns (bool) {
        return perReceipt != 0 && perReceipt <= hourly && hourly <= daily;
    }

    /// @dev Shared by setAgent and lowerAgentLimits (F-23: one copy, contract size). K-05 D3/D4: the buckets are refilled
    ///      to now with the OLD limits, then capped at the new capacity (raising never refills); daily 0 clears them; an
    ///      inactive agent that is activated starts full.
    function _applyLimits(address agent, uint128 daily, uint128 hourly, uint128 perReceipt, uint256 agentId) private {
        uint256 oldDaily = _agents[agent].dailyLimit;
        (uint256 hs, uint256 ds) = _tokens(agent);
        if (daily == 0) {
            delete _bucket[agent];
        } else if (oldDaily == 0) {
            _bucket[agent] = Bucket(uint256(hourly) * 1 hours, uint256(daily) * 1 days, uint64(block.timestamp));
        } else {
            _bucket[agent] = Bucket(
                Math.min(hs, uint256(hourly) * 1 hours), Math.min(ds, uint256(daily) * 1 days), uint64(block.timestamp)
            );
        }
        floatTarget = floatTarget - oldDaily + daily;
        _agents[agent] = AgentConfig(daily, hourly, perReceipt, agentId);
        emit AgentSet(agent, daily, hourly, perReceipt, agentId);
    }

    function setControlPlane(address controlPlane_) external override onlyOwner {
        controlPlane = controlPlane_;
        emit ControlPlaneSet(controlPlane_);
    }

    /// @notice K-06 tighten-only: see IFloat402ControlPlane. Buckets are refilled with the old limits, then only capped.
    function lowerAgentLimits(address agent, uint128 dailyLimit, uint128 hourlyLimit, uint128 perReceiptMax)
        external
        override
        onlyControlPlane
    {
        AgentConfig storage cur = _agents[agent];
        if (cur.dailyLimit == 0) revert UnknownAgent();
        if (!_validLimits(dailyLimit, hourlyLimit, perReceiptMax)) revert InvalidConfig();
        if (dailyLimit > cur.dailyLimit || hourlyLimit > cur.hourlyLimit || perReceiptMax > cur.perReceiptMax) {
            revert NotLowering();
        }
        // active and validated: _applyLimits takes the capping branch, exactly as before
        _applyLimits(agent, dailyLimit, hourlyLimit, perReceiptMax, cur.agentId);
    }

    function revokeAgentVendor(address agent, address vendor) external override onlyControlPlane {
        _agentVendors[agent][vendor] = false;
        emit AgentVendorSet(agent, vendor, false);
    }

    function recordControl(bytes32 ref) external override onlyControlPlane {
        emit ControlRecorded(ref, msg.sender);
    }

    function agentConfig(address agent) external view override returns (AgentConfig memory) {
        return _agents[agent];
    }

    function setVendor(address vendor, bool allowed) external override onlyOwner {
        _vendors[vendor] = allowed;
        emit VendorSet(vendor, allowed);
    }

    function setVendorTerms(address vendor, VendorTerms calldata terms) external override onlyOwner {
        if (terms.termsDays > 365 || terms.holdbackBps > 5_000) revert InvalidConfig();
        _vendorTerms[vendor] = terms;
        emit VendorTermsSet(vendor, terms.termsDays, terms.holdbackBps, terms.agentId);
    }

    function vendorTerms(address vendor) external view override returns (VendorTerms memory) {
        return _vendorTerms[vendor];
    }

    function vendorStats(address vendor) external view override returns (VendorStats memory) {
        return _vendorStats[vendor];
    }

    function setAgentVendor(address agent, address vendor, bool allowed) external override onlyOwner {
        _agentVendors[agent][vendor] = allowed;
        emit AgentVendorSet(agent, vendor, allowed);
    }

    function isVendorAllowed(address agent, address vendor) public view override returns (bool) {
        return _vendors[vendor] && _agentVendors[agent][vendor];
    }

    function setPriceGate(address feed, uint16 maxDeviationBps, uint32 maxStaleness) external override onlyOwner {
        if (feed == address(0)) {
            maxDeviationBps = 0;
            maxStaleness = 0;
        } else if (maxDeviationBps == 0 || maxDeviationBps > BPS || maxStaleness == 0) {
            revert InvalidConfig();
        }
        priceGate = PriceGateConfig(feed, maxDeviationBps, maxStaleness);
        emit PriceGateSet(feed, maxDeviationBps, maxStaleness);
    }

    /// @dev Isolate both calls and ABI decoding so even malformed feed responses are caught by priceGateStatus.
    function readPriceFeed() external view returns (uint8 decimals, int256 answer, uint256 updatedAt) {
        IFloat402PriceFeed feed = IFloat402PriceFeed(priceGate.feed);
        decimals = feed.decimals();
        (, answer,, updatedAt,) = feed.latestRoundData();
    }

    function priceGateStatus() public view override returns (bool ok, uint256 deviationBps) {
        PriceGateConfig memory gate = priceGate;
        if (gate.feed == address(0)) return (true, 0);
        try this.readPriceFeed() returns (uint8 decimals, int256 answer, uint256 updatedAt) {
            if (
                answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp
                    || block.timestamp - updatedAt > gate.maxStaleness
            ) {
                return (false, type(uint256).max);
            }
            deviationBps = _deviationBps(uint256(answer), decimals);
            return (deviationBps <= gate.maxDeviationBps, deviationBps);
        } catch {
            return (false, type(uint256).max);
        }
    }

    function _deviationBps(uint256 price, uint8 decimals) private pure returns (uint256) {
        if (decimals < 4) {
            uint256 peg = 10 ** uint256(decimals);
            uint256 delta = price > peg ? price - peg : peg - price;
            uint256 scale = BPS / peg;
            return delta > type(uint256).max / scale ? type(uint256).max : delta * scale;
        }
        // One basis point is 10**(decimals - 4) feed units. If that cannot fit,
        // every positive int256 price is strictly between zero and one basis point.
        if (decimals > 81) return BPS - 1;
        uint256 unitsPerBps = 10 ** uint256(decimals - 4);
        uint256 priceBps = price / unitsPerBps;
        if (priceBps >= BPS) return priceBps - BPS;
        return BPS - Math.ceilDiv(price, unitsPerBps);
    }

    function pokePriceGate() external override returns (bool paused) {
        if (!paymentsPaused) {
            (bool ok, uint256 deviationBps) = priceGateStatus();
            if (!ok) {
                paymentsPaused = true;
                emit PaymentsPaused(msg.sender, deviationBps);
            }
        }
        return paymentsPaused;
    }

    function resumePayments() external override onlyOwner {
        (bool ok,) = priceGateStatus();
        if (!ok) revert GateStillFailing();
        if (paymentsPaused) {
            paymentsPaused = false;
            emit PaymentsResumed(msg.sender);
        }
    }

    function brake(address agent) external override {
        BrakeCause cause = msg.sender == owner
            ? BrakeCause.Owner
            : msg.sender == sentinel ? BrakeCause.Sentinel : msg.sender == controlPlane ? BrakeCause.ControlPlane : BrakeCause.None;
        if (cause == BrakeCause.None) revert NotSentinelOrOwner();
        if (brakeCause[agent] == BrakeCause.None) _brake(agent, cause, 0);
    }

    function _brake(address agent, BrakeCause cause, uint256 attemptedAmount) private {
        brakeCause[agent] = cause;
        emit AgentBraked(agent, cause, msg.sender, attemptedAmount);
    }

    function unbrake(address agent) external override onlyOwner {
        if (brakeCause[agent] != BrakeCause.None) {
            delete brakeCause[agent];
            emit AgentUnbraked(agent, msg.sender);
        }
    }

    function hashReceipt(Receipt calldata r) public view override returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(RECEIPT_TYPEHASH, r.agent, r.vendor, r.cumulative, r.requestHash, r.deadline))
        );
    }

    /// @dev Current scaled tokens of both buckets: stored + elapsed * limit, capped at capacity (limit * period). Exact,
    ///      no rounding. Overflow-safe: elapsed < 2^64 and limits are uint128. (0, 0) for an inactive agent.
    function _tokens(address agent) private view returns (uint256 hs, uint256 ds) {
        AgentConfig storage cfg = _agents[agent];
        if (cfg.dailyLimit == 0) return (0, 0);
        Bucket storage b = _bucket[agent];
        uint256 elapsed = block.timestamp - b.last;
        hs = Math.min(b.hourScaled + elapsed * cfg.hourlyLimit, uint256(cfg.hourlyLimit) * 1 hours);
        ds = Math.min(b.dayScaled + elapsed * cfg.dailyLimit, uint256(cfg.dailyLimit) * 1 days);
    }

    /// @inheritdoc IFloat402TokenBucket
    function hourlyAvailable(address agent) public view override returns (uint256) {
        (uint256 hs,) = _tokens(agent);
        return hs / 1 hours;
    }

    /// @inheritdoc IFloat402TokenBucket
    function dailyAvailable(address agent) public view override returns (uint256) {
        (, uint256 ds) = _tokens(agent);
        return ds / 1 days;
    }

    function spentInDay(address agent) public view override returns (uint256) {
        uint256 limit = _agents[agent].dailyLimit;
        return limit == 0 ? 0 : limit - dailyAvailable(agent);
    }

    function spentInHour(address agent) public view override returns (uint256) {
        AgentConfig storage cfg = _agents[agent];
        return cfg.dailyLimit == 0 ? 0 : cfg.hourlyLimit - hourlyAvailable(agent);
    }

    function _paymentsOpen() private view returns (bool) {
        if (paymentsPaused) return false;
        (bool ok,) = priceGateStatus();
        return ok;
    }

    function _remaining(uint256 limit, uint256 used) private pure returns (uint256) {
        return limit > used ? limit - used : 0;
    }

    /// @dev F-23: a live hold of this vendor adds to what it may serve (it skips the brake, gate and bucket checks in
    ///      redeem); the rest is today's cap with held cash excluded. Without reservations: identical to before.
    function available(address agent, address vendor) external view override returns (uint256) {
        AgentConfig storage cfg = _agents[agent];
        if (cfg.dailyLimit == 0 || !isVendorAllowed(agent, vendor)) return 0;
        uint256 held = _liveHold(agent, vendor);
        uint256 cap;
        if (brakeCause[agent] == BrakeCause.None && _paymentsOpen()) {
            cap = Math.min(
                Math.min(dailyAvailable(agent), hourlyAvailable(agent)),
                Math.min(cfg.perReceiptMax, _remaining(floatBalance(), reservedPayNow))
            );
            if (encumbered != 0 || reservedTotal != 0) cap = Math.min(cap, freeAssets());
        }
        return Math.min(cfg.perReceiptMax, held + cap);
    }

    function _liveHold(address agent, address vendor) private view returns (uint256) {
        Hold storage h = _holds[agent][vendor];
        return block.timestamp > h.expiry ? 0 : h.amount;
    }

    /// @dev agent active (UnknownAgent) and vendor allowed for it (VendorNotAllowed), in that order
    function _activeFor(address agent, address vendor) private view returns (AgentConfig storage cfg) {
        cfg = _agents[agent];
        if (cfg.dailyLimit == 0) revert UnknownAgent();
        if (!isVendorAllowed(agent, vendor)) revert VendorNotAllowed();
    }

    /// @dev payments open (PaymentsArePaused) and agent not braked (AgentIsBraked), in that order
    function _requireOpen(address agent) private view {
        if (!_paymentsOpen()) revert PaymentsArePaused();
        BrakeCause cause = brakeCause[agent];
        if (cause != BrakeCause.None) revert AgentIsBraked(cause);
    }

    function _checkSigner(bytes32 digest, bytes calldata signature, address expected) private pure {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || signer != expected) revert InvalidSignature();
    }

    function _receiptIncrement(Receipt calldata r, bytes calldata signature) private view returns (uint256) {
        _checkSigner(hashReceipt(r), signature, r.agent);
        if (block.timestamp > r.deadline) revert ReceiptExpired();
        AgentConfig storage cfg = _activeFor(r.agent, r.vendor);
        uint256 previous = paidCumulative[r.agent][r.vendor];
        if (r.cumulative <= previous) revert NothingToPay();
        uint256 increment = r.cumulative - previous;
        if (increment > cfg.perReceiptMax) revert OverReceiptMax();
        return increment;
    }

    function redeem(Receipt calldata r, bytes calldata signature)
        external
        override
        nonReentrant
        returns (uint256 paid)
    {
        paid = _receiptIncrement(r, signature);
        // F-23: a live hold of this (agent, vendor) pays first; it was already budgeted (buckets) and held (free assets),
        // and an accepted hold is honoured through a brake or a paused gate. Only the excess runs today's checks.
        Hold storage h = _holds[r.agent][r.vendor];
        uint256 covered;
        if (h.amount != 0) {
            if (block.timestamp > h.expiry) _release(r.agent, r.vendor, h);
            else covered = Math.min(paid, h.amount);
        }
        uint256 excess = paid - covered;
        if (excess != 0) {
            _requireOpen(r.agent);
            (uint256 hs, uint256 ds) = _tokens(r.agent);
            if (excess * 1 days > ds) revert OverDailyLimit();
            if (excess * 1 hours > hs) {
                _brake(r.agent, BrakeCause.Velocity, paid);
                return 0;
            }
            _bucket[r.agent] = Bucket(hs - excess * 1 hours, ds - excess * 1 days, uint64(block.timestamp));
        }
        VendorTerms storage terms = _vendorTerms[r.vendor];
        bool payNow = terms.termsDays == 0;
        if (payNow) {
            // the cash left after paying must still cover every OTHER pay-now hold
            if (floatBalance() + (h.payNow ? covered : 0) < paid + reservedPayNow) revert InsufficientFloat();
            if ((encumbered != 0 || reservedTotal != 0) && excess > freeAssets()) revert ExceedsFree();
        } else if (excess > freeAssets()) {
            revert ExceedsFree();
        }
        if (covered != 0) {
            uint128 used = uint128(covered);
            h.amount -= used;
            reservedTotal -= used;
            if (h.payNow) reservedPayNow -= used;
            emit ReservationUsed(r.agent, r.vendor, covered, h.amount);
        }

        paidCumulative[r.agent][r.vendor] = r.cumulative;
        // K-07 D3-D5: the vendor pays the settlement fee out of the gross increment; everything above counted gross.
        uint256 fee = paid * feeBps / BPS;
        uint256 net = paid - fee;
        // The per-receipt limit also bounds each individual payment to uint128.
        _vendorStats[r.vendor].lastProof = r.requestHash;
        if (payNow) {
            _vendorStats[r.vendor].paidVolume += uint128(net);
            _send(r.vendor, net);
        } else {
            // the fee is never a promise: paid in cash now (never from held cash), the receivable is the vendor's net claim
            if (fee + reservedPayNow > floatBalance()) revert InsufficientFloat();
            _createReceivable(r, uint128(net), terms);
        }
        if (fee != 0) {
            _send(feeRecipient, fee);
            emit SettlementFeeCharged(r.vendor, r.agent, paid, fee);
        }
        // F-23 B: 110% coverage at mint. A draw fully inside a hold leaves CV unchanged, so only new money is checked.
        if (!payNow && excess != 0 && !_coveredNow()) revert CollateralBuffer();
        emit Redeemed(r.agent, r.vendor, r.cumulative, paid, r.requestHash);
    }

    // ---- F-23 vendor reservations (IFloat402Reservation)

    function hashReservation(Reservation calldata r) public view override returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(RESERVATION_TYPEHASH, r.agent, r.vendor, r.amount, r.expiry, r.nonce)));
    }

    function reserve(Reservation calldata r, bytes calldata signature) external override {
        _checkSigner(hashReservation(r), signature, r.agent);
        if (reservationNonceUsed[r.agent][r.nonce]) revert ReservationNonceUsed();
        if (r.expiry <= block.timestamp || r.expiry > block.timestamp + MAX_RESERVATION_TTL) revert BadReservationExpiry();
        AgentConfig storage cfg = _activeFor(r.agent, r.vendor);
        if (r.amount == 0) revert InvalidAmount();
        if (r.amount > cfg.perReceiptMax) revert OverReceiptMax();
        _requireOpen(r.agent);
        Hold storage h = _holds[r.agent][r.vendor];
        if (h.amount != 0) {
            if (block.timestamp <= h.expiry) revert ReservationExists();
            _release(r.agent, r.vendor, h);
        }
        (uint256 hs, uint256 ds) = _tokens(r.agent);
        if (r.amount * 1 days > ds) revert OverDailyLimit();
        if (r.amount * 1 hours > hs) revert OverHourlyLimit();
        if (r.amount > freeAssets()) revert ExceedsFree();
        bool payNow = _vendorTerms[r.vendor].termsDays == 0;
        if (payNow && floatBalance() < r.amount + reservedPayNow) revert InsufficientFloat();

        reservationNonceUsed[r.agent][r.nonce] = true;
        _bucket[r.agent] = Bucket(hs - r.amount * 1 hours, ds - r.amount * 1 days, uint64(block.timestamp));
        uint128 amount = uint128(r.amount);
        reservedTotal += amount;
        if (payNow) reservedPayNow += amount;
        h.amount = amount;
        h.expiry = r.expiry;
        h.payNow = payNow;
        emit Reserved(r.agent, r.vendor, r.amount, r.expiry, r.nonce, payNow);
        // F-23 B: the hold counts like encumbered in the coverage rule
        if (!_coveredNow()) revert CollateralBuffer();
    }

    function release(address agent, address vendor) external override returns (uint256) {
        Hold storage h = _holds[agent][vendor];
        if (h.amount == 0) revert NoReservation();
        if (msg.sender != vendor && block.timestamp <= h.expiry) revert NotReleasable();
        return _release(agent, vendor, h);
    }

    /// @dev Frees the remainder. The agent's buckets are not refunded (conservative).
    function _release(address agent, address vendor, Hold storage h) private returns (uint256 amount) {
        uint128 a = h.amount;
        h.amount = 0;
        reservedTotal -= a;
        if (h.payNow) reservedPayNow -= a;
        emit ReservationReleased(agent, vendor, a, msg.sender);
        return a;
    }

    function reservation(address agent, address vendor) external view override returns (Hold memory) {
        return _holds[agent][vendor];
    }


    function _createReceivable(Receipt calldata r, uint128 amount, VendorTerms storage terms) private {
        uint64 createdAt = uint64(block.timestamp);
        uint64 dueAt = createdAt + uint64(terms.termsDays) * termUnit;
        encumbered += amount;
        uint256 id = IFloat402Receivables(receivables).mint(
            r.vendor,
            IFloat402Receivables.Receivable({
                agent: r.agent,
                vendor: r.vendor,
                amount: amount,
                disputed: 0,
                createdAt: createdAt,
                dueAt: dueAt,
                holdbackBps: terms.holdbackBps
            })
        );
        emit ReceivableCreated(id, r.agent, r.vendor, amount, dueAt);
    }

    function dispute(uint256 id, uint256 amount) external override onlyOwner {
        IFloat402Receivables token = IFloat402Receivables(receivables);
        // receivable() checks existence before any dispute or settlement condition.
        IFloat402Receivables.Receivable memory claim = token.receivable(id);
        if (block.timestamp >= claim.dueAt) revert DisputeWindowClosed();
        if (amount == 0) revert InvalidAmount();
        uint256 cap = uint256(claim.amount) * claim.holdbackBps / BPS;
        if (amount > cap - claim.disputed) revert OverHoldback();

        uint128 totalDisputed = claim.disputed + uint128(amount);
        token.setDisputed(id, totalDisputed);
        encumbered -= amount;
        if (claim.disputed == 0) {
            _vendorStats[claim.vendor].disputedCount++;
            _autoFeedback(claim.vendor, id, -100, "disputed");
        }
        emit ReceivableDisputed(id, amount, totalDisputed);
    }

    function settle(uint256 id) external override nonReentrant returns (uint256 paid) {
        Float402Receivables token = Float402Receivables(receivables);
        IFloat402Receivables.Receivable memory claim = token.receivable(id);
        if (block.timestamp < claim.dueAt) revert NotDue();
        paid = claim.amount - claim.disputed;
        // F-23: cash held for pay-now vendors is not used; the shortfall comes from the vault (reverts if it cannot)
        uint256 cash = floatBalance();
        uint256 keep = paid + reservedPayNow;
        if (cash < keep) _refill(keep - cash);

        address holder = token.ownerOf(id);
        encumbered -= paid;
        settledPaid[id] = paid;
        token.burn(id);
        if (paid != 0) _send(holder, paid);
        VendorStats storage stats = _vendorStats[claim.vendor];
        stats.settledCount++;
        stats.paidVolume += uint128(paid);
        if (claim.disputed == 0) _autoFeedback(claim.vendor, id, 100, "settled");
        emit ReceivableSettled(id, holder, paid);
    }

    function setReputationRegistry(address registry) external override onlyOwner {
        reputationRegistry = registry;
        emit ReputationRegistrySet(registry);
    }

    function _autoFeedback(address vendor, uint256 id, int128 value, string memory tag) private {
        address registry = reputationRegistry;
        uint256 agentId = _vendorTerms[vendor].agentId;
        if (registry == address(0) || agentId == 0) return;

        bool ok;
        // Solidity's contract-existence check can fail before control reaches catch.
        if (registry.code.length != 0) ok = _giveFeedback(registry, agentId, value, tag, bytes32(id), false);
        emit ReputationWritten(vendor, agentId, value, ok);
    }

    /// @dev F-23 (contract size): the one giveFeedback call site. strict = bubble the registry's revert data byte for byte
    ///      (rateVendor); otherwise swallow it without copying it (automatic writes never block money).
    function _giveFeedback(address registry, uint256 agentId, int128 value, string memory tag, bytes32 hash, bool strict)
        private
        returns (bool ok)
    {
        try IERC8004Reputation(registry).giveFeedback(agentId, value, 0, "float402", tag, "", "", hash) {
            ok = true;
        } catch {
            if (strict) {
                assembly ("memory-safe") {
                    let p := mload(0x40)
                    returndatacopy(p, 0, returndatasize())
                    revert(p, returndatasize())
                }
            }
        }
    }

    function rateVendor(address vendor, int128 value, string calldata tag) external override onlyOwner {
        if (value < -100 || value > 100) revert InvalidAmount();
        address registry = reputationRegistry;
        uint256 agentId = _vendorTerms[vendor].agentId;
        if (registry == address(0) || agentId == 0) revert InvalidConfig();
        VendorStats storage stats = _vendorStats[vendor];
        if (stats.paidVolume == 0) revert NoPaymentProof();
        _giveFeedback(registry, agentId, value, tag, stats.lastProof, true);
        emit ReputationWritten(vendor, agentId, value, true);
    }

    function fund(uint256 assets) external override nonReentrant {
        IERC20(asset).safeTransferFrom(msg.sender, address(this), assets);
        emit Funded(msg.sender, assets);
    }

    function floatBalance() public view override returns (uint256) {
        return IERC20(asset).balanceOf(address(this));
    }

    function vaultShares() public view override returns (uint256) {
        return IERC4626(vault).balanceOf(address(this));
    }

    function vaultAssets() public view override returns (uint256) {
        return IERC4626(vault).previewRedeem(vaultShares());
    }

    function totalValue() public view override returns (uint256) {
        return floatBalance() + vaultAssets();
    }

    /// @dev F-23: held money (reservations) is not free either.
    function freeAssets() public view override returns (uint256) {
        return _remaining(totalValue(), encumbered + reservedTotal);
    }

    function sweep(uint256 assets) external override onlyOperator nonReentrant {
        uint256 cash = floatBalance();
        // F-23: cash held for pay-now vendors stays in the float
        if (assets > cash || cash - assets < Math.max(floatTarget, reservedPayNow)) revert BelowFloatTarget();
        IERC20(asset).forceApprove(vault, assets);
        uint256 shares = IERC4626(vault).deposit(assets, address(this));
        if (!_coveredNow()) revert CollateralBuffer();
        emit Swept(assets, shares);
    }

    function refill(uint256 assets) external override onlyOperator nonReentrant {
        _refill(assets);
    }

    function _refill(uint256 assets) private {
        _vaultWithdraw(assets);
        emit Refilled(assets);
    }

    /// @dev F-23 (contract size): the one vault withdraw call site (refill, settle, rebalance)
    function _vaultWithdraw(uint256 assets) private {
        IERC4626(vault).withdraw(assets, address(this), address(this));
    }

    /// @dev F-23 (contract size): the one asset transfer call site (redeem, fee, settle, ownerWithdraw)
    function _send(address to, uint256 amount) private {
        IERC20(asset).safeTransfer(to, amount);
    }

    function ownerWithdraw(address to, uint256 assets) external override onlyOwner nonReentrant {
        if (assets > freeAssets()) revert ExceedsFree();
        // F-23: never the cash held for pay-now vendors
        if (assets + reservedPayNow > floatBalance()) revert InsufficientFloat();
        _send(to, assets);
        if (!_coveredNow()) revert CollateralBuffer();
        emit OwnerWithdrawn(to, assets);
    }

    /// @dev Coverage rule (see IFloat402Collateral): healthy when no collateral sits in the vault (E <= cash) or
    ///      vaultValue * 10_000 >= (E - cash) * MIN_VAULT_COVERAGE_BPS. F-23: E = encumbered + reservedTotal (holds
    ///      count like receivables); the vault is only read when E > cash.
    function _coveredNow() private view returns (bool) {
        uint256 e = encumbered + reservedTotal;
        uint256 cash = floatBalance();
        return e <= cash || vaultAssets() * BPS >= (e - cash) * MIN_VAULT_COVERAGE_BPS;
    }

    function collateralInVault() public view override returns (uint256) {
        return _remaining(encumbered + reservedTotal, floatBalance());
    }

    function vaultCoverageBps() external view override returns (uint256) {
        uint256 cv = collateralInVault();
        return cv == 0 ? type(uint256).max : vaultAssets() * BPS / cv;
    }

    function rebalanceNeeded() public view override returns (uint256) {
        uint256 cv = collateralInVault();
        if (cv == 0) return 0;
        uint256 v = vaultAssets();
        uint256 need = cv * MIN_VAULT_COVERAGE_BPS;
        uint256 have = v * BPS;
        if (have >= need) return 0;
        return Math.min(Math.ceilDiv(need - have, MIN_VAULT_COVERAGE_BPS - BPS), Math.min(cv, v));
    }

    function rebalance() external override nonReentrant returns (uint256 pulled) {
        uint256 needed = rebalanceNeeded();
        if (needed == 0) return 0;
        pulled = Math.min(needed, IERC4626(vault).maxWithdraw(address(this)));
        if (pulled == 0) return 0;
        _vaultWithdraw(pulled);
        emit Rebalanced(msg.sender, pulled);
    }
}
