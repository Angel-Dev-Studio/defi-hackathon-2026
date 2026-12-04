// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IcmPeer} from "./icm/IcmPeer.sol";
import {LienMessages} from "./icm/LienMessages.sol";

interface INavSink {
    function pushNav(uint256 newNav, uint64 asOf) external;
}

/// @title LienReceiver (C-Chain)
/// @notice C-Chain end of LienLink. Turns an ICM `LIEN_OPENED` message from the issuer's L1 escrow into a
///         collateral receipt (1 receipt = 1 RWA token locked on the L1). The receipt is not freely transferable:
///         it can only move into the lending market, out of it to an address that is allowlisted on the L1
///         (borrower withdrawing or KYC'd liquidator seizing), or be burned to redeem the locked RWA on the L1.
///         It also forwards the issuer's NAV to the oracle and mirrors the L1 allowlist.
contract LienReceiver is ERC20, IcmPeer {
    using LienMessages for bytes;

    /// @notice Lending market allowed to hold receipts (Morpho Blue singleton).
    address public market;
    /// @notice Oracle that receives NAV updates.
    INavSink public oracle;

    /// @notice Mirror of the RWA L1 allowlist, updated only by ICM messages from the L1 escrow.
    mapping(address => bool) public l1Allowed;
    /// @notice Lien IDs already credited (second line of replay defence after Teleporter's own).
    mapping(uint256 => bool) public lienCredited;

    uint256 public redeemNonce;

    event LienCredited(uint256 indexed lienId, address indexed owner, uint256 amount);
    event KycMirrored(address indexed account, bool allowed);
    event RedeemRequested(uint256 indexed redeemId, address indexed from, address indexed l1Recipient, uint256 amount, bytes32 messageId);
    event MarketSet(address market);
    event OracleSet(address oracle);

    error NotAllowlistedOnL1(address account);
    error ReceiptLocked(address from, address to);
    error AlreadyCredited(uint256 lienId);
    error ZeroAmount();
    error MarketAlreadySet();
    error ZeroAddress();

    constructor(address teleporter_, address owner_, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        IcmPeer(teleporter_, owner_)
    {}

    // ---------------------------------------------------------------- admin

    /// @notice One-time wiring of the lending market (set before any receipt exists).
    function setMarket(address market_) external onlyOwner {
        if (market_ == address(0)) revert ZeroAddress();
        if (market != address(0)) revert MarketAlreadySet();
        market = market_;
        emit MarketSet(market_);
    }

    function setOracle(address oracle_) external onlyOwner {
        oracle = INavSink(oracle_);
        emit OracleSet(oracle_);
    }

    // ---------------------------------------------------------------- user

    /// @notice Burn receipts and ask the L1 escrow to release the same amount of RWA to `l1Recipient`.
    /// @dev Used by a borrower who repaid and withdrew, and by a liquidator who seized receipts.
    ///      The recipient must be on the L1 allowlist (checked here against the mirror, and again on the L1).
    function redeem(uint256 amount, address l1Recipient) external returns (uint256 redeemId, bytes32 messageId) {
        if (amount == 0) revert ZeroAmount();
        if (!l1Allowed[l1Recipient]) revert NotAllowlistedOnL1(l1Recipient);
        _burn(msg.sender, amount);
        redeemId = ++redeemNonce;
        messageId = _sendToPeer(
            LienMessages.REDEEM, LienMessages.wrap(LienMessages.REDEEM, abi.encode(redeemId, l1Recipient, amount))
        );
        emit RedeemRequested(redeemId, msg.sender, l1Recipient, amount, messageId);
    }

    // ---------------------------------------------------------------- ICM in

    function _onPeerMessage(bytes calldata message) internal override {
        (uint8 kind, bytes memory payload) = message.unwrap();
        if (kind == LienMessages.LIEN_OPENED) {
            (uint256 lienId, address owner_, uint256 amount) = abi.decode(payload, (uint256, address, uint256));
            if (lienCredited[lienId]) revert AlreadyCredited(lienId);
            lienCredited[lienId] = true;
            _mint(owner_, amount);
            emit LienCredited(lienId, owner_, amount);
        } else if (kind == LienMessages.NAV) {
            (uint256 nav, uint64 asOf) = abi.decode(payload, (uint256, uint64));
            oracle.pushNav(nav, asOf);
        } else if (kind == LienMessages.KYC) {
            (address account, bool allowed) = abi.decode(payload, (address, bool));
            l1Allowed[account] = allowed;
            emit KycMirrored(account, allowed);
        } else {
            revert LienMessages.UnknownKind(kind);
        }
    }

    // ---------------------------------------------------------------- transfer rule

    function _update(address from, address to, uint256 value) internal override {
        // Mint (ICM credit) and burn (redeem) are always fine.
        if (from != address(0) && to != address(0)) {
            if (from != market && to != market) revert ReceiptLocked(from, to);
            if (to != market && !l1Allowed[to]) revert NotAllowlistedOnL1(to);
        }
        super._update(from, to, value);
    }
}
