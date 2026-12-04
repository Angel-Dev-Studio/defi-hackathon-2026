// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";

/// @title NavGuardOracle
/// @notice Morpho Blue oracle for a permissioned RWA whose price is the issuer's NAV, delivered from the
///         issuer's Avalanche L1 over ICM. It refuses to quote (so Morpho blocks borrow, withdraw-collateral
///         and liquidation; repay stays open) when the NAV is stale, and it fuses when a single update moves
///         the NAV by more than `maxDeviationBps`, until the move is confirmed by a second update after
///         `confirmDelay` or resolved by the guardian.
/// @dev Price unit follows Morpho: 1e36 scaled, adjusted for loan/collateral decimals. NAV has 8 decimals and
///      is the value of one whole collateral token in loan-token units (USD stablecoin, 1:1 assumed).
contract NavGuardOracle is IOracle, Ownable2Step {
    enum Status {
        NORMAL,
        STALE,
        FUSED
    }

    uint8 public constant NAV_DECIMALS = 8;
    uint256 public constant BPS = 10_000;
    /// @notice Multiplier from an 8-decimal NAV to the Morpho price scale.
    uint256 public immutable SCALE;

    /// @notice The only address allowed to push NAV updates (LienReceiver, which receives them over ICM).
    address public updater;

    uint256 public nav; // last accepted NAV, 8 decimals
    uint64 public navAsOf; // issuer timestamp of the accepted NAV
    uint64 public lastAsOf; // latest issuer timestamp seen (monotonic, accepted or not)

    bool public fused;
    uint256 public pendingNav;
    uint64 public pendingSince;

    uint64 public maxAge; // seconds
    uint16 public maxDeviationBps;
    uint64 public confirmDelay; // seconds

    event UpdaterSet(address updater);
    event ParamsSet(uint64 maxAge, uint16 maxDeviationBps, uint64 confirmDelay);
    event NavAccepted(uint256 nav, uint64 asOf);
    event NavFused(uint256 currentNav, uint256 pendingNav, uint64 asOf);
    event FuseResolved(bool accepted, uint256 nav);

    error NotUpdater();
    error ZeroAddress();
    error OracleStale(uint64 navAsOf, uint64 maxAge);
    error OracleFused(uint256 nav, uint256 pendingNav);
    error OracleNotInitialized();
    error OutOfOrder(uint64 asOf, uint64 lastAsOf);
    error FutureTimestamp(uint64 asOf);
    error ZeroNav();
    error NotFused();
    error BadParams();

    constructor(
        address owner_,
        uint8 loanDecimals,
        uint8 collateralDecimals,
        uint64 maxAge_,
        uint16 maxDeviationBps_,
        uint64 confirmDelay_
    ) Ownable(owner_) {
        SCALE = 10 ** (36 + uint256(loanDecimals) - uint256(collateralDecimals) - NAV_DECIMALS);
        _setParams(maxAge_, maxDeviationBps_, confirmDelay_);
    }

    // ---------------------------------------------------------------- admin

    function setUpdater(address updater_) external onlyOwner {
        if (updater_ == address(0)) revert ZeroAddress();
        updater = updater_;
        emit UpdaterSet(updater_);
    }

    function setParams(uint64 maxAge_, uint16 maxDeviationBps_, uint64 confirmDelay_) external onlyOwner {
        _setParams(maxAge_, maxDeviationBps_, confirmDelay_);
    }

    /// @notice Guardian (owner) decision on a fused update: accept the pending NAV or keep the old one.
    function resolveFuse(bool accept) external onlyOwner {
        if (!fused) revert NotFused();
        fused = false;
        if (accept) {
            nav = pendingNav;
            navAsOf = lastAsOf;
        }
        pendingNav = 0;
        pendingSince = 0;
        emit FuseResolved(accept, nav);
    }

    // ---------------------------------------------------------------- updates

    /// @notice New NAV attested by the issuer on its L1. Called by LienReceiver when the ICM message lands.
    function pushNav(uint256 newNav, uint64 asOf) external {
        if (msg.sender != updater) revert NotUpdater();
        if (newNav == 0) revert ZeroNav();
        if (asOf <= lastAsOf) revert OutOfOrder(asOf, lastAsOf);
        if (asOf > block.timestamp + 5 minutes) revert FutureTimestamp(asOf);
        lastAsOf = asOf;

        if (nav == 0) {
            _accept(newNav, asOf);
            return;
        }

        if (fused) {
            if (_within(newNav, pendingNav)) {
                if (block.timestamp >= pendingSince + confirmDelay) {
                    // Second, consistent update after the delay: the move is real.
                    fused = false;
                    pendingNav = 0;
                    pendingSince = 0;
                    emit FuseResolved(true, newNav);
                    _accept(newNav, asOf);
                }
                // Consistent but too early: keep waiting, keep the original timer.
            } else if (_within(newNav, nav)) {
                // Issuer walked the jump back: the spike was an error.
                fused = false;
                pendingNav = 0;
                pendingSince = 0;
                emit FuseResolved(false, newNav);
                _accept(newNav, asOf);
            } else {
                pendingNav = newNav;
                pendingSince = uint64(block.timestamp);
                emit NavFused(nav, newNav, asOf);
            }
            return;
        }

        if (_within(newNav, nav)) {
            _accept(newNav, asOf);
        } else {
            fused = true;
            pendingNav = newNav;
            pendingSince = uint64(block.timestamp);
            emit NavFused(nav, newNav, asOf);
        }
    }

    // ---------------------------------------------------------------- views

    function status() public view returns (Status) {
        if (fused) return Status.FUSED;
        if (nav == 0 || block.timestamp > uint256(navAsOf) + maxAge) return Status.STALE;
        return Status.NORMAL;
    }

    /// @inheritdoc IOracle
    function price() external view returns (uint256) {
        if (nav == 0) revert OracleNotInitialized();
        if (fused) revert OracleFused(nav, pendingNav);
        if (block.timestamp > uint256(navAsOf) + maxAge) revert OracleStale(navAsOf, maxAge);
        return nav * SCALE;
    }

    /// @notice Everything the UI needs in one call.
    function snapshot()
        external
        view
        returns (
            Status status_,
            uint256 nav_,
            uint64 navAsOf_,
            uint256 pendingNav_,
            uint64 pendingSince_,
            uint64 maxAge_,
            uint16 maxDeviationBps_,
            uint64 confirmDelay_
        )
    {
        return (status(), nav, navAsOf, pendingNav, pendingSince, maxAge, maxDeviationBps, confirmDelay);
    }

    // ---------------------------------------------------------------- internal

    function _accept(uint256 newNav, uint64 asOf) internal {
        nav = newNav;
        navAsOf = asOf;
        emit NavAccepted(newNav, asOf);
    }

    function _within(uint256 a, uint256 ref) internal view returns (bool) {
        uint256 diff = a > ref ? a - ref : ref - a;
        return diff * BPS <= ref * maxDeviationBps;
    }

    function _setParams(uint64 maxAge_, uint16 maxDeviationBps_, uint64 confirmDelay_) internal {
        if (maxAge_ == 0 || maxDeviationBps_ == 0 || maxDeviationBps_ > BPS) revert BadParams();
        maxAge = maxAge_;
        maxDeviationBps = maxDeviationBps_;
        confirmDelay = confirmDelay_;
        emit ParamsSet(maxAge_, maxDeviationBps_, confirmDelay_);
    }
}
