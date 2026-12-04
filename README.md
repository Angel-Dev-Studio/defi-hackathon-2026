# ProofVault

**A USDC vault that will not send money into a market whose price feed is lying.** On 22 March 2026 Resolv's USR fell to cents while lending-market oracles still said $1, and vaults kept supplying USDC that borrowers drained against worthless collateral. ProofVault checks every allocation against an independent price inside the contract: if the two prices disagree, the transaction reverts and anyone can pull the funds back to the reserve.

> 🔗 **Live demo:** __LIVE_DEMO__ · 🎬 **Video:** __VIDEO__ · ⛓️ **Live on Fuji C-Chain** · ✅ 139 Foundry tests, including the Resolv scenario reproduced on a real Morpho Blue stack

| Today a treasury that wants on-chain yield has to… | With ProofVault |
|---|---|
| hope the market's oracle is right, and that someone notices fast when it is not | **Price gate:** each market has an independent reference feed; deviation above the limit (2% in the demo) or a dead feed blocks new money and trips the breaker |
| trust an operator to follow the investment policy written in a PDF | the policy lives in `PolicyRegistry`; an allocator transaction that breaks it reverts with the exact reason |
| set static limits and hope markets stay calm | caps are recomputed from live utilization and a stress budget at the moment of every allocation |
| wait for someone with admin keys to react to a crash | `CircuitBreaker.poke()` is public: when a trigger is met, anyone pauses the market and pulls funds back to the reserve |
| reconstruct what happened from spreadsheets | one `AuditMove` event per money movement and one `PolicyChanged` event per policy edit, readable by the risk committee |

---

## 1. At a glance

| | |
|---|---|
| **Event** | DeFi Hackathon · 4Vision × Team1 Türkiye · 2–5 Dec 2026 · Arkhaus İstanbul |
| **Challenge / track** | Lending & Yield · Infrastructure |
| **Short description** | Institutions keep idle USDC because their risk committees cannot verify that a DeFi strategy follows the investment policy. ProofVault puts the policy on chain: a reserve floor, per-market caps, a portfolio stress budget, approved assets and markets, and separate roles (policy admin, allocator, breaker). Funds go into Morpho Blue lending markets only within those limits; caps shrink with live utilization; a permissionless circuit breaker exits a market on a price drop or a utilization spike; every action is an audit event. |
| **Repository** | https://github.com/Angel-Dev-Studio/defi-hackathon-2026 |
| **Live demo** | __LIVE_DEMO__ |
| **Demo video** | __VIDEO__ |
| **Pitch deck** | N/A (the README and the video carry the pitch) |
| **Network** | Avalanche Fuji C-Chain (43113); permissioned policy L1 "ProofVault Policy" (chain ID 161901) in progress |
| **L1 bonus claimed** | Not yet (see section 3.3) |
| **Tech stack** | Solidity 0.8, Foundry, Morpho Blue, OpenZeppelin 5 (ERC-4626), Next.js, viem, Vercel, Python keeper |
| **Team** | Angel Dev Studio, see [Team](#14-team) |
| **Status** | Vault stack deployed and verified on Fuji; AI risk analyst (Jev) and policy L1 in progress |

## 2. Event partner technologies

**Partner(s) of this event:** Avalanche (main). DT Cloud and Boundless (supporters).

**Did you use the partner's products?** Yes: Avalanche Fuji C-Chain (the whole vault stack), an Avalanche L1 created with Builder Console (the institution's permissioned policy chain, chain ID 161901), and the Avalanche MCP server while building. DT Cloud and Boundless: not used yet.

**What Avalanche does in this product:** the vault, its policy, its risk engine and its circuit breaker run on C-Chain next to the lending liquidity. Sub-second finality matters for the breaker: the time between "trigger met" and "funds back in the reserve" is one block. The institution's own permissioned L1 (validator set and transaction allowlist it controls) is where we are moving policy approval and the audit trail, with Avalanche Interchain Messaging carrying approved orders to the C-Chain vault.

**What you would lose on another EVM chain:** (1) an institution can run its own permissioned chain for governance and still reach C-Chain liquidity natively over ICM, without a third-party bridge; (2) fast finality keeps the breaker's exit inside one block.

| Partner | Product | What it does in your project | How central is it? |
|---|---|---|---|
| Avalanche | C-Chain (Fuji) | Vault, policy registry, risk engine, circuit breaker, lens, three Morpho Blue markets; hackathon test USDC as the vault asset | Core |
| Avalanche | Own L1 (Builder Console) | "ProofVault Policy" permissioned chain (tx allowlist, deployer as admin); policy approval and audit trail move here | Supporting (in progress) |
| Avalanche | ICM / Teleporter | Will carry approved policy orders from the L1 to the C-Chain vault; delivery measured end to end on Fuji (C-Chain → Dispatch, 2 s) | Supporting (in progress) |
| Avalanche | Avalanche MCP server | Docs lookups while building | Minor |

**Bonus tasks attempted:** L1 bonus (in progress, section 3.3).

## 3. Onchain deployments

### 3.1 Contracts

All on Avalanche Fuji C-Chain (43113), deployed by `contracts/script/DeployProofVault.s.sol` on 4 Dec 2026 (blocks 62093409–62093472, 33 transactions, all successful). The script reads the deployment back from the chain and stops on any mismatch (`verify: K05 policy, 3 approved markets, 3 armed: OK`). Full list with deploy transactions: [`hackathon.json`](hackathon.json).

| Contract | Address | Role |
|---|---|---|
| `ProofVault` | [`0xED429A65CA2A274b84b9dFc283bAe219CF88FF0d`](https://testnet.snowtrace.io/address/0xED429A65CA2A274b84b9dFc283bAe219CF88FF0d) | ERC-4626 USDC vault, reserve-first withdrawals, `AuditMove` on every money movement |
| `PolicyRegistry` | [`0xcE3AF65cce2014C7dc94b0A2E0E0D317AacE8F23`](https://testnet.snowtrace.io/address/0xcE3AF65cce2014C7dc94b0A2E0E0D317AacE8F23) | On-chain investment policy and roles |
| `RiskEngine` | [`0xA2eE78E4cfc1B4adF3821f1206393a91375fa76f`](https://testnet.snowtrace.io/address/0xA2eE78E4cfc1B4adF3821f1206393a91375fa76f) | Dynamic caps from the stress budget and live utilization |
| `CircuitBreaker` | [`0x0ffb5e13DAb4146fA2ca0acEA13CCBd2BDEe0a6C`](https://testnet.snowtrace.io/address/0x0ffb5e13DAb4146fA2ca0acEA13CCBd2BDEe0a6C) | Permissionless `poke()`: pause + exit to reserve |
| `ProofVaultLens` | [`0xCf3C03ec847d7f210e0cA651AA867be995051b4a`](https://testnet.snowtrace.io/address/0xCf3C03ec847d7f210e0cA651AA867be995051b4a) | One-call reads for the dashboard |
| `MorphoMarketAdapter` | [`0xe9A00dF8f5dc957A74B63D03dCe9f6a3658177C1`](https://testnet.snowtrace.io/address/0xe9A00dF8f5dc957A74B63D03dCe9f6a3658177C1) | Vault-only bridge to Morpho Blue |
| Morpho Blue | [`0x3A728e5069F66A5fe72F35afe6464E4a6c7554ab`](https://testnet.snowtrace.io/address/0x3A728e5069F66A5fe72F35afe6464E4a6c7554ab) | Unmodified Morpho Blue core with three isolated USDC markets (LLTV 86%) |
| USDC (hackathon) | [`0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a`](https://testnet.snowtrace.io/address/0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a) | Vault asset (not deployed by us) |

Demo markets (policy cap / price shock / liquidity penalty, in bps): **low** 5000 / 500 / 1000, **mid** 3000 / 1500 / 2000, **high** 1500 / 3000 / 3000. Their collateral tokens and price feeds are MOCK contracts (listed in `hackathon.json`).

### 3.2 Transactions the demo shows

Filled from the on-chain demo run (`contracts/script/DemoProofVault.s.sol`); every hash will be listed in `hackathon.json` → `demoTransactions`.

### 3.3 Own Avalanche L1

| | |
|---|---|
| **Name** | ProofVault Policy (native token PVLT), Builder Console Quick L1, proof of authority |
| **EVM chain ID** | 161901 |
| **Blockchain ID** | `2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5` |
| **Permissioning** | Transaction allowlist and contract-deployer allowlist; our deployer is admin |
| **Why not only C-Chain** | An institution's approvals and audit records belong on a chain whose validators and participants it controls; the money stays where the liquidity is |
| **Status** | Chain live; contracts and an L1 demo transaction not yet deployed, so the L1 bonus is not claimed in `hackathon.json` |

## 4. Built at the event

- **First commit of the project:** 4 Dec 2026, 12:3x Istanbul (UTC+3), commit `6d5cda6`; everything before it is the unmodified template. The ProofVault decision was taken at 16:59 the same day; the earlier LienLink prototype from the first hours stays in the repo but is not part of the product.
- **Open-source libraries / starter kits:** [Morpho Blue](https://github.com/morpho-org/morpho-blue) (BUSL-1.1, unmodified, testnet use); [OpenZeppelin Contracts 5](https://github.com/OpenZeppelin/openzeppelin-contracts) (ERC-4626, SafeERC20); [forge-std](https://github.com/foundry-rs/forge-std); [viem](https://viem.sh); Next.js (`create-next-app`).
- **How you used AI:** Claude Code acted as lead engineer: it wrote the shared catalog and interfaces, split the work into task cards and wrote the tests first; Codex, Mistral, Gemini (Antigravity) and other Claude sessions each implemented one card in its own git worktree, and every card was merged only after its tests passed and its report was checked by a script. A GPT model reviewed the design independently. Every deployment was approved by the team and checked on chain.

---

## 5. Problem

**A vault sends money without asking whether the price is true.** On 22 March 2026 an attacker minted about 80 million unbacked USR (Resolv) and its market price fell from $1 to cents within minutes. Lending markets that accepted USR as collateral priced it with oracles hardcoded at $1, so borrowers posted worthless USR and borrowed real USDC. On Morpho 15 vaults had exposure; Fluid reported more than $10M of bad debt; Euler, Venus and others paused their markets by hand, after the fact ([The Block](https://www.theblock.co/news/defi/2026-03-22-resolvs-usr-stablecoin-depegs-after-attacker-mints-80-million-unbacked-tokens-extracts-roughly-25-million-394582), [Protos](https://protos.com/resolv-hack-shows-defi-learned-nothing-from-last-contagion/), [Credora](https://www.credora.network/blog/posts/morpho-vault-risk-rated-vs-unrated-vaults-during-the-resolv-exploit/)). A classic price-drop trigger would not have fired either: it compares the oracle with its own past value, and a stuck oracle never drops.

Behind it sits a wider gap. Treasuries, funds and fintechs hold large USDC balances that earn nothing. On-chain lending markets pay a yield, but a risk committee cannot sign off on them because nothing guarantees that the investment policy is followed: the reserve the treasury must keep liquid, how much may sit in one market, how much loss the portfolio may take in a stress scenario, which assets are acceptable as collateral. In today's vaults those rules are a document and a promise from whoever holds the keys.

Limits are also static. A cap that was prudent when a market was 40% utilized is not prudent at 95%, when withdrawals can get stuck. And when a collateral price collapses, the exit depends on an operator noticing in time.

## 6. Solution

0. **Price gate (oracle risk firewall).** The policy admin binds an independent reference feed and a maximum deviation to each market (`CircuitBreaker.setReferenceOracle`). Before any allocation the vault asks the breaker; if the market oracle and the reference differ by more than the limit, or the reference cannot be read, the breaker condition is `OracleDeviation`, `allocate` reverts with `TripConditionActive`, and anyone can `poke` to pause the market and pull the funds. Failing closed is deliberate: someone who breaks the reference can only force a safe exit, never a loss. Residual risk: both feeds wrong in the same way. The same rule blocks new money whenever any trigger is met, even before anyone pokes.
1. **The policy is a contract.** `PolicyRegistry` holds the reserve floor (20% in the demo), a per-market cap, a portfolio stress budget (3% of assets), the breaker triggers (price −20%, utilization 90%), and the approved assets and markets. Only the policy admin can change it, and every change emits `PolicyChanged`.
2. **Roles are separated.** The allocator moves money but cannot touch the policy; the policy admin writes the policy but does not move money; the breaker can only pause and pull back to the reserve.
3. **Every allocation is checked at the moment it happens**, in a fixed order: allocator → market approved → assets approved → market not paused → enough idle cash → reserve floor kept → policy cap → dynamic stress cap → portfolio stress budget. A breach reverts with the exact reason code, which the dashboard shows.
4. **Limits move with risk.** `RiskEngine` computes each market's stressed loss as `shock + liquidityPenalty × utilization`, turns the stress budget into a cap, and uses the lower of the policy cap and the stress cap. The mid market's cap shrinks from 20% to 12% of assets when its utilization goes from 0 to 50%.
5. **Anyone can pull the brake.** `CircuitBreaker.poke(market)` checks the trigger on chain; if it is met, the market is paused and whatever liquidity Morpho has is withdrawn to the reserve. What could not be withdrawn is recorded as a shortfall, and the next `poke` retries.
6. **Withdrawals are reserve-first**, then pulled from markets in the policy's order.
7. **Everything is an event.** `AuditMove(reason, market, actor, requested, moved, shortfall, idleAfter)` for every money movement, `PolicyChanged` for every policy edit; the dashboard's audit screen is built from them.

**In progress: Jev, an AI risk analyst behind a one-way door.** An off-chain keeper (`keeper/jev_keeper.py`) asks the Jev model for Hold / Reduce / Exit per market, stores the analysis off chain and submits its hash to `JevSentinel`. The contract lets Jev do exactly one thing: on a confident Exit, trip the breaker (pause + pull to reserve). It cannot allocate, unpause, change the policy or its own threshold; if Jev is down, the rule-based `poke` works as before.

**What makes it different:** the vault does not ask the institution to trust its operator, its keeper or its AI: the policy, the dynamic limits and the exit path are enforced by contracts and visible in events.

**Business model (plan):** a management fee on assets in the vault (target 10–25 bps a year) plus a setup fee for an institution's own policy L1. First customers: crypto-native treasuries and fintechs with idle USDC on Avalanche, reached through Team1.

## 7. Demo

The guided demo (`contracts/script/DemoProofVault.s.sol`, then the dashboard) follows the video:

1. The policy screen shows the reserve floor, caps and stress budget; the admin saves a change (`PolicyChanged`).
2. The institution deposits; the allocator puts funds into the low-risk market (passes) and tries the mid market beyond the budget (`StressBudgetExceeded`, reason shown).
3. A market with an unapproved collateral is rejected (`AssetNotApproved`).
4. Utilization rises; the mid market's dynamic cap bar shrinks.
5. The demo price feed drops 25%; anyone presses **Poke**; the market is paused, available funds return to the reserve, the rest is recorded as a shortfall.
6. The audit screen lists every event with links to Snowtrace.
7. **The Resolv scene.** The mid market's oracle stays at its price while the independent feed falls 90%. The Price Gate box turns red, an allocation attempt reverts with `TripConditionActive`, and a poke pauses the market (`OracleDeviation`) and returns the funds to the reserve.

## 8. Architecture

```mermaid
flowchart LR
    subgraph C["Avalanche C-Chain (Fuji)"]
        V["ProofVault<br/>ERC-4626 USDC, reserve-first"]
        P["PolicyRegistry<br/>policy, roles, approved markets"]
        R["RiskEngine<br/>dynamic caps"]
        B["CircuitBreaker<br/>poke(): pause + exit"]
        A["MorphoMarketAdapter"]
        M["Morpho Blue<br/>3 isolated USDC markets"]
        L["ProofVaultLens<br/>read layer"]
        J["JevSentinel<br/>(in progress)"]
        V --> P
        V --> R
        V --> A --> M
        B --> P
        B --> V
        J -. "Exit only" .-> B
        L --> V
        L --> P
        L --> R
    end
    K["jev_keeper.py<br/>Jev analysis off chain"] -. "submitDecision" .-> J
    ANY["Anyone"] -- "poke" --> B
    UI["Next.js dashboard on Vercel"] --> L
    L1["ProofVault Policy L1<br/>(chain 161901, in progress)"] -. "ICM orders" .-> V
```

**Components**

| Component | Responsibility | Tech |
|---|---|---|
| `ProofVault` | Deposits, withdrawals (reserve first, then the policy's queue), `allocate` / `deallocate` with the full policy check, `breakerWithdraw` for the breaker | Solidity, OpenZeppelin ERC-4626 |
| `PolicyRegistry` | Policy values, market configs, asset approvals, roles, two-step admin transfer, pause / unpause | Solidity |
| `RiskEngine` | `stressLossBps`, `stressCapBps`, `effectiveCapBps`, `stressLossAfter` (view only) | Solidity |
| `CircuitBreaker` | `arm` (reference price), `check`, permissionless `poke` with partial-exit retry | Solidity |
| `MorphoMarketAdapter` | Supplies to and withdraws from Morpho Blue on behalf of the vault only | Solidity, Morpho Blue |
| `ProofVaultLens` | `vaultView`, `marketView`, `allMarkets` for the dashboard | Solidity |
| `JevSentinel` + `keeper/` | AI risk analyst with a one-way door (in progress) | Solidity, Python (stdlib + cast) |
| `web/` | Dashboard, policy screen, audit trail | Next.js, viem, Vercel |

**Design decisions:**
1. *Check at allocation time, not by periodic rebalancing.* The vault compares each allocation with the live state; a policy breach can never be written to the chain.
2. *The breaker decides on chain.* Keepers, the team and Jev only call `poke`; the trigger is evaluated by the contract, so nobody has to be trusted to say "now".
3. *Partial exits are normal.* When borrowers have taken the liquidity, the breaker withdraws what it can, records the shortfall and retries on the next `poke`.
4. *One-way door for AI.* An AI signal can make the vault safer (pause and pull to reserve), never riskier.

### 8.1 Security and risks

| Risk | Applies? | How it is handled | Test |
|---|---|---|---|
| Reentrancy | Yes (vault and adapter move tokens) | Every vault entry point that moves money (`deposit`, `withdraw`, `allocate`, `deallocate`, `breakerWithdraw`) is `nonReentrant` (OpenZeppelin `ReentrancyGuard`); only the vault can call the adapter | `test_moneyMoves_onlyVault`, `test_allocate_success_movesFunds_emitsAudit` |
| Oracle manipulation / stale prices | Yes (breaker trigger) | The breaker reads Morpho's market oracle; the demo uses MOCK feeds. A manipulated price can only pause and pull to the reserve (it cannot move funds into a market) | `test_poke_priceDrop_pausesAndPullsToReserve`, `test_poke_unarmedIgnoresPrice` |
| Liquidation / insolvency / bad debt | Yes (the vault is a lender) | Per-market caps, a stress budget that includes a utilization-driven liquidity penalty, and an exit on price drop limit the exposure; bad debt in a market is Morpho's standard socialization among its lenders | `test_allocate_exceedsDynamicStressCap_reverts`, `test_allocate_portfolioStressBudget_reverts`, `test_flow_priceDrop_pokeExitsPartially_thenRest` |
| Access control (admin, upgrade, pause) | Yes | No upgradeable proxies. Separate roles; only the policy admin changes the policy (two-step transfer); only the breaker pauses; only the admin unpauses; the allocator cannot loosen the policy | `test_allocatorCannotTouchPolicy`, `test_transferPolicyAdmin_twoStep`, `test_pause_onlyBreaker_unpause_onlyAdmin`, `test_flow_allocatorCannotLoosenPolicy` |
| Decimals and rounding | Yes | USDC 6 dp; all limits in bps against `totalAssets` before the action; caps round down | `test_stressCap_fromBudget`, `test_stressLoss_formula` |
| Front-running / MEV | Partly | `poke` is meant to be raced: whoever calls it first produces the same result. Allocations are allocator-only | `test_poke_pausedMarket_retriesExitOnly` |
| First-depositor / share inflation (vaults) | Yes | OpenZeppelin ERC-4626 with its virtual-shares offset | `test_deposit_staysInReserve_emitsAudit` |
| Stuck withdrawals | Yes | Reserve floor, reserve-first withdrawals, queue pulls, and a revert (not a partial payout) above reachable liquidity | `test_withdraw_servedFromReserveFirst`, `test_withdraw_pullsFromQueueWhenReserveShort`, `test_withdraw_revertsAboveReachableLiquidity` |

**Static analysis:** not run on the ProofVault contracts yet.

## 9. Tech stack

| Layer | Technology | Why this choice |
|---|---|---|
| Contracts | Solidity 0.8.x, Foundry, OpenZeppelin 5 | Fast tests; audited ERC-4626 base |
| Lending | Morpho Blue (unmodified) | Isolated markets: one risk profile per market, which is what a per-market policy needs |
| Frontend | Next.js, viem, Vercel | Reads the chain directly through the lens; zero-config deploy |
| Backend / indexing | None for reads; the audit screen reads contract events | Everything the UI shows is on chain |
| Oracles / data | Morpho market oracles (MOCK feeds in the demo) | The breaker and the risk engine use the same price the market uses |
| AI / ML | Jev risk analyst via a Python keeper (in progress) | Advisory analysis with a one-way on-chain power |
| Blockchain | Avalanche Fuji C-Chain; own Avalanche L1 for policy (in progress) | See section 2 |

## 10. AI and agents

**Jev (in progress).** For each market the keeper reads `ProofVaultLens.allMarkets()`, asks Jev for Hold / Reduce / Exit with a confidence, writes the analysis to a local record and submits `(action, confidence, model id, keccak256(analysis))` to `JevSentinel`. Hold and Reduce are recorded only; Exit at or above the confidence threshold calls the breaker's sentinel path, which pauses the market and pulls funds back to the reserve. Jev cannot allocate, deposit, transfer, unpause, change the policy or its own settings; if Jev does not answer, the keeper falls back to the public `poke` rule. The keeper's default is a dry run that only prints the plan; sending needs an explicit `--send`.

## 11. Getting started

**Prerequisites:** Node.js 22+, Foundry, Git, Python 3.11+; Fuji test AVAX from https://build.avax.network/console/primary-network/faucet and test USDC from https://hackathon.4visiontalks.com/test#faucet.

```bash
git clone --recursive https://github.com/Angel-Dev-Studio/defi-hackathon-2026.git
cd defi-hackathon-2026
cp .env.example .env                       # your own Fuji-only key
cd contracts && forge build
forge test --no-match-path "test/proofvault/K2_*"   # vault stack (K2 = Jev, in progress)
forge script script/DeployProofVault.s.sol --rpc-url $FUJI_RPC_URL --broadcast
cd .. && node scripts/build-manifest.mjs   # hackathon.json deployments from the broadcast file
cd web && npm install && npm run dev
```

**Environment variables:**

| Variable | Required | What it is for |
|---|---|---|
| `FUJI_RPC_URL` | Yes | Fuji C-Chain RPC endpoint |
| `PRIVATE_KEY` | Only to deploy / run the demo | Fuji-only deployer, also policy admin and allocator in the demo |
| `LOAN_TOKEN` | No | Vault asset; defaults to the hackathon USDC, `0x0…0` deploys a mock |
| `ALLOCATOR` | No | Allocator address; defaults to the deployer |
| `RPC_URL`, `LENS`, `BREAKER`, `JEV_SENTINEL`, `JEV_PY` | Only for `keeper/` | Keeper configuration |

**Tests:** `cd contracts && forge test --match-path "test/proofvault/K[01]_*"` → 61 tests on the vault stack (policy, vault, risk engine, breaker, adapter, lens, and end-to-end flows on a real Morpho Blue). `python -I -B -m unittest discover -s keeper/tests` → 10 keeper tests, no network.

## 12. Project structure

```text
.
├── contracts/
│   ├── src/proofvault/   ProofVault, PolicyRegistry, RiskEngine, CircuitBreaker, MorphoMarketAdapter, ProofVaultLens, JevSentinel
│   ├── test/proofvault/  K0 / K1 vault-stack tests, K2 Jev tests
│   ├── script/           DeployProofVault, DemoProofVault
│   ├── deployments/      43113.json (Fuji addresses)
│   └── src/l1, src/*.sol LienLink prototype from the first hours (not part of ProofVault)
├── keeper/               jev_keeper.py and its tests
├── web/                  Next.js dashboard
├── plan/                 shared catalog, task cards and agent reports (how the AI team built it)
├── hackathon.json        facts for the jury and the judge tool
└── docs/                 screenshots
```

## 13. What works, what does not

| Part | Status |
|---|---|
| Vault, policy, risk engine, breaker, adapter, lens on Fuji | Works: deployed, read back and checked on chain |
| Three Morpho Blue USDC markets | Works; collateral tokens and price feeds are MOCK |
| Dashboard | Built; public deployment pending |
| Jev risk analyst (`JevSentinel` + keeper) | Keeper done and tested off chain; contract in progress |
| Policy L1 + ICM orders | Chain live; contracts not deployed yet |

**Known limitations:** the demo markets use mock collateral and mock price feeds; one key holds the policy-admin and allocator roles in the demo; a policy change takes effect immediately (no timelock yet); a market's liquidity can be borrowed out, so an exit can be partial (recorded and retried).

**Next steps:** (1) policy approval with passkeys on the institution's L1 and orders over ICM; (2) a timelock on any change that loosens the policy; (3) Jev on chain with its one-way door; (4) adapters for other C-Chain lending markets; (5) an audit, then a capped mainnet pilot.

## 14. Team

| Name | Role in this project | GitHub | Contact (X / LinkedIn) |
|---|---|---|---|
| Serdar Arif | Founder, product, pitch; directed the AI agent team | [WalAngeL06](https://github.com/WalAngeL06) | via GitHub |

**After the hackathon:** we keep building: Team1/ScaleX grant application within 30 days, then a pilot with one treasury on Fuji.

## 15. Anything else

**Questions we expect:**
- *Why not a normal curated vault?* A curator's rules are off chain. In ProofVault a breach of the policy cannot be executed, and the risk committee can read every decision from events.
- *What if nobody pokes?* Anyone can, including the institution's own keeper and the Jev keeper; the trigger itself is on chain, so the result does not depend on who calls.
- *Can the AI lose money?* Its only power is to pause a market and move funds back to the reserve.

## 16. License

MIT, see [LICENSE](LICENSE). Morpho Blue (BUSL-1.1) is used unmodified as a dependency and deployed on testnet only.

---

<sub>Built at the DeFi Hackathon by 4Vision × Team1 Türkiye. Started from the DeFi Hackathon template, based on the <a href="https://github.com/Team1-Turkiye/hackathon-template">Team1 Türkiye hackathon template</a>.</sub>
