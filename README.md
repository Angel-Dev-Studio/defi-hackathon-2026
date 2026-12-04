# LienLink

**Borrow USDC on Avalanche C-Chain against a permissioned RWA that never leaves its issuer's L1: the bond stays locked on its own chain, an ICM message carries the lien, and liquidations can only hand the asset to a KYC'd buyer.**

> 🔗 **Live demo:** __LIVE_DEMO__ · 🎬 **Video:** __VIDEO__ · ⛓️ **Fuji C-Chain + our own Avalanche L1** · ✅ 30 Foundry tests, every fund path

| Today an issuer on its own L1 has to… | With LienLink |
|---|---|
| bridge the token to C-Chain (a wrapped copy escapes the allowlist), or | the bond stays in an escrow on the issuer's L1 |
| wait for a lending market to list it on the same chain, or | C-Chain lenders lend against a non-transferable receipt minted by an ICM message |
| stay out of DeFi | the oracle is the issuer's NAV with a stale/deviation fuse, and the liquidator must be KYC'd on the L1 |

<!-- ![LienLink split screen](docs/assets/hero.png) -->

---

## 1. At a glance

| | |
|---|---|
| **Event** | DeFi Hackathon · 4Vision × Team1 Türkiye · 2–5 Dec 2026 · Arkhaus İstanbul |
| **Challenge / track** | Real-World Assets · Lending & Yield |
| **Short description** | Tokenized bonds and fund shares are moving to permissioned Avalanche L1s, while stablecoin liquidity sits on C-Chain. LienLink lets a KYC'd holder lock the asset on its L1 and borrow USDC from a Morpho Blue market on C-Chain against an ICM-minted receipt; the oracle is the issuer's NAV guarded by a staleness and single-update fuse, and seized collateral is released on the L1 only to an allowlisted liquidator. |
| **Repository** | https://github.com/Angel-Dev-Studio/defi-hackathon-2026 |
| **Live demo** | __LIVE_DEMO__ |
| **Demo video** | __VIDEO__ |
| **Pitch deck** | N/A (the README and the video carry the pitch) |
| **Network** | Avalanche Fuji C-Chain (43113) + own Avalanche L1 __L1_NAME_ID__ |
| **L1 bonus claimed** | Yes, see section 3.3 |
| **Tech stack** | Solidity 0.8, Foundry, Morpho Blue, OpenZeppelin 5, Avalanche ICM (Teleporter v1, Warp), Next.js, viem, Vercel |
| **Team** | Angel Dev Studio, see [Team](#14-team) |
| **Status** | __STATUS__ |

## 2. Event partner technologies

**Partner(s) of this event:** Avalanche (main). DT Cloud and Boundless (supporters).

**Did you use the partner's products?** Yes: Avalanche C-Chain, an Avalanche L1 created with Builder Console, Avalanche Interchain Messaging (ICM: Teleporter v1 on top of Warp), the Glacier signature aggregator, and the Avalanche MCP server while building. DT Cloud and Boundless: not used (no part of the product needs them).

**What Avalanche does in this product:** the product *is* the link between two Avalanche chains. The RWA lives on the issuer's permissioned L1; lending liquidity lives on C-Chain; every state change between them (lien opened, NAV, KYC status, redeem/seize) is an ICM message whose authenticity is proven by a BLS multi-signature of the L1 validators and checked on chain by the Warp precompile. No third-party bridge, no wrapped token.

**What you would lose on another EVM chain:** (1) the issuer keeps its own validator set, gas token and allowlist while still reaching C-Chain liquidity; on Ethereum the same needs an L2 plus an external messaging network (CCIP, LayerZero) with a different trust model. (2) Sub-second finality on both sides keeps the lock → borrow and liquidate → seize paths fast enough for a live market.

| Partner | Product | What it does in your project | How central is it? |
|---|---|---|---|
| Avalanche | Own L1 (Builder Console) | Hosts the permissioned bond (`PermissionedRWA`) and `LienEscrow`; the asset never leaves it | Core |
| Avalanche | ICM / Teleporter v1 + Warp | Carries `LIEN_OPENED`, `NAV`, `KYC` (L1 → C-Chain) and `REDEEM` (C-Chain → L1) | Core |
| Avalanche | C-Chain (Fuji) | Morpho Blue market, `LienReceiver`, `NavGuardOracle`; hackathon test USDC as the loan asset | Core |
| Avalanche | Glacier signature aggregator | Our `relayer-lite` collects the validators' aggregate signature to deliver ICM messages when no relayer is running | Supporting |
| Avalanche | Avalanche MCP server | Docs and `icm-contracts` lookups while building | Minor |

**Bonus tasks attempted:** L1 bonus (details in section 3.3).

## 3. Onchain deployments

### 3.1 Contracts

__CONTRACTS_TABLE__

### 3.2 Transactions the demo shows

__DEMO_TX_TABLE__

### 3.3 Own Avalanche L1

__L1_TABLE__

## 4. Built at the event

- **First commit of the project:** 4 Dec 2026, 12:3x Istanbul (UTC+3), commit `6d5cda6`; everything before it is the unmodified template.
- **Open-source libraries / starter kits:** [Morpho Blue](https://github.com/morpho-org/morpho-blue) (BUSL-1.1, unmodified, testnet use) and [AdaptiveCurveIrm](https://github.com/morpho-org/morpho-blue-irm) (MIT); [OpenZeppelin Contracts 5.1](https://github.com/OpenZeppelin/openzeppelin-contracts); [forge-std](https://github.com/foundry-rs/forge-std); Teleporter v1 interfaces from [ava-labs/icm-contracts](https://github.com/ava-labs/icm-contracts); [viem](https://viem.sh); Next.js (`create-next-app`).
- **How you used AI:** Claude Code (with the Avalanche MCP server and research sub-agents) designed and wrote the contracts, tests, relayer-lite and deploy scripts; Codex built the web app from a written task card; a fresh Claude session reviewed the submission as a judge would. Every on-chain step was run and checked by the team.

---

## 5. Problem

A bank-grade issuer that tokenizes a bond or a money-market fund on Avalanche increasingly does it on **its own L1** (Progmat, Lynq, Intain): it needs its own validator set, an allowlist of KYC'd holders, and control over transfers. The stablecoin liquidity that would make those tokens useful sits on **C-Chain** (Aave V4, Morpho/Euler curators, USDC, USAT).

Today the holder of such a token has three bad options:
1. **Bridge it** to C-Chain with ICTT: a wrapped copy now lives outside the issuer's allowlist and transfer rules.
2. **Wait for a same-chain listing** (Aave's announced RWA hub): the asset has to move to the lending chain, and liquidation sells it to whoever bids.
3. **Stay out of DeFi**: by most trackers a large share of tokenized RWA is idle.

And when RWA collateral *is* used, two failure modes repeat: the price is a spot/oracle feed instead of the issuer's NAV, and one bad print liquidates people before anyone can react (Moonwell 2025, Aave March 2026).

## 6. Solution

1. The KYC'd institution **locks** 1,000 `tBOND` in `LienEscrow` on the issuer's L1. The escrow sends `LIEN_OPENED` over ICM.
2. On C-Chain, `LienReceiver` accepts the message only from the known L1 + escrow and **mints 1,000 `llBOND`**, a receipt that can only move into the lending market, back out to an L1-allowlisted address, or be burned to redeem.
3. The institution posts `llBOND` to a **Morpho Blue** market and **borrows 600 USDC** (LLTV 77%).
4. The issuer publishes **NAV** on its L1; ICM carries it to `NavGuardOracle`. If NAV is older than 6 h the oracle is **STALE**; if one update moves it more than 10% the oracle is **FUSED**. Either way Morpho cannot price the market: no new borrows, no liquidations, repayments still open, until a second consistent update arrives after the confirmation window (or the guardian decides).
5. Once a lower NAV is confirmed, the position becomes liquidatable. A liquidator **not on the L1 allowlist cannot take the collateral** (the receipt refuses the transfer). A KYC'd liquidator liquidates, then **redeems**: a `REDEEM` ICM message releases the bond **inside the L1** to the liquidator.
6. A borrower who repays withdraws the receipt and redeems the same way: the lock opens on the L1.

**What makes it different:** the asset never leaves the issuer's chain and its rules: the C-Chain side only ever holds a claim that obeys the L1 allowlist, including in liquidation. And the oracle refuses to liquidate on a single NAV print, which is how the 2025–26 RWA/LST liquidation incidents happened.

**Business model:** (a) L1 operators/issuers pay an integration licence per L1 to open their assets to C-Chain liquidity (estimate 25–100k USD/year); (b) a protocol fee of 25–50 bps per year on outstanding borrows against liens. First customers: Avalanche L1 RWA issuers and the curators who run C-Chain lending markets (reachable through Team1/AvaCloud).

## 7. Demo

__DEMO_SECTION__

## 8. Architecture

```mermaid
flowchart LR
    subgraph L1["Issuer's Avalanche L1 (permissioned)"]
        RWA["PermissionedRWA<br/>tBOND, allowlist"]
        ESC["LienEscrow<br/>lock · publishNav · syncKyc · release"]
        RWA <--> ESC
    end
    subgraph ICM["Avalanche ICM"]
        TL1["TeleporterMessenger<br/>0x253b…5fcf"]
        TC["TeleporterMessenger<br/>0x253b…5fcf"]
        RL["Relayer<br/>(managed, or our relayer-lite<br/>+ Glacier signature aggregator)"]
        TL1 -- "Warp msg, BLS-signed by L1 validators" --> RL --> TC
        TC -. "REDEEM" .-> RL -. "REDEEM" .-> TL1
    end
    subgraph C["Avalanche C-Chain (Fuji)"]
        REC["LienReceiver<br/>llBOND receipt, KYC mirror"]
        ORA["NavGuardOracle<br/>NORMAL / STALE / FUSED"]
        MOR["Morpho Blue market<br/>llBOND / USDC, LLTV 77%"]
        REC --> ORA
        REC <--> MOR
        ORA --> MOR
    end
    ESC --> TL1
    TC --> REC
    UI["Next.js app on Vercel<br/>split screen L1 | C-Chain"] --> L1
    UI --> C
```

**Components**

| Component | Responsibility | Tech |
|---|---|---|
| `PermissionedRWA` (L1) | Test tokenized bond; only allowlisted addresses can hold it | Solidity, OpenZeppelin ERC20 |
| `LienEscrow` (L1) | Locks the bond, emits `LIEN_OPENED`/`NAV`/`KYC` over ICM, releases on `REDEEM` | Solidity, Teleporter v1 |
| `LienReceiver` (C-Chain) | Verifies ICM source, mints the non-transferable receipt, mirrors KYC, forwards NAV, sends `REDEEM` | Solidity, Teleporter v1 |
| `NavGuardOracle` (C-Chain) | Morpho `IOracle` from issuer NAV, with staleness and single-update deviation fuse | Solidity |
| Morpho Blue + AdaptiveCurveIrm | Isolated lending market (unmodified) | Morpho Blue |
| `relayer/` | `relayer-lite` (hand-delivers ICM through the Glacier signature aggregator) and the on-chain demo runner | Node.js, viem |
| `web/` | Live split-screen dashboard and guided demo | Next.js, viem, Vercel |

**Key flows:** *Lock → borrow:* `LienEscrow.lock` pulls `tBOND` (allowlist enforced by the token), increments `totalLocked`, sends `LIEN_OPENED(lienId, owner, amount)`. The relayer delivers it to C-Chain's TeleporterMessenger, which verifies the Warp signature and calls `LienReceiver.receiveTeleporterMessage`; the receiver checks `msg.sender == teleporter`, `sourceBlockchainID == L1`, `originSender == escrow`, marks `lienId` used and mints. *Liquidate → seize:* Morpho calls `NavGuardOracle.price()` (reverts unless NORMAL), transfers `llBOND` to the liquidator (the receipt reverts unless the liquidator is in the L1 KYC mirror), the liquidator calls `redeem`, which burns and sends `REDEEM(redeemId, recipient, amount)`; on the L1 the escrow marks `redeemId` used and transfers `tBOND` (the token reverts again if the recipient is not allowlisted, leaving the message retryable in Teleporter).

**Design decisions:**
1. *Receipt, not a bridged token.* A 1:1 claim that can only sit in the market or with an L1-allowlisted address keeps the issuer's rules intact on C-Chain; a wrapped ICTT token would not.
2. *Fuse in the oracle, not in the market.* Morpho is immutable and every pricing path goes through `price()`; refusing to quote is the one lever that stops borrows and liquidations together while leaving repay open. The cost (withdraw-collateral also pauses) is intentional and documented.
3. *Two-step liquidation (seize on C-Chain, release on L1).* Atomic cross-chain settlement is impossible; the receipt is the IOU in between, and the L1 re-checks the allowlist so a stale mirror can never release the asset to an outsider.

### 8.1 Security and risks

| Risk | Applies? | How it is handled | Test |
|---|---|---|---|
| Reentrancy | Yes (escrow moves tokens; receipt hooks) | `LienEscrow` uses `nonReentrant` on `lock` and on message handling; state (`redeemDone`, `totalLocked`) is updated before the token transfer; receipt and oracle make no external calls on user paths except Teleporter send | `test_escrow_redeemReplay_rejected`, `test_repay_withdraw_redeem_releasesToOwner` |
| Oracle manipulation / stale prices | Yes (core) | Price = issuer NAV delivered only through ICM from the L1 escrow (`onlyUpdater` = receiver, receiver checks source chain + sender); monotonic `asOf`, future timestamps rejected; STALE after `maxAge`; FUSED when one update moves > 10% until a consistent second update after `confirmDelay` or guardian decision | `NavGuardOracle.t.sol` (13 tests incl. fuzz), `test_fullStory_…`, `test_stale_blocksBorrow_repayOpen` |
| Liquidation / insolvency / bad debt | Yes | Morpho Blue LLTV 77% with its standard incentive; liquidation paused while FUSED/STALE (no liquidation on one print); only L1-allowlisted liquidators can receive collateral, so a liquidation market exists only among KYC'd buyers. Residual: if no KYC'd liquidator acts, bad debt is socialized by Morpho; issuer-run backstop liquidator is the planned mitigation | `test_fullStory_…`, `test_borrow_overLltv_reverts` |
| Access control (admin, upgrade, pause) | Yes | No upgradeable proxies. `Ownable2Step` owners; only the issuer can publish NAV; `syncKyc` reads the token so anyone can call it but nobody can lie; `setMarket` is one-shot; ICM entry points accept only Teleporter + configured peer | `test_onlyIssuer_publishesNav`, `test_receiver_rejectsDirectCall`, `test_receiver_rejectsWrongChainOrSender`, `test_setMarket_onlyOnce`, `test_onlyUpdater` |
| Decimals and rounding | Yes | NAV 8 dp, receipt 18 dp, USDC 6 dp; `SCALE = 10^(36 + 6 − 18 − 8)` computed in the constructor and checked against Morpho's convention | `test_scale_matchesMorphoConvention`, `testFuzz_priceLinearInNav` |
| Front-running / MEV | Partly | A liquidator can front-run another liquidator (normal Morpho behaviour, and only among KYC'd addresses). NAV updates cannot be sandwiched into a liquidation because a large move fuses the oracle first | `test_fullStory_…` |
| First-depositor / share inflation (vaults) | N/A | LienLink has no ERC-4626 vault; supply shares are Morpho Blue's, which uses virtual shares against inflation | N/A |
| Cross-chain replay / forged messages | Yes | Teleporter's own message IDs plus app-level `lienCredited[lienId]` and `redeemDone[redeemId]`; source chain and sender checked on every message | `test_receiver_lienReplay_rejected`, `test_escrow_redeemReplay_rejected` |
| Lost or failed ICM message | Yes | Failed execution stays in Teleporter for `retryMessageExecution`; a release to a non-allowlisted address reverts and the bond stays locked | `test_escrow_release_toNonAllowlisted_reverts_assetStaysLocked` |

**Static analysis:** __STATIC__

## 9. Tech stack

| Layer | Technology | Why this choice |
|---|---|---|
| Contracts | Solidity 0.8.x, Foundry 1.10, OpenZeppelin 5.1 | Fast tests and fuzzing; audited building blocks |
| Lending | Morpho Blue + AdaptiveCurveIrm (unmodified) | Isolated markets with a pluggable oracle: exactly one market per RWA, no governance listing |
| Frontend | Next.js, viem, Tailwind, Vercel | Reads two chains directly from public RPCs; zero-config deploy |
| Backend / indexing | None for reads; `relayer/` scripts (Node.js, viem) for ICM delivery and the demo run | Everything the UI shows is read on chain |
| Oracles / data | Issuer NAV over ICM (`NavGuardOracle`) | An RWA's reference price is its NAV, not a DEX spot price; Chainlink/Pyth do not price a private bond |
| AI / ML | N/A in the product | |
| Blockchain | Avalanche Fuji C-Chain + own Avalanche L1, ICM (Teleporter v1, Warp) | See section 2 |

## 10. AI and agents

N/A: LienLink has no AI component in the product. (How we used AI to build it is in section 4.)

## 11. Getting started

**Prerequisites:** Node.js 22+, Foundry 1.10+, Git; Fuji test AVAX from https://build.avax.network/console/primary-network/faucet and test USDC from https://hackathon.4visiontalks.com/test#faucet.

```bash
git clone --recursive https://github.com/Angel-Dev-Studio/defi-hackathon-2026.git
cd defi-hackathon-2026
cp .env.example .env            # add your own Fuji-only keys
cd contracts && forge test -vv  # 30 tests
forge script script/DeployCChain.s.sol --rpc-url fuji --broadcast
C_RECEIVER=<LienReceiver> forge script script/DeployL1.s.sol --rpc-url $L1_RPC_URL --broadcast
cd ../relayer && npm install && node demo.mjs all   # full story on chain
cd ../web && npm install && npm run dev
```

**Environment variables:**

| Variable | Required | What it is for |
|---|---|---|
| `FUJI_RPC_URL` | Yes | Fuji C-Chain RPC endpoint |
| `PRIVATE_KEY` | Only to deploy / run the demo | Fuji-only deployer, also the demo issuer and lender |
| `L1_RPC_URL` | To deploy / run the demo | RPC of the issuer L1 |
| `BORROWER_KEY`, `LIQUIDATOR_KEY`, `OUTSIDER_KEY` | Only for `relayer/demo.mjs` | Fuji-only demo actors (institution, KYC'd liquidator, non-KYC address) |
| `RELAY` | No | `auto` (default), `self` or `managed`: who delivers ICM messages in the demo run |

**Tests:** `cd contracts && forge test -vv` → 30 tests: every fund-moving path (lock, mint, supply collateral, borrow, liquidate, redeem, release) including failure paths, cross-chain replay and forged-source cases, and a fuzz test of the oracle scale.

## 12. Project structure

```text
.
├── contracts/            Foundry project
│   ├── src/l1/           PermissionedRWA, LienEscrow (issuer L1)
│   ├── src/              LienReceiver, NavGuardOracle (C-Chain), icm/ (Teleporter interfaces, base)
│   ├── test/             30 tests, MockTeleporter pair that simulates two chains
│   └── script/           DeployCChain, DeployL1
├── relayer/              relayer-lite (ICM hand delivery) and the on-chain demo runner
├── web/                  Next.js app (split screen, live data)
├── hackathon.json        facts for the jury and the judge tool
└── docs/                 screenshots
```

## 13. What works, what does not

__WORKS_TABLE__

**Known limitations:** NAV is signed by the issuer key on the L1, not by an independent administrator; KYC is an allowlist set by the issuer (no identity provider); liquidations depend on at least one KYC'd liquidator being active; while FUSED/STALE a borrower cannot withdraw collateral either (Morpho prices every withdraw).

**Next steps:** (1) issuer-run backstop liquidator and a Dutch-auction seize path for KYC'd buyers (RedStone Settle-style); (2) NAV co-signed by the fund administrator; (3) an Aave V4 / Euler adapter so the receipt can feed existing C-Chain markets; (4) pilot with one Avalanche L1 RWA issuer on Fuji, then a capped mainnet market after an audit.

## 14. Team

| Name | Role in this project | GitHub | Contact (X / LinkedIn) |
|---|---|---|---|
| Serdar Arif | Founder, product, pitch; directed the AI agent team | [WalAngeL06](https://github.com/WalAngeL06) | via GitHub |

**After the hackathon:** we keep building: Team1/ScaleX grant application within 30 days, then an issuer pilot on Fuji.

## 15. Anything else

**Questions we expect:**
- *Why not just bridge the token with ICTT?* A bridged token is a new token on C-Chain; the issuer's allowlist and transfer rules no longer apply to it. LienLink's receipt carries the L1's KYC status with it and the asset itself never moves.
- *Who prices the bond?* The issuer, as it already does for NAV; LienLink adds the guard rails that stop one bad print from liquidating everyone.
- *What if the relayer is down?* Messages wait in Teleporter; anyone can deliver them (our `relayer-lite` does it with the public signature aggregator). Funds never depend on a single relayer.

## 16. License

MIT, see [LICENSE](LICENSE). Morpho Blue (BUSL-1.1) is used unmodified as a dependency and deployed on testnet only.

---

<sub>Built at the DeFi Hackathon by 4Vision × Team1 Türkiye. Started from the DeFi Hackathon template, based on the <a href="https://github.com/Team1-Turkiye/hackathon-template">Team1 Türkiye hackathon template</a>.</sub>
