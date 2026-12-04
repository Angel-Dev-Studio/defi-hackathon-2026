// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title TestUSDC (MOCK, Fuji only)
/// @notice 6-decimal test stablecoin used as the loan asset of the demo market. It has no value. Anyone can
///         mint up to 100,000 per call so the jury can try the demo without asking us for tokens.
contract TestUSDC is ERC20 {
    uint256 public constant FAUCET_CAP = 100_000e6;

    error OverCap();

    constructor() ERC20("LienLink Test USDC (mock)", "tUSDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function faucet(address to, uint256 amount) external {
        if (amount > FAUCET_CAP) revert OverCap();
        _mint(to, amount);
    }
}
