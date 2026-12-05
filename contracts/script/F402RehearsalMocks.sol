// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice LOCAL REHEARSAL ONLY (scripts/f402-rehearse-fuji-path.sh): stand-ins for two Fuji contracts the morning runner
///         talks to, so the runner's `fund` and `agent-id` steps run the same code on a throw-away anvil. Never deployed to a
///         public network. Fuji: ERC-8004 identity registry 0x8004A818…BD9e (register(string) -> agentId, ERC-721 Transfer),
///         hackathon faucet 0x68Eb…b539 (claim() -> 1,000 USDC + 0.1 AVAX per wallet per 24 h, nextClaimAt(address)).

interface IMintable {
    function mint(address to, uint256 amount) external;
}

contract LocalIdentityRegistry {
    uint256 public nextId = 1000; // visibly not the default VENDOR_AGENT_ID 1
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => string) public tokenURI;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);

    function register(string calldata agentURI) external returns (uint256 id) {
        id = nextId++;
        ownerOf[id] = msg.sender;
        tokenURI[id] = agentURI;
        emit Transfer(address(0), msg.sender, id);
        emit Registered(id, agentURI, msg.sender);
    }
}

contract LocalFaucet {
    address public immutable usdc;
    mapping(address => uint256) public nextClaimAt;

    constructor(address usdc_) payable {
        usdc = usdc_;
    }

    receive() external payable {}

    function claim() external returns (uint256) {
        require(block.timestamp >= nextClaimAt[msg.sender], "claimed in the last 24 h");
        nextClaimAt[msg.sender] = block.timestamp + 1 days;
        IMintable(usdc).mint(msg.sender, 1_000e6);
        payable(msg.sender).transfer(0.1 ether);
        return 0.1 ether;
    }
}
