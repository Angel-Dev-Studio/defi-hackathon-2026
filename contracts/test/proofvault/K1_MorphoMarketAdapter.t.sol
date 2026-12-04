// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IMorpho, MarketParams, Id} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {MorphoMarketAdapter} from "../../src/proofvault/MorphoMarketAdapter.sol";
import {IMarketAdapter} from "../../src/proofvault/IMarketAdapter.sol";
import "../../src/proofvault/ProofVaultTypes.sol";
import {MockERC20, MockOracle} from "./mocks/MockTokens.sol";

/// @notice Layer 1 · card G1-01 · catalog K04. Real Morpho Blue (zero IRM: no interest, exact numbers).
contract K1_MorphoMarketAdapterTest is Test {
    using MarketParamsLib for MarketParams;

    IMorpho morpho;
    MockERC20 usdc;
    MockERC20 col;
    MockOracle oracle;
    MarketParams mp;
    bytes32 id;
    MorphoMarketAdapter adapter;
    address owner = makeAddr("deployer");
    address vault = makeAddr("vault");
    address borrower = makeAddr("borrower");
    uint256 constant LLTV = 0.86e18;

    function setUp() public {
        usdc = new MockERC20("USD Coin (mock)", "USDC", 6);
        col = new MockERC20("Collateral", "COL", 18);
        oracle = new MockOracle(10e24); // $10
        morpho = IMorpho(deployCode("Morpho.sol:Morpho", abi.encode(owner)));
        vm.startPrank(owner);
        morpho.enableIrm(address(0));
        morpho.enableLltv(LLTV);
        mp = MarketParams(address(usdc), address(col), address(oracle), address(0), LLTV);
        morpho.createMarket(mp);
        adapter = new MorphoMarketAdapter(address(morpho), address(usdc));
        vm.stopPrank();
        id = Id.unwrap(mp.id());

        usdc.mint(vault, 1_000_000e6);
        vm.prank(vault);
        usdc.approve(address(adapter), type(uint256).max);
        col.mint(borrower, 100_000e18);
        vm.startPrank(borrower);
        col.approve(address(morpho), type(uint256).max);
        usdc.approve(address(morpho), type(uint256).max);
        vm.stopPrank();
    }

    function _bind() internal {
        vm.prank(owner);
        adapter.setVault(vault);
    }

    function _borrow(uint256 colAmt, uint256 amt) internal {
        vm.startPrank(borrower);
        morpho.supplyCollateral(mp, colAmt, borrower, "");
        morpho.borrow(mp, amt, 0, borrower, borrower);
        vm.stopPrank();
    }

    function test_setVault_onceAndDeployerOnly() public {
        vm.prank(borrower);
        vm.expectRevert(NotDeployer.selector);
        adapter.setVault(vault);
        vm.expectEmit(address(adapter));
        emit IMarketAdapter.VaultSet(vault);
        _bind();
        assertEq(adapter.vault(), vault);
        vm.prank(owner);
        vm.expectRevert(VaultAlreadySet.selector);
        adapter.setVault(borrower);
    }

    function test_moneyMoves_onlyVault() public {
        _bind();
        vm.prank(borrower);
        vm.expectRevert(NotVault.selector);
        adapter.supply(id, 1e6);
        vm.prank(borrower);
        vm.expectRevert(NotVault.selector);
        adapter.withdraw(id, 1e6);
    }

    function test_supply_entersMorpho() public {
        _bind();
        vm.expectEmit(address(adapter));
        emit IMarketAdapter.Supplied(id, 400_000e6);
        vm.prank(vault);
        adapter.supply(id, 400_000e6);
        assertApproxEqAbs(adapter.assetsIn(id), 400_000e6, 1);
        assertEq(usdc.balanceOf(address(morpho)), 400_000e6);
        assertEq(adapter.availableLiquidity(id), 400_000e6);
        assertEq(adapter.utilizationBps(id), 0);
    }

    function test_withdraw_fullReturnsToVault() public {
        _bind();
        vm.startPrank(vault);
        adapter.supply(id, 400_000e6);
        uint256 w = adapter.withdraw(id, 400_000e6);
        vm.stopPrank();
        assertApproxEqAbs(w, 400_000e6, 1);
        assertApproxEqAbs(usdc.balanceOf(vault), 1_000_000e6, 1);
        assertLe(adapter.assetsIn(id), 1);
    }

    function test_withdraw_partialWhenBorrowed() public {
        _bind();
        vm.prank(vault);
        adapter.supply(id, 400_000e6);
        _borrow(40_000e18, 300_000e6); // $400k collateral, 75% utilization
        assertEq(adapter.availableLiquidity(id), 100_000e6);
        assertEq(adapter.utilizationBps(id), 7500);
        vm.expectEmit(address(adapter));
        emit IMarketAdapter.Withdrawn(id, 400_000e6, 100_000e6);
        vm.prank(vault);
        uint256 w = adapter.withdraw(id, 400_000e6);
        assertEq(w, 100_000e6);
        assertApproxEqAbs(adapter.assetsIn(id), 300_000e6, 1);
    }

    function test_withdraw_noLiquidityReturnsZero() public {
        _bind();
        vm.prank(vault);
        adapter.supply(id, 400_000e6);
        _borrow(50_000e18, 400_000e6);
        vm.prank(vault);
        assertEq(adapter.withdraw(id, 400_000e6), 0);
        assertEq(adapter.utilizationBps(id), 10_000);
    }

    function test_views_tokensAndPrice_unknownMarketReverts() public {
        (address loan, address c) = adapter.marketTokens(id);
        assertEq(loan, address(usdc));
        assertEq(c, address(col));
        assertEq(adapter.collateralPrice(id), 10e24);
        oracle.setPrice(7e24);
        assertEq(adapter.collateralPrice(id), 7e24);
        bytes32 bad = keccak256("not a morpho market");
        vm.expectRevert(abi.encodeWithSelector(UnknownMorphoMarket.selector, bad));
        adapter.marketTokens(bad);
    }
}
