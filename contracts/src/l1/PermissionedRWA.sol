// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title PermissionedRWA (issuer's L1)
/// @notice Test stand-in for a tokenized bond / fund share on the issuer's permissioned L1.
///         Only allowlisted (KYC'd) addresses can hold or receive it. Issuer (owner) mints and keeps the list.
contract PermissionedRWA is ERC20, Ownable2Step {
    mapping(address => bool) public isAllowed;

    event AllowlistSet(address indexed account, bool allowed);

    error NotAllowlisted(address account);

    constructor(address issuer, string memory name_, string memory symbol_) ERC20(name_, symbol_) Ownable(issuer) {
        isAllowed[issuer] = true;
        emit AllowlistSet(issuer, true);
    }

    function setAllowed(address account, bool allowed) external onlyOwner {
        isAllowed[account] = allowed;
        emit AllowlistSet(account, allowed);
    }

    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && !isAllowed[from]) revert NotAllowlisted(from);
        if (to != address(0) && !isAllowed[to]) revert NotAllowlisted(to);
        super._update(from, to, value);
    }
}
