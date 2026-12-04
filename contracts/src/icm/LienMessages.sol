// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Wire format shared by LienEscrow (RWA L1) and LienReceiver (C-Chain).
/// Every message is abi.encode(uint8 kind, bytes payload).
library LienMessages {
    // L1 -> C-Chain
    uint8 internal constant LIEN_OPENED = 1; // (uint256 lienId, address owner, uint256 amount)
    uint8 internal constant NAV = 2; // (uint256 nav1e8, uint64 asOf)
    uint8 internal constant KYC = 3; // (address account, bool allowed)
    // C-Chain -> L1
    uint8 internal constant REDEEM = 4; // (uint256 redeemId, address l1Recipient, uint256 amount)

    error UnknownKind(uint8 kind);

    function wrap(uint8 kind, bytes memory payload) internal pure returns (bytes memory) {
        return abi.encode(kind, payload);
    }

    function unwrap(bytes calldata message) internal pure returns (uint8 kind, bytes memory payload) {
        (kind, payload) = abi.decode(message, (uint8, bytes));
    }
}
