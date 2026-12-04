// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IMorpho, MarketParams, Id, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {MockTeleporter} from "./mocks/MockTeleporter.sol";
import {NavGuardOracle} from "../src/NavGuardOracle.sol";
import {LienReceiver} from "../src/LienReceiver.sol";
import {IcmPeer} from "../src/icm/IcmPeer.sol";
import {LienEscrow} from "../src/l1/LienEscrow.sol";
import {PermissionedRWA} from "../src/l1/PermissionedRWA.sol";
import {TestUSDC} from "../src/mocks/TestUSDC.sol";

/// @notice End-to-end: lock on the L1 -> receipt on C-Chain -> borrow on Morpho -> NAV drop (fused, then
///         confirmed) -> KYC'd liquidation -> redeem -> RWA released inside the L1. Two linked mock messengers
///         play the RWA L1 and the C-Chain; `relay()` plays the ICM relayer.
contract LienLinkFlowTest is Test {
    using MarketParamsLib for MarketParams;

    bytes32 constant L1_ID = keccak256("rwa-l1");
    bytes32 constant C_ID = keccak256("c-chain");

    MockTeleporter tL1;
    MockTeleporter tC;

    PermissionedRWA rwa;
    LienEscrow escrow;
    LienReceiver receiver;
    NavGuardOracle oracle;
    TestUSDC usdc;
    IMorpho morpho;
    MarketParams mp;
    Id id;

    address admin = makeAddr("admin"); // deployer / issuer / guardian
    address alice = makeAddr("alice"); // KYC'd institution, borrower
    address lender = makeAddr("lender");
    address kycLiq = makeAddr("kycLiquidator");
    address anon = makeAddr("anonLiquidator"); // not on the L1 allowlist

    uint256 constant LLTV = 0.77e18;
    uint256 constant LOCK = 100_000e18;

    function setUp() public {
        vm.warp(1_800_000_000);
        tL1 = new MockTeleporter(L1_ID);
        tC = new MockTeleporter(C_ID);
        tL1.link(tC);
        tC.link(tL1);

        vm.startPrank(admin);
        // ---- L1 side
        rwa = new PermissionedRWA(admin, "Tokenized T-Bond (test)", "tBOND");
        escrow = new LienEscrow(address(tL1), admin, address(rwa), admin);
        rwa.setAllowed(address(escrow), true);
        rwa.setAllowed(alice, true);
        rwa.setAllowed(kycLiq, true);
        rwa.mint(alice, LOCK);

        // ---- C-Chain side
        usdc = new TestUSDC();
        oracle = new NavGuardOracle(admin, 6, 18, 1 hours, 1_000, 60);
        receiver = new LienReceiver(address(tC), admin, "LienLink Receipt tBOND", "llBOND");
        oracle.setUpdater(address(receiver));
        receiver.setOracle(address(oracle));

        morpho = IMorpho(deployCode("Morpho.sol:Morpho", abi.encode(admin)));
        address irm = deployCode("AdaptiveCurveIrm.sol:AdaptiveCurveIrm", abi.encode(address(morpho)));
        morpho.enableIrm(irm);
        morpho.enableLltv(LLTV);
        mp = MarketParams({
            loanToken: address(usdc),
            collateralToken: address(receiver),
            oracle: address(oracle),
            irm: irm,
            lltv: LLTV
        });
        morpho.createMarket(mp);
        id = mp.id();
        receiver.setMarket(address(morpho));

        // ---- wire the ICM peers
        escrow.setPeer(C_ID, address(receiver));
        receiver.setPeer(L1_ID, address(escrow));
        vm.stopPrank();

        // lender liquidity
        usdc.faucet(lender, 100_000e6);
        vm.startPrank(lender);
        usdc.approve(address(morpho), type(uint256).max);
        morpho.supply(mp, 100_000e6, 0, lender, "");
        vm.stopPrank();

        // issuer publishes NAV 1.00 and KYC status of the actors
        vm.startPrank(admin);
        escrow.publishNav(1e8);
        escrow.syncKyc(alice);
        escrow.syncKyc(kycLiq);
        escrow.syncKyc(anon);
        vm.stopPrank();
        _relayAll(tL1);
    }

    function _relayAll(MockTeleporter t) internal {
        while (t.pending() > 0) t.relay();
    }

    function _lockAndBorrow(uint256 borrowAmt) internal {
        vm.startPrank(alice);
        rwa.approve(address(escrow), LOCK);
        escrow.lock(LOCK);
        vm.stopPrank();
        _relayAll(tL1);

        vm.startPrank(alice);
        receiver.approve(address(morpho), LOCK);
        morpho.supplyCollateral(mp, LOCK, alice, "");
        morpho.borrow(mp, borrowAmt, 0, alice, alice);
        vm.stopPrank();
    }

    // ------------------------------------------------------------ happy path pieces

    function test_lock_creditsReceipt_assetStaysOnL1() public {
        vm.startPrank(alice);
        rwa.approve(address(escrow), LOCK);
        escrow.lock(LOCK);
        vm.stopPrank();
        assertEq(rwa.balanceOf(address(escrow)), LOCK);
        assertEq(receiver.balanceOf(alice), 0); // nothing until ICM delivers
        _relayAll(tL1);
        assertEq(receiver.balanceOf(alice), LOCK);
        assertEq(escrow.totalLocked(), LOCK);
    }

    function test_borrow_againstReceipt() public {
        _lockAndBorrow(60_000e6);
        assertEq(usdc.balanceOf(alice), 60_000e6);
        Position memory p = morpho.position(id, alice);
        assertEq(p.collateral, LOCK);
    }

    function test_borrow_overLltv_reverts() public {
        _lockAndBorrow(60_000e6);
        vm.prank(alice);
        vm.expectRevert(bytes("insufficient collateral"));
        morpho.borrow(mp, 18_000e6, 0, alice, alice); // total 78k > 77% of 100k
    }

    // ------------------------------------------------------------ the demo story

    function test_fullStory_navDrop_fuse_confirm_kycLiquidation_seizeOnL1() public {
        _lockAndBorrow(60_000e6);

        // Issuer marks NAV down 25% in one update: oracle fuses, nobody can be liquidated on a single print.
        vm.warp(block.timestamp + 10);
        vm.prank(admin);
        escrow.publishNav(0.75e8);
        _relayAll(tL1);
        assertEq(uint8(oracle.status()), uint8(NavGuardOracle.Status.FUSED));

        usdc.faucet(kycLiq, 100_000e6);
        vm.startPrank(kycLiq);
        usdc.approve(address(morpho), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(NavGuardOracle.OracleFused.selector, 1e8, 0.75e8));
        morpho.liquidate(mp, alice, 10_000e18, 0, "");
        vm.stopPrank();

        // Repay still works while fused.
        usdc.faucet(alice, 1e6);
        vm.startPrank(alice);
        usdc.approve(address(morpho), type(uint256).max);
        morpho.repay(mp, 1e6, 0, alice, "");
        vm.stopPrank();

        // Issuer confirms the mark after the delay: NAV 0.75 -> LTV ~80% > 77% LLTV.
        vm.warp(block.timestamp + 61);
        vm.prank(admin);
        escrow.publishNav(0.75e8);
        _relayAll(tL1);
        assertEq(uint8(oracle.status()), uint8(NavGuardOracle.Status.NORMAL));

        // A liquidator that is not on the L1 allowlist cannot take the collateral.
        usdc.faucet(anon, 100_000e6);
        vm.startPrank(anon);
        usdc.approve(address(morpho), type(uint256).max);
        vm.expectRevert(bytes("transfer reverted"));
        morpho.liquidate(mp, alice, 10_000e18, 0, "");
        vm.stopPrank();

        // KYC'd liquidator seizes receipts on C-Chain...
        vm.prank(kycLiq);
        morpho.liquidate(mp, alice, 10_000e18, 0, "");
        assertEq(receiver.balanceOf(kycLiq), 10_000e18);

        // ...cannot pass them to an outsider...
        vm.prank(kycLiq);
        vm.expectRevert();
        receiver.transfer(anon, 1e18);

        // ...and redeems them: the bond moves to the liquidator inside the L1.
        vm.prank(kycLiq);
        receiver.redeem(10_000e18, kycLiq);
        assertEq(receiver.balanceOf(kycLiq), 0);
        _relayAll(tC);
        assertEq(rwa.balanceOf(kycLiq), 10_000e18);
        assertEq(escrow.totalLocked(), LOCK - 10_000e18);
    }

    function test_repay_withdraw_redeem_releasesToOwner() public {
        _lockAndBorrow(10_000e6);
        vm.startPrank(alice);
        usdc.faucet(alice, 1_000e6);
        usdc.approve(address(morpho), type(uint256).max);
        Position memory p = morpho.position(id, alice);
        morpho.repay(mp, 0, p.borrowShares, alice, "");
        morpho.withdrawCollateral(mp, LOCK, alice, alice);
        receiver.redeem(LOCK, alice);
        vm.stopPrank();
        _relayAll(tC);
        assertEq(rwa.balanceOf(alice), LOCK);
        assertEq(escrow.totalLocked(), 0);
        assertEq(receiver.totalSupply(), 0);
    }

    function test_stale_blocksBorrow_repayOpen() public {
        _lockAndBorrow(10_000e6);
        vm.warp(block.timestamp + 2 hours);
        vm.prank(alice);
        vm.expectRevert();
        morpho.borrow(mp, 1e6, 0, alice, alice);
        vm.startPrank(alice);
        usdc.approve(address(morpho), type(uint256).max);
        morpho.repay(mp, 1_000e6, 0, alice, "");
        vm.stopPrank();
    }

    // ------------------------------------------------------------ adversarial

    function test_receiver_rejectsDirectCall() public {
        vm.expectRevert(IcmPeer.NotTeleporter.selector);
        receiver.receiveTeleporterMessage(L1_ID, address(escrow), "");
    }

    function test_receiver_rejectsWrongChainOrSender() public {
        vm.startPrank(address(tC));
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, C_ID, address(escrow)));
        receiver.receiveTeleporterMessage(C_ID, address(escrow), "");
        vm.expectRevert(abi.encodeWithSelector(IcmPeer.UnknownSource.selector, L1_ID, anon));
        receiver.receiveTeleporterMessage(L1_ID, anon, "");
        vm.stopPrank();
    }

    function test_receiver_lienReplay_rejected() public {
        bytes memory msg_ = abi.encode(uint8(1), abi.encode(uint256(77), alice, uint256(1e18)));
        vm.startPrank(address(tC));
        receiver.receiveTeleporterMessage(L1_ID, address(escrow), msg_);
        vm.expectRevert(abi.encodeWithSelector(LienReceiver.AlreadyCredited.selector, 77));
        receiver.receiveTeleporterMessage(L1_ID, address(escrow), msg_);
        vm.stopPrank();
    }

    function test_escrow_redeemReplay_rejected() public {
        test_lock_creditsReceipt_assetStaysOnL1();
        bytes memory msg_ = abi.encode(uint8(4), abi.encode(uint256(9), alice, uint256(1e18)));
        vm.startPrank(address(tL1));
        escrow.receiveTeleporterMessage(C_ID, address(receiver), msg_);
        vm.expectRevert(abi.encodeWithSelector(LienEscrow.RedeemReplayed.selector, 9));
        escrow.receiveTeleporterMessage(C_ID, address(receiver), msg_);
        vm.stopPrank();
    }

    function test_escrow_release_toNonAllowlisted_reverts_assetStaysLocked() public {
        test_lock_creditsReceipt_assetStaysOnL1();
        bytes memory msg_ = abi.encode(uint8(4), abi.encode(uint256(1), anon, uint256(1e18)));
        vm.prank(address(tL1));
        vm.expectRevert(abi.encodeWithSelector(PermissionedRWA.NotAllowlisted.selector, anon));
        escrow.receiveTeleporterMessage(C_ID, address(receiver), msg_);
        assertEq(rwa.balanceOf(address(escrow)), LOCK);
    }

    function test_receipt_notFreelyTransferable() public {
        test_lock_creditsReceipt_assetStaysOnL1();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LienReceiver.ReceiptLocked.selector, alice, kycLiq));
        receiver.transfer(kycLiq, 1e18);
    }

    function test_redeem_toNonKyc_reverts() public {
        test_lock_creditsReceipt_assetStaysOnL1();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LienReceiver.NotAllowlistedOnL1.selector, anon));
        receiver.redeem(1e18, anon);
    }

    function test_lock_byNonAllowlisted_reverts() public {
        vm.prank(anon);
        vm.expectRevert(abi.encodeWithSelector(LienEscrow.NotAllowlisted.selector, anon));
        escrow.lock(1);
    }

    function test_onlyIssuer_publishesNav() public {
        vm.prank(anon);
        vm.expectRevert(LienEscrow.NotIssuer.selector);
        escrow.publishNav(1e8);
    }

    function test_zeroAddress_rejected() public {
        vm.startPrank(admin);
        vm.expectRevert(LienReceiver.ZeroAddress.selector);
        receiver.setMarket(address(0));
        vm.expectRevert(NavGuardOracle.ZeroAddress.selector);
        oracle.setUpdater(address(0));
        vm.expectRevert(LienEscrow.ZeroAddress.selector);
        escrow.setIssuer(address(0));
        vm.stopPrank();
    }

    function test_kycRevocation_mirrored() public {
        vm.prank(admin);
        rwa.setAllowed(kycLiq, false);
        escrow.syncKyc(kycLiq); // anyone can sync; value comes from the token
        _relayAll(tL1);
        assertFalse(receiver.l1Allowed(kycLiq));
    }

    function test_setMarket_onlyOnce() public {
        vm.prank(admin);
        vm.expectRevert(LienReceiver.MarketAlreadySet.selector);
        receiver.setMarket(address(1));
    }
}
