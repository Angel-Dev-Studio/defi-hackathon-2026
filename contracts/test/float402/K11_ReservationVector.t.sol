// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../proofvault/mocks/MockTokens.sol";
import {TestVault} from "./mocks/Float402Mocks.sol";
import {IFloat402Reservation} from "../../src/float402/IFloat402Reservation.sol";
import {Float402Treasury} from "../../src/float402/Float402Treasury.sol";

/// @notice Card F-27: one EIP-712 Reservation digest for Solidity and the TypeScript x402 package
///         (x402/test/reservation.test.ts asserts the same constants), like F1's receipt vector.
contract K11_ReservationVector is Test {
    uint256 constant AGENT_KEY = 0xA6E47;

    function test_hashReservation_crossLanguageVector() public {
        vm.chainId(43113);
        MockERC20 usdc = new MockERC20("USD Coin", "USDC", 6);
        TestVault vault = new TestVault(usdc);
        address fixedAddr = 0x00000000000000000000000000000000f4020001;
        deployCodeTo(
            "Float402Treasury.sol:Float402Treasury", abi.encode(address(usdc), address(vault), makeAddr("cfo")), fixedAddr
        );
        Float402Treasury ft = Float402Treasury(fixedAddr);

        assertEq(ft.RESERVATION_TYPEHASH(), 0x6fdc18e624e464e480181362c8d67f0eb1fbba68b0c1040c42d1ec6a6e2a85cb);
        IFloat402Reservation.Reservation memory r = IFloat402Reservation.Reservation(
            0x007563bC6eb5F66d47EF9A9a7ac220c64F8Fa8Df, // vm.addr(0xA6E47)
            0x000000000000000000000000000000000000bEEF,
            20_000,
            1_900_000_600,
            42
        );
        assertEq(r.agent, vm.addr(AGENT_KEY));
        assertEq(ft.hashReservation(r), 0x7ca4b3a166beb39d71a0c92dc4a37f6986a50d36a3c47dfd6ad1d147b611f649);

        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(AGENT_KEY, ft.hashReservation(r));
        assertEq(
            abi.encodePacked(rr, s, v),
            hex"62c07b921b8d7b635aa95873de30c073a73bf4ce1675989f9638407ce47c928114ec303ba4f06ab925201fb78553422b2d559d44b15e0c4357491e385081fac61c"
        );
    }
}
