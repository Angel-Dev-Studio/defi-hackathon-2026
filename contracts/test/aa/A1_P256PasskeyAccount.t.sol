// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {EntryPoint} from "account-abstraction/core/EntryPoint.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {P256PasskeyAccount} from "../../src/aa/P256PasskeyAccount.sol";
import {SingleAccountPaymaster} from "../../src/aa/SingleAccountPaymaster.sol";
import {PolicyNoteLog} from "../../src/aa/PolicyNoteLog.sol";

/// Card F-37: ERC-4337 on our L1 with the unmodified EntryPoint v0.7, a P-256 (passkey-form) account, a single-account
/// paymaster and a self-bundler calling handleOps. The forge EVM (shanghai) has no 0x100 precompile, so OpenZeppelin P256
/// uses its Solidity fallback here; on the L1 the same code takes the precompile.
contract A1_P256PasskeyAccountTest is Test {
    uint256 constant N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551;
    uint256 constant KEY = 0x6ac3d81e4b2a5e1f9c0d7b3a8e5f2c1d4b7a9e0f3c6d8b1a2e4f7c9d0b3a5e8f; // test-only P-256 scalar
    uint256 constant OTHER_KEY = 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef;
    uint256 constant CAP = 0.01 ether;
    address constant GOVERNOR3 = 0xD7EfC0763F70bC2472b591111238c7ed3E75234E; // subject only; never called

    EntryPoint ep;
    PolicyNoteLog noteLog;
    P256PasskeyAccount account;
    SingleAccountPaymaster paymaster;
    address bundler = makeAddr("bundler");
    address payable beneficiary = payable(makeAddr("beneficiary"));

    function setUp() public {
        ep = new EntryPoint();
        noteLog = new PolicyNoteLog();
        (uint256 x, uint256 y) = vm.publicKeyP256(KEY);
        account = new P256PasskeyAccount(IEntryPoint(address(ep)), bytes32(x), bytes32(y));
        paymaster = new SingleAccountPaymaster(IEntryPoint(address(ep)), address(account), CAP);
        paymaster.deposit{value: 1 ether}();
        vm.deal(bundler, 1 ether);
    }

    // ------------------------------------------------------------------ helpers

    function _op(address sender, string memory note, bool withPaymaster) internal view returns (PackedUserOperation memory op) {
        op.sender = sender;
        op.nonce = ep.getNonce(sender, 0);
        op.callData = abi.encodeCall(
            P256PasskeyAccount.execute, (address(noteLog), 0, abi.encodeCall(PolicyNoteLog.record, (GOVERNOR3, note)))
        );
        // verificationGasLimit high enough for the Solidity P-256 fallback in this EVM; callGasLimit 150k
        op.accountGasLimits = bytes32(uint256(1_500_000) << 128 | uint256(150_000));
        op.preVerificationGas = 50_000;
        op.gasFees = bytes32(uint256(1) << 128 | uint256(2 gwei)); // maxPriorityFeePerGas 1 wei, maxFeePerGas 2 gwei
        if (withPaymaster) op.paymasterAndData = abi.encodePacked(address(paymaster), uint128(60_000), uint128(0));
    }

    function _sign(PackedUserOperation memory op, uint256 key) internal view returns (PackedUserOperation memory) {
        bytes32 h = ep.getUserOpHash(op);
        op.signature = abi.encode(_assertion(h, key));
        return op;
    }

    /// What a passkey returns for challenge h (WebAuthn assertion), signed here by `key` in software.
    function _assertion(bytes32 h, uint256 key) internal pure returns (P256PasskeyAccount.WebAuthnAuth memory a) {
        a.authenticatorData = abi.encodePacked(sha256("localhost"), bytes1(0x05), bytes4(0x00000001));
        a.clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(h)),
            '","origin":"http://localhost:3000","crossOrigin":false}'
        );
        a.typeIndex = 1;
        a.challengeIndex = 23;
        bytes32 digest = sha256(abi.encodePacked(a.authenticatorData, sha256(bytes(a.clientDataJSON))));
        (bytes32 r, bytes32 s) = vm.signP256(key, digest);
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s)); // low-s, as OpenZeppelin P256 requires
        a.r = r;
        a.s = s;
    }

    function _handle(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        ep.handleOps(ops, beneficiary);
    }

    // ------------------------------------------------------------------ happy path

    function test_SponsoredUserOpWritesPolicyNote() public {
        PackedUserOperation memory op = _sign(_op(address(account), "F-37 audit note", true), KEY);
        bytes32 h = ep.getUserOpHash(op);
        uint256 pmBefore = paymaster.getDeposit();
        assertEq(address(account).balance, 0, "account holds no gas token");
        assertEq(ep.balanceOf(address(account)), 0, "account has no EntryPoint deposit");

        vm.expectEmit(true, true, true, false, address(noteLog));
        emit PolicyNoteLog.PolicyNote(0, address(account), GOVERNOR3, keccak256("F-37 audit note"), bytes32(0), "");
        vm.recordLogs();
        _handle(op);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(ep) || logs[i].topics[0] != IEntryPoint.UserOperationEvent.selector) continue;
            assertEq(logs[i].topics[1], h, "userOpHash");
            assertEq(address(uint160(uint256(logs[i].topics[2]))), address(account), "sender");
            assertEq(address(uint160(uint256(logs[i].topics[3]))), address(paymaster), "paymaster");
            (uint256 nonce, bool success, uint256 actualGasCost,) = abi.decode(logs[i].data, (uint256, bool, uint256, uint256));
            assertEq(nonce, 0);
            assertTrue(success, "userOp succeeded");
            assertEq(pmBefore - paymaster.getDeposit(), actualGasCost, "paymaster deposit paid the gas");
            assertEq(beneficiary.balance, actualGasCost, "bundler's beneficiary was paid");
            seen = true;
        }
        assertTrue(seen, "UserOperationEvent");
        assertEq(noteLog.count(), 1);
        assertEq(noteLog.notesBy(address(account)), 1);
        assertEq(address(account).balance, 0, "account still holds nothing");
        assertEq(ep.balanceOf(address(account)), 0);
        assertEq(ep.getNonce(address(account), 0), 1);
    }

    function test_TwoOpsInSequenceChainTheLog() public {
        _handle(_sign(_op(address(account), "first", true), KEY));
        bytes32 head1 = noteLog.head();
        _handle(_sign(_op(address(account), "second", true), KEY));
        assertEq(noteLog.count(), 2);
        assertEq(noteLog.head(), keccak256(abi.encode(head1, uint256(1), address(account), GOVERNOR3, keccak256("second"))));
    }

    // ------------------------------------------------------------------ signature and replay

    function test_WrongKeyIsRejected_AA24() public {
        PackedUserOperation memory op = _sign(_op(address(account), "forged", true), OTHER_KEY);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
        assertEq(noteLog.count(), 0);
    }

    function test_ChangedGasFieldInvalidatesSignature_AA24() public {
        PackedUserOperation memory op = _sign(_op(address(account), "note", true), KEY);
        op.gasFees = bytes32(uint256(1) << 128 | uint256(3 gwei)); // a bundler raising the price
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_ChangedCallDataInvalidatesSignature_AA24() public {
        PackedUserOperation memory op = _sign(_op(address(account), "note", true), KEY);
        op.callData = _op(address(account), "other note", true).callData;
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_ChallengeMustBeTheUserOpHash_AA24() public {
        PackedUserOperation memory op = _op(address(account), "note", true);
        op.signature = abi.encode(_assertion(keccak256("some other challenge"), KEY));
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_MalformedSignatureReverts_AA23() public {
        PackedUserOperation memory op = _op(address(account), "note", true);
        op.signature = hex"1234";
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOpWithRevert.selector, 0, "AA23 reverted", ""));
        _handle(op);
    }

    function test_ReplayIsRejected_AA25() public {
        PackedUserOperation memory op = _sign(_op(address(account), "once", true), KEY);
        _handle(op);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA25 invalid account nonce"));
        _handle(op);
        assertEq(noteLog.count(), 1);
    }

    // ------------------------------------------------------------------ who may call, who pays

    function test_ExecuteOnlyFromEntryPoint() public {
        vm.expectRevert("account: not from EntryPoint");
        account.execute(address(noteLog), 0, abi.encodeCall(PolicyNoteLog.record, (GOVERNOR3, "direct")));
        PackedUserOperation memory op = _op(address(account), "x", true);
        vm.expectRevert("account: not from EntryPoint");
        account.validateUserOp(op, bytes32(0), 0);
    }

    function test_WithoutPaymasterTheEmptyAccountCannotPay_AA21() public {
        PackedUserOperation memory op = _sign(_op(address(account), "unsponsored", false), KEY);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA21 didn't pay prefund"));
        _handle(op);
    }

    function test_PaymasterRefusesAnotherAccount_AA33() public {
        (uint256 x, uint256 y) = vm.publicKeyP256(OTHER_KEY);
        P256PasskeyAccount other = new P256PasskeyAccount(IEntryPoint(address(ep)), bytes32(x), bytes32(y));
        PackedUserOperation memory op = _sign(_op(address(other), "freeloader", true), OTHER_KEY);
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPoint.FailedOpWithRevert.selector,
                0,
                "AA33 reverted",
                abi.encodeWithSelector(SingleAccountPaymaster.NotSponsored.selector, address(other))
            )
        );
        _handle(op);
    }

    function test_PaymasterCapsTheCostPerOp_AA33() public {
        PackedUserOperation memory op = _op(address(account), "expensive", true);
        op.gasFees = bytes32(uint256(1) << 128 | uint256(100 gwei));
        op = _sign(op, KEY);
        uint256 maxCost = (50_000 + 1_500_000 + 150_000 + 60_000) * 100 gwei;
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPoint.FailedOpWithRevert.selector,
                0,
                "AA33 reverted",
                abi.encodeWithSelector(SingleAccountPaymaster.CostTooHigh.selector, maxCost, CAP)
            )
        );
        _handle(op);
    }

    function test_PaymasterHooksOnlyFromEntryPoint_AndWithdrawOnlyOwner() public {
        PackedUserOperation memory op = _op(address(account), "x", true);
        vm.expectRevert("Sender not EntryPoint");
        paymaster.validatePaymasterUserOp(op, bytes32(0), 0);
        vm.prank(bundler);
        vm.expectRevert();
        paymaster.withdrawTo(payable(bundler), 1);
        uint256 before = address(this).balance;
        paymaster.withdrawTo(payable(address(this)), 0.5 ether);
        assertEq(address(this).balance - before, 0.5 ether);
    }

    function test_AccountRejectsInvalidPublicKey() public {
        vm.expectRevert(P256PasskeyAccount.InvalidPublicKey.selector);
        new P256PasskeyAccount(IEntryPoint(address(ep)), bytes32(uint256(1)), bytes32(uint256(2)));
    }

    // ------------------------------------------------------------------ the target

    function test_PolicyNoteLogBounds() public {
        vm.expectRevert(PolicyNoteLog.EmptyNote.selector);
        noteLog.record(GOVERNOR3, "");
        bytes memory big = new bytes(281);
        vm.expectRevert(abi.encodeWithSelector(PolicyNoteLog.NoteTooLong.selector, 281));
        noteLog.record(GOVERNOR3, string(big));
        noteLog.record(GOVERNOR3, "direct writer is recorded as itself");
        assertEq(noteLog.notesBy(address(this)), 1);
    }

    receive() external payable {}
}
