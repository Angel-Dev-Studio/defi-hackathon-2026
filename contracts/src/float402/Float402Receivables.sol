// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IFloat402Receivables} from "./IFloat402Receivables.sol";

/// @notice Transferable claims on one treasury, denominated in its payment asset.
contract Float402Receivables is ERC721, IFloat402Receivables {
    address public immutable override treasury;
    address public immutable override asset;
    uint256 public override nextId = 1;

    mapping(uint256 => Receivable) private _claims;

    constructor(address treasury_, address asset_) ERC721("Float402 Receivable", "F402R") {
        treasury = treasury_;
        asset = asset_;
    }

    modifier onlyTreasury() {
        if (msg.sender != treasury) revert NotTreasury();
        _;
    }

    modifier knownReceivable(uint256 id) {
        if (!exists(id)) revert UnknownReceivable();
        _;
    }

    function exists(uint256 id) public view override returns (bool) {
        return _ownerOf(id) != address(0);
    }

    function receivable(uint256 id) external view override knownReceivable(id) returns (Receivable memory) {
        return _claims[id];
    }

    function outstanding(uint256 id) external view override knownReceivable(id) returns (uint256) {
        Receivable storage claim = _claims[id];
        return claim.amount - claim.disputed;
    }

    function mint(address to, Receivable calldata r) external override onlyTreasury returns (uint256 id) {
        id = nextId++;
        _claims[id] = r;
        _mint(to, id);
    }

    function setDisputed(uint256 id, uint128 disputed) external override onlyTreasury knownReceivable(id) {
        _claims[id].disputed = disputed;
    }

    function burn(uint256 id) external override onlyTreasury knownReceivable(id) {
        _burn(id);
        delete _claims[id];
    }
}
