// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IMorpho, MarketParams, Id} from "morpho-blue/interfaces/IMorpho.sol";

import {PolicyRegistry} from "../src/proofvault/PolicyRegistry.sol";
import {ProofVault} from "../src/proofvault/ProofVault.sol";
import {RiskEngine} from "../src/proofvault/RiskEngine.sol";
import {CircuitBreaker} from "../src/proofvault/CircuitBreaker.sol";
import {MorphoMarketAdapter} from "../src/proofvault/MorphoMarketAdapter.sol";
import {PolicyViolation, Violation, TripCause} from "../src/proofvault/ProofVaultTypes.sol";
import {TestUSDC} from "../src/mocks/TestUSDC.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";
import {ProofVaultDeployer} from "./DeployProofVault.s.sol";

// ---------------------------------------------------------------------------------------------------------------
// MOCKS (demo only, Fuji testnet). No src-side collateral token or settable price oracle exists, so they are
// declared here (DeployProofVault.s.sol imports them: one concrete contract per script file there). They have no value and no access control:
// anyone can mint / move the price. Listed as MOCK in README §13 and hackathon.json `mocked` (catalog K10).
// ---------------------------------------------------------------------------------------------------------------

/// @notice MOCK collateral token (18 decimals, free mint). One per risk tier.
contract DemoMockCollateral is ERC20 {
    constructor(string memory n, string memory s) ERC20(n, s) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice MOCK Morpho oracle (demo price feed). Morpho 1e36 scale: 1 collateral (18 dec) = P USDC (6 dec)
///         -> price = P * 1e24. Anyone can set it: that is the demo "-25% price shock" button.
contract DemoMockOracle is IOracle {
    uint256 public price;

    event PriceSet(uint256 oldPrice, uint256 newPrice, address indexed by);

    constructor(uint256 p) {
        price = p;
    }

    function setPrice(uint256 p) external {
        emit PriceSet(price, p, msg.sender);
        price = p;
    }
}

/// @notice Runs the K10 video steps against a deployments JSON (written by DeployProofVault.s.sol).
///         One key plays every role: institution, allocator, demo borrower / lender, keeper.
///         Amounts scale with DEMO_DEPOSIT (default 1,000,000 USDC = the video numbers):
///           1 deposit D                      4 borrower: LOW borrows 30% of D, MID util -> 50% (cap 2000 -> 1200)
///           2 LOW 40% ok, MID 10% reverts    5 LOW feeds -25% (past the 20% price-drop threshold)
///             StressBudgetExceeded           6 poke(LOW): pauses, 10% of D back to reserve, 30% shortfall
///           3 unapproved collateral -> AssetNotApproved
///                                           7 MID reference -90%: gate refuses, poke returns MID funds to reserve
///         Expected reverts (steps 2, 3 and 7) are LOCAL checks only (vm.prank, never broadcast): the video shows the
///         same revert from the web UI.
/// This file also holds the mocks, so forge needs `--tc DemoProofVault`.
/// All steps:  forge script script/DemoProofVault.s.sol --tc DemoProofVault --rpc-url fuji [--broadcast]   (Serdar)
/// One step:   ... --tc DemoProofVault --sig "step(uint256)" 4 --rpc-url fuji [--broadcast]
/// Local sim:  PRIVATE_KEY=0x01 LOAN_TOKEN=0x0000000000000000000000000000000000000000 \
///             forge script script/DemoProofVault.s.sol --tc DemoProofVault --sig "runFresh()"  (deploy + all steps)
contract DemoProofVault is ProofVaultDeployer {
    struct Ctx {
        uint256 pk;
        address me;
        uint256 D;
        bool loanIsMock;
        IERC20 usdc;
        IMorpho morpho;
        PolicyRegistry reg;
        ProofVault vault;
        RiskEngine risk;
        CircuitBreaker cb;
        MorphoMarketAdapter adapter;
        bytes32[3] ids; // low, mid, high
        address[3] cols;
        address[3] oracles;
        address[3] referenceOracles;
    }

    uint256 internal constant LOW = 0;
    uint256 internal constant MID = 1;
    uint256 internal constant HIGH = 2;

    // ---------------------------------------------------------------- entry points

    function run() external {
        Ctx memory c = _load(vm.envOr("DEPLOYMENTS", _deploymentsPath()));
        for (uint256 s = 1; s <= 7; s++) {
            _step(c, s);
        }
    }

    function step(uint256 s) external {
        _step(_load(vm.envOr("DEPLOYMENTS", _deploymentsPath())), s);
    }

    /// @notice Local simulation: fresh deploy (writes the JSON) and then all seven steps on top of it.
    function runFresh() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        Deployment memory d = _deploy(pk);
        _verify(d);
        string memory path = _writeJson(d);
        _logDeployment(d, path);
        Ctx memory c = _load(path);
        for (uint256 s = 1; s <= 7; s++) {
            _step(c, s);
        }
    }

    // ---------------------------------------------------------------- steps

    function _step(Ctx memory c, uint256 s) internal {
        if (s == 1) _deposit(c);
        else if (s == 2) _allocations(c);
        else if (s == 3) _unapprovedAsset(c);
        else if (s == 4) _borrowerUtilization(c);
        else if (s == 5) _oracleDrop(c);
        else if (s == 6) _poke(c);
        else if (s == 7) _resolvScene(c);
        else revert("step: 1..7");
    }

    /// 0:45 the institution deposits D.
    function _deposit(Ctx memory c) internal {
        console2.log("== 1 deposit (USDC, 6 dec)", c.D);
        _fund(c, c.D);
        vm.startBroadcast(c.pk);
        c.usdc.approve(address(c.vault), c.D);
        c.vault.deposit(c.D, c.me);
        vm.stopBroadcast();
        console2.log("   totalAssets", c.vault.totalAssets(), "idle", c.vault.idle());
    }

    /// 0:45 allocator: LOW 40% passes; MID 10% would break the 3% stress budget.
    function _allocations(Ctx memory c) internal {
        uint256 low = c.D * 40 / 100;
        uint256 mid = c.D * 10 / 100;
        console2.log("== 2 allocate LOW", low);
        vm.startBroadcast(c.pk);
        c.vault.allocate(c.ids[LOW], low);
        vm.stopBroadcast();
        console2.log("   allocation LOW", c.vault.allocation(c.ids[LOW]), "idle", c.vault.idle());

        console2.log("== 2 allocate MID (local check, expect StressBudgetExceeded)", mid);
        _simulateRefusedAllocation(c, MID, mid, Violation.StressBudgetExceeded);
    }

    /// 1:10 a market whose collateral the committee has not approved -> AssetNotApproved.
    ///      Local only: admin revokes HIGH's collateral, allocator tries, everything rolls back (vm snapshot).
    function _unapprovedAsset(Ctx memory c) internal {
        console2.log("== 3 allocate HIGH with its collateral unapproved (local check, expect AssetNotApproved)");
        uint256 snap = vm.snapshotState();
        vm.prank(c.reg.policyAdmin());
        c.reg.setAssetApproval(c.cols[HIGH], false);
        vm.prank(c.me); // the allocator (not the policy admin, which is the passkey receiver after the handover)
        try c.vault.allocate(c.ids[HIGH], c.D / 100) {
            revert("demo: unapproved collateral should have reverted");
        } catch (bytes memory err) {
            _expectViolation(err, Violation.AssetNotApproved);
        }
        vm.revertToStateAndDelete(snap);
    }

    /// 1:25 demo borrower: borrows 30% of D from LOW (leaves 10% liquid there). MID receives 20% of D, including
    ///      a small vault position for step 7, then the borrower takes 10% (MID utilization 50%, cap 2000 -> 1200).
    function _borrowerUtilization(Ctx memory c) internal {
        console2.log("== 4 borrower utilization");
        console2.log("   MID effectiveCapBps before", c.risk.effectiveCapBps(c.ids[MID]));
        uint256 lowBorrow = c.D * 30 / 100;
        uint256 midVaultLend = c.referenceOracles[MID] == address(0) ? 0 : c.D / 100;
        uint256 midLend = c.D * 20 / 100;
        uint256 midBorrow = c.D * 10 / 100;

        vm.startBroadcast(c.pk);
        // Seed the vault position before LOW borrowing consumes the portfolio's stress budget.
        if (midVaultLend > 0) {
            c.vault.allocate(c.ids[MID], midVaultLend);
            midLend -= midVaultLend;
        }
        _borrow(c, LOW, lowBorrow);
        c.usdc.approve(address(c.morpho), midLend);
        c.morpho.supply(_params(c, MID), midLend, 0, c.me, "");
        _borrow(c, MID, midBorrow);
        vm.stopBroadcast();

        console2.log("   LOW utilizationBps", c.adapter.utilizationBps(c.ids[LOW]));
        console2.log("   MID utilizationBps", c.adapter.utilizationBps(c.ids[MID]));
        console2.log("   MID effectiveCapBps after ", c.risk.effectiveCapBps(c.ids[MID]));
    }

    /// 1:45 LOW feeds agree on a -25% price drop from the armed snapshot.
    function _oracleDrop(Ctx memory c) internal {
        uint256 target = c.cb.refPrice(c.ids[LOW]) * 75 / 100;
        console2.log("== 5 LOW oracle price -25%, new price (1e36 scale)", target);
        vm.startBroadcast(c.pk);
        DemoMockOracle(c.oracles[LOW]).setPrice(target);
        if (c.referenceOracles[LOW] != address(0)) {
            DemoMockOracle(c.referenceOracles[LOW]).setPrice(target);
        }
        vm.stopBroadcast();
        console2.log("   breaker check (1=PriceDrop)", uint256(c.cb.check(c.ids[LOW])));
    }

    /// 1:45 anyone pokes: LOW pauses, the liquid part returns to reserve, the rest is the shortfall in the event.
    function _poke(Ctx memory c) internal {
        console2.log("== 6 poke LOW");
        vm.startBroadcast(c.pk);
        (TripCause cause, uint256 withdrawn, uint256 shortfall) = c.cb.poke(c.ids[LOW]);
        vm.stopBroadcast();
        console2.log("   cause (1=PriceDrop)", uint256(cause));
        console2.log("   withdrawn", withdrawn, "shortfall", shortfall);
        console2.log("   LOW paused", c.reg.isMarketPaused(c.ids[LOW]), "idle", c.vault.idle());
    }

    /// 2:15 Resolv scene
    function _resolvScene(Ctx memory c) internal {
        console2.log("== 7 Resolv scene (MID)");
        DemoMockOracle referenceFeed = DemoMockOracle(c.referenceOracles[MID]);
        if (address(referenceFeed) == address(0)) {
            console2.log("   price gate not deployed");
            return;
        }

        bytes32 id = c.ids[MID];
        console2.log("   MID vault allocation before shock (USDC, 6 dec)", c.vault.allocation(id));

        DemoMockOracle marketFeed = DemoMockOracle(c.oracles[MID]);
        uint256 referencePrice = referenceFeed.price();
        console2.log("   MID prices before: market", marketFeed.price(), "reference", referencePrice);
        vm.broadcast(c.pk);
        referenceFeed.setPrice(referencePrice / 10);
        console2.log("   MID prices after:  market", marketFeed.price(), "reference", referenceFeed.price());

        TripCause check = c.cb.check(id);
        console2.log("   breaker check before poke (4=OracleDeviation)", uint256(check));
        console2.log("   oracleDeviationBps", c.cb.oracleDeviationBps(id));
        require(check == TripCause.OracleDeviation, "demo: expected oracle deviation");

        _simulateRefusedAllocation(c, MID, 1_000e6, Violation.TripConditionActive);
        console2.log("   gate refused (TripConditionActive)");

        uint256 idleBefore = c.vault.idle();
        vm.broadcast(c.pk);
        (TripCause cause, uint256 withdrawn, uint256 shortfall) = c.cb.poke(id);
        bool paused = c.reg.isMarketPaused(id);
        uint256 idle = c.vault.idle();
        console2.log("   poke cause (4=OracleDeviation)", uint256(cause));
        console2.log("   withdrawn", withdrawn, "shortfall", shortfall);
        console2.log("   MID paused", paused, "idle", idle);
        require(cause == TripCause.OracleDeviation && paused, "demo: expected MID to pause");
        require(withdrawn > 0 && idle == idleBefore + withdrawn, "demo: expected MID funds back in reserve");
    }

    // ---------------------------------------------------------------- helpers

    function _load(string memory path) internal view returns (Ctx memory c) {
        string memory j = vm.readFile(path);
        c.pk = vm.envUint("PRIVATE_KEY");
        c.me = vm.addr(c.pk);
        c.D = vm.envOr("DEMO_DEPOSIT", uint256(1_000_000e6));
        c.loanIsMock = vm.parseJsonBool(j, ".loanTokenIsMock");
        c.usdc = IERC20(vm.parseJsonAddress(j, ".LoanToken"));
        c.morpho = IMorpho(vm.parseJsonAddress(j, ".Morpho"));
        c.reg = PolicyRegistry(vm.parseJsonAddress(j, ".PolicyRegistry"));
        c.vault = ProofVault(vm.parseJsonAddress(j, ".ProofVault"));
        c.risk = RiskEngine(vm.parseJsonAddress(j, ".RiskEngine"));
        c.cb = CircuitBreaker(vm.parseJsonAddress(j, ".CircuitBreaker"));
        c.adapter = MorphoMarketAdapter(vm.parseJsonAddress(j, ".MorphoMarketAdapter"));
        string[3] memory keys = ["low", "mid", "high"];
        for (uint256 i; i < 3; i++) {
            string memory base = string.concat(".markets.", keys[i]);
            c.ids[i] = vm.parseJsonBytes32(j, string.concat(base, ".id"));
            c.cols[i] = vm.parseJsonAddress(j, string.concat(base, ".collateral"));
            c.oracles[i] = vm.parseJsonAddress(j, string.concat(base, ".oracle"));
            string memory referenceKey = string.concat(base, ".referenceOracle");
            if (vm.keyExistsJson(j, referenceKey)) {
                c.referenceOracles[i] = vm.parseJsonAddress(j, referenceKey);
            }
        }
        require(c.reg.allocator() == c.me, "demo: PRIVATE_KEY is not the allocator");
    }

    /// Mock USDC: faucet (100k per call). Real hackathon USDC: the wallet must already hold it (faucet 1,000/day),
    /// so set DEMO_DEPOSIT to what it holds (e.g. DEMO_DEPOSIT=1000000000 for 1,000 USDC).
    function _fund(Ctx memory c, uint256 need) internal {
        uint256 bal = c.usdc.balanceOf(c.me);
        if (bal >= need) return;
        require(c.loanIsMock, "demo: wallet USDC < DEMO_DEPOSIT; lower DEMO_DEPOSIT or fund the wallet");
        uint256 missing = need - bal;
        uint256 cap = TestUSDC(address(c.usdc)).FAUCET_CAP();
        vm.startBroadcast(c.pk);
        while (missing > 0) {
            uint256 a = missing > cap ? cap : missing;
            TestUSDC(address(c.usdc)).faucet(c.me, a);
            missing -= a;
        }
        vm.stopBroadcast();
    }

    /// Mints MOCK collateral worth 2x the loan at the start price (stays solvent after the -25% drop), borrows.
    function _borrow(Ctx memory c, uint256 i, uint256 amount) internal {
        MarketParams memory mp = _params(c, i);
        uint256 col = amount * 2 * 1e36 / DemoMockOracle(c.oracles[i]).price();
        DemoMockCollateral(c.cols[i]).mint(c.me, col);
        DemoMockCollateral(c.cols[i]).approve(address(c.morpho), col);
        c.morpho.supplyCollateral(mp, col, c.me, "");
        c.morpho.borrow(mp, amount, 0, c.me, c.me);
    }

    function _params(Ctx memory c, uint256 i) internal view returns (MarketParams memory) {
        return c.morpho.idToMarketParams(Id.wrap(c.ids[i]));
    }

    function _simulateRefusedAllocation(Ctx memory c, uint256 i, uint256 amount, Violation want) internal {
        // Fork simulation counts the pranked call in the allocator's nonce even when the call reverts.
        uint256 snap = vm.snapshotState();
        vm.prank(c.me);
        try c.vault.allocate(c.ids[i], amount) {
            revert("demo: allocation should have reverted");
        } catch (bytes memory err) {
            _expectViolation(err, want);
        }
        require(vm.revertToStateAndDelete(snap), "demo: could not restore allocation check snapshot");
    }

    function _expectViolation(bytes memory err, Violation want) internal pure {
        bytes memory wantErr = abi.encodeWithSelector(PolicyViolation.selector, want);
        require(keccak256(err) == keccak256(wantErr), "demo: unexpected revert reason");
        console2.log("   reverted as expected: PolicyViolation code", uint256(want));
    }
}
