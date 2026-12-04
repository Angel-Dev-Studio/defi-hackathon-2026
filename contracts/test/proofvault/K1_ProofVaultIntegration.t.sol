// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IMorpho, MarketParams, Id} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {PolicyRegistry} from "../../src/proofvault/PolicyRegistry.sol";
import {ProofVault} from "../../src/proofvault/ProofVault.sol";
import {MorphoMarketAdapter} from "../../src/proofvault/MorphoMarketAdapter.sol";
import {RiskEngine} from "../../src/proofvault/RiskEngine.sol";
import {CircuitBreaker} from "../../src/proofvault/CircuitBreaker.sol";
import {ProofVaultLens} from "../../src/proofvault/ProofVaultLens.sol";
import {VaultView, MarketView} from "../../src/proofvault/IProofVaultLens.sol";
import "../../src/proofvault/ProofVaultTypes.sol";
import {MockERC20, MockOracle} from "./mocks/MockTokens.sol";

/// @notice Layer 1 GATE test (no card owns it): the whole real stack on real Morpho Blue with three markets
///         (low / mid / high risk). Green only when G0-01, G0-02, G1-01, G1-02, G1-03 are merged. Catalog K10.
contract K1_ProofVaultIntegrationTest is Test {
    using MarketParamsLib for MarketParams;

    IMorpho morpho;
    MockERC20 usdc;
    PolicyRegistry reg;
    ProofVault vault;
    MorphoMarketAdapter adapter;
    RiskEngine risk;
    CircuitBreaker cb;

    MarketParams[3] mps;
    MockOracle[3] oracles;
    bytes32 LOW;
    bytes32 MID;
    bytes32 HIGH;

    address admin = makeAddr("policyAdmin");
    address alloc = makeAddr("allocator");
    address keeper = makeAddr("anyKeeper");
    address inst = makeAddr("institution");
    address borrower = makeAddr("borrower");
    address lender = makeAddr("lender");
    uint256 constant D = 1_000_000e6;
    uint256 constant LLTV = 0.86e18;

    function setUp() public virtual {
        usdc = new MockERC20("USD Coin (mock)", "USDC", 6);
        vm.startPrank(admin);
        morpho = IMorpho(deployCode("Morpho.sol:Morpho", abi.encode(admin)));
        morpho.enableIrm(address(0));
        morpho.enableLltv(LLTV);
        string[3] memory names = ["Low-risk collateral", "Mid-risk collateral", "High-risk collateral"];
        for (uint256 i; i < 3; i++) {
            MockERC20 col = new MockERC20(names[i], "COL", 18);
            oracles[i] = new MockOracle(10e24);
            mps[i] = MarketParams(address(usdc), address(col), address(oracles[i]), address(0), LLTV);
            morpho.createMarket(mps[i]);
            col.mint(borrower, 1_000_000e18);
        }
        LOW = Id.unwrap(mps[0].id());
        MID = Id.unwrap(mps[1].id());
        HIGH = Id.unwrap(mps[2].id());

        reg = new PolicyRegistry(admin);
        adapter = new MorphoMarketAdapter(address(morpho), address(usdc));
        vault = new ProofVault(IERC20(address(usdc)), address(reg), address(adapter), "ProofVault USDC", "pvUSDC");
        adapter.setVault(address(vault));
        risk = new RiskEngine(address(reg), address(adapter));
        cb = new CircuitBreaker(address(reg), address(adapter), address(vault));

        reg.setPolicy(Policy(2000, 300, 2000, 9000));
        reg.setAllocator(alloc);
        reg.setBreaker(address(cb));
        reg.setRiskEngine(address(risk));
        reg.setAssetApproval(address(usdc), true);
        for (uint256 i; i < 3; i++) {
            reg.setAssetApproval(mps[i].collateralToken, true);
        }
        reg.approveMarket(LOW, 5000, 500, 1000);
        reg.approveMarket(MID, 3000, 1500, 2000);
        reg.approveMarket(HIGH, 1500, 3000, 3000);
        cb.arm(LOW);
        cb.arm(MID);
        cb.arm(HIGH);
        vm.stopPrank();

        usdc.mint(inst, D);
        vm.startPrank(inst);
        usdc.approve(address(vault), type(uint256).max);
        vault.deposit(D, inst);
        vm.stopPrank();
    }

    function _viol(Violation v) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(PolicyViolation.selector, v);
    }

    function _allocate(bytes32 id, uint256 a) internal {
        vm.prank(alloc);
        vault.allocate(id, a);
    }

    function _lend(uint256 i, uint256 a) internal {
        usdc.mint(lender, a);
        vm.startPrank(lender);
        usdc.approve(address(morpho), a);
        morpho.supply(mps[i], a, 0, lender, "");
        vm.stopPrank();
    }

    function _borrow(uint256 i, uint256 colAmt, uint256 a) internal {
        vm.startPrank(borrower);
        IERC20(mps[i].collateralToken).approve(address(morpho), colAmt);
        morpho.supplyCollateral(mps[i], colAmt, borrower, "");
        morpho.borrow(mps[i], a, 0, borrower, borrower);
        vm.stopPrank();
    }

    function test_flow_allocateWithinPolicy_portfolioBudgetBinds() public {
        _allocate(LOW, 400_000e6); // 20k stressed loss
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.StressBudgetExceeded));
        vault.allocate(MID, 100_000e6); // 20k + 15k > 30k budget
        _allocate(MID, 50_000e6); // 20k + 7.5k
        assertApproxEqAbs(vault.totalAssets(), D, 5);
        assertEq(vault.idle(), 550_000e6);
        assertEq(risk.effectiveCapBps(LOW), 5000);
        assertEq(risk.effectiveCapBps(HIGH), 1000);
    }

    function test_flow_priceDrop_pokeExitsPartially_thenRest() public {
        _allocate(LOW, 400_000e6);
        _borrow(0, 40_000e18, 300_000e6); // only 100k liquid in the market
        oracles[0].setPrice(7.5e24); // -25%
        vm.prank(keeper);
        (TripCause c, uint256 w, uint256 s) = cb.poke(LOW);
        assertEq(uint8(c), uint8(TripCause.PriceDrop));
        assertApproxEqAbs(w, 100_000e6, 2);
        assertApproxEqAbs(s, 300_000e6, 2);
        assertTrue(reg.isMarketPaused(LOW));
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.MarketPaused));
        vault.allocate(LOW, 1e6);

        vm.startPrank(borrower); // borrower repays, liquidity returns
        usdc.approve(address(morpho), 300_000e6);
        morpho.repay(mps[0], 300_000e6, 0, borrower, "");
        vm.stopPrank();
        vm.prank(keeper);
        (c, w, s) = cb.poke(LOW);
        assertEq(uint8(c), uint8(TripCause.None));
        assertApproxEqAbs(w, 300_000e6, 2);
        assertEq(s, 0);
        assertLe(vault.allocation(LOW), 1);
        assertApproxEqAbs(vault.idle(), D, 5);
    }

    function test_flow_utilizationTrip_partialExit() public {
        _allocate(HIGH, 100_000e6); // exactly the 10% stress cap and the 3% budget
        _lend(2, 100_000e6);
        _borrow(2, 30_000e18, 185_000e6); // 92.5% utilization
        vm.prank(keeper);
        (TripCause c, uint256 w, uint256 s) = cb.poke(HIGH);
        assertEq(uint8(c), uint8(TripCause.Utilization));
        assertApproxEqAbs(w, 15_000e6, 2);
        assertApproxEqAbs(s, 85_000e6, 2);
    }

    function test_flow_dynamicCapShrinksWithUtilization() public {
        assertEq(risk.effectiveCapBps(MID), 2000);
        _lend(1, 1_000_000e6);
        _borrow(1, 100_000e18, 500_000e6); // 50% utilization
        assertEq(risk.effectiveCapBps(MID), 1200);
        vm.prank(alloc);
        vm.expectRevert(_viol(Violation.ExceedsStressCap));
        vault.allocate(MID, 150_000e6); // was fine before the borrow
        _allocate(MID, 100_000e6);
    }

    function test_flow_userWithdraw_reserveFirst_thenQueue() public {
        _allocate(LOW, 400_000e6);
        vm.startPrank(inst);
        vault.withdraw(500_000e6, inst, inst);
        assertApproxEqAbs(vault.allocation(LOW), 400_000e6, 1); // reserve paid it all
        vault.withdraw(200_000e6, inst, inst); // 100k from reserve, 100k pulled from LOW
        vm.stopPrank();
        assertApproxEqAbs(vault.allocation(LOW), 300_000e6, 2);
        assertEq(usdc.balanceOf(inst), 700_000e6);
    }

    function test_flow_allocatorCannotLoosenPolicy() public {
        vm.startPrank(alloc);
        vm.expectRevert(_viol(Violation.NotPolicyAdmin));
        reg.setPolicy(Policy(0, 10_000, 10_000, 10_000));
        vm.expectRevert(_viol(Violation.NotPolicyAdmin));
        reg.setMarketCap(HIGH, 10_000);
        vm.expectRevert(_viol(Violation.NotBreaker));
        vault.breakerWithdraw(LOW);
        vm.stopPrank();
    }

    /// @dev Added by hack chief 2 after GPT review GPT-20261204-180129 (P0): the Lens was only tested against a mock risk
    ///      engine. On the real stack, stressLossAfter(bytes32(0), 0) must not query the unlisted zero market id
    ///      (the adapter reverts UnknownMorphoMarket for it), otherwise vaultView reverts on every funded vault.
    function test_lens_vaultView_realStack_fundedVault() public {
        ProofVaultLens lens = new ProofVaultLens(address(vault), address(reg), address(adapter), address(risk), address(cb));
        _allocate(LOW, 400_000e6); // 400k * 5% shock = 20k stressed loss
        assertEq(risk.stressLossAfter(bytes32(0), 0), 20_000e6);

        VaultView memory v = lens.vaultView();
        assertApproxEqAbs(v.totalAssets, D, 5);
        assertEq(v.idle, 600_000e6);
        assertEq(v.reserveBps, 6000);
        assertEq(v.portfolioStressBps, 200); // 20k / 1M

        MarketView[] memory all = lens.allMarkets();
        assertEq(all.length, 3);
    }
}
