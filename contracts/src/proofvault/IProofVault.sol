// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MoveReason} from "./ProofVaultTypes.sol";

/// @notice ProofVault-specific surface (catalog K03). The vault is also a standard OpenZeppelin ERC4626
///         (deposit / mint / withdraw / redeem / totalAssets ...); that part is not repeated here.
interface IProofVault {
    /// @notice The single audit event for every money movement (K07).
    /// @param marketId  0 for user deposit / withdraw legs that touch only the reserve
    /// @param requested amount asked for; moved = actually moved; shortfall = requested - moved
    /// @param idleAfter vault USDC balance after the movement
    event AuditMove(
        MoveReason indexed reason,
        bytes32 indexed marketId,
        address indexed actor,
        uint256 requested,
        uint256 moved,
        uint256 shortfall,
        uint256 idleAfter
    );

    function policyRegistry() external view returns (address);
    function adapter() external view returns (address);

    /// @notice USDC held by the vault (the liquid reserve).
    function idle() external view returns (uint256);
    /// @notice Assets currently supplied to a market (adapter.assetsIn).
    function allocation(bytes32 marketId) external view returns (uint256);

    /// @notice Allocator only. Moves idle USDC into an approved market; any policy breach reverts with
    ///         PolicyViolation(code) in the order fixed in K02.
    function allocate(bytes32 marketId, uint256 assets) external;
    /// @notice Allocator only. Pulls up to `assets` back to the reserve; partial on low liquidity.
    function deallocate(bytes32 marketId, uint256 assets) external returns (uint256 withdrawn);
    /// @notice Breaker only. Pulls everything the market can pay back to the reserve.
    function breakerWithdraw(bytes32 marketId) external returns (uint256 withdrawn, uint256 shortfall);
}
