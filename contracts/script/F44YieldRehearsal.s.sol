// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IMorpho, MarketParams, Market, Id} from "morpho-blue/interfaces/IMorpho.sol";
import {IIrm} from "morpho-blue/interfaces/IIrm.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {ProofVault} from "../src/proofvault/ProofVault.sol";
import {PolicyRegistry} from "../src/proofvault/PolicyRegistry.sol";
import {CircuitBreaker} from "../src/proofvault/CircuitBreaker.sol";
import {TripCause} from "../src/proofvault/ProofVaultTypes.sol";

/// @notice F-44: fixed borrow rate (per second, WAD). No admin, no setter.
contract F44FixedRateIrm is IIrm {
    uint256 public immutable ratePerSecond;

    constructor(uint256 r) {
        ratePerSecond = r;
    }

    function borrowRate(MarketParams memory, Market memory) external view returns (uint256) {
        return ratePerSecond;
    }

    function borrowRateView(MarketParams memory, Market memory) external view returns (uint256) {
        return ratePerSecond;
    }
}

/// @notice F-44: test collateral, fixed supply minted once to the borrower (no public mint, so nobody else can
///         borrow out the market's remaining liquidity).
contract F44Collateral is ERC20 {
    constructor(address to, uint256 amount) ERC20("F44 test collateral", "F44C") {
        _mint(to, amount);
    }
}

/// @notice F-44: fixed Morpho price (1e36 scale), no setter, so nobody can move it and liquidate the borrower.
contract F44FixedOracle is IOracle {
    uint256 public immutable price;

    constructor(uint256 p) {
        price = p;
    }
}

/// @title F-44 yield rehearsal (fork only)
/// @notice Simulation on a Fuji fork: real-rate Morpho market + ProofVault allocation + test borrower, then share
///         price after 1 h and 24 h, and the Float402 treasury's sweep / refill / ownerWithdraw. Uses cheatcodes
///         (prank, warp, deal): it cannot broadcast and has no live mode.
///         Run: forge script script/F44YieldRehearsal.s.sol --fork-url http://127.0.0.1:8644 -vv
contract F44YieldRehearsal is Script, StdCheats {
    using MarketParamsLib for MarketParams;

    IMorpho constant MORPHO = IMorpho(0xA0904d796A2d3CA0C19b7b7E4B8341f2508076b9);
    ProofVault constant VAULT = ProofVault(0xF198486587f3847a32aF7E50d127634d55Ed518a);
    PolicyRegistry constant REG = PolicyRegistry(0x9b68e2F8E40fFF623B8e3d44C67ab9B527100690);
    CircuitBreaker constant CB = CircuitBreaker(0x7C31FFd43d935f6aECA882624ec1B976537eAe85);
    IERC20 constant USDC = IERC20(0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a);
    address constant DEPLOYER = 0xc3deEafb629d3c175dd0994685711549279d6ddC; // Morpho owner + allocator (EOA)
    address constant TREASURY = 0xDE7E0d7d04655B466FFbfC1F64CBE4B8b133F51D;
    address constant TREASURY_OWNER = 0xE5A7866Ad54Ca3fEA647d2370093E71a149ce155; // PasskeyApprover
    address constant TREASURY_OPERATOR = 0x1df6E8F686a5B66759C655d6824244751F6FF1C6;

    uint256 constant LLTV = 0.86e18;
    uint256 constant PRICE = 10e24; // 1 F44C (18 dec) = 10 USDC (6 dec)

    struct Snap {
        uint256 totalAssets;
        uint256 totalSupply;
        uint256 priceE12; // assets per 1 share, x1e18
        uint256 idle;
        uint256 inMarket;
        uint256 treasuryVaultAssets;
        uint256 treasuryMaxWithdraw;
        uint8 breaker;
    }

    MarketParams internal mp;
    bytes32 internal id;
    address internal borrower;

    function run() external {
        uint256 aprBps = vm.envOr("F44_APR_BPS", uint256(2000)); // borrow APR, default 20%
        uint256 allocBps = vm.envOr("F44_ALLOC_BPS", uint256(2000)); // share of totalAssets, default 20%
        uint256 utilBps = vm.envOr("F44_UTIL_BPS", uint256(8000)); // borrowed share of the slice, default 80%
        borrower = vm.addr(0xF44B);

        console2.log("== F-44 fork rehearsal, block", block.number, "time", block.timestamp);
        console2.log("policyAdmin (PolicyAdminReceiver, ICM-only)", REG.policyAdmin());
        Snap memory s0 = _snap();
        _print("before", s0);

        // ---- step A: Morpho owner (deployer EOA) -------------------------------------------------------------
        uint256 g;
        uint256 rate = aprBps * 1e18 / 10_000 / 365 days;
        vm.startPrank(DEPLOYER);
        g = gasleft();
        F44FixedRateIrm irm = new F44FixedRateIrm(rate);
        console2.log("tx1 deploy F44FixedRateIrm gas~", g - gasleft());
        g = gasleft();
        F44Collateral col = new F44Collateral(borrower, 1_000e18);
        console2.log("tx2 deploy F44Collateral gas~", g - gasleft());
        g = gasleft();
        F44FixedOracle orc = new F44FixedOracle(PRICE);
        console2.log("tx3 deploy F44FixedOracle gas~", g - gasleft());
        g = gasleft();
        MORPHO.enableIrm(address(irm));
        console2.log("tx4 morpho.enableIrm gas~", g - gasleft());
        mp = MarketParams({
            loanToken: address(USDC), collateralToken: address(col), oracle: address(orc), irm: address(irm), lltv: LLTV
        });
        id = Id.unwrap(mp.id());
        g = gasleft();
        MORPHO.createMarket(mp);
        console2.log("tx5 morpho.createMarket gas~", g - gasleft());
        vm.stopPrank();
        console2.log("ratePerSecond", rate);
        console2.logBytes32(id);

        // ---- step B: policy admin. LIVE BLOCKER: only the PolicyAdminReceiver can call these, and it only acts on
        //      passkey orders delivered over ICM from the L1 (nextNonce 0, delivery not live). Fork: impersonated.
        vm.startPrank(REG.policyAdmin());
        g = gasleft();
        REG.setAssetApproval(address(col), true);
        console2.log("tx6 registry.setAssetApproval (ICM order) gas~", g - gasleft());
        g = gasleft();
        REG.approveMarket(id, uint16(allocBps), 500, 1000);
        console2.log("tx7 registry.approveMarket (ICM order) gas~", g - gasleft());
        vm.stopPrank();

        // ---- step C: allocator (deployer EOA) ----------------------------------------------------------------
        uint256 alloc = VAULT.totalAssets() * allocBps / 10_000;
        vm.prank(DEPLOYER);
        g = gasleft();
        VAULT.allocate(id, alloc);
        console2.log("tx8 vault.allocate gas~", g - gasleft());
        console2.log("allocated (USDC 6dec)", alloc);

        // ---- step D: test borrower ---------------------------------------------------------------------------
        uint256 borrowAmt = alloc * utilBps / 10_000;
        uint256 colAmt = 100e18; // 1000 USDC of collateral value, LTV ~3%
        vm.startPrank(borrower);
        g = gasleft();
        col.approve(address(MORPHO), colAmt);
        console2.log("tx9 collateral.approve gas~", g - gasleft());
        g = gasleft();
        MORPHO.supplyCollateral(mp, colAmt, borrower, "");
        console2.log("tx10 morpho.supplyCollateral gas~", g - gasleft());
        g = gasleft();
        MORPHO.borrow(mp, borrowAmt, 0, borrower, borrower);
        console2.log("tx11 morpho.borrow gas~", g - gasleft());
        vm.stopPrank();
        console2.log("borrowed (USDC 6dec)", borrowAmt);

        Snap memory s1 = _snap();
        _print("after setup t=0", s1);

        vm.warp(block.timestamp + 1 hours);
        vm.roll(block.number + 1800);
        Snap memory s2 = _snap();
        _print("t=+1h", s2);

        vm.warp(block.timestamp + 23 hours);
        vm.roll(block.number + 41400);
        Snap memory s3 = _snap();
        _print("t=+24h", s3);
        console2.log("share price gain 1h  (x1e18)", s2.priceE12 - s1.priceE12);
        console2.log("share price gain 24h (x1e18)", s3.priceE12 - s1.priceE12);
        console2.log("vault APY on total, bps (24h x365)", (s3.priceE12 - s1.priceE12) * 365 * 10_000 / s1.priceE12);

        _treasuryOps();
        _vaultExit();
    }

    function _treasuryOps() internal {
        console2.log("== Float402 treasury ops after +24h");
        // sweep needs cash above the float target; give the treasury 3 test USDC on the fork
        deal(address(USDC), TREASURY, USDC.balanceOf(TREASURY) + 3e6);
        vm.prank(TREASURY_OPERATOR);
        (bool ok, bytes memory r) = TREASURY.call(abi.encodeWithSignature("sweep(uint256)", 3e6));
        _ok("sweep 3 USDC", ok, r);
        vm.prank(TREASURY_OPERATOR);
        (ok, r) = TREASURY.call(abi.encodeWithSignature("refill(uint256)", 5e6));
        _ok("refill 5 USDC", ok, r);
        vm.prank(TREASURY_OWNER);
        (ok, r) = TREASURY.call(abi.encodeWithSignature("ownerWithdraw(address,uint256)", DEPLOYER, 1e6));
        _ok("ownerWithdraw 1 USDC", ok, r);
        uint256 maxW = VAULT.maxWithdraw(TREASURY);
        vm.prank(TREASURY_OPERATOR);
        (ok, r) = TREASURY.call(abi.encodeWithSignature("refill(uint256)", maxW));
        _ok("refill ALL of the treasury's vault position", ok, r);
        console2.log("  refilled (USDC 6dec)", maxW);
        console2.log("  treasury shares left", VAULT.balanceOf(TREASURY));
        console2.log("  breaker.check(new market)", uint8(CB.check(id)));
        (TripCause c,,) = CB.poke(id);
        console2.log("  breaker.poke(new market) cause", uint8(c));
    }

    function _vaultExit() internal {
        console2.log("== vault exit: borrower repays, allocator deallocates");
        console2.log("  reachable liquidity (idle + market cash)", VAULT.idle() + (VAULT.allocation(id) - _borrowed()));
        Market memory m = MORPHO.market(Id.wrap(id));
        uint256 owed = uint256(MORPHO.position(Id.wrap(id), borrower).borrowShares) * (m.totalBorrowAssets + 1)
            / (m.totalBorrowShares + 1e6) + 1;
        deal(address(USDC), borrower, owed + 1e6);
        vm.startPrank(borrower);
        USDC.approve(address(MORPHO), type(uint256).max);
        MORPHO.repay(mp, 0, MORPHO.position(Id.wrap(id), borrower).borrowShares, borrower, "");
        vm.stopPrank();
        uint256 inMkt = VAULT.allocation(id);
        vm.prank(DEPLOYER);
        uint256 w = VAULT.deallocate(id, inMkt);
        console2.log("  deallocated (USDC 6dec)", w);
        console2.log("  left in market", VAULT.allocation(id));
        Snap memory s = _snap();
        _print("final", s);
    }

    function _borrowed() internal view returns (uint256) {
        Market memory m = MORPHO.market(Id.wrap(id));
        return m.totalBorrowAssets;
    }

    function _snap() internal view returns (Snap memory s) {
        s.totalAssets = VAULT.totalAssets();
        s.totalSupply = VAULT.totalSupply();
        s.priceE12 = VAULT.convertToAssets(1e18); // 1e18 shares (6 dec) -> price x1e18
        s.idle = VAULT.idle();
        s.inMarket = id == bytes32(0) ? 0 : VAULT.allocation(id);
        s.treasuryVaultAssets = IERC4626(address(VAULT)).previewRedeem(VAULT.balanceOf(TREASURY));
        s.treasuryMaxWithdraw = VAULT.maxWithdraw(TREASURY);
        s.breaker = id == bytes32(0) ? 0 : uint8(CB.check(id));
    }

    function _print(string memory tag, Snap memory s) internal pure {
        console2.log("--", tag);
        console2.log("  totalAssets", s.totalAssets);
        console2.log("  totalSupply", s.totalSupply);
        console2.log("  share price x1e18 (1e18 = 1.0)", s.priceE12);
        console2.log("  idle", s.idle);
        console2.log("  in new market", s.inMarket);
        console2.log("  treasury vaultAssets", s.treasuryVaultAssets);
        console2.log("  treasury maxWithdraw", s.treasuryMaxWithdraw);
        console2.log("  breaker.check (0 = none)", s.breaker);
    }

    function _ok(string memory what, bool ok, bytes memory r) internal pure {
        if (ok) {
            console2.log("  OK", what);
        } else {
            console2.log("  REVERT", what);
            console2.logBytes(r);
        }
    }
}
