// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {Float402Treasury} from "../src/float402/Float402Treasury.sol";
import {Float402ReceivablePool} from "../src/float402/Float402ReceivablePool.sol";
import {Float402ControlReceiver} from "../src/float402/Float402ControlReceiver.sol";
import {PasskeyApprover} from "../src/float402/PasskeyApprover.sol";
import {IFloat402Treasury} from "../src/float402/IFloat402Treasury.sol";
import {IFloat402Credit} from "../src/float402/IFloat402Credit.sol";
import {IPasskeyApprover} from "../src/float402/IPasskeyApprover.sol";
// Local rehearsal only (chain 31337): the test mocks stand in for USDC, ProofVault and the ERC-8004 registry.
import {MockERC20} from "../test/proofvault/mocks/MockTokens.sol";
import {TestVault} from "../test/float402/mocks/Float402Mocks.sol";
import {MockReputation} from "../test/float402/mocks/ReputationMocks.sol";
import {LocalIdentityRegistry} from "./F402RehearsalMocks.sol";

/// @notice F-08: deploys and wires the whole Float402 demo on any chain (31337 local anvil rehearsal, 43113 Fuji).
///         Follows the K-03/K-04 recipe exactly (K5_Timelock.t.sol::setUp): approver 1-of-1 -> keys -> operational selectors ->
///         timelock -> approver may call the timelock -> pool.transferOwnership(timelock) -> thresholds 1/2 LAST.
///         The approver is driven with a software P-256 "setup key" (SETUP_P256_KEY) because WebAuthn assertions can only
///         come from a real passkey in a browser; the script signs the same assertion shape a browser produces.
///
///         F-08b (K-05/K-06 base): also deploys the K-06 L1 control-plane receiver `Float402ControlReceiver`
///         (Teleporter, owner = the PasskeyApprover from the start, treasury) and wires it while the deployer still owns the
///         treasury: `treasury.setControlPlane(receiver)`; the approver allow-lists the receiver in the 1-of-1 phase, so the
///         later `receiver.setPeer(L1 blockchainID, L1 governor)` is an ordinary CRITICAL approver call (2 approvals).
///         A dedicated "L1-demo agent" (L1_AGENT_ADDRESS) is registered with small limits: the L1 freeze order targets it,
///         so a delivered ICM order can never brake the main demo agent in the middle of the demo.
///
///         Parameters are environment variable NAMES (values are never stored in the repository):
///           DEPLOYER_PRIVATE_KEY            non-local only; local uses anvil account 0
///           SETUP_P256_KEY                  uint256 scalar of the setup/CFO-demo key (non-local: required)
///           CFO_PASSKEY_X / CFO_PASSKEY_Y   optional real CFO passkey public key (added as an extra key); may be left out
///                                           and added after the deploy with the driver phase `add-cfo` (2 approvals)
///           TELEPORTER_ADDRESS              ICM TeleporterMessenger (default 0x253b…5fcf, the same on Fuji and our L1)
///           L1_AGENT_ADDRESS                the L1-demo agent (local default: anvil account 6; optional elsewhere)
///           VENDOR_AGENT_ID                 OUR vendor agent on the ERC-8004 identity registry (scripts/f402-fuji-run.mjs agent-id);
///                                           non-local without it: default 1 (not ours) and a WARNING
///           CEO_PASSKEY_X / CEO_PASSKEY_Y   CEO passkey public key (non-local: required)
///           BACKUP_PASSKEY_X / _Y           backup passkey public key (non-local: required)
///           ALLOW_PLACEHOLDER_KEYS=true     non-local only: accept the documented placeholder CEO/BACKUP/setup keys
///           KEEPER_ADDRESS, SENTINEL_ADDRESS, AGENT_ADDRESS, TERM_VENDOR_ADDRESS  (local defaults: anvil accounts 1, 2, 5, 4)
///           USDC_ADDRESS, PROOFVAULT_ADDRESS, REPUTATION_REGISTRY, VENDOR_AGENT_ID   (Fuji defaults from repo notes)
///           TIMELOCK_DELAY (default 120 seconds), POOL_SEED_USDC (10e6), TREASURY_FUND_USDC (100e6), POOL_MAX_EXPOSURE (500e6)
///           WRITE_DEPLOYMENT=false          dry run: do not write the deployments JSON
///         K-07 protocol revenue and demo term unit (all optional; with the defaults no extra transaction is sent, the deploy
///         is the pre-K-07 transaction list):
///           PROTOCOL_FEE_BPS (0, max 100)   settlement fee the company treasury charges vendors on every redeem
///           FEE_RECIPIENT (deployer)        where the fee and the pool's protocol share go (0x0 = deployer)
///           POOL_PROTOCOL_SHARE_BPS (0, max 2000)  protocol share of the pool's realized discount; set while the deployer
///                                           still owns the pool, i.e. BEFORE the pool goes to the timelock
///           TERM_UNIT_SECONDS (86400, 60..86400)  seconds per term day of the company treasury (demo: 60 = a 1-day term
///                                           matures in one minute); set before the first receivable, then frozen
///           TERM_DAYS (1, 1..365)           the term vendor's terms in term days. With a short unit keep TERM_DAYS * unit
///                                           longer than the gap between the driver's calls and sell phases (the pool only
///                                           buys a receivable that is not due yet): e.g. 30 x 60 s = 30 minutes
///         The deployer is the treasuries' protocol role (msg.sender of their constructors). Fuji demo values: 30 / deployer /
///         1000 / 60 with TERM_DAYS 30 (a 30-day term that matures in 30 minutes).
///         F-23 (KARARLASTIRILACAKLAR #16): the last deploy step hands the company treasury's protocol role to the
///         PasskeyApprover (fee, term unit and the role itself become critical = 2 passkeys), and setAgent is no longer an
///         operational selector (a limit change is critical = 2 passkeys; only unbrake stays operational = 1 passkey).
///         F-25 price gate (set at deploy while the deployer owns the treasury): PRICE_FEED_ADDRESS (default on Fuji: Chainlink
///         USDC/USD 0x97FE…EB73; local: none), PRICE_GATE_DEVIATION_BPS (200), PRICE_GATE_STALENESS (93600 s = 24 h heartbeat + 2 h).
///         Usage: forge script script/DeployFloat402.s.sol --rpc-url <rpc> --broadcast
///         Then:  node scripts/float402-deployments.mjs <chainId>   (adds deploy tx hashes and writes the web/driver config)
contract DeployFloat402 is Script {
    uint256 constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551; // P-256 group order
    string constant DEV_WORDS = "test test test test test test test test test test test junk"; // anvil default
    address constant FUJI_USDC = 0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a; // hackathon USDC (6 decimals), the ProofVault asset
    address constant FUJI_ERC8004_REPUTATION = 0x8004B663056A597Dffe9eCcC1965A193B7388713;
    address constant TELEPORTER = 0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf; // TeleporterMessenger v1 (Fuji C-Chain and our L1)
    // Chainlink USDC/USD on Fuji (verified 5 Dec 2026: description "USDC / USD", 8 decimals, 24 h heartbeat, plan/raporlar/F-25.md)
    address constant FUJI_USDC_USD_FEED = 0x97FE42a7E96640D932bbc0e1580c73E705A8EB73;
    uint16 constant PRICE_GATE_DEVIATION_BPS = 200; // 2%, the same bound as the ProofVault reference-feed policy
    uint32 constant PRICE_GATE_STALENESS = 93_600; // 26 h = the feed 24 h heartbeat + 2 h margin (fail-closed gate)
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    string constant ORIGIN = "https://float402.app";

    // placeholder scalars (documented, public): only for the local rehearsal or ALLOW_PLACEHOLDER_KEYS
    uint256 constant PLACEHOLDER_SETUP = 0xCF0;
    uint256 constant PLACEHOLDER_CEO = 0xCE0;
    uint256 constant PLACEHOLDER_BACKUP = 0xBAC;

    // agent limits of the demo (USDC, 6 decimals): 20 calls of 0.005 per hour
    uint128 constant DAILY_LIMIT = 2_000_000;
    uint128 constant HOURLY_LIMIT = 100_000;
    uint128 constant PER_RECEIPT_MAX = 100_000;
    uint32 constant TERM_DAYS = 1; // default: the term vendor is paid after one term day (the shortest term); env TERM_DAYS
    uint16 constant HOLDBACK_BPS = 1_000;
    // the L1-demo agent: small limits (adds only 0.05 USDC to floatTarget); it exists to be frozen from the L1
    uint128 constant L1_AGENT_DAILY = 50_000;
    uint128 constant L1_AGENT_HOURLY = 50_000;
    uint128 constant L1_AGENT_PER_RECEIPT = 5_000;

    struct Params {
        bool local;
        bool localIcm;
        uint256 deployerKey;
        address deployer;
        address keeper;
        address sentinel;
        address agent;
        address termVendor;
        address l1Agent; // zero = no L1-demo agent
        address teleporter;
        address usdc;
        address vault;
        address registry;
        uint256 vendorAgentId;
        bool vendorAgentIdSet;
        uint256 delay;
        uint256 seed;
        uint256 fund;
        uint256 maxExposure;
        uint256 setupKey;
        bytes32 ceoX;
        bytes32 ceoY;
        bytes32 backupX;
        bytes32 backupY;
        bytes32 cfoX; // zero when no real CFO passkey is given
        bytes32 cfoY;
        uint16 feeBps; // K-07
        address feeRecipient;
        uint16 poolShareBps;
        uint32 termUnit;
        address priceFeed; // zero = no price gate (local rehearsal default)
        uint16 gateDeviationBps;
        uint32 gateStaleness;
        uint32 termDays; // the term vendor's terms, in term days of termUnit seconds
    }

    struct Out {
        address usdc;
        address vault;
        address registry;
        address identityRegistry;
        Float402Treasury treasury;
        Float402Treasury vendorTreasury;
        Float402ReceivablePool pool;
        PasskeyApprover approver;
        TimelockController timelock;
        Float402ControlReceiver receiver;
    }

    function run() external {
        Params memory q = _params();
        Out memory o;
        bytes32 sx;
        bytes32 sy;
        (sx, sy) = _pk(q.setupKey);

        vm.startBroadcast(q.deployerKey);

        // -- tokens: real addresses on Fuji, mocks locally
        o.usdc = q.usdc;
        o.vault = q.vault;
        o.registry = q.registry;
        if (q.local || q.localIcm) {
            MockERC20 m = new MockERC20("USD Coin (local mock)", "USDC", 6);
            m.mint(q.deployer, 10_000e6);
            o.usdc = address(m);
            o.vault = address(new TestVault(IERC20(address(m))));
            o.registry = address(new MockReputation());
            if (q.localIcm) {
                LocalIdentityRegistry identity = new LocalIdentityRegistry();
                o.identityRegistry = address(identity);
                q.vendorAgentId = identity.register("Float402 local ICM demo vendor");
                q.vendorAgentIdSet = true;
            }
        }

        // -- 0. contracts, owned by the deployer for now
        o.treasury = new Float402Treasury(o.usdc, o.vault, q.deployer); // company "Drobe"
        o.vendorTreasury = new Float402Treasury(o.usdc, o.vault, q.deployer); // pay-now vendor's own treasury (revenue lands here)
        o.pool = new Float402ReceivablePool(o.usdc, o.vault, q.deployer);

        // -- 1. approver 1-of-1 (setup key); the company treasury is its first allowed target
        o.approver = new PasskeyApprover(sx, sy, address(o.treasury));

        // -- 1b. K-06 control-plane receiver: owned by the approver from the start (setPeer later = critical approver call)
        o.receiver = new Float402ControlReceiver(q.teleporter, address(o.approver), address(o.treasury));

        // initial configuration while the deployer still owns everything (nobody has deposited yet)
        _configureTreasury(q, o);
        // K-07: protocol revenue and the demo term unit (the deployer is the treasury's protocol role and still the pool owner;
        // nothing is sent for a default value, so a default deploy is the pre-K-07 transaction list)
        if (q.feeBps != 0) o.treasury.setProtocolFee(q.feeBps, q.feeRecipient);
        if (q.termUnit != 1 days) o.treasury.setTermUnit(q.termUnit);
        if (q.poolShareBps != 0) o.pool.setProtocolShare(q.poolShareBps, q.feeRecipient);
        // K-06: the receiver becomes the treasury's tighten-only control plane (owner-only setter; the deployer is still the
        // owner here, the same setup phase as setRoles / setAgent; after the handoff it would be a critical approver call)
        o.treasury.setControlPlane(address(o.receiver));
        // F-25: the price gate on the Chainlink USDC/USD feed, set while the deployer still owns the treasury (after the handoff
        // it is a critical approver call). Local rehearsal: no feed, so no gate (anvil time travel would make a mock feed stale).
        if (q.priceFeed != address(0)) o.treasury.setPriceGate(q.priceFeed, q.gateDeviationBps, q.gateStaleness);
        o.pool.setOperator(q.keeper);
        o.pool.setTreasury(address(o.treasury), true, q.maxExposure);

        // fund the company treasury, then D7: seed the pool with dead shares (ERC-4626 inflation guard) before any LP
        IERC20(o.usdc).approve(address(o.treasury), q.fund);
        o.treasury.fund(q.fund);
        IERC20(o.usdc).approve(address(o.pool), q.seed);
        o.pool.deposit(q.seed, DEAD);

        o.treasury.transferOwnership(address(o.approver));

        // -- 2. keys, then the day-to-day (operational) selectors; thresholds come last
        _one(q.setupKey, o.approver, address(o.approver), abi.encodeCall(IPasskeyApprover.addKey, (q.ceoX, q.ceoY)));
        _one(q.setupKey, o.approver, address(o.approver), abi.encodeCall(IPasskeyApprover.addKey, (q.backupX, q.backupY)));
        if (q.cfoX != bytes32(0)) {
            _one(q.setupKey, o.approver, address(o.approver), abi.encodeCall(IPasskeyApprover.addKey, (q.cfoX, q.cfoY)));
        }
        // F-23 (KARARLASTIRILACAKLAR #16): only unbrake is operational (1 passkey). setAgent is NOT registered as operational any
        // more: changing an agent's limits is critical (2 passkeys), like every other owner call.
        _one(
            q.setupKey,
            o.approver,
            address(o.approver),
            abi.encodeCall(IPasskeyApprover.setOperational, (address(o.treasury), IFloat402Treasury.unbrake.selector, true))
        );

        // -- 3. timelock: delay, proposers = [approver], executors = [anyone], no admin
        address[] memory proposers = new address[](1);
        proposers[0] = address(o.approver);
        address[] memory executors = new address[](1); // address(0) = open executor
        o.timelock = new TimelockController(q.delay, proposers, executors, address(0));

        // -- 4. the approver may call the timelock, and the control-plane receiver (for setPeer once the L1 governor exists)
        _one(q.setupKey, o.approver, address(o.approver), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(o.timelock), true)));
        _one(q.setupKey, o.approver, address(o.approver), abi.encodeCall(IPasskeyApprover.setTargetAllowed, (address(o.receiver), true)));

        // -- 5. the deployer hands the pool to the timelock (the last thing the deployer does on the pool)
        o.pool.transferOwnership(address(o.timelock));

        // -- 6. thresholds last: 1 for operational, 2 for critical
        _one(q.setupKey, o.approver, address(o.approver), abi.encodeCall(IPasskeyApprover.setThresholds, (1, 2)));

        // -- 7. F-23 (#16): the deployer hands the company treasury's protocol role (settlement fee, term unit, the role
        // itself) to the approver, so each of those is a critical call (2 passkeys); the deployer keeps no role there.
        // The fee and the term unit were already set above (step 0). The vendor treasury keeps the deployer (its own owner).
        o.treasury.transferProtocol(address(o.approver));

        vm.stopBroadcast();

        _verify(q, o);
        _log(o);
        if (vm.envOr("WRITE_DEPLOYMENT", true)) _write(q, o);
    }

    // ------------------------------------------------------------------ parameters

    function _params() internal view returns (Params memory q) {
        q.local = block.chainid == 31337;
        q.localIcm = vm.envExists("F402_LOCAL_DEPLOYMENT_DIR");
        if (q.localIcm) require(block.chainid == 1337, "local ICM requires C-Chain 1337");
        bool placeholders = q.local || vm.envOr("ALLOW_PLACEHOLDER_KEYS", false);
        q.deployerKey = q.local ? vm.deriveKey(DEV_WORDS, 0) : vm.envUint("DEPLOYER_PRIVATE_KEY");
        q.deployer = vm.addr(q.deployerKey);
        q.keeper = vm.envOr("KEEPER_ADDRESS", q.local ? vm.addr(vm.deriveKey(DEV_WORDS, 1)) : address(0));
        q.sentinel = vm.envOr("SENTINEL_ADDRESS", q.local ? vm.addr(vm.deriveKey(DEV_WORDS, 2)) : address(0));
        q.agent = vm.envOr("AGENT_ADDRESS", q.local ? vm.addr(vm.deriveKey(DEV_WORDS, 5)) : address(0));
        q.termVendor = vm.envOr("TERM_VENDOR_ADDRESS", q.local ? vm.addr(vm.deriveKey(DEV_WORDS, 4)) : address(0));
        require(q.keeper != address(0) && q.agent != address(0) && q.termVendor != address(0), "set KEEPER/AGENT/TERM_VENDOR_ADDRESS");
        q.l1Agent = vm.envOr("L1_AGENT_ADDRESS", q.local ? vm.addr(vm.deriveKey(DEV_WORDS, 6)) : address(0));
        require(q.l1Agent != q.agent, "L1_AGENT_ADDRESS must differ from AGENT_ADDRESS");
        q.teleporter = vm.envOr("TELEPORTER_ADDRESS", TELEPORTER);
        require(q.teleporter != address(0), "TELEPORTER_ADDRESS");

        if (!q.local && !q.localIcm) {
            q.usdc = vm.envOr("USDC_ADDRESS", FUJI_USDC);
            q.vault = vm.envOr("PROOFVAULT_ADDRESS", _recordedProofVault());
            q.registry = vm.envOr("REPUTATION_REGISTRY", FUJI_ERC8004_REPUTATION);
            require(q.vault != address(0), "no ProofVault address: set PROOFVAULT_ADDRESS");
        }
        q.vendorAgentIdSet = vm.envExists("VENDOR_AGENT_ID");
        q.vendorAgentId = vm.envOr("VENDOR_AGENT_ID", uint256(1));
        if (!q.local && !q.localIcm && !q.vendorAgentIdSet) {
            console2.log("WARNING: VENDOR_AGENT_ID not set: ratings would land on ERC-8004 agent 1, which is NOT ours");
        }
        q.delay = vm.envOr("TIMELOCK_DELAY", uint256(120));
        q.seed = vm.envOr("POOL_SEED_USDC", uint256(10e6));
        q.fund = vm.envOr("TREASURY_FUND_USDC", uint256(100e6));
        q.maxExposure = vm.envOr("POOL_MAX_EXPOSURE", uint256(500e6));

        q.setupKey = vm.envOr("SETUP_P256_KEY", placeholders ? PLACEHOLDER_SETUP : uint256(0));
        require(q.setupKey != 0 && q.setupKey < N, "SETUP_P256_KEY required (or ALLOW_PLACEHOLDER_KEYS=true)");
        (q.ceoX, q.ceoY) = _keyFromEnv("CEO_PASSKEY_X", "CEO_PASSKEY_Y", placeholders ? PLACEHOLDER_CEO : 0);
        (q.backupX, q.backupY) = _keyFromEnv("BACKUP_PASSKEY_X", "BACKUP_PASSKEY_Y", placeholders ? PLACEHOLDER_BACKUP : 0);
        q.cfoX = vm.envOr("CFO_PASSKEY_X", bytes32(0));
        q.cfoY = vm.envOr("CFO_PASSKEY_Y", bytes32(0));
        require((q.cfoX == bytes32(0)) == (q.cfoY == bytes32(0)), "CFO_PASSKEY_X and _Y go together");

        uint256 fee = vm.envOr("PROTOCOL_FEE_BPS", uint256(0));
        uint256 share = vm.envOr("POOL_PROTOCOL_SHARE_BPS", uint256(0));
        uint256 unit = vm.envOr("TERM_UNIT_SECONDS", uint256(1 days));
        require(fee <= 100, "PROTOCOL_FEE_BPS: at most 100 (1%)");
        require(share <= 2_000, "POOL_PROTOCOL_SHARE_BPS: at most 2000 (20%)");
        require(unit >= 60 && unit <= 1 days, "TERM_UNIT_SECONDS: 60 .. 86400");
        q.feeBps = uint16(fee);
        q.poolShareBps = uint16(share);
        q.termUnit = uint32(unit);
        uint256 termDays = vm.envOr("TERM_DAYS", uint256(TERM_DAYS));
        require(termDays >= 1 && termDays <= 365, "TERM_DAYS: 1 .. 365");
        q.termDays = uint32(termDays);
        // F-25: PRICE_FEED_ADDRESS (default: the Fuji Chainlink USDC/USD feed; local: none; 0x0 = no gate)
        q.priceFeed = vm.envOr("PRICE_FEED_ADDRESS", q.local || q.localIcm ? address(0) : FUJI_USDC_USD_FEED);
        q.gateDeviationBps = uint16(vm.envOr("PRICE_GATE_DEVIATION_BPS", uint256(PRICE_GATE_DEVIATION_BPS)));
        q.gateStaleness = uint32(vm.envOr("PRICE_GATE_STALENESS", uint256(PRICE_GATE_STALENESS)));
        q.feeRecipient = vm.envOr("FEE_RECIPIENT", q.deployer);
        if (q.feeRecipient == address(0)) q.feeRecipient = q.deployer;
    }

    function _keyFromEnv(string memory xName, string memory yName, uint256 placeholder)
        internal
        view
        returns (bytes32 x, bytes32 y)
    {
        x = vm.envOr(xName, bytes32(0));
        y = vm.envOr(yName, bytes32(0));
        if (x == bytes32(0) && y == bytes32(0)) {
            require(placeholder != 0, string.concat(xName, " / ", yName, " required (or ALLOW_PLACEHOLDER_KEYS=true)"));
            (x, y) = _pk(placeholder);
            console2.log("WARNING: placeholder key used for", xName);
        }
    }

    /// the ProofVault already deployed on Fuji (contracts/deployments/43113.json), if recorded
    function _recordedProofVault() internal view returns (address) {
        string memory path = string.concat("./deployments/", vm.toString(block.chainid), ".json");
        if (!vm.exists(path)) return address(0);
        return vm.parseJsonAddress(vm.readFile(path), ".ProofVault");
    }

    // ------------------------------------------------------------------ steps

    function _configureTreasury(Params memory q, Out memory o) internal {
        Float402Treasury t = o.treasury;
        t.setRoles(q.keeper, q.sentinel);
        t.setAgent(q.agent, IFloat402Treasury.AgentConfig(DAILY_LIMIT, HOURLY_LIMIT, PER_RECEIPT_MAX, 0));
        // pay-now vendor: its income goes to its own Float402 treasury (no terms = pay now)
        t.setVendor(address(o.vendorTreasury), true);
        t.setAgentVendor(q.agent, address(o.vendorTreasury), true);
        // agentId only (pay-now stays pay-now): lets the CFO write a payment-proof-gated ERC-8004 rating for this vendor the same day
        t.setVendorTerms(address(o.vendorTreasury), IFloat402Credit.VendorTerms(0, 0, q.vendorAgentId));
        // term vendor: a plain wallet paid after q.termDays term days; the receivable it gets can be sold to the pool
        t.setVendor(q.termVendor, true);
        t.setAgentVendor(q.agent, q.termVendor, true);
        t.setVendorTerms(q.termVendor, IFloat402Credit.VendorTerms(q.termDays, HOLDBACK_BPS, q.vendorAgentId));
        t.setReputationRegistry(o.registry);
        // the L1-demo agent: may pay the pay-now vendor; the L1 freeze order brakes it (cause ControlPlane) when delivered
        if (q.l1Agent != address(0)) {
            t.setAgent(q.l1Agent, IFloat402Treasury.AgentConfig(L1_AGENT_DAILY, L1_AGENT_HOURLY, L1_AGENT_PER_RECEIPT, 0));
            t.setAgentVendor(q.l1Agent, address(o.vendorTreasury), true);
        }
    }

    function _verify(Params memory q, Out memory o) internal view {
        require(o.pool.owner() == address(o.timelock), "pool owner != timelock");
        require(o.treasury.owner() == address(o.approver), "treasury owner != approver");
        require(o.vendorTreasury.owner() == q.deployer, "vendor treasury owner");
        require(o.pool.operator() == q.keeper && o.treasury.operator() == q.keeper, "operator");
        require(o.treasury.sentinel() == q.sentinel, "sentinel");
        require(o.timelock.getMinDelay() == q.delay, "timelock delay");
        require(o.timelock.hasRole(o.timelock.PROPOSER_ROLE(), address(o.approver)), "approver is not proposer");
        require(o.timelock.hasRole(o.timelock.CANCELLER_ROLE(), address(o.approver)), "approver is not canceller");
        require(o.timelock.hasRole(o.timelock.EXECUTOR_ROLE(), address(0)), "executor is not open");
        require(!o.timelock.hasRole(o.timelock.DEFAULT_ADMIN_ROLE(), q.deployer), "deployer is timelock admin");
        require(!o.timelock.hasRole(o.timelock.DEFAULT_ADMIN_ROLE(), address(o.approver)), "approver is timelock admin");
        require(o.approver.keyCount() == (q.cfoX == bytes32(0) ? 3 : 4), "approver key count");
        require(o.approver.opThreshold() == 1 && o.approver.critThreshold() == 2, "thresholds");
        require(o.approver.isTargetAllowed(address(o.timelock)) && o.approver.isTargetAllowed(address(o.treasury)), "targets");
        // F-23 (#16): unbrake is the only operational (1-passkey) treasury call; a limit change needs 2 passkeys
        require(o.approver.isOperational(address(o.treasury), IFloat402Treasury.unbrake.selector), "unbrake operational");
        require(!o.approver.isOperational(address(o.treasury), IFloat402Treasury.setAgent.selector), "setAgent must be critical");
        require(o.pool.totalSupply() > 0 && o.pool.totalAssets() >= q.seed, "pool seed");
        require(o.treasury.floatBalance() == q.fund, "treasury funding");
        require(o.treasury.encumbered() == 0, "encumbered");
        // K-06 control plane
        require(o.treasury.controlPlane() == address(o.receiver), "controlPlane != receiver");
        require(o.receiver.treasury() == address(o.treasury), "receiver.treasury");
        require(o.receiver.owner() == address(o.approver), "receiver owner != approver");
        require(address(o.receiver.teleporter()) == q.teleporter, "receiver teleporter");
        require(o.receiver.peer() == address(0), "receiver peer must be unset at deploy");
        require(o.approver.isTargetAllowed(address(o.receiver)), "receiver not an approver target");
        // F-25 price gate: wired AND healthy now (a stale or off-peg feed would stop every payment: fail-closed)
        (address gateFeed, uint16 gateDev, uint32 gateStale) = o.treasury.priceGate();
        require(gateFeed == q.priceFeed, "priceGate.feed");
        if (q.priceFeed != address(0)) {
            require(gateDev == q.gateDeviationBps && gateStale == q.gateStaleness, "priceGate params");
            (bool gateOk,) = o.treasury.priceGateStatus();
            require(gateOk, "priceGateStatus not ok: the feed is stale, broken or off peg");
        }
        // K-07; F-23 (#16): the protocol role ends with the approver (fee / term unit / role transfer = 2 passkeys)
        require(o.treasury.protocol() == address(o.approver), "treasury.protocol() != approver");
        require(o.vendorTreasury.protocol() == q.deployer, "vendorTreasury.protocol() != deployer");
        require(o.treasury.feeBps() == q.feeBps, "treasury.feeBps");
        require(q.feeBps == 0 || o.treasury.feeRecipient() == q.feeRecipient, "treasury.feeRecipient");
        require(o.treasury.termUnit() == q.termUnit, "treasury.termUnit");
        require(o.pool.protocolShareBps() == q.poolShareBps, "pool.protocolShareBps");
        require(q.poolShareBps == 0 || o.pool.feeRecipient() == q.feeRecipient, "pool.feeRecipient");
    }

    function _log(Out memory o) internal view {
        console2.log("USDC", o.usdc);
        console2.log("ProofVault", o.vault);
        console2.log("Float402Treasury", address(o.treasury));
        console2.log("Float402Receivables", o.treasury.receivables());
        console2.log("VendorTreasury", address(o.vendorTreasury));
        console2.log("Float402ReceivablePool", address(o.pool));
        console2.log("PasskeyApprover", address(o.approver));
        console2.log("TimelockController", address(o.timelock));
        console2.log("Float402ControlReceiver", address(o.receiver));
    }

    // ------------------------------------------------------------------ deployments JSON (deploy tx hashes added by scripts/float402-deployments.mjs)

    function _write(Params memory q, Out memory o) internal {
        string memory k = "f402";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "deployer", q.deployer);
        vm.serializeAddress(k, "USDC", o.usdc);
        vm.serializeBool(k, "usdcIsMock", q.local || q.localIcm);
        vm.serializeAddress(k, "ProofVault", o.vault);
        vm.serializeBool(k, "proofVaultIsMock", q.local || q.localIcm);
        if (q.localIcm) vm.serializeAddress(k, "IdentityRegistry", o.identityRegistry);
        vm.serializeAddress(k, "ReputationRegistry", o.registry);
        vm.serializeAddress(k, "Float402Treasury", address(o.treasury));
        vm.serializeAddress(k, "Float402Receivables", o.treasury.receivables());
        vm.serializeAddress(k, "VendorTreasury", address(o.vendorTreasury));
        vm.serializeAddress(k, "Float402ReceivablePool", address(o.pool));
        vm.serializeAddress(k, "PasskeyApprover", address(o.approver));
        vm.serializeAddress(k, "TimelockController", address(o.timelock));
        vm.serializeAddress(k, "Float402ControlReceiver", address(o.receiver));
        vm.serializeAddress(k, "teleporter", q.teleporter);
        vm.serializeAddress(k, "l1Agent", q.l1Agent);
        vm.serializeBool(k, "vendorAgentIdSet", q.vendorAgentIdSet || q.local);
        vm.serializeBool(k, "cfoKeyAtDeploy", q.cfoX != bytes32(0));
        vm.serializeAddress(k, "keeper", q.keeper);
        vm.serializeAddress(k, "sentinel", q.sentinel);
        vm.serializeAddress(k, "agent", q.agent);
        vm.serializeAddress(k, "termVendor", q.termVendor);
        vm.serializeUint(k, "timelockDelay", q.delay);
        vm.serializeUint(k, "poolSeed", q.seed);
        vm.serializeUint(k, "treasuryFund", q.fund);
        vm.serializeUint(k, "termDays", q.termDays);
        // F-25 price gate (zero feed = none)
        vm.serializeAddress(k, "priceGateFeed", q.priceFeed);
        vm.serializeUint(k, "priceGateMaxDeviationBps", q.gateDeviationBps);
        vm.serializeUint(k, "priceGateMaxStaleness", q.gateStaleness);
        // K-07: one term day lasts termUnit seconds (86400 = real days); fee/share in basis points
        vm.serializeUint(k, "termUnit", q.termUnit);
        vm.serializeUint(k, "feeBps", q.feeBps);
        vm.serializeUint(k, "protocolShareBps", q.poolShareBps);
        // F-23 (#16): the company treasury's protocol role is the approver after the deploy; setAgent is critical
        vm.serializeAddress(k, "protocol", address(o.approver));
        vm.serializeBool(k, "setAgentOperational", false);
        vm.serializeAddress(k, "feeRecipient", q.feeRecipient);
        vm.serializeUint(k, "vendorAgentId", q.vendorAgentId);
        vm.serializeUint(k, "agentDailyLimit", DAILY_LIMIT);
        vm.serializeUint(k, "agentHourlyLimit", HOURLY_LIMIT);
        vm.serializeBytes32(k, "setupKeyX", _x(q.setupKey));
        vm.serializeBytes32(k, "setupKeyY", _y(q.setupKey));
        string memory json = vm.serializeBool(k, "placeholderKeys", q.local || vm.envOr("ALLOW_PLACEHOLDER_KEYS", false));
        string memory dir = vm.envOr("F402_LOCAL_DEPLOYMENT_DIR", string("./deployments"));
        vm.writeJson(json, string.concat(dir, "/", vm.toString(block.chainid), "-float402.json"));
    }

    // ------------------------------------------------------------------ passkey helpers (the same assertion shape a browser produces)

    function _pk(uint256 key) internal view returns (bytes32, bytes32) {
        (uint256 x, uint256 y) = vm.publicKeyP256(key);
        return (bytes32(x), bytes32(y));
    }

    function _x(uint256 key) internal view returns (bytes32 x) {
        (x,) = _pk(key);
    }

    function _y(uint256 key) internal view returns (bytes32 y) {
        (, y) = _pk(key);
    }

    function _one(uint256 key, PasskeyApprover ap, address target, bytes memory data) internal {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 challenge = keccak256(abi.encode(block.chainid, address(ap), ap.nonce(), target, keccak256(data), deadline));
        IPasskeyApprover.WebAuthnAuth memory a;
        a.authenticatorData = abi.encodePacked(sha256(bytes("float402.app")), bytes1(0x05), uint32(1));
        a.clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(challenge)),
            '","origin":"',
            ORIGIN,
            '","crossOrigin":false}'
        );
        a.typeIndex = 1;
        a.challengeIndex = 23;
        bytes32 digest = sha256(abi.encodePacked(a.authenticatorData, sha256(bytes(a.clientDataJSON))));
        (bytes32 r, bytes32 s) = vm.signP256(key, digest);
        if (uint256(s) > N / 2) s = bytes32(N - uint256(s));
        a.r = r;
        a.s = s;
        ap.execute(target, data, deadline, a);
    }
}
