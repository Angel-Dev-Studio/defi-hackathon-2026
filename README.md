# Float402

<p align="center"><img src="web/public/brand/float402-logo.svg" alt="Float402" width="360"></p>

**Company cards for AI agents, where the money behind them keeps earning.** Float402 gives each AI agent its own budget on Avalanche. A contract checks every payment against the agent's hourly and daily limit and brakes the agent in the same transaction when it goes over. Vendors are paid per API call and collect a whole batch in one transaction. The company's money sits in our vault (ProofVault, on Morpho Blue) as collateral, built to earn yield (on Fuji it has earned real Morpho Blue interest since 5 Dec, paid by our own demo borrower, section 13), and a vendor on payment terms can sell its invoice to a liquidity pool for cash today.

**Who pays:** vendors, 0.3% of each payment they collect (live on Fuji); the pool, 10% of its financing profit (set on Fuji); a subscription is planned (section 13).
**Why Avalanche:** the rules run in C-Chain contracts next to the money. The C-Chain P-256 precompile verifies admin approvals on chain, including the CFO's phone approval that unbraked an agent on Fuji. Critical admin actions on Fuji now require two approvals, including at least one device passkey (section 3.2). A batch of 100 calls settles in one transaction for under $0.0001 per call (section 6, step 4).

> **Live demo:** [float402.vercel.app](https://float402.vercel.app) · **Video:** [Float402 demo, 2:21, Turkish narration](https://float402.vercel.app/video/Float402-demo.mp4) (plays in the browser; [file in the repo](https://github.com/Angel-Dev-Studio/defi-hackathon-2026/blob/gelistirme/docs/Float402-demo.mp4)) · Avalanche Fuji C-Chain · 781 Foundry tests, 74 keeper tests, 41 x402 tests, 126 web tests, 4 relayer tests (all passing, measured 5 Dec 2026)

AI agents spend. Businesses stay in control. Merchants get paid. Liquidity earns.

| Today a company that lets AI agents pay for APIs has to… | With Float402 |
|---|---|
| hand the agent a card or an API key with a monthly invoice, and write "do not overspend" in the prompt | every agent has its own budget in `Float402Treasury`: an hourly and a daily token bucket, a cap per receipt and a vendor allow-list, checked by the contract on every payment |
| notice a runaway agent on the invoice at the end of the month | the payment that would exceed the hourly bucket is not made and the agent is braked in the same transaction; lifting the brake needs one registered admin key |
| pay a fixed fee per payment, which a fraction-of-a-cent API call cannot carry | the agent signs a cumulative x402 receipt per call off chain; the vendor settles the whole batch with one transaction |
| keep idle cash for agent spending and earn nothing on it | the money that backs agent spending stays in ProofVault (ERC-4626 on Morpho Blue), earning real Morpho Blue interest on Fuji since 5 Dec (our own demo borrower pays it, section 13); every promise to a vendor and every move into the vault or out to the owner must keep vault collateral at 110% (section 6) |
| (as a vendor on terms) wait until the end of the payment term for the money | the receivable is an ERC-721; the vendor sells it to an ERC-4626 pool and is paid the same minute, LPs earn the discount |

**Example: an AI startup with five API providers**

**Today.** An AI startup prepays for credits at five providers covering a language model, image generation, speech, search and translation.
At 3 a.m. its translation balance runs out and that feature stops. Say $3,000 sits unused at the search provider and cannot be moved. The cash already paid has left the company's cash balance and earns it nothing.

**With Float402.** If all five providers accept Float402 receipts, the company prepays none of them. Its money stays in one treasury on Avalanche until it is needed. Each agent pays per call with an x402 receipt within its hourly and daily limits. No feature stops because a prepaid balance ran dry.
Unspent money backs the company's promises in ProofVault, which has earned real Morpho Blue interest on Fuji since 5 Dec 2026 (the only borrower is our own demo borrower, section 13). One x402 round called the real Boundless API through the vendor proxy and settled on Fuji (section 3.2). The website and scripted demo driver still use a local stub API. [Section 13](#13-what-works-what-does-not).

---

## 1. At a glance

| | |
|---|---|
| **Event** | DeFi Hackathon · 4Vision × Team1 Türkiye · 2–5 Dec 2026 · Arkhaus İstanbul |
| **Challenge / track** | Payments & Stablecoins · Lending & Yield · Infrastructure |
| **Short description** | Collateral-backed company cards for AI agents. Each agent has an on-chain budget (hourly and daily token buckets, per-receipt cap, vendor allow-list) and is braked in the same transaction when it goes over. Vendors collect x402 cumulative receipts in one batch transaction; a vendor on terms can sell its ERC-721 receivable early to an ERC-4626 LP pool behind a timelock. The treasury, held in ProofVault, is the collateral. Fuji's three admin keys are the CFO's phone passkey, the CEO's tablet passkey and a software recovery key. Unbrake needs one approval. Critical actions need two, including at least one device passkey. Control orders are signed and recorded on our own L1 (tighten-only); ICM delivery to C-Chain was shown end to end on a local Avalanche network. Fuji delivery still waits on a signature aggregator that reaches the managed validator. Reservations, ERC-8004 history and key recovery: sections 6 and 8. |
| **Repository** | https://github.com/Angel-Dev-Studio/defi-hackathon-2026 |
| **Live demo** | [float402.vercel.app](https://float402.vercel.app) |
| **Demo video** | [play in the browser](https://float402.vercel.app/video/Float402-demo.mp4) · [docs/Float402-demo.mp4](https://github.com/Angel-Dev-Studio/defi-hackathon-2026/blob/gelistirme/docs/Float402-demo.mp4) (2:21, Turkish narration, the 20-slide deck and the live site) |
| **Pitch deck** | [docs/Float402-sunum-TR.pdf](docs/Float402-sunum-TR.pdf) (20 slides, Turkish, in the organizer's template; slide PNGs in `docs/sunum/`, generator `scripts/sunum-sablon.mjs`) |
| **Network** | Avalanche Fuji C-Chain (43113); own permissioned L1 "ProofVault Policy" (chain ID 161901) as the control plane |
| **L1 bonus claimed** | Yes: real passkey-signed orders signed and recorded on our own L1, chain 161901, plus an ERC-4337 demo there (section 3.3). ICM delivery to C-Chain was shown end to end on a local Avalanche network. On 5 Dec orders from Dispatch (Avalanche's public test L1) were delivered to Fuji over ICM (section 3.3); delivery from our own L1 to Fuji still waits on a signature aggregator that reaches the managed validator. On Fuji C-Chain the passkey owner can apply the same freeze directly. |
| **Tech stack** | Solidity 0.8, Foundry, OpenZeppelin 5 (ERC-4626, ERC-721, P256, TimelockController), Morpho Blue, x402 v2 (TypeScript, viem), WebAuthn passkeys, ERC-8004, Chainlink, ICM/Teleporter, Next.js 15, Python keeper |
| **Team** | Angel Dev Studio, see [Team](#14-team) |
| **Status** | Contracts, keeper, x402 vendor proxy and web panel built and tested. Live on Fuji as v3 (5 Dec: vendor reservations, 110% coverage also at receivable mint and reservation, price gate open from the deploy, limit / fee / term-unit changes behind two admin approvals) with a scripted demo run (sections 3.1-3.2); the timelock change and the pool's `collect` ran only in the local rehearsal; L1 orders: section 3.3 |

## 2. Event partner technologies

**Partner(s) of this event:** Avalanche (main). DT Cloud and Boundless (supporters).

**Did you use the partner's products?** Yes: Avalanche Fuji C-Chain (all money, rules and the pool), the C-Chain P-256 precompile (passkeys), our own Avalanche L1 created with Builder Console (control plane), ICM/Teleporter (control-plane receiver with delivery shown end to end on a local Avalanche network), x402 on Fuji, ERC-8004 registries on Fuji, and the Avalanche MCP server while building. One paid x402 round called the Boundless API through the vendor proxy and settled on Fuji (section 3.2). The website and scripted demo driver still use a local stub API (section 13). DT Cloud: not used.

**What Avalanche does in this product:** every rule that protects money runs in C-Chain contracts next to the money: agent budgets, the brake, the price gate, the collateral rule, receivables, the pool and its timelock. Passkey approvals are verified on chain through the P-256 precompile at `0x…0100` (the precompile call measured on Fuji: about 30.8k gas, 4 Dec 2026). Low C-Chain gas is what makes per-call payments viable when a batch of receipts settles in one transaction (section 6, step 4). On the company's own L1, control orders (freeze an agent, lower limits, revoke a vendor) are signed with a passkey and recorded. They can only tighten C-Chain policy. Delivery over ICM was shown end to end on a local Avalanche network. Fuji delivery still waits on a signature aggregator that reaches the managed validator (section 3.3).

**What you would lose on another EVM chain:** (1) the native P-256 precompile: without it an approval falls back to Solidity P-256 verification, and a whole `execute` call (verification plus the action) costs about 380k gas in our forge tests, which run without the precompile (not the same measurement as the 30.8k precompile call above); (2) a permissioned control-plane L1 built to reach the C-Chain treasury natively over ICM without a third-party bridge (delivery demonstrated on a local Avalanche network, section 3.3). We do not claim Float402 is cheaper than on every other chain; we did not measure other chains.

| Partner | Product | What it does in your project | How central is it? |
|---|---|---|---|
| Avalanche | C-Chain (Fuji) | Treasury, receivables, pool, passkey approver, timelock, control-plane receiver, ProofVault stack | Core |
| Avalanche | P-256 precompile (ACP-204, `0x…0100`) | Verifies P-256 signatures for every admin approval | Core |
| Avalanche ecosystem | x402 v2 (open standard) on the Fuji network id `eip155:43113` | Payment-required flow between agent and vendor proxy; our `float402` scheme settles on the treasury | Core |
| Avalanche ecosystem | ERC-8004 Reputation registry on Fuji (`0x8004B663…8713`) | The treasury writes payment-backed feedback when a receivable settles or is disputed | Supporting |
| Avalanche | Own L1 (Builder Console, chain 161901) | Control plane: passkey-signed orders, signed and recorded on the L1, that can only tighten C-Chain policy | Supporting |
| Avalanche | ICM / Teleporter | Carries control orders to `Float402ControlReceiver` on C-Chain. Tests use a mock Teleporter. The local Avalanche network demonstrated delivery with real Teleporter contracts and an ICM relayer, and on 5 Dec the public Dispatch-to-Fuji relayer delivered two policy orders to our Fuji `PolicyAdminReceiver` (section 3.3). | Supporting |
| Boundless | OpenAI-compatible LLM API | Used: one live paid round through the x402 vendor proxy, settled on Fuji (section 3.2). The website and scripted demo driver use a local stub. | Minor |
| Avalanche | Avalanche MCP server | Docs and RPC lookups while building | Minor |

**Bonus tasks attempted:** L1 bonus (section 3.3).

## 3. Onchain deployments

### 3.1 Contracts

**Float402 stack v3**, Avalanche Fuji C-Chain (43113), deployed on 5 Dec 2026 at 09:09-09:11 Istanbul time (first block 62129260, 38 transactions, all successful) by `contracts/script/DeployFloat402.s.sol` (recipe `plan/kartlar/F-08.md`, v3 notes `plan/raporlar/F-23.md`; the same script passed 31/31 on-chain end-state checks on a local node, `plan/raporlar/F-27-prova-local-output.txt`). Addresses and every step: `contracts/deployments/43113-float402.json` and [`hackathon.json`](hackathon.json). After the deploy and the L1 re-point (section 3.3), 37 of 37 on-chain end-state checks passed (`scripts/float402-deployments.mjs`), e.g. price gate set and healthy, `treasury.protocol()` = the passkey approver, a limit change (`setAgent`) needs two admin approvals. All eight contracts below (and the vendor treasury's own receivables token `0x4aaab1c46e631d1f56db75013deb5481fef4bb43`) have verified source on Routescan. The deployer set the fee (30 bps) and the demo term unit (one "term day" = 60 seconds, `termUnit` 60; the term vendor has 30 term days = 30 minutes) inside the deploy, before the last step handed the `protocol` role to the approver (`transferProtocol`, tx [`0x0792266a…7f84`](https://testnet.snowtrace.io/tx/0x0792266a497c951f46e517ef652daccb0c485546fd1245b65ef116a1327b7f84)). Changing them now needs two admin approvals.

| Contract | Address | Deploy tx | Role |
|---|---|---|---|
| `Float402Treasury` | [`0xde7e0d7d04655b466ffbfc1f64cbe4b8b133f51d`](https://testnet.snowtrace.io/address/0xde7e0d7d04655b466ffbfc1f64cbe4b8b133f51d) | [`0x513e2a34…f69b`](https://testnet.snowtrace.io/tx/0x513e2a3463d21e706719948449cfea6af583d72a9d357048c5785cfa1571f69b) | The company's treasury: agent budgets and buckets, reservations, receipt redemption, brake, price gate, collateral rule, receivables issuer. Price gate open from the deploy on Chainlink USDC/USD (max deviation 2%, max feed age 26 h), tx [`0xcd588944…163a`](https://testnet.snowtrace.io/tx/0xcd5889449655cddc9dae53f9daba6a48bd9948d3709e6a75d416323e0f84163a) |
| `Float402Receivables` | [`0xa01e19dfcecd74b9ecd7dd45d56bc5bcb79a13b8`](https://testnet.snowtrace.io/address/0xa01e19dfcecd74b9ecd7dd45d56bc5bcb79a13b8) | same as the treasury | ERC-721 term receivables, created by the treasury's constructor |
| `VendorTreasury` | [`0x28edd25c1a72785eed27b58e0220ea80b18441ea`](https://testnet.snowtrace.io/address/0x28edd25c1a72785eed27b58e0220ea80b18441ea) | [`0x01e9eacc…62e6`](https://testnet.snowtrace.io/tx/0x01e9eaccbf03e81aacf5c989ded6a92210f5ff415dc4e3d9e1449cdd5a0662e6) | The pay-now vendor's own `Float402Treasury`: its revenue lands here and can earn in ProofVault |
| `Float402ReceivablePool` | [`0x8d33b34e4d02595ad1e5b66bd92d0d27753b6712`](https://testnet.snowtrace.io/address/0x8d33b34e4d02595ad1e5b66bd92d0d27753b6712) | [`0x762b6149…15ab`](https://testnet.snowtrace.io/tx/0x762b614947d3145a6c5d2f1c08c2b51a846f65e3e774705a5f148d66f55915ab) | ERC-4626 LP pool that buys receivables at a discount; idle cash parked in ProofVault |
| `PasskeyApprover` | [`0xe5a7866ad54ca3fea647d2370093e71a149ce155`](https://testnet.snowtrace.io/address/0xe5a7866ad54ca3fea647d2370093e71a149ce155) | [`0x208d3d0d…1a22`](https://testnet.snowtrace.io/tx/0x208d3d0dd161662445a15d8fe64626b092dcf815cf56d9dabd78f861486e1a22) | Owner and `protocol` role of the treasury. The registered keys are the CFO phone passkey, the CEO tablet passkey and the software P-256 backup. Operational threshold 1 (`unbrake` only), critical threshold 2. |
| `TimelockController` | [`0x4770f50795497b119e77e495c7bdf0878859f241`](https://testnet.snowtrace.io/address/0x4770f50795497b119e77e495c7bdf0878859f241) | [`0xc133d209…6e88`](https://testnet.snowtrace.io/tx/0xc133d209525312d78b3977f64b36593e18fa88059bdb35a8ff3889d8a4a26e88) | Owner of the pool (OpenZeppelin): proposer and canceller is the approver, executor open, delay 120 s in the demo |
| `Float402ControlReceiver` | [`0x7efab9c735c28ef63515b50edcee2f54d4292e24`](https://testnet.snowtrace.io/address/0x7efab9c735c28ef63515b50edcee2f54d4292e24) | [`0xca3938a2…c501`](https://testnet.snowtrace.io/tx/0xca3938a2842752da5d8f990472976b0115f13deec469c0e8b4b099f40f2fc501) | ICM receiver: applies L1 control orders to the treasury, tighten-only; its peer is L1 governor #3 (section 3.3) |

**Previous Fuji deployments (not used by the demo or the panel):** v2 (5 Dec 06:36, treasury `0xcdd6ce42dcfb5598080bc8fa90054b78f985d1f0`, `contracts/deployments/43113-float402-v2.json`, before reservations and the authority tightening) and v1 (5 Dec morning, before protocol revenue, `contracts/deployments/43113-float402-v1.json`); the v2 sources are verified on Routescan as well.

**ProofVault stack (yield and collateral layer)**, Fuji, deployed by `contracts/script/DeployProofVault.s.sol` on 4 Dec 2026 (addresses from `contracts/deployments/43113.json`):

| Contract | Address | Role |
|---|---|---|
| `ProofVault` | [`0xF198486587f3847a32aF7E50d127634d55Ed518a`](https://testnet.snowtrace.io/address/0xF198486587f3847a32aF7E50d127634d55Ed518a) | ERC-4626 USDC vault, reserve-first withdrawals, `AuditMove` on every money movement |
| `PolicyRegistry` | [`0x9b68e2F8E40fFF623B8e3d44C67ab9B527100690`](https://testnet.snowtrace.io/address/0x9b68e2F8E40fFF623B8e3d44C67ab9B527100690) | On-chain investment policy and roles |
| `RiskEngine` | [`0x0b17966a3c80E42246Fa15Fa92820A9286ded8f4`](https://testnet.snowtrace.io/address/0x0b17966a3c80E42246Fa15Fa92820A9286ded8f4) | Dynamic caps from the stress budget and live utilization |
| `CircuitBreaker` | [`0x7C31FFd43d935f6aECA882624ec1B976537eAe85`](https://testnet.snowtrace.io/address/0x7C31FFd43d935f6aECA882624ec1B976537eAe85) | Price gate and permissionless `poke()`: pause + exit to reserve |
| `ProofVaultLens` | [`0x15A58F9A49ae76d1ed91Ad363f8b6977E13E5a3E`](https://testnet.snowtrace.io/address/0x15A58F9A49ae76d1ed91Ad363f8b6977E13E5a3E) | One-call reads for the dashboard |
| `MorphoMarketAdapter` | [`0x2DFF9b7CCdebab794DE869032fF3Fde4E8D44217`](https://testnet.snowtrace.io/address/0x2DFF9b7CCdebab794DE869032fF3Fde4E8D44217) | Vault-only bridge to Morpho Blue |
| Morpho Blue | [`0xA0904d796A2d3CA0C19b7b7E4B8341f2508076b9`](https://testnet.snowtrace.io/address/0xA0904d796A2d3CA0C19b7b7E4B8341f2508076b9) | Unmodified Morpho Blue core with three isolated USDC markets (LLTV 86%) |
| USDC (hackathon) | [`0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a`](https://testnet.snowtrace.io/address/0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a) | Asset of the vault and the treasury (not deployed by us; not Circle USDC) |

External contracts we read or write (not ours): ERC-8004 Reputation `0x8004B663056A597Dffe9eCcC1965A193B7388713` and Identity `0x8004A818BFB912233c491871b3d84c89A494BD9e` on Fuji; Teleporter `0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf`; Chainlink USDC/USD on Fuji for the price gate (`0x97FE42a7E96640D932bbc0e1580c73E705A8EB73`, "USDC / USD", 8 decimals, about 24 h heartbeat).

### 3.2 Transactions the demo shows

The morning Fuji run below was produced by the demo driver (`x402/demo/driver.ts`, run as `node scripts/f402-fuji-run.mjs demo --go`) against the v3 stack. The driver used the software setup key for the unbrake and the software setup and CEO keys for two-approval actions. The later CFO phone approval was made in the web panel. `hackathon.json` lists the live transactions under `demoTransactions`. The timelock change and the pool's `collect` were demonstrated only in the local rehearsal.

Fuji v3 demo transactions, 5 Dec 2026 (Istanbul time). The scripted demo ran from 09:12 to 09:17, right after deployment.

- Liquidity: the LP deposited 60 USDC into the pool ([`0xf6ef87cd…d954`](https://testnet.snowtrace.io/tx/0xf6ef87cdc387308c85b22a74d0be172ea3d10651ffaaa0b1ef90b8b7f4cfd954)).
- Paid calls: 6 of 6 per vendor at 0.005 USDC; each vendor redeemed ONE batch: pay-now [`0x848aaf41…3867`](https://testnet.snowtrace.io/tx/0x848aaf41c94fe2e370aae45b92e1782821dcd944d355bce42a6e09d667f13867), term [`0xe2bfd420…b079`](https://testnet.snowtrace.io/tx/0xe2bfd4207046fd27581ba1279903452c9377773366a5ffff1dc7bf84b623b079) (mints receivable #1, 0.02991 USDC after the 0.3% fee, due in 30 term days = 30 minutes).
- Reservation: `reserve` 0.02 USDC for 600 s [`0x70c6f3f5…65a9`](https://testnet.snowtrace.io/tx/0x70c6f3f5379bac3cc59eadee835ddd5249352a16b4b614584f557e6106f865a9) (`Reserved`, signed by the agent with its first receipt; buckets debited at reserve, before any service); 3 calls served inside the hold; ONE redeem drawn from the hold [`0x22a16a96…958b`](https://testnet.snowtrace.io/tx/0x22a16a96d3ca388660e7495e32cc1b8d754f93022ab7b70efad1971f8d6d958b) (`ReservationUsed` 0.015 USDC, 0.005 USDC left; mints receivable #2); `release` of the rest [`0x55c9080f…156a`](https://testnet.snowtrace.io/tx/0x55c9080ffe0bbe32ea3ba1726d2191fce6fe977565ce60ee14c41f115936156a) (`ReservationReleased` 0.005 USDC; the agent's buckets are not refunded); `reservedTotal` back to 0.
- Runaway: 14 attempts per vendor; 4 served and 10 refused before service per vendor (`insufficient_available`; the upstream ran 8 times for 8 served calls; 4 instead of the 8 of the v2 run because the hold took 0.02 USDC of the 0.10 USDC hourly bucket). The pay-now vendor's redeem was paid ([`0x9440587f…c5ca`](https://testnet.snowtrace.io/tx/0x9440587f0565229d3cfa8c21fd3ffe09d646ad9964b2f93b3dd6c32f1b9ec5ca)); the term vendor's redeem tripped the on-chain hourly bucket ([`0xd9ef6eb3…3dba`](https://testnet.snowtrace.io/tx/0xd9ef6eb365c74f1c3a63af10d011e28214e879e5bedd24627018c2bc8c733dba), `AgentBraked`, cause velocity, 0.02 USDC refused); the braked agent was then refused 3 + 3 times before service (upstream 0 times).
- Unbrake: one approval ([`0x8a4b923d…db5e`](https://testnet.snowtrace.io/tx/0x8a4b923d81fe9a59a613b27616595ee14e8020c415edd3ffaa942d4cdd54db5e), `AgentUnbraked`; the driver signed it with the software setup key: an operational action needs one approval); after 140 s of bucket refill one more call was served and redeemed ([`0x2c78beaf…8d31`](https://testnet.snowtrace.io/tx/0x2c78beafc6d520a1eedcaf33871f6793a737e4e66d784ff905528ab0ea2f8d31)).
- Early payment: the term vendor sold receivable #1 to the pool ([`0x2d419e9a…c78c`](https://testnet.snowtrace.io/tx/0x2d419e9a850667ea3c61f00a9063c44fb18388556434e5f3111a55f71b29c78c), `Bought`: face 0.02991 USDC, advance 0.02691 USDC paid now).
- Keeper: swept 97.894865 USDC into ProofVault under the 110% rule ([`0x4ef3aad6…b987`](https://testnet.snowtrace.io/tx/0x4ef3aad653dbf3815f9f268f859769af22cd076facbd4cf8fcdf180092f3b987)).
- Rating: two approvals (the software setup and CEO keys) wrote an ERC-8004 rating of 90 for our vendor agent 376 ([`0xff95f3cb…dcd4`](https://testnet.snowtrace.io/tx/0xff95f3cba3cea73c05926fe2a57f1c2b1cae23dcc21fa27040dd7acc7eb3dcd4), [`0xdc842c45…cae0`](https://testnet.snowtrace.io/tx/0xdc842c4564a408fa67e1ae2f01189f5f012699df286c1a56a74fdf9794cacae0)).
- Maturity: with the demo term unit (one term day = 60 seconds, 30 term days = 30 minutes) both receivables came due on Fuji itself; at 09:44 the keeper settled receivable #1 (held by the pool, 0.02991 USDC paid to the pool) in [`0x4c464752…3084`](https://testnet.snowtrace.io/tx/0x4c464752ae638aa17fb2e376f6c9c7f1a1415c11d18e51611e4c454ba01e3084) and receivable #2 (held by the term vendor, 0.014955 USDC) in [`0x911d1e46…a527`](https://testnet.snowtrace.io/tx/0x911d1e46c3261f869309d526b64d06d3b33870207cc489a786e0ee7168e7a527); in each the treasury wrote the ERC-8004 "settled" feedback automatically (`ReceivableSettled`, `NewFeedback` on the reputation registry, `ReputationWritten` value 100); then the keeper refilled the cash drawer from ProofVault ([`0x4ff0def0…91c7`](https://testnet.snowtrace.io/tx/0x4ff0def046fc02f62351ccf32bb5d23e8c8ded1bf0793fe3a0f60af989bd91c7)). The pool has not called `collect` for position #1 on Fuji yet (permissionless; the local rehearsal does it).
- **CFO phone on Fuji** (5 Dec 2026, Istanbul time). The sentinel key braked L1 demo agent `0xA3776c6627d141e5E65E346130B2681e85dD820c` on the v3 treasury ([`0x2ed8e188…2a6b`](https://testnet.snowtrace.io/tx/0x2ed8e188b22ae3f4e6bbbe0522d8abeac059a4d0bc673c1cc355b045c91e2a6b), `AgentBraked`, cause Sentinel). At 13:28:44 the CFO used their phone passkey in the passkey panel to unbrake that agent with one operational approval. Our relay submitted the transaction and paid the gas, so the CFO needed no wallet ([`0x47d9cadf…2b4d`](https://testnet.snowtrace.io/tx/0x47d9cadf7a52f104de70d637f2dcd97396070a095352d2f30aba894792dd2b4d), success, block 62137391). The receipt records approval by the CFO key (`qx` starts `0x82440dc8`), `Executed` at nonce 9 and `AgentUnbraked` by `PasskeyApprover`. [Passkey panel](https://float402.vercel.app/panel/passkey)
- **Real Boundless call paid with x402.** At 13:32 the vendor proxy forwarded one call to Boundless `glm-5.3-flash` (HTTP 200), and the x402 receipt for 0.005 USDC (0.06 USDC cumulative) was successfully redeemed on Fuji v3 in block 62137534 ([`0x8e647868…466e`](https://testnet.snowtrace.io/tx/0x8e6478688b9d3e9c0222181e303903e3606fba0714f276b5e41f321f7c55466e)).
- **Admin keys hardened on Fuji** (5 Dec 2026, Istanbul time). At 14:02, `replace-ceo` replaced the software CEO key on the [v3 approver](https://testnet.snowtrace.io/address/0xE5A7866Ad54Ca3fEA647d2370093E71a149ce155) with a passkey the CEO created on a tablet in the panel's passkey card (`qx` `0x9cc2b6ca…2a15`). The replacement used the software setup key ([`0x8cd07b75…0f4d`](https://testnet.snowtrace.io/tx/0x8cd07b7509ade72cd1a561851e3f0bff39fdb8326bd42dc2b0af6aedc3970f4d), 1/2) and the software CEO key ([`0xfa716a6c…8ac8`](https://testnet.snowtrace.io/tx/0xfa716a6cb6742b3444aec37e317715d7fef0f12b41e9a1056963411159ce8ac8), 2/2, executed). Around 14:03, `harden` removed the software setup key with approvals from setup ([`0xdf812d4f…aaff`](https://testnet.snowtrace.io/tx/0xdf812d4f6e9b298fe83fe1b6d7b0504c16d23a0050f75ac67c07bdda9d7daaff), 1/2) and backup ([`0x3fbbe5aa…6856`](https://testnet.snowtrace.io/tx/0x3fbbe5aa4b73641d5b86fb84f80411ab55c3c9eac794ba80e8a4f7c26b036856), 2/2, executed). All four transactions succeeded and `checks` passed 37/37 after each step. The [Fuji fork rehearsal](plan/raporlar/F-52.md) used `node scripts/f402-fuji-run.mjs replace-ceo --qx <qx> --qy <qy> --go` for the replacement.

Earlier run (historical, Fuji v2 treasury `0xcdd6ce42…d1f0`): its matured receivable was settled by the keeper with the ERC-8004 "settled" feedback in [`0x32c56177…8be3`](https://testnet.snowtrace.io/tx/0x32c561776786382322be0413d9d8fd302de7c0a9a7d01106caa8d175006b8be3).

### 3.3 Own Avalanche L1

| | |
|---|---|
| **Name** | ProofVault Policy (native token PVLT), Builder Console Quick L1, proof of authority |
| **EVM chain ID** | 161901 |
| **Blockchain ID** | `2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5` |
| **Subnet ID** | `2ScMoX3epXfzUx3qHueiFniiuwJRkBDBksvJTCcuamV4vskcQh` |
| **RPC** | `https://managed-nodes.avax.network/ext/bc/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5/rpc` |
| **P-Chain transactions** | All committed on Fuji P-Chain on 4 Dec: CreateSubnetTx [`2ScMoX3epXfzUx3qHueiFniiuwJRkBDBksvJTCcuamV4vskcQh`](https://subnets-test.avax.network/p-chain/tx/2ScMoX3epXfzUx3qHueiFniiuwJRkBDBksvJTCcuamV4vskcQh) (its ID is the subnet ID; 14:43:55 UTC), CreateChainTx [`2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5`](https://subnets-test.avax.network/p-chain/tx/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5) (its ID is the blockchain ID; 14:44:03 UTC), ConvertSubnetToL1Tx [`JETjW7p1SrQjHSvWGD8X67HvabSnTi8EcyCuf4xbVR9kuaTnB`](https://subnets-test.avax.network/p-chain/tx/JETjW7p1SrQjHSvWGD8X67HvabSnTi8EcyCuf4xbVR9kuaTnB) (14:44:09 UTC; validator manager `0xf62a262baf1e6911ae61ddb2d684bdc30e0af233` on Fuji C-Chain, owned by our deployer; one validator `NodeID-JHnFm1G6pkofV7M1nYe8jdEjBNTheBuRF`, weight 100). Checked with `platform.getTx` (status Committed). |
| **Permissioning** | Transaction allowlist and contract-deployer allowlist; our deployer is admin |
| **Explorer** | P-Chain side on the Avalanche explorer: L1 page [subnets-test.avax.network/l1s/2ScMoX3e…](https://subnets-test.avax.network/l1s/2ScMoX3epXfzUx3qHueiFniiuwJRkBDBksvJTCcuamV4vskcQh), chain page [subnets-test.avax.network/blockchains/2U9zWz8S…](https://subnets-test.avax.network/blockchains/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5) and the three P-Chain transactions above (served via explorer-test.avax.network from the Glacier API: our subnet, chain name, chain ID 161901, conversion transaction and validator; checked 5 Dec 08:20). The L1's own EVM transactions are not indexed there (the Builder Hub explorer answered "NOT FOUND" for the order transaction below, 5 Dec 06:22); for those our site has a read-only viewer of the L1 RPC, [float402.vercel.app/l1](https://float402.vercel.app/l1) and `/l1/tx/<hash>`, with a curl command that checks a transaction without our site. |
| **Role** | Control plane. A `PasskeyPolicyGovernor` on the L1 accepts an order only with a valid passkey signature (P-256 precompile on the L1) and sends it over ICM to `Float402ControlReceiver` on C-Chain. The receiver can call exactly four things on the treasury: brake an agent, lower its limits, revoke one agent-vendor permission, write an audit marker. It cannot unbrake, raise a limit, add a vendor or move money; those stay with the M-of-N passkey approver on C-Chain. If ICM never delivers, C-Chain keeps working and nothing locks (`test_icmNeverDelivers_cchainKeepsWorking`). |
| **Why not only C-Chain** | The control plane is an institution-only permissioned L1: only allow-listed corporate keys can write policy, freeze orders and audit records, with its own gas token and no public mempool, while money and collateral stay on C-Chain. The L1 can only tighten C-Chain policy over ICM, never loosen it, and C-Chain keeps working if the L1 is down. |
| **L1 order transaction** | [`0x2887b7dc6bca51abe2fcb783907609daea3edf035840dc7909d41f47739789cb`](https://float402.vercel.app/l1/tx/0x2887b7dc6bca51abe2fcb783907609daea3edf035840dc7909d41f47739789cb) (passkey-signed "freeze agent" order; L1 block 5, status success, governor #2 `0x1D7112843B0E48290b3F088005F620CB081048Dc`; historical evidence; verifiable with `eth_getTransactionReceipt` on the RPC above) |
| **L1 governor #3 (CFO phone passkey)** | `0xD7EfC0763F70bC2472b591111238c7ed3E75234E` on chain 161901, keyed to the CFO's real phone passkey (deployTx `0xfcb5426a19c7514201f5cb9068e48fafa3e83befd4af13e7c5c41f35eb5b5b2c`). Since 5 Dec 09:11 it is paired with the v3 receiver `0x7efab9c735c28ef63515b50edcee2f54d4292e24`: owner `setPeer` on the L1 [`0xf84a43530526bf74d2adddab5e6d546de7372232b16e6709b2b576a1c3bcfe06`](https://float402.vercel.app/l1/tx/0xf84a43530526bf74d2adddab5e6d546de7372232b16e6709b2b576a1c3bcfe06) (L1 block 11), and the v3 receiver's peer set to it with two approvals on Fuji (software setup and CEO keys; [`0x57de9e0c…4e97`](https://testnet.snowtrace.io/tx/0x57de9e0cf6e7c43e95951f493919bf6ee1ed6644ddd7eee2f997045983be4e97), [`0xa23caba0…a255`](https://testnet.snowtrace.io/tx/0xa23caba0ddced50069893670fc06232e6a341cc00ea98a5a6eaa61d0c9a3a255)). Historical (v2): the CFO's own L1 order, signed with that passkey on a phone and sent without a wallet through our relay (the relayer only pays gas; the governor checks the passkey on chain), [`0x77ec8374103e60d7b173a5a7ea8e29f01e4c6d574bb6c28e6e80ed51b84f79cd`](https://float402.vercel.app/l1/tx/0x77ec8374103e60d7b173a5a7ea8e29f01e4c6d574bb6c28e6e80ed51b84f79cd) (L1 block 10, `PolicyOrderSent` nonce 0, BRAKE the L1-demo agent), was sent while governor #3 was paired with the v2 receiver `0xb3edb595ab6ce1dbe587f91a57d5d2572d7e8e07`. **v3 CFO order (5 Dec 10:00:56):** signed with the same phone passkey and relayed without a wallet, [`0x3b38eb33555ffd835de7e02bf77b4fba6841e1bca5cc0a2923187ea9703eae82`](https://float402.vercel.app/l1/tx/0x3b38eb33555ffd835de7e02bf77b4fba6841e1bca5cc0a2923187ea9703eae82) (L1 block 12, status success, `PolicyOrderSent` nonce 1, ICM message addressed to the v3 receiver; recorded with `l1-cfo --record`, all checks ok). The same phone passkey later approved the v3 treasury's unbrake directly on Fuji C-Chain (section 3.2). |
| **Delivery to C-Chain** | Shown on a local Avalanche network (below). Delivery from our own L1 to Fuji has yet to be shown (ICM from Dispatch, Avalanche's public test L1, was delivered to Fuji on 5 Dec: see "ICM on Fuji" below). Orders are signed and recorded on the managed L1. No signature aggregator reaches the L1's single validator on the Builder Console managed-node service (on 5 Dec at 04:06 a hackathon mentor wrote in the participants' group that this service was failing on its side). Measured: the public signature aggregation API answered HTTP 500 for our L1 every time (4-5 Dec, last 08:22); Ava Labs' `icm-services` aggregator (0.6.1, and 0.5.4 on macOS) signs Fuji C-Chain and Dispatch-to-Fuji messages but reaches 0 of 100 stake on our L1, as on five other single-validator managed L1s created on 4-5 Dec; the managed node's own Warp signature API is disabled (`-32601`). Runs and the relayer's `AGGREGATOR_URL`: `plan/raporlar/L1-ICM.md`. On C-Chain the same freeze is done by the passkey owner; nothing waits on the L1. |
| **Status** | Chain live (RPC answers chain ID 161901). Control-plane contracts built and tested (62 tests, `K7_ControlPlane.t.sol`, mock Teleporter). End-to-end ICM delivery worked on a local Avalanche network. Delivery from our own L1 to Fuji still waits on a signature aggregator that reaches the managed validator. A real L1 order transaction is listed above and `l1Bonus` is `true` in `hackathon.json`. Wallet-less passkey relay is live on float402.vercel.app (`/api/relay/fuji`, `/api/relay/l1`): relayers pay gas only, the approver and governor verify the passkey on chain. |

**Local ICM rehearsal.** The freeze order reached C-Chain end to end on a local Avalanche network running Avalanche CLI 1.9.7 and avalanchego 1.14.0. A software P-256 passkey signed the order on L1 chain `161902`. The governor emitted `PolicyOrderSent` (nonce `0`) and the L1 Teleporter emitted `SendCrossChainMessage`. The real `icm-relayer` 1.7.4 gathered Warp signatures from the L1 validator and submitted the message to the Teleporter on C-Chain `1337`, which emitted `ReceiveCrossChainMessage` and called `Float402ControlReceiver`. The receiver returned `true` for `orderApplied(0)`, and the treasury emitted `AgentBraked` and recorded `brakeCause == 4` (`ControlPlane`). A direct call to the receiver reverted with `NotTeleporter()`.

The L1 order transaction was `0x13bdb0001f893fecb7e23a39d6495e2d77dd0ebc9f9260f8b4a386969435b56a`. The C-Chain delivery transaction was `0x9e4ac039cab530aa0ce197188b9f6eddf0e2a4aadcb67bb68f324769d6d02ab5` (block 168). Both Teleporter events used message ID `0x2002e27d61e0d27cea3cb0cc1bf097345cf954a6f14b0e660e72eb84af24a91b`. The hashes are from a local network and have no public explorer links. The first two runs timed out because the relayer process had exited when its WSL shell closed. [Successful run log](plan/raporlar/F-53-yerel-icm-teslim-output.txt) · [Earlier timeout logs](plan/raporlar/F-53-yerel-icm-output.txt)

**ICM on Fuji: delivered from Dispatch.** On 5 Dec 2026 (15:33-15:36 Istanbul) a passkey-signed `PasskeyPolicyGovernor` `0x04b4b6a230d83fd914859b00bc3d0db53d31064b` on Dispatch (Avalanche's public test L1, chain 779672) sent two policy orders over ICM/Teleporter. The public Dispatch-to-Fuji relayer delivered them to our Fuji `PolicyAdminReceiver` `0x1B9e73edF77CCaE2D7514d6252d8Bf9aE28C20b0` within seconds, and the PolicyRegistry emitted `PolicyOrderApplied` for both: order 0 Fuji tx [`0xa89b83fd…05f9a`](https://testnet.snowtrace.io/tx/0xa89b83fd6d407d161a491b2ffe79ffc94106dd2e6633587ad04183874de05f9a), order 1 Fuji tx [`0x062bc3e1…2338`](https://testnet.snowtrace.io/tx/0x062bc3e1a8d6152de6b4ba6041a0789ba32826ac9a20b521a600070420e72338). The Dispatch order txs are [`0x7d94a4b0…64ac`](https://subnets-test.avax.network/dispatch/tx/0x7d94a4b062feb1fd915e1380cb64994167a0f947144184afcfeaa5b45fe464ac) and [`0x1bf97ff4…5166`](https://subnets-test.avax.network/dispatch/tx/0x1bf97ff4491cdc372f38f35f41f2d25fb6b00422f9730743d559b5c29c665166). This is the first ICM delivery on Fuji in the project (before, only on a local network). These orders came from Dispatch, not from our own control-plane L1 (161901): our own L1 to Fuji delivery is not yet shown (managed validator, above). The Fuji receiver is now peered to the Dispatch governor; the rollback that restores the L1 peer is in `plan/raporlar/F-57.md` step 8. Evidence: `plan/raporlar/F-57-canli.md`.

To reproduce on the running local Avalanche CLI network, run `avalanche interchain relayer start --local` in a WSL shell and keep that shell open throughout the rehearsal. The relayer stops when the shell closes. In a separate shell, install x402 dependencies with `npm ci` in `x402/` and set `F402_LOCAL_PRIVATE_KEY` to the published avalanche-cli `ewoq` test key. From the repo root run `node scripts/f53-local-icm.mjs`. The runner generates throwaway software P-256 keys and uses RPCs on `127.0.0.1`.

#### Account abstraction (AA) and ERC-4337

What we have today works like account abstraction: the CFO signs an L1 order with a phone passkey (P-256), the governor verifies that signature on chain with the P-256 precompile at `0x100` (active on our L1; measured with `eth_call` on 5 Dec 2026), the user holds no wallet and no gas token (our allow-listed relayer pays the gas), and replay is blocked by a nonce plus a chain ID and governor address bound into the signed challenge.

The live CFO flow (governor #3) is **not ERC-4337**: no `IAccount` / `UserOperation` interface and no EntryPoint (the governor has its own `submit(target, data, auth)`); not a general-purpose account (policy orders only); no paymaster (the relayer pays from its own balance, no on-chain accounting); gas fields are not signed; no counterfactual account address.

Measured on the L1 on 5 Dec 2026 (read-only calls to the managed RPC):
- The P-256 precompile `0x100` is active (valid vector returns 1, invalid returns empty).
- `debug_traceCall` and the other `debug_*` methods are disabled, so a standard ERC-4337 bundler could not apply its ERC-7562 validation rules; `eth_call` with state override works.
- EIP-7702 is not active (an `authorizationList` is ignored, no `pragueTime` in the chain config); Avalanche's ACP-209 is still "Proposed".
- Before our deployment below, no EntryPoint (v0.6 to v0.9) was on the L1, and the canonical CREATE2 deployer is missing, so the canonical addresses are not reachable.
- The contract-deployer allow-list checks `tx.origin`: a bundler creating accounts through `initCode` would need the deployer role, or the account is created beforehand.
- The FeeManager precompile is not enabled at genesis and the managed node allows no network upgrade to add it; not needed: the deployer is NativeMinter admin and the minimum base fee is 1 gwei.

**ERC-4337 on our L1 (demo, 5 Dec 2026).** We deployed the unmodified EntryPoint v0.7 (eth-infinitism v0.7.0) at `0x91fe9d67045abed0d9de8f999c1128e09bfe3fbd`. It is not at the canonical `0x0000000071727De2…` address because the L1 has no CREATE2 deployer. Next to it run a small P-256 account `0xce3af65cce2014c7dc94b0a2e0e0d317aace8f23`, which checks a WebAuthn-shaped signature over the `userOpHash` with the `0x100` precompile, and a paymaster `0xe9a00df8f5dc957a74b63d03dce9f6a3658177c1` that sponsors only that account. A script of ours is the bundler (`scripts/l1-aa-demo.mjs`): it simulates with `eth_call`, then our allow-listed L1 relayer calls `handleOps`, in [`0x311aba9f…e063`](https://float402.vercel.app/l1/tx/0x311aba9f8ba0f617959df4bd89df013be7e6c19fb9b94807749c548add6ae063) and [`0x86ca6463…38d3`](https://float402.vercel.app/l1/tx/0x86ca64630c8e1644adc731401df6ad277649466a27d74f6f9ded70eb5db438d3). Each `UserOperationEvent` shows `success`, with our paymaster paying the gas (0.000201 and 0.000138 PVLT). The account holds 0 PVLT and is not on the transaction allow-list, yet it wrote two audit notes to `PolicyNoteLog` `0x66d8f786d876dd7924cbf6b766aa41924da48061`. Deploy transactions: EntryPoint `0x5bea39d0…c206`, PolicyNoteLog `0x45b9495f…f4b9`, account `0x6ff78870…5e14`, paymaster `0x6c7dd049…ba54` (full hashes in `contracts/deployments/161901-aa.json` and `hackathon.json`). Tests: 15 in `contracts/test/aa/A1_P256PasskeyAccount.t.sol` against the real EntryPoint v0.7 (wrong key, changed gas or call data, replay, unsponsored account, cost cap). Limits: the key is a software P-256 key held by a script, not the CFO's phone. The bundler is ours and applies no ERC-7562 rules (`debug_traceCall` is disabled on the RPC). The account and the paymaster are unaudited demo code. The live CFO flow (governor #3) is unchanged and is still not ERC-4337. Report: `plan/raporlar/F-37.md`.

## 4. Built at the event

- **First commit of the project:** 4 Dec 2026, 12:42 Istanbul (UTC+3), commit `6d5cda6`; everything before it is the unmodified template. The first hours produced a LienLink prototype (still in the repo, not part of the product); ProofVault was chosen at 16:59 on 4 Dec; Float402 was built on top of it from about 23:55 the same night (decision recorded in the team log).
- **Open-source libraries / starter kits:** [Morpho Blue](https://github.com/morpho-org/morpho-blue) (BUSL-1.1, unmodified, testnet use); [OpenZeppelin Contracts 5](https://github.com/OpenZeppelin/openzeppelin-contracts) (ERC-4626, ERC-721, P256, TimelockController, ReentrancyGuard); [forge-std](https://github.com/foundry-rs/forge-std); [viem](https://viem.sh); Next.js (`create-next-app`); [eth-infinitism account-abstraction v0.7.0](https://github.com/eth-infinitism/account-abstraction) (EntryPoint, BaseAccount, BasePaymaster; GPL-3.0, vendored unmodified for the L1 ERC-4337 demo).
- **How you used AI:** Claude Code acted as lead engineer: it wrote the shared catalog and interfaces, split the work into task cards and wrote every test first (often with a draft implementation and mutation runs as evidence); Claude sub-agents, Codex, Mistral and Gemini (Antigravity) each implemented one card in its own git worktree, and a card was merged only after its tests passed unchanged and its report was checked. A GPT model reviewed the product and the risk model independently. Every deployment and on-chain transaction is approved by the human owner.

---

## 5. Problem

**Agents can spend, but nothing outside the model enforces the rules.** AI agents now call paid APIs, data feeds and models on their own. Payment rails were built for people: a company card cannot be split into per-agent budgets with an hourly speed limit and an approved-vendor list, and a rule written in the prompt is not a control. A looping or compromised agent shows up on the invoice at the end of the month.

**Per-call amounts are too small for per-payment fees.** An API call worth a fraction of a cent cannot carry a fixed card or transaction fee.

**Vendors finance the gap.** A vendor that sells on terms delivers today and is paid at the end of the period; meanwhile the company's cash that will pay it sits idle and earns nothing.

**Everyday scenarios**

| Situation | Without Float402 | With Float402 | Where to see it |
|---|---|---|---|
| A support agent loops on a translation API at 3 a.m. | The team sees the extra charges on the next bill. | When an attempted payment exceeds the hourly bucket, the contract refuses it and brakes the agent in the same transaction. Lifting the brake needs one registered admin key. | [Section 3.2](#32-transactions-the-demo-shows), runaway and `AgentBraked` |
| An agent's key is stolen. | A stolen key can rack up charges wherever it is accepted. | The thief can spend only within that agent's hourly and daily buckets at approved vendors. Withdrawing company funds needs two approvals, including at least one device passkey on Fuji. | [Section 8.1](#81-security-and-risks), agent and admin key risks |
| A three-person API company sells on 30-day terms. | It waits 30 days to get paid. | It sells the receivable to the pool and is paid the same minute. Pool investors earn from the discount on collection, a step run only in the local rehearsal. | [Section 3.2](#32-transactions-the-demo-shows), early payment (30-minute terms in the demo) |
| An image-generation vendor runs a costly job. | It pays for the work before it knows whether the charge is covered. | It waits for a confirmed reservation before starting the job. The reserved amount is held for that vendor while the reservation is active. | [Section 6](#6-solution), step 2 |
| USDC loses its peg. | Payments can continue in a token worth less than expected. | The price gate automatically pauses new payments when its feed shows USDC outside the allowed range. Anyone can trigger the pause. | [Section 8.1](#81-security-and-risks), oracle and depeg risk |
| An investor wants yield from real business activity. | The investor has to find and finance invoices separately. | Investors deposit USDC and earn from receivable discounts when collected (collection ran only in the local rehearsal). Pool rule changes wait in a public timelock, giving investors time to withdraw available cash. | [Section 8.1](#81-security-and-risks), pool rules and withdrawal limits |
| The CFO is away from the office. | The team waits for the CFO to approve the spending change. | The CFO uses a phone passkey to sign a brake or lower-limit order, recorded on our managed L1. The ICM delivery path was demonstrated on a local Avalanche network. Fuji delivery still waits on a signature aggregator for the managed validator. | [Section 3.3](#33-own-avalanche-l1), CFO phone passkey and delivery status |

## 6. Solution

Float402 works like the four steps of a card network, with every rule in a contract:

| Step | Card network | Float402 | Code |
|---|---|---|---|
| **1. Issue** | A corporate card with a limit per employee | The company funds `Float402Treasury`. Each agent gets `dailyLimit`, `hourlyLimit`, `perReceiptMax` and an allow-list of vendors. Money sits in a cash drawer (sized to the agents' daily limits) and the rest in ProofVault, where it keeps earning; it is the collateral behind every promise the treasury makes. | `Float402Treasury.setAgent`, `sweep`, `refill`, `rebalance` |
| **2. Authorize + brake** | Authorization and the fraud stop | x402: the vendor proxy answers `402 Payment Required`, the agent signs an EIP-712 **cumulative** receipt, and the proxy reads the on-chain `available(agent, vendor)` before serving. A vendor can ask in its 402 for a **reservation** (signed by the agent with its first receipt) and serves only after `reserve` is mined, which debits the agent's buckets and holds the amount for that vendor (at most 1 hour). Redemption runs fixed checks (signature, deadline, agent active, vendor allowed, increment, per-receipt cap), pays from the vendor's live hold first, and runs only the excess through price gate, brake, daily and hourly bucket; if the hourly bucket is short, nothing is paid and the agent is **braked in the same transaction** (`AgentBraked`, cause Velocity), the receipt stays valid. Unbrake is operational and needs one registered admin key. | `IFloat402Treasury.redeem` NatSpec, `IFloat402Reservation`, `x402/src/proxy.ts`, `x402/src/vendor.ts` |
| **3. Settle + early payment** | End-of-day clearing; a bank pays the merchant early | The vendor redeems only the latest cumulative receipt: **one transaction per batch**. A pay-now vendor is paid from the cash drawer (into its own Float402 treasury). A term vendor gets an **ERC-721 receivable**; the amount becomes `encumbered` (promised) and cannot be withdrawn by the company. The vendor can sell it to `Float402ReceivablePool` (ERC-4626) and is paid now: `advance = entitled − discount`, with `entitled` = amount minus the holdback (10% in the demo, the payer's dispute ceiling) and `discount = (base 8% + vendor risk premium) × days / 365`. At the due date anyone calls `settle`; the money goes to whoever holds the token, and the treasury writes payment-backed feedback to ERC-8004. | `Float402Receivables`, `Float402ReceivablePool.quote/sell/collect`, `Float402Treasury.settle/dispute` |
| **4. Cost** | Interchange fees | One redemption pays for a whole batch: **under $0.0001 per call** when 100 calls share one full transaction (the local rehearsal's first batch redemption: 205,581 gas including base gas and calldata, about $0.009 at C-Chain mainnet prices measured 4 Dec 2026, 20:48 UTC: gas price 7.5 nAVAX, AVAX 5.8816 USD from Chainlink). Redeem-only figure, shown on the panel's cost page: median `redeem` execution 99,877 gas (forge gas report, 3,546 calls), about $0.0044 per redemption, $0.000044 per call. | `web/src/lib/float402/cost.ts`, `plan/raporlar/F-08-prova.md` |

**Collateral-backed, not unsecured.** The company's treasury balance (cash + ProofVault shares) is the collateral. A receivable or a reservation can only be created while it fits inside the treasury's free assets, a pay-now payment cannot spend money that backs receivables or another vendor's hold (`ExceedsFree`), and minting a receivable, placing a reservation, every `sweep` into ProofVault and every `ownerWithdraw` must leave the vault part of the collateral at 110% of what cash does not cover (`MIN_VAULT_COVERAGE_BPS = 11_000`, promised = receivables + holds; otherwise `CollateralBuffer`). The 110% check at mint and at reserve is new in v3; v2 checked free assets only at mint. The pool's LP risk is therefore collateral risk, not open credit risk on the company.

**What makes it different (checked on the competitors' own pages, 5 Dec 2026):** spending limits for agents exist elsewhere: Nevermined (daily, monthly and per-call caps in its router), Fireblocks (per-transaction and velocity caps in its policy engine, with x402), Circle Agent Wallets (per-transaction to monthly transfer caps, Avalanche supported) and Cobo (rolling-window caps with MPC signing). Their pages describe enforcement in the provider's policy engine or router; Coinbase Spend Permissions enforces an allowance in a smart contract. None of these pages shows, in one system, per-agent hourly and daily buckets with an on-chain brake, receivables that a vendor can sell into an LP pool, and the backing money earning yield as collateral. That combination is Float402: programmable working capital for agent commerce. Details and links: section 15.

**Business model:** vendors pay a 0.3% settlement fee (cap 1%, live on Fuji); the receivable pool pays 10% of its realized discount profit (cap 20%, changed only through the timelock); a control-panel subscription for finance teams is planned. Revenue table: section 13.

## 7. Demo

**Try it (no wallet, about 2 minutes, live Fuji data; `?lang=en` forces English):**
1. Open [/panel](https://float402.vercel.app/panel): the treasury's collateral (in ProofVault and in the cash drawer), the agent card with its daily and hourly limit, and the on-chain audit log; every row links to Snowtrace. Click "brake lifted" (`0x8a4b…db5e`): the one-approval unbrake. "Receivable #1 sold to the pool" is `0x2d41…c78c`.
2. Open [/panel/payments](https://float402.vercel.app/panel/payments): the payment stream with the "Over the hourly limit, braked" row and the brake transaction `0xd9ef…3dba` (`AgentBraked`).
3. Open [/panel/vendor](https://float402.vercel.app/panel/vendor): the pay-now vendor collects in 1 transaction (`0x2c78…8d31`), receivables #1 and #2 settled with their ERC-8004 entry (`0x4c46…3084`, `0x911d…a527`), and the pool owned by a timelock with a 120 s delay.
4. Open [/panel/passkey](https://float402.vercel.app/panel/passkey) to see the three on-chain keys, the operational threshold of 1, the critical threshold of 2 and the executed approvals. Then open [/panel/cost](https://float402.vercel.app/panel/cost) for the redeem-only cost per call.
5. Open [/l1/tx/0x3b38…ae82](https://float402.vercel.app/l1/tx/0x3b38eb33555ffd835de7e02bf77b4fba6841e1bca5cc0a2923187ea9703eae82): the CFO's passkey-signed order recorded on our L1 (status Success, block 12, ICM message addressed to the v3 receiver) and a curl command that checks it on the L1's RPC without our site.

The video and the live panel follow the four steps (routes of the web app):

1. **Issue** (`/` then `/panel`): the treasury with its money in ProofVault, the collateral view (promised to receivables, vault coverage), the agents with their buckets.
2. **Authorize + brake** (`/panel/payments`, `/panel/passkey`): paid calls stream in (402 → signed receipt → 200); the runaway agent is refused before service, then braked on chain; one approval unbrakes it (the software setup key in the scripted run). A vendor that asks for a reservation serves only after the hold is on chain; the treasury audit log on `/panel` shows `Reserved`, `ReservationUsed` and `ReservationReleased`.
3. **Settle + early payment** (`/panel/vendor`): one redemption transaction for the batch; the term vendor sells its receivable to the pool and is paid now; the pool's owner is a timelock, so any change waits in public and LPs can exit first.
4. **Cost** (`/panel/cost`): the measured cost per redemption and per call; the L1 control-plane plate.

The whole flow, including the timelock change and maturity with the pool's `collect`, also runs on a local node with `bash scripts/f402-rehearse-local.sh` (`plan/raporlar/F-08-prova.md`; latest run on the v3 deploy script: `plan/raporlar/F-27-prova-local-output.txt`, "LOCAL REHEARSAL PASSED").

## 8. Architecture

```mermaid
flowchart LR
    subgraph OFF["Off chain"]
        AG["AI agent<br/>signs cumulative receipts"]
        VP["x402 vendor proxy<br/>402, verify, reserve, batch redeem"]
        UP["Vendor API<br/>One live Boundless round settled on Fuji (section 3.2)<br/>Local stub for website and scripted demo"]
        KP["Keeper (Python)<br/>sweep, refill, rebalance, settle,<br/>release expired holds"]
        UI["Web panel (Next.js)<br/>passkey approvals"]
    end
    subgraph C["Avalanche C-Chain (Fuji)"]
        PA["PasskeyApprover<br/>M-of-N passkeys, P-256 precompile"]
        T["Float402Treasury<br/>buckets, brake, price gate, 110% rule"]
        RC["Float402Receivables<br/>ERC-721"]
        POOL["Float402ReceivablePool<br/>ERC-4626 LPs"]
        TL["TimelockController<br/>owner of the pool"]
        PV["ProofVault<br/>ERC-4626 on Morpho Blue"]
        REP["ERC-8004 Reputation"]
        CR["Float402ControlReceiver<br/>tighten-only"]
        FEED["Chainlink USDC/USD"]
    end
    subgraph L1["Own L1 (chain 161901)"]
        GOV["PasskeyPolicyGovernor<br/>passkey-signed orders"]
    end
    AG -->|"HTTP + receipt"| VP
    VP -->|"paid call"| UP
    VP -->|"available(), reserve, redeem(latest), release"| T
    UI -->|"execute(passkey)"| PA
    PA -->|"owner"| T
    PA -->|"proposer"| TL
    TL -->|"owner, delayed"| POOL
    T -->|"mints"| RC
    RC -->|"sold by vendor"| POOL
    T <-->|"sweep / refill / rebalance"| PV
    POOL -->|"idle cash"| PV
    T -->|"feedback"| REP
    T -->|"price gate"| FEED
    KP --> T
    GOV -.->|"ICM: brake, lower, revoke, record"| CR
    CR --> T
```

**Components**

| Component | Responsibility | Tech |
|---|---|---|
| `Float402Treasury` | Agent configs and two token buckets per agent, EIP-712 receipt redemption, per (agent, vendor) reservations (`reserve` / `release`, at most 1 hour; pay-now holds stay in cash), brake (sentinel, owner, control plane), price gate, cash drawer vs ProofVault (`sweep`, `refill`, permissionless `rebalance`), receivables issuance, `settle`, `dispute`, ERC-8004 feedback, control-plane hooks | Solidity, OpenZeppelin |
| `Float402Receivables` | ERC-721 per term receivable (amount, due date, holdback) | Solidity, OpenZeppelin ERC-721 |
| `Float402ReceivablePool` | LP deposits (ERC-4626), `quote`/`sell`/`collect`, risk premium from the vendor's payment history, NAV written down pro rata when a payer is underwater, at most 50 open positions, per-treasury exposure cap | Solidity, OpenZeppelin ERC-4626 |
| `PasskeyApprover` | Owner of the treasury: up to 5 passkeys, two thresholds, approvals accumulate on chain, critical by default, recovery by the other keys | Solidity, WebAuthn, P-256 |
| `TimelockController` | Owner of the pool: every LP-risk change is scheduled in public and waits for the delay | OpenZeppelin |
| `Float402ControlReceiver` | ICM receiver for L1 orders; checks Teleporter, source chain and sender; unordered replay protection | Solidity, Teleporter |
| `x402/` | Agent client (402 → sign receipt → retry), vendor verifier, vendor proxy for OpenAI-compatible APIs with an optional session reservation (`PROXY_RESERVATION_AMOUNT`: reserve on chain before serving, redeem from the hold, release the rest), demo driver | TypeScript, viem |
| `keeper/float402_keeper.py` | Brake on a rule-confirmed spike, rebalance, settle due receivables, release expired reservations, keep the cash drawer in its band (the sweep keeps reserved pay-now cash and counts holds in the 110% rule; dry run by default) | Python stdlib + Foundry `cast` |
| ProofVault stack | Yield and collateral layer (below) | Solidity, Morpho Blue |
| `web/` | Landing page and panel (treasury, payments and brake, vendor and pool, cost, passkey approvals); reads Fuji live; English by default with an EN/TR toggle (`?lang=tr`); wallet-less passkey relay API (`/api/relay/fuji`, `/api/relay/l1`: relayers pay gas only, the passkey is verified on chain) | Next.js 15, viem |

**ProofVault, the yield and collateral layer (built earlier in the hackathon).** An ERC-4626 USDC vault for institutions: the investment policy (reserve floor, per-market caps, stress budget, approved markets) lives in `PolicyRegistry`; every allocation into Morpho Blue is checked at the moment it happens, caps shrink with live utilization, a price gate compares each market's oracle with an independent feed, and anyone can `poke` the circuit breaker to pause a market and pull funds back to the reserve. Withdrawals are reserve-first. In Float402 the treasury's and the pool's idle money sit in ProofVault, so the collateral keeps earning under a policy that is itself enforced on chain. Tests: 216 (section 11).

**Design decisions:**
1. *Rules where the money is.* Every limit is checked inside `redeem`; a vendor proxy, a keeper or an AI can only make things safer (refuse, brake), never pay more.
2. *Cumulative receipts.* One signature per call, one transaction per batch; a replayed or older receipt pays nothing.
3. *Brake instead of revert.* A velocity breach records the brake and returns without reverting, so the evidence stays on chain and the receipt stays valid for after the review.
4. *Two classes of admin action.* Unbrake needs one registered admin key. A limit change (`setAgent`), a settlement fee or term unit change, money movement by an admin, and key changes need two approvals. On Fuji at least one comes from a device passkey. The v3 approver also holds the treasury's `protocol` role.
5. *The L1 can only tighten.* Loosening and money stay on C-Chain; an L1 outage cannot freeze the business.

### 8.1 Security and risks

Critical admin actions on Fuji need two of three keys. Only one registered key is software, so at least one device passkey must approve. A stolen agent key can spend only within its own buckets at allowed vendors. The pool's rules change through a public timelock that LPs can exit before. Deposits into and owner withdrawals from ProofVault, new receivables and new reservations must keep the collateral at 110% of what it backs and fit inside free assets. If the treasury cannot pay, the loss is written down pro rata for all LPs and nobody can exit first at the old price. No external audit (hackathon prototype).

| Risk | Applies? | How it is handled | Test |
|---|---|---|---|
| Runaway or compromised agent | Yes | Two token buckets (hourly and daily) that refill continuously, so there is no 2× burst at a clock boundary; the hourly breach brakes the agent in the same transaction; a stolen agent key cannot pay itself or change rules | `test_crisis_rogueAgent_lossBoundedByHourlyCap_thenBraked`, `test_crisis_rogueAgent_boundaryStraddle_noDoubleBurst`, `testFuzz_slidingWindow_neverMoreThanBucketPlusRefill`, `test_crisis_stolenAgentKey_cannotPayItself_cannotChangeRules_sentinelStopsIt` |
| Admin key theft or loss | Yes | `PasskeyApprover` needs two approvals for critical actions. The CEO's tablet and the software backup can replace a lost CFO phone key. A single software backup key can approve `unbrake`, the only operational action. Two compromised keys can move free assets. | `test_stolenKey_cannotDoAnythingCriticalAlone`, `test_recovery_lostKeyIsReplacedByTheOtherTwo`, `test_recovery_oneSurvivorAlone_cannot`, `test_twoCompromisedKeys_canStillDrainFreeAssets_documentedLimit` |
| Pool owner abuse | Yes | Pool owner is an OpenZeppelin `TimelockController`. Scheduling and cancelling require two admin approvals. Every LP-risk change (new treasury, parameters, operator, ownership) waits for the delay in public. LPs can redeem between schedule and execute. | `test_everyLpRiskChange_isBehindTheDelay`, `test_fakeTreasury_isNotAllowedUntilTheDelayEnds`, `test_lp_canRedeemEverything_betweenScheduleAndExecute` |
| Collateral loss in ProofVault | Yes | 110% coverage rule on `sweep`, `ownerWithdraw` and, since v3, on every new receivable and `reserve` (`CollateralBuffer`); permissionless `rebalance` restores it after a loss; beyond that the pool NAV is written down pro rata (same price for every LP, no first-exit advantage, new LPs buy at the written-down price) | `test_coverageAtMint_reverts_whenVaultCollateralUnder110`, `test_coverageAtReserve_reverts_whenVaultCollateralUnder110`, `test_k2_rebalance_after5pctLoss_pullsExactAmount_restoresCoverage`, `test_k2_pool_noFirstExitAdvantage_samePricePerShareForBothLPs`, `test_k2_pool_exitOrderDoesNotMatter_snapshotBothOrders`, `test_crisis_treasuryInsolvent_poolNavWrittenDown_collectReverts` |
| Promised money spent twice | Yes | `encumbered` tracks every live receivable and `reservedTotal` every live hold; pay-now redemptions, other vendors and owner withdrawals cannot touch them (pay-now holds stay in cash); `available()` never promises more than a redemption can pay | `test_crisis_FINDING_cashVendorPayment_mustNotSpendCashThatBacksReceivables` (fixed in K-01, pinned), `test_k2_available_equalsWhatARedeemCanActuallyPay_andOneMoreReverts`, `invariant_K2_treasuryCashPlusVaultCoversEncumbered`, `test_race_payNow_secondVendorFails_reservedVendorPaid`, `invariant_F23_cashCoversPayNowHolds`, `invariant_F23_liveHoldsAlwaysRedeemable` |
| Reservations misused | Yes | A hold is signed by the agent (EIP-712, one nonce each), at most 1 hour, one per (agent, vendor); `reserve` debits the agent's buckets (over the hourly bucket it reverts, nothing served) and `release` does not refund them, so holds never bypass budgets; a vendor cannot farm reservations to burn the agent's budget because the client signs a new one only after the last is spent or near expiry | `invariant_F23_holdsNeverBypassBudgets`, `test_reserve_overHourly_revertsWithoutBrake`, `test_reserve_nonceReplay_rejected`, `test_release_byVendor_anyTime_noBucketRefund`, x402 `client: re-sends the same reservation while it covers; a new one after its amount is spent or near expiry` |
| Illiquid vault / bank run on the pool | Yes | Pool liquidity is capped by what ProofVault can really pay (`maxWithdraw`); redemptions revert cleanly instead of over-promising; pending vendor refunds are never withdrawable | `test_crisis_FINDING_poolVaultIlliquid_maxRedeemMustReflectRealLiquidity` (fixed in K-01, pinned), `test_crisis_lpBankRun_redeemLimitedToLiquidCash_noOneGetsMoreThanTheirShare` |
| Disputes | Yes | The payer can dispute up to the holdback before the due date; the holdback absorbs it before LPs; the vendor's risk premium rises | `test_crisis_dispute_upToHoldback_ok_beyondHoldback_reverts`, `test_crisis_vaultLoss_holdbackProtectsLPs_fromDisputes_notFromVaultLoss` |
| Receipt replay, cross-chain, malleability | Yes | EIP-712 domain with chain and treasury; cumulative amounts; high-s and expired signatures rejected | `test_crisis_receiptReplay_lowerAndOutOfOrder_neverPaysTwice`, `test_crisis_receipt_forOtherTreasuryOrChain_rejected`, `test_crisis_receipt_tampered_expired_wrongSigner_highS_rejected` |
| Oracle / depeg | Yes | Price gate on Chainlink USDC/USD: deviation, stale, broken, negative or future data pauses payments (fail-closed); anyone can trigger the pause, only the owner resumes and only when the feed is healthy. Wired on Fuji since 5 Dec 2026 (200 bps, 26 h): on v2 by two passkey approvals, on v3 by the deploy itself | `test_crisis_priceFeed_stale_broken_negative_allFailClosed`, `test_crisis_pricePause_stickyUntilOwnerResumes_anyonePokes` |
| Reentrancy | Yes | `nonReentrant` on every money path of treasury and pool, including pool `deposit`/`mint` since v3; `collect` settles before it removes the position, so the pool NAV is exact during the settlement callback (finding C12, closed in v3); hostile-token tests | `test_crisis_reentrancy_redeem_hostileTokenCannotDoublePay`, `test_crisis_reentrancy_pool_redeemCannotReenterRedeemOrWithdraw`, `test_C12_realTreasury_navIsExactWhileCollectSettles`, `test_C12_realTreasury_depositInsideCollectIsLocked`, `test_C12_callOutFirstTreasury_noSharesBelowNav` |
| First-depositor / share inflation | Yes | OpenZeppelin virtual shares plus a dead-share seed deposit at deploy | `test_crisis_inflationDonation_attackIsUnprofitable` |
| Control plane abuse | Yes | The L1 receiver can only brake, lower, revoke one pair or record; it cannot unbrake or move money; wrong source chain, sender or target is rejected | `test_unbrake_isOwnerOnly_controlPlaneCannotLiftABrake`, `testFuzz_property_noControlSequenceCanIncreaseSpendableOrMoveMoney`, `test_reject_wrongSourceChain` |
| Keeper and sentinel powers | Yes | One-way doors: they can brake, sweep within the rule, refill and settle, never loosen a setting or take money | `test_crisis_sentinelAndKeeper_oneWayDoor_cannotLoosenAnything` |
| Upgrades | No | No proxies; a fix needs a redeploy | — |

**Invariants** (random call sequences, `K2_Invariants.t.sol`): cash + vault covers encumbered, encumbered equals live receivables, spend never exceeds budgets, pool total assets equals its parts, pool share price never below par, no token created or lost, only registered admin keys can approve changes to admin state. Reservations (`K9_ReservationInvariants.t.sol`): `reservedTotal` equals the live holds, committed money (receivables + holds) stays covered, cash covers pay-now holds, a live hold is always redeemable, holds never bypass the budgets.

**Static analysis:** Slither 0.11.6 on the Float402 contracts, re-run on 5 Dec at commit 5f6b18c (v3, with vendor reservations): 0 high, 25 medium, 0 real after manual triage of every finding (zero-initialised accumulators and flags, ignored ERC-4626 return values where the next transfer reverts on shortfall, `== 0` sentinels, one exact division, and the pool `collect` settle-first ordering that sits behind the pool-wide `nonReentrant` lock); low findings are owner-only configuration or events after external calls. Triage tables: `plan/raporlar/F-31-slither-v3.md` (v3), `plan/raporlar/F-22-slither.md` (v2). Not an audit.

**Known limits:** a vendor that asks for a reservation serves only after the hold is on chain (`reserve`, 1 h max, per (agent, vendor)); vendors that do not ask still share free money as before, bounded by their redeem threshold and the agent's buckets; a released hold does not refund the agent's buckets; an LP's share of open receivables cannot be withdrawn during a timelock delay (liquidity is cash only, terms up to 90 days); restrictive emergency changes to the pool also wait for the delay; the risk premium trusts the treasury's vendor statistics.

## 9. Tech stack

| Layer | Technology | Why this choice |
|---|---|---|
| Contracts | Solidity 0.8.x, Foundry, OpenZeppelin 5 | Fast tests and fuzzing; audited ERC-4626, ERC-721, P256 and timelock bases |
| Payments | x402 v2 with our `float402` scheme (EIP-712 cumulative receipts) | Standard 402 handshake; the treasury, not an intermediary, is the trust anchor |
| Admin keys | WebAuthn passkeys, P-256 precompile | CFO phone and CEO tablet passkeys, plus a software P-256 recovery key, verified on Avalanche |
| Lending / yield | ProofVault on Morpho Blue | Idle collateral earns under an on-chain investment policy |
| Frontend | Next.js 15, viem, Vercel | Reads the chain directly; mock data exists only in `npm run dev` with `?mock=1` |
| Backend / indexing | None for reads; the panel reads contract state and events | Everything the panel shows is on chain (or the vendor proxy's receipt feed) |
| Oracles / data | Chainlink USDC/USD (price gate); Morpho market oracles in ProofVault | Payments stop if the dollar peg data is wrong |
| AI / ML | Jev advisor in the keeper (advisory only; braking needs the on-chain rule) | An AI can only make the system safer |
| Blockchain | Avalanche Fuji C-Chain; own L1 as the control plane | See section 2 |

## 10. AI and agents

**The customers are AI agents.** Each agent holds a normal secp256k1 key that can only sign receipts for its own budget; `x402/src/client.ts` wraps `fetch` so an agent pays a 402 automatically and keeps its cumulative counter in step with the vendor.

**Jev (keeper advisor).** The keeper reads the buckets (`hourlyAvailable`, `dailyAvailable`) and flags a spike when at least 20% of the hourly bucket is used and that use is at least 80% of what the daily bucket has used (a fresh burst). Only then does it ask the Jev model, and it brakes only when the rule and the advisor agree. The model holds no key; the keeper's sentinel key can only brake, never loosen a setting or move money. The hard stop does not depend on either: the contract brakes on its own when the hourly bucket is short. The keeper's default is a dry run; sending needs `--send`.

## 11. Getting started

**Prerequisites:** Node.js 22+ (24 for `--experimental-strip-types`), Foundry, Git, Python 3.11+; Fuji test AVAX from https://build.avax.network/console/primary-network/faucet and test USDC from https://hackathon.4visiontalks.com/test#faucet.

```bash
git clone --recursive https://github.com/Angel-Dev-Studio/defi-hackathon-2026.git
cd defi-hackathon-2026
cp .env.example .env                                  # your own Fuji-only keys
(cd contracts && forge build && forge test)           # 781 tests
(cd x402 && npm ci && npm test)                       # 41 tests
python -I -B -m unittest discover -s keeper/tests     # 74 tests
(cd web && npm ci && npm test)                        # 126 tests
(cd relayer && npm ci && npm test)                    # 4 tests
bash scripts/f402-rehearse-local.sh                   # fresh anvil: deploy, 31 on-chain checks, the whole demo incl. reservation and maturity
(cd web && npm run dev)                               # http://localhost:3000 (add ?mock=1 for the labeled mock dataset)
```

Fuji deployment and the live demo follow the runbook `plan/kartlar/F-08.md` (deploy script, on-chain checks, driver phases, then `node scripts/build-manifest.mjs`).

**Environment variables** (dummy values in `.env.example`; deploy-script parameters in `plan/kartlar/F-08.md`):

| Variable | Required | What it is for |
|---|---|---|
| `FUJI_RPC_URL`, `RPC_URL` | Yes | Fuji C-Chain RPC endpoint |
| `PRIVATE_KEY` | Only to deploy | Fuji-only deployer |
| `F402_LOCAL_PRIVATE_KEY` | Local ICM rehearsal only | Published Avalanche CLI `ewoq` test key for `127.0.0.1` |
| `FLOAT402_TREASURY`, `FLOAT402_ASSET`, `FLOAT402_CHAIN_ID`, `FLOAT402_FROM_BLOCK` | For `keeper/` | Treasury, USDC, chain and first block to scan |
| `PROXY_UPSTREAM_BASE_URL`, `PROXY_UPSTREAM_API_KEY`, `PROXY_PRICE`, `PROXY_VENDOR_PRIVATE_KEY`, `PROXY_PORT`, `PROXY_REDEEM_EVERY`, `PROXY_REDEEM_MAX_AGE_SECONDS` | For the vendor proxy | Upstream API, price per call, vendor key (pays redeem gas), batch thresholds |
| `PROXY_RESERVATION_AMOUNT`, `PROXY_RESERVATION_TTL_SECONDS` | Optional | Session reservation the proxy asks for in its 402 (USDC units, seconds; needs a v3 treasury); unset = no reservation |
| `BOUNDLESS_BASE_URL`, `BOUNDLESS_API_KEY`, `BOUNDLESS_MODEL` | Optional | Jev advisor model for the keeper and the upstream model for `x402/demo/real-round.ts` |
| `L1_RPC_URL` | For L1 orders | RPC of the control-plane L1 |

**Tests (measured 5 Dec 2026; the contracts on the build that is deployed as the Fuji v3 stack):**

| Suite | Command | Result |
|---|---|---|
| Contracts, all | `cd contracts && forge test` | 781 passed, 0 failed (39 suites) |
| of which Float402 | `forge test --match-path "test/float402/*"` | 519 in 22 suites (the 474 of v2 unchanged; v3 adds `K9_Reservation*` 39: reservations and their 5 invariants, `K10_PoolCollectReentrancy` 5: finding C12, `K11_ReservationVector` 1: the TypeScript/Solidity digest vector) |
| of which ProofVault | `forge test --match-path "test/proofvault/*"` | 216 |
| of which the early LienLink prototype | (rest) | 31 |
| Keeper | `python -I -B -m unittest discover -s keeper/tests` | 74 |
| x402 | `cd x402 && npm test` | 41 |
| Web | `cd web && npm test` | 126 |
| Relayer | `cd relayer && npm test` | 4 |

## 12. Project structure

```text
.
├── contracts/
│   ├── src/float402/     Float402Treasury, Float402Receivables, Float402ReceivablePool, PasskeyApprover, Float402ControlReceiver, interfaces
│   ├── src/proofvault/   ProofVault, PolicyRegistry, RiskEngine, CircuitBreaker, MorphoMarketAdapter, ProofVaultLens, JevSentinel, L1 governor
│   ├── src/icm/          IcmPeer (Teleporter base)
│   ├── test/float402/    F1–F5 unit tests, K1 crisis, K2 invariants, K3 collateral, K4 multi-passkey, K5 timelock, K6 token bucket, K7 control plane, K8 revenue, K9 reservations, K10 pool collect reentrancy, K11 reservation vector
│   ├── test/proofvault/  vault-stack tests
│   ├── script/           DeployFloat402, DeployProofVault, DemoProofVault
│   └── deployments/      Fuji addresses
├── x402/                 agent client, vendor verifier and proxy, demo driver
├── keeper/               float402_keeper.py, jev_keeper.py and tests
├── web/                  Next.js landing page and panel
├── relayer/              ICM relay and L1 passkey-order scripts
├── scripts/              build-manifest, check-submission, rehearsal and deployment helpers
├── plan/                 shared catalog, task cards and agent reports (how the AI team built it)
└── hackathon.json        facts for the jury and the judge tool
```

## 13. What works, what does not

| Part | Status |
|---|---|
| Treasury, receivables, pool, passkey approver, timelock, control-plane receiver | Works in tests (781/781 with the L1 ERC-4337 demo) and in the local end-to-end rehearsal; live on Fuji as v3 (section 3.1), demo run in section 3.2 |
| x402 agent client and vendor proxy | Works (41 tests). The scripted demo shows reserving before serving, redeeming from the hold and releasing the rest. The website and driver use a local stub. One round called the real Boundless API and settled on Fuji (section 3.2). `x402/demo/real-round.ts` uses a local stub with `--dry-run`, makes one real call by default and redeems on Fuji with `--redeem`. |
| Keeper (sweep, refill, rebalance, settle, spike brake, release expired reservations) | Works (74 tests; ran with `--send` on Fuji and in the rehearsal); the sweep keeps reserved pay-now cash and counts holds in the 110% rule |
| Web panel | Works on live Fuji reads (126 tests). `/panel/cost` has a settlement-frequency advisor: from a usage profile it suggests the hourly limit, per-receipt cap and redemption interval (a suggestion only; changing limits still needs passkey approvals). The panel lists the L1 demo agent and the audit log shows reservation events. EN/TR toggle, live wallet-less passkey relay (gas only, passkey verified on chain), and a labeled development-only mock dataset. |
| ProofVault stack on Fuji | Works: deployed, read back and checked on chain (4 Dec). Since 5 Dec 15:36 it earns real Morpho Blue interest on Fuji: the two policy orders that opened a new market with a real interest-rate model arrived over ICM from Dispatch ([`0xa89b83fd…05f9a`](https://testnet.snowtrace.io/tx/0xa89b83fd6d407d161a491b2ffe79ffc94106dd2e6633587ad04183874de05f9a), [`0x062bc3e1…2338`](https://testnet.snowtrace.io/tx/0x062bc3e1a8d6152de6b4ba6041a0789ba32826ac9a20b521a600070420e72338)), ProofVault supplied 39.139 USDC and our own demo borrower borrowed 31.3112 USDC (last funding tx [`0xd5e07813…1f5a`](https://testnet.snowtrace.io/tx/0xd5e07813bae7bf73f9fc88e05af1cb449718fecc25317b47414256b252881f5a)). The fork rehearsal measured the share price 1 to 1.0000877 in 24 h (about 3.2% a year); the live accrual is not yet measured. Limits: the only borrower is our demo borrower with our test token as collateral, so this shows the yield path works, not market demand |
| L1 control plane | The public L1 records passkey-signed orders. Governor #3 uses the CFO’s phone passkey and is paired with the v3 receiver. The local Avalanche rehearsal uses software P-256 keys, mock USDC, a ProofVault stand-in and mock ERC-8004 registries. The local Avalanche network demonstrated end-to-end ICM delivery to C-Chain and applied the freeze. Delivery from our own L1 to Fuji still waits on a signature aggregator that reaches the managed validator; ICM from Dispatch (Avalanche's public test L1) was delivered to Fuji on 5 Dec. [Section 3.3](#33-own-avalanche-l1) |

**What is mocked or simulated (also in `hackathon.json` → `mocked`):**
- The website and scripted demo driver use a local stub behind the vendor proxies that returns a canned virtual try-on result. The x402 payments, limits, brake and settlement run on Fuji. One separate round called the real Boundless API and its receipt was redeemed on Fuji (section 3.2).
- Maturity uses a demo term unit: on Fuji one "term day" is 60 seconds (30 term days = 30 minutes), set inside the deploy (before the `protocol` role moved to the passkey approver) and frozen after the first receivable; settlement and the automatic ERC-8004 "settled" feedback happen on Fuji (v3: txs [`0x4c464752…3084`](https://testnet.snowtrace.io/tx/0x4c464752ae638aa17fb2e376f6c9c7f1a1415c11d18e51611e4c454ba01e3084) and [`0x911d1e46…a527`](https://testnet.snowtrace.io/tx/0x911d1e46c3261f869309d526b64d06d3b33870207cc489a786e0ee7168e7a527); the v2 run: tx `0x32c561776786382322be0413d9d8fd302de7c0a9a7d01106caa8d175006b8be3`, historical).
- The morning Fuji demo used software setup and CEO keys. On v3 the setup key was removed and the software CEO key was replaced by the CEO's tablet passkey. The CFO's phone passkey remains registered alongside the tablet and the software P-256 recovery key (section 3.2).
- ProofVault's yield on Fuji comes from a single demo borrower: since 5 Dec 2026 (15:36 Istanbul) ProofVault supplies 39.139 USDC to a new Morpho Blue market with a real interest-rate model and the only borrower, our own demo borrower, owes 31.3112 USDC against our test token as collateral. This shows the yield path works, not market demand. The share price was 1.0 when funded; the +24 h figure (1 to 1.0000877, about 3.2% a year) is from the fork rehearsal, not a live measurement. The orders that opened it came from Dispatch (Avalanche's public test L1), not from our own control-plane L1 (161901), and the Fuji receiver is now peered to the Dispatch governor (rollback restores the L1 peer). The three older Morpho Blue demo markets still use a zero interest-rate model (IRM `address(0)`), with our test contracts as collateral tokens and price feeds (so the demo can move a price and trip the breaker), and had no supply and no borrowers when checked on 5 Dec 2026.
- The L1 has no public explorer for its EVM transactions; `/l1` on our site is a read-only viewer of the L1 RPC (with a curl command to check without our site). Orders are signed and recorded on the managed L1. Its ICM delivery to Fuji C-Chain still waits on a signature aggregator for the managed validator (section 3.3).
- USDC is the hackathon test USDC (`0x4B0a…562a`), not Circle USDC.
- The example company in the panel ("Drobe") is a label for the demo, not a customer.
- Development-only mock dataset in the web panel (`npm run dev` with `?mock=1`), always labeled "Mock data · not on chain"; the production build contains none (`npm run check:no-mock`).

**Known limitations.** The software recovery key can approve `unbrake` on its own. The contracts have had no external audit or mainnet tests with real USDC. Vendors that skip reservations can still see the same free funds at the same moment, and releasing a reservation does not refund the agent's buckets. An LP cannot withdraw its share of open receivables during a timelock delay. Few x402 vendors accept Float402 receipts today, so the demo uses our proxy.

**Account abstraction:** the wallet-less passkey relay does the job of account abstraction but is not ERC-4337 (no EntryPoint, UserOperation, bundler or paymaster); EIP-7702 is not active on our L1 and standard bundlers cannot run there because `debug_traceCall` is disabled on the managed RPC (measured 5 Dec 2026, section 3.3). A separate ERC-4337 demo (unmodified EntryPoint v0.7, software P-256 key, our own bundler script, single-account paymaster) runs on the L1 (section 3.3); it is unaudited and not connected to the panel or the CFO flow.

**Revenue model (the first two streams are in the code and deployed on Fuji; the third is planned):**

| Stream | Who pays | How | Status |
|---|---|---|---|
| Settlement fee | Vendors | The vendor pays `feeBps` of each redeemed receipt (at most 1%, `IFloat402Revenue`). Only the `protocol` role sets it, and the protocol cannot touch the company's money or agents. On the Fuji v3 deployment the deployer set it inside the deploy and then handed the `protocol` role to the passkey approver, so a change now needs two admin approvals (in this demo the protocol operator and the demo company are the same team). Agents and their limits see the gross amount. | In code and tests; on Fuji 30 bps. Measured on Fuji v3: the receivable sold in the demo has face 0.02991 USDC = 0.03 minus the 0.3% fee (tx [`0x2d419e9a…c78c`](https://testnet.snowtrace.io/tx/0x2d419e9a850667ea3c61f00a9063c44fb18388556434e5f3111a55f71b29c78c), `Bought` event; advance paid 0.02691 USDC) |
| Financing share | LP pool | The pool pays `protocolShareBps` of the realized discount profit on each collected receivable (at most 20%). Only the pool owner, which is the timelock, sets it, so LPs see a change coming; the value is snapshotted per position at purchase and nothing is taken on a loss. | In code and tests; on Fuji 1000 bps (10%). At the demo's tiny amounts the share rounds to 0, so the proof is the on-chain setting and the tests, not a collected amount |
| Control panel subscription | Companies running agents | Treasury, agents, approvals and audit trail as a SaaS for finance teams | Planned, not in the code |

**Next steps (roadmap):** (1) external audit and longer fuzzing; (2) mainnet with Circle USDC and a capped pilot; (3) a permissioned LP pool (allow-list, KYC) and a licensed financing partner, since buying receivables is regulated in many jurisdictions; (4) ICM delivery from the managed control-plane L1 to Fuji C-Chain (our own signature aggregator or a second validator; a self-hosted validator set, e.g. with the mentor's open-source launcher github.com/ulas96/avalanche-multichain); (5) a guardian role for instant restrictive pool actions; (6) gateways so standard HTTP APIs accept Float402 receipts without code changes; (7) advance before delivery (not built, by decision); (8) a persistent x402 receipt store with recovery after a restart (today the vendor proxy keeps receipts in memory, `x402/src/proxy.ts`); (9) CFO metrics: spend velocity, runway, blocked spend, receivable concentration; (10) a treasury factory, one treasury per company (multi-tenant); (11) a settlement-frequency advisor (owner idea, 5 Dec; a first client-side version is live on `/panel/cost`, tuning from measured on-chain use is next): the company states its usage profile (calls per day, average price, working hours) and Float402 suggests the per-receipt cap and how often the vendor redeems, then tunes both from measured on-chain use. The contract already bounds every redemption: the increment must fit the agent's per-receipt cap (`OverReceiptMax`) and its hourly bucket (otherwise the agent is braked in the same transaction), so rarer redemptions are cheaper per call but brake later and leave the vendor more unpaid exposure.

## 14. Team

| Name | Role in this project | GitHub | Contact (X / LinkedIn) |
|---|---|---|---|
| Serdar Arif | Founder, product, pitch; directed the AI agent team | [WalAngeL06](https://github.com/WalAngeL06) | via GitHub |

**After the hackathon:** we keep building: Team1/ScaleX grant application, then a pilot with one company running agents on Fuji.

## 15. Anything else

**Competitors, as their own pages describe them (accessed 5 Dec 2026):**

| Product | Where the spending rule is enforced | Limits | Page |
|---|---|---|---|
| Nevermined | Server side, in the Nevermined router, before the service is called | Daily and monthly caps, per-call cap against the live price, allow-listed services; "Spending limits" page dated 19 Nov 2026 | [blog](https://nevermined.ai/blog/agent-spending-limits), [docs](https://nevermined.ai/docs/products/catalog/router/agent-autonomy.md) |
| Fireblocks | Fireblocks Policy Engine, on every signing request | Per-transaction cap, hourly or daily velocity cap, destination whitelist, manual approval above a threshold; x402 `exact`/`upto` | [docs](https://developers.fireblocks.com/docs/x402-agent-spending-controls) |
| Circle Agent Wallets | Circle's request layer, with 2-of-2 MPC keys | Per-transaction, daily, weekly and monthly USDC/EURC caps, address and contract lists; applies to transfers and x402 payments; Avalanche is a supported chain | [docs](https://developers.circle.com/agent-stack/agent-wallets/wallet-operations/custom-policies) |
| Cobo Agentic Wallet | Server-side policy engine with MPC-backed signing | Per-transaction cap, rolling 1 h / 24 h / 7 d / 30 d counters, review threshold, allow-lists, freeze | [docs](https://www.cobo.com/products/agentic-wallet/manual/security/spend-limits.md) |
| Coinbase Spend Permissions | Smart contract (`SpendPermissionManager`) as an owner of a Coinbase Smart Wallet | Recurring allowance per period; Avalanche listed among mainnets | [repo](https://github.com/coinbase/spend-permissions) |

Float402 does not claim to be the only product with agent spending limits. Its difference is the combination in one contract system: per-agent hourly and daily buckets with an on-chain brake, receivables financed by an LP pool, and collateral that keeps earning.

**Questions we expect:**
- *Couldn't this be a database?* A budget panel, yes. Independent parties settling against the same rules, money reserved for receivables by contract, a transferable receivable and an open LP pool, no.
- *What does a runaway agent cost at most?* One hourly bucket, then the brake; the daily bucket is a second wall; across any interval at most a full bucket plus its refill.
- *What if the company cannot pay?* Promises (receivables and reservations) never exceed free assets, and new promises, deposits into and withdrawals from ProofVault must keep it at 110% of what it backs; beyond that the pool writes the position down for all LPs equally and nobody exits first at the old price.

## 16. License

MIT, see [LICENSE](LICENSE). Morpho Blue (BUSL-1.1) is used unmodified as a dependency and deployed on testnet only.

---

<sub>Built at the DeFi Hackathon by 4Vision × Team1 Türkiye. Started from the DeFi Hackathon template, based on the <a href="https://github.com/Team1-Turkiye/hackathon-template">Team1 Türkiye hackathon template</a>.</sub>
