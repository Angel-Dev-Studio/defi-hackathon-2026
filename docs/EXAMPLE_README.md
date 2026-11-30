<!--
A FILLED-IN EXAMPLE of the template, for reference only.
The project, the team and every link, address and transaction below are
fictional. Copy the level of detail, not the content.
The matching manifest is docs/example.hackathon.json.
-->

# Kasa

**Invoice financing for small Turkish suppliers: tokenized invoices used as collateral for USDC loans on Avalanche.**

---

## 1. At a glance

| | |
|---|---|
| **Event** | DeFi Hackathon · 4Vision × Team1 Türkiye · 2–5 Dec 2026 · Arkhaus İstanbul |
| **Challenge / track** | Real-World Assets (also Lending & Yield) |
| **Short description** | Small suppliers wait 60–90 days to be paid and pay high fees to factoring firms. Kasa turns an approved invoice into an NFT that can only move between allowlisted parties, and lends USDC against it at 70% LTV. Overdue invoices are liquidated to a buyer pool. |
| **Repository** | https://github.com/example-team/kasa |
| **Demo video** | https://www.youtube.com/watch?v=example123 |
| **Live demo** | https://kasa.example.app |
| **Pitch deck** | N/A |
| **Network** | Avalanche Fuji (43113) |
| **L1 bonus claimed** | No |
| **Tech stack** | Solidity, Foundry, OpenZeppelin, Next.js, viem, Chainlink on Fuji |
| **Status** | Working end to end on Fuji; invoice validation mocked |
| **Team** | Deniz Example, Ece Example, see [Team](#14-team) |

## 2. Event partner technologies

**Partner(s) of this event:** Avalanche (main). DT Cloud and Boundless (supporters).

**Did you use the partner's products?** Yes: Avalanche C-Chain and Boundless inference.

**What Avalanche does in this product:** the invoice NFT and the lending pool live on C-Chain; settlement in USDC is final in about a second, so a supplier sees the loan land while still on the page.

**What you would lose on another EVM chain:** little today. The plan is a permissioned Avalanche L1 for the invoice registry once real e-fatura data is involved (KYC'd validators, no public invoice data); ICTT would then bridge the collateral to the C-Chain pool. We did not build the L1 this week.

| Partner | Product | What it does in your project | How central is it? |
|---|---|---|---|
| Avalanche | C-Chain (Fuji) | Hosts InvoiceNFT and KasaPool | Core |
| Avalanche | Avalanche MCP server | Docs and CLI lookups while building | Minor |
| Boundless | Inference (GLM) | Summarizes an uploaded invoice in the UI | Minor |

**Bonus tasks attempted:** None.

## 3. Onchain deployments

### 3.1 Contracts

| Network | Contract / purpose | Address | Explorer link | Verified source |
|---|---|---|---|---|
| Avalanche Fuji | InvoiceNFT: ERC-721 per invoice, allowlisted transfers | `0x1111111111111111111111111111111111111111` | https://testnet.snowtrace.io/address/0x1111111111111111111111111111111111111111 | Yes |
| Avalanche Fuji | KasaPool: lends USDC at 70% LTV, liquidates overdue invoices | `0x3333333333333333333333333333333333333333` | https://testnet.snowtrace.io/address/0x3333333333333333333333333333333333333333 | Yes |

### 3.2 Transactions the demo shows

| What happens | Network | Explorer link |
|---|---|---|
| Supplier tokenizes a 50,000 TRY invoice | Fuji | https://testnet.snowtrace.io/tx/0x5555555555555555555555555555555555555555555555555555555555555555 |
| Supplier borrows 1,000 USDC | Fuji | https://testnet.snowtrace.io/tx/0x6666666666666666666666666666666666666666666666666666666666666666 |
| Overdue invoice is liquidated | Fuji | https://testnet.snowtrace.io/tx/0x7777777777777777777777777777777777777777777777777777777777777777 |

### 3.3 Own Avalanche L1

N/A: we run on C-Chain. The L1 is a next step (section 2).

## 4. Built at the event

- **First commit of the project:** 2 Dec 2026, 19:42 TRT (UTC+3)
- **Open-source libraries / starter kits:** `forge init`, OpenZeppelin ERC-721 and AccessControl, `create-next-app`
- **How you used AI:** Claude Code with the Avalanche MCP server wrote most of the contracts and all of the Foundry tests; we reviewed every function that moves funds by hand. Cursor for the frontend. GLM via Boundless summarizes invoices inside the app.

---

## 5. Problem

A textile supplier in Bursa delivers to a retailer and gets a 90-day invoice. To pay staff this month it sells the invoice to a factoring firm at a 4–6% discount, after a week of paperwork. The supplier has a real, approved receivable and still cannot borrow against it quickly or cheaply.

## 6. Solution

1. The supplier uploads an approved invoice; the buyer's signature is checked (mocked this week) and an InvoiceNFT is minted to the supplier.
2. The supplier deposits the NFT into KasaPool and borrows up to 70% of its value in USDC.
3. When the buyer pays, the loan is repaid and the NFT is burned. If the invoice is 15 days overdue, anyone can trigger liquidation and the NFT goes to the buyer pool at a discount.

**What makes it different:** transfers are restricted to allowlisted, KYC'd addresses, so the invoice never leaves the regulated circle; the pool's risk limit is per buyer, not per supplier.

**Business model:** 1% origination fee on each loan, paid by the supplier.

## 7. Demo

**How to try it:** open https://kasa.example.app, click "Use demo supplier" (a funded Fuji wallet, no install needed), then "Upload sample invoice" → see the NFT minted → "Borrow 1,000 USDC" → see the USDC balance change and the transaction on Snowtrace.

## 8. Architecture

```mermaid
flowchart LR
    Supplier([Supplier]) --> App[Next.js app]
    App --> Wallet[Core / embedded wallet]
    Wallet --> NFT[(InvoiceNFT · Fuji)]
    Wallet --> Pool[(KasaPool · Fuji)]
    Pool --> Feed[Chainlink USDC/USD]
    App --> Check[Invoice check · mocked]
```

| Component | Responsibility | Tech |
|---|---|---|
| InvoiceNFT | One token per invoice, allowlisted transfers | Solidity, OpenZeppelin |
| KasaPool | Loans, repayments, liquidations, per-buyer caps | Solidity |
| App | Supplier flow, invoice upload | Next.js, viem |

**Key flows:** borrowing calls `KasaPool.borrow(tokenId, amount)`, which checks the allowlist, the invoice's due date, the 70% LTV and the per-buyer cap before transferring USDC.

**Design decisions:** liquidation by time, not price, because the invoice value does not move; per-buyer caps because buyer default is the real risk.

### 8.1 Security and risks

| Risk | Applies? | How it is handled | Test |
|---|---|---|---|
| Reentrancy | Yes | Checks-effects-interactions, `nonReentrant` on borrow/repay/liquidate | `test_ReentrantBorrowReverts` |
| Oracle manipulation / stale prices | Partly | USDC feed with 1-hour staleness check; invoice value is fixed | `test_StaleFeedReverts` |
| Liquidation / insolvency | Yes | Time-based liquidation after 15 days overdue; per-buyer exposure cap | `test_OverdueLiquidation`, `test_BuyerCap` |
| Access control | Yes | Allowlist admin is a 2-of-3 multisig on Fuji | `test_OnlyAdminAllowlists` |
| Decimals and rounding | Yes | USDC 6 decimals, rounding down on borrow, up on repay | `test_RoundingFavoursPool` |
| Front-running / MEV | Low | Liquidation bonus is fixed, no auction | N/A |
| First-depositor | N/A | Pool shares are not tradable this week | N/A |

**Static analysis:** `slither .`: 2 informational findings, both documented in `docs/slither.md`.

## 9. Tech stack

| Layer | Technology | Why this choice |
|---|---|---|
| Contracts | Solidity, Foundry, OpenZeppelin | Fast tests, audited building blocks |
| Frontend | Next.js, viem | Team knows it |
| Oracles / data | Chainlink on Fuji | Only USDC needs a price |
| Network | Avalanche Fuji | Fast finality for the borrow moment |

## 10. AI and agents

N/A for the protocol. The app uses a Boundless-hosted GLM model to summarize an uploaded invoice for the supplier; it never touches funds.

## 11. Getting started

**Prerequisites:** Node.js 22+, Foundry, a wallet with Fuji test AVAX from https://build.avax.network/console/primary-network/faucet.

```bash
git clone https://github.com/example-team/kasa
cd kasa
cp .env.example .env   # then add your own keys
cd contracts && forge install && forge test && cd ..
npm install
npm run dev
```

| Variable | Required | What it is for |
|---|---|---|
| `FUJI_RPC_URL` | Yes | Fuji RPC endpoint |
| `PRIVATE_KEY` | Only to deploy | Fuji-only deployer key |
| `BOUNDLESS_API_KEY` | For invoice summaries | Inference |

**Tests:** `forge test` → 31 tests, every function that moves funds, success and failure paths.

## 12. Project structure

```text
.
├── contracts/      InvoiceNFT, KasaPool, tests, deploy scripts
├── app/            Next.js supplier app
├── hackathon.json  facts for the jury
└── docs/           screenshots, slither notes
```

## 13. What works, what does not

| Feature | Status | Notes |
|---|---|---|
| Mint invoice NFT | ✅ Working | Fuji |
| Borrow / repay USDC | ✅ Working | Fuji test USDC |
| Overdue liquidation | ✅ Working | Demo uses a short due date |
| Invoice validation (e-fatura) | 🧪 Mocked | A signed JSON stands in |
| Permissioned L1 | ❌ Not started | Next step |

**Known limitations:** one stablecoin; the allowlist is managed by hand.

**Next steps:** pilot with three suppliers in Bursa, real e-fatura integration, and the permissioned L1. We need a factoring partner and a legal opinion on tokenized receivables.

## 14. Team

| Name | Role in this project | GitHub | Contact (X / LinkedIn) |
|---|---|---|---|
| Deniz Example | Contracts, risk model | @deniz-example | x.com/deniz_example |
| Ece Example | Frontend, invoice flow | @ece-example | linkedin.com/in/ece-example |

**After the hackathon:** both of us plan to continue part-time (about 15 hours a week each) through March.

## 15. Anything else

We talked to two suppliers and one factoring firm before kickoff; notes are in `docs/interviews.md`.

## 16. License

MIT, see [LICENSE](LICENSE).

---

<sub>Built at the DeFi Hackathon by 4Vision × Team1 Türkiye. Started from the DeFi Hackathon template, based on the <a href="https://github.com/Team1-Turkiye/hackathon-template">Team1 Türkiye hackathon template</a>.</sub>
