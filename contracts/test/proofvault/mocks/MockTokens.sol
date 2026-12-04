// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";

/// @notice Test-only ERC20 with free mint and configurable decimals (USDC = 6, collateral = 18).
contract MockERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) {
        _dec = d;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Controllable Morpho oracle (demo price feed). Price uses Morpho's 1e36 scale:
///         1 collateral (18 dec) = P USDC (6 dec)  ->  price = P * 1e24.
contract MockOracle is IOracle {
    uint256 public price;

    constructor(uint256 p) {
        price = p;
    }

    function setPrice(uint256 p) external {
        price = p;
    }
}
