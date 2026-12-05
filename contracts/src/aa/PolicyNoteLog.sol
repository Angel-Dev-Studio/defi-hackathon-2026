// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PolicyNoteLog (card F-37)
/// @notice Append-only audit notes for the L1 control plane. Each note names its author (msg.sender, e.g. the passkey
/// ERC-4337 account) and a subject contract (e.g. the L1 policy governor) and is kept as an event plus a hash chain, so a
/// reader can check that no note was dropped. It holds no funds and changes no other contract.
contract PolicyNoteLog {
    uint256 public constant MAX_NOTE_BYTES = 280;

    uint256 public count;
    bytes32 public head; // keccak256(previous head, id, author, subject, keccak256(note))
    mapping(address author => uint256) public notesBy;

    event PolicyNote(
        uint256 indexed id, address indexed author, address indexed subject, bytes32 noteHash, bytes32 head, string note
    );

    error EmptyNote();
    error NoteTooLong(uint256 length);

    function record(address subject, string calldata note) external returns (uint256 id) {
        uint256 len = bytes(note).length;
        if (len == 0) revert EmptyNote();
        if (len > MAX_NOTE_BYTES) revert NoteTooLong(len);

        id = count;
        count = id + 1;
        notesBy[msg.sender] += 1;
        bytes32 noteHash = keccak256(bytes(note));
        bytes32 next = keccak256(abi.encode(head, id, msg.sender, subject, noteHash));
        head = next;
        emit PolicyNote(id, msg.sender, subject, noteHash, next, note);
    }
}
