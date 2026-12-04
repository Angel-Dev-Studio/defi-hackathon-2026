// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IcmPeer} from "../icm/IcmPeer.sol";
import {LienMessages} from "../icm/LienMessages.sol";

interface IAllowlisted {
    function isAllowed(address account) external view returns (bool);
}

/// @title LienEscrow (issuer's L1)
/// @notice L1 end of LienLink. Holders lock the permissioned RWA here; each lock is announced to the C-Chain
///         LienReceiver over ICM, which credits a collateral receipt. The RWA never leaves the L1: a `REDEEM`
///         from the C-Chain releases it, inside the L1, to an allowlisted recipient (the repaid borrower or a
///         KYC'd liquidator). The issuer also publishes NAV and allowlist changes through this contract.
contract LienEscrow is IcmPeer, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using LienMessages for bytes;

    IERC20 public immutable asset;
    address public issuer;

    uint256 public lienNonce;
    uint256 public totalLocked;
    mapping(uint256 => bool) public redeemDone;

    event LienOpened(uint256 indexed lienId, address indexed owner, uint256 amount, bytes32 messageId);
    event Released(uint256 indexed redeemId, address indexed recipient, uint256 amount);
    event NavPublished(uint256 nav, uint64 asOf, bytes32 messageId);
    event KycSynced(address indexed account, bool allowed, bytes32 messageId);
    event IssuerSet(address issuer);

    error NotIssuer();
    error ZeroAmount();
    error ZeroAddress();
    error NotAllowlisted(address account);
    error RedeemReplayed(uint256 redeemId);

    constructor(address teleporter_, address owner_, address asset_, address issuer_) IcmPeer(teleporter_, owner_) {
        asset = IERC20(asset_);
        if (issuer_ == address(0)) revert ZeroAddress();
        issuer = issuer_;
        emit IssuerSet(issuer_);
    }

    modifier onlyIssuer() {
        if (msg.sender != issuer) revert NotIssuer();
        _;
    }

    function setIssuer(address issuer_) external onlyOwner {
        if (issuer_ == address(0)) revert ZeroAddress();
        issuer = issuer_;
        emit IssuerSet(issuer_);
    }

    // ---------------------------------------------------------------- holder

    /// @notice Lock `amount` RWA and get the same amount of collateral receipts on the C-Chain (same address).
    function lock(uint256 amount) external nonReentrant returns (uint256 lienId, bytes32 messageId) {
        if (amount == 0) revert ZeroAmount();
        if (!IAllowlisted(address(asset)).isAllowed(msg.sender)) revert NotAllowlisted(msg.sender);
        asset.safeTransferFrom(msg.sender, address(this), amount);
        totalLocked += amount;
        lienId = ++lienNonce;
        messageId = _sendToPeer(
            LienMessages.LIEN_OPENED,
            LienMessages.wrap(LienMessages.LIEN_OPENED, abi.encode(lienId, msg.sender, amount))
        );
        emit LienOpened(lienId, msg.sender, amount, messageId);
    }

    // ---------------------------------------------------------------- issuer

    /// @notice Publish the NAV of one whole token (8 decimals, quote currency USD) to the C-Chain oracle.
    function publishNav(uint256 nav) external onlyIssuer returns (bytes32 messageId) {
        uint64 asOf = uint64(block.timestamp);
        messageId = _sendToPeer(LienMessages.NAV, LienMessages.wrap(LienMessages.NAV, abi.encode(nav, asOf)));
        emit NavPublished(nav, asOf, messageId);
    }

    /// @notice Mirror an account's current allowlist status to the C-Chain. Anyone may call: the value is read
    ///         from the token, so the caller cannot lie.
    function syncKyc(address account) external returns (bytes32 messageId) {
        bool allowed = IAllowlisted(address(asset)).isAllowed(account);
        messageId = _sendToPeer(LienMessages.KYC, LienMessages.wrap(LienMessages.KYC, abi.encode(account, allowed)));
        emit KycSynced(account, allowed, messageId);
    }

    // ---------------------------------------------------------------- ICM in

    function _onPeerMessage(bytes calldata message) internal override nonReentrant {
        (uint8 kind, bytes memory payload) = message.unwrap();
        if (kind != LienMessages.REDEEM) revert LienMessages.UnknownKind(kind);
        (uint256 redeemId, address recipient, uint256 amount) = abi.decode(payload, (uint256, address, uint256));
        if (redeemDone[redeemId]) revert RedeemReplayed(redeemId);
        redeemDone[redeemId] = true;
        totalLocked -= amount;
        // Reverts if the recipient is not allowlisted on the L1: the RWA stays locked and Teleporter keeps the
        // message for `retryMessageExecution` once the issuer has fixed the allowlist.
        asset.safeTransfer(recipient, amount);
        emit Released(redeemId, recipient, amount);
    }
}
