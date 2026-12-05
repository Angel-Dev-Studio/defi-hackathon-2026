# Float402

**A card network for AI agents, backed by collateral that keeps earning.** A company's treasury earns yield in ProofVault and backs on-chain credit for its AI agents: every agent spends under hourly and daily limits and a brake that a contract enforces, vendors are paid per call with x402 receipts settled in one transaction, and a vendor's term receivable can be sold for cash today into a liquidity pool.

> **Live demo:** [float402.vercel.app](https://float402.vercel.app) · **Video:** __VIDEO__ · Avalanche Fuji C-Chain · 721 Foundry tests, 64 keeper tests, 26 x402 tests, 94 web tests, 4 relayer tests (all passing, measured 5 Dec 2026)

AI agents spend. Businesses stay in control. Merchants get paid. Liquidity earns.

| Today a company that lets AI agents pay for APIs has to… | With Float402 |
|---|---|
| hand the agent a card or an API key with a monthly invoice, and write "do not overspend" in the prompt | every agent has its own budget in `Float402Treasury`: an hourly and a daily token bucket, a cap per receipt and a vendor allow-list, checked by the contract on every payment |
| notice a runaway agent on the invoice at the end of the month | the payment that would exceed the hourly bucket is not made and the agent is braked in the same transaction; only the company's passkeys lift the brake |
| pay a fixed fee per payment, which a fraction-of-a-cent API call cannot carry | the agent signs a cumulative x402 receipt per call off chain; the vendor settles the whole batch with one transaction |
| keep idle cash for agent spending and earn nothing on it | the money that backs agent spending stays in ProofVault (ERC-4626 on Morpho Blue) and keeps earning; every promise to a vendor must fit inside free assets, and moving money into the vault or out to the owner must keep vault collateral at 110% |
| (as a vendor on terms) wait until the end of the payment term for the money | the receivable is an ERC-721; the vendor sells it to an ERC-4626 pool and is paid the same minute, LPs earn the discount |

---

## 1. At a glance

| | |
|---|---|
| **Event** | DeFi Hackathon · 4Vision × Team1 Türkiye · 2–5 Dec 2026 · Arkhaus İstanbul |
| **Challenge / track** | Payments & Stablecoins · Lending & Yield · Infrastructure |
| **Short description** | Float402 is collateral-backed credit and payments for AI agents. The company's treasury is the collateral and keeps earning in ProofVault; agents get on-chain budgets (token-bucket hourly and daily limits, per-receipt cap, vendor allow-list, brake); administration needs M-of-N passkeys (one approval for day-to-day work, two of three for critical actions, a lost key is replaced by the others); vendors are paid with x402 cumulative receipts settled in one batch transaction; a term receivable becomes an ERC-721 that the vendor can sell early into an ERC-4626 LP pool governed through a timelock; settlement writes payment-backed history to ERC-8004. Our own permissioned L1 is a control plane that can only tighten C-Chain policy; money stays on C-Chain. |
| **Repository** | https://github.com/Angel-Dev-Studio/defi-hackathon-2026 |
| **Live demo** | [float402.vercel.app](https://float402.vercel.app) |
| **Demo video** | __VIDEO__ |
| **Pitch deck** | N/A (the README and the video carry the pitch) |
| **Network** | Avalanche Fuji C-Chain (43113); own permissioned L1 "ProofVault Policy" (chain ID 161901) as the control plane |
| **L1 bonus claimed** | Yes: own L1 with a real passkey-signed order transaction (section 3.3); delivery to C-Chain over ICM is stated there as it is |
| **Tech stack** | Solidity 0.8, Foundry, OpenZeppelin 5 (ERC-4626, ERC-721, P256, TimelockController), Morpho Blue, x402 v2 (TypeScript, viem), WebAuthn passkeys, ERC-8004, Chainlink, ICM/Teleporter, Next.js 15, Python keeper |
| **Team** | Angel Dev Studio, see [Team](#14-team) |
| **Status** | Contracts, keeper, x402 vendor proxy and web panel built and tested; the full demo runs end to end on Fuji and on a local node; Fuji deployment of the Float402 stack (v2, with protocol revenue and the demo term unit): see section 3.1 |

## 2. Event partner technologies

**Partner(s) of this event:** Avalanche (main). DT Cloud and Boundless (supporters).

**Did you use the partner's products?** Yes: Avalanche Fuji C-Chain (all money, rules and the pool), the C-Chain P-256 precompile (passkeys), our own Avalanche L1 created with Builder Console (control plane), ICM/Teleporter (control-plane receiver), x402 on Fuji, ERC-8004 registries on Fuji, and the Avalanche MCP server while building. Boundless: the vendor proxy is built for an OpenAI-compatible API such as Boundless, but the demo's upstream is a stub (section 13). DT Cloud: not used.

**What Avalanche does in this product:** every rule that protects money runs in C-Chain contracts next to the money: agent budgets, the brake, the price gate, the collateral rule, receivables, the pool and its timelock. Passkey approvals are verified on chain through the P-256 precompile at `0x…0100` (measured working on Fuji, about 30.8k gas, 4 Dec 2026). Low C-Chain gas is what makes per-call payments viable when a batch of receipts settles in one transaction (section 6, step 4). The company's own L1 carries signed control orders (freeze an agent, lower limits, revoke a vendor) that can only tighten C-Chain policy.

**What you would lose on another EVM chain:** (1) the native P-256 precompile: without it an approval falls back to Solidity P-256 verification, about 380k gas per `execute` in our forge tests; (2) a permissioned control-plane L1 that reaches the C-Chain treasury natively over ICM without a third-party bridge. We do not claim Float402 is cheaper than on every other chain; we did not measure other chains.

| Partner | Product | What it does in your project | How central is it? |
|---|---|---|---|
| Avalanche | C-Chain (Fuji) | Treasury, receivables, pool, passkey approver, timelock, control-plane receiver, ProofVault stack | Core |
| Avalanche | P-256 precompile (ACP-204, `0x…0100`) | Verifies WebAuthn passkey signatures for every admin approval | Core |
| Avalanche ecosystem | x402 v2 (open standard) on the Fuji network id `eip155:43113` | Payment-required flow between agent and vendor proxy; our `float402` scheme settles on the treasury | Core |
| Avalanche ecosystem | ERC-8004 Reputation registry on Fuji (`0x8004B663…8713`) | The treasury writes payment-backed feedback when a receivable settles or is disputed | Supporting |
| Avalanche | Own L1 (Builder Console, chain 161901) | Control plane: passkey-signed orders that can only tighten C-Chain policy | Supporting |
| Avalanche | ICM / Teleporter | Carries control orders to `Float402ControlReceiver` on C-Chain (built and tested; live delivery: section 3.3) | Supporting |
| Boundless | OpenAI-compatible LLM API | Target upstream of the x402 vendor proxy (stub in the demo) | Minor |
| Avalanche | Avalanche MCP server | Docs and RPC lookups while building | Minor |

**Bonus tasks attempted:** L1 bonus (section 3.3).

## 3. Onchain deployments

### 3.1 Contracts

**Float402 stack**, Avalanche Fuji C-Chain (43113), deployed by `contracts/script/DeployFloat402.s.sol` (recipe: `plan/kartlar/F-08.md`; the same script ran end to end on a local node with 19/19 on-chain end-state checks, `plan/raporlar/F-08-prova.md`). Full list with deploy transactions: [`hackathon.json`](hackathon.json). This is the second Fuji deployment of the day (v2, addresses in `contracts/deployments/43113-float402.json`): an earlier deployment from the same morning, before protocol revenue (section 13), is kept in `contracts/deployments/43113-float402-v1.json` and is not used by the demo. On Fuji the demo company uses a demo term unit: one "term day" is 60 seconds (`termUnit` 60) and the term vendor has 30 term days, i.e. 30 minutes.

| Contract | Address | Role |
|---|---|---|
| `Float402Treasury` | [`0xcdd6Ce42dCFb5598080Bc8FA90054B78f985D1f0`](https://testnet.snowtrace.io/address/0xcdd6Ce42dCFb5598080Bc8FA90054B78f985D1f0) | The company's treasury: agent budgets and buckets, receipt redemption, brake, price gate, collateral rule, receivables issuer. Price gate live on Chainlink USDC/USD (max deviation 2%, max feed age 26 h), opened with two passkey approvals: tx [`0x9e013749…03ca`](https://testnet.snowtrace.io/tx/0x9e013749a3b4813b55bd2c51b49d5b2b907f0b7a9906ec16b53679a73c0c03ca) (5 Dec 2026) |
| `Float402Receivables` | [`0xD18c59187f41cB2464400cEf1a4B0DEf880771F4`](https://testnet.snowtrace.io/address/0xD18c59187f41cB2464400cEf1a4B0DEf880771F4) | ERC-721 term receivables, created by the treasury's constructor |
| `VendorTreasury` | [`0x108c9c993e21d7Bc7F8aBb78F0537E8A730bDCf3`](https://testnet.snowtrace.io/address/0x108c9c993e21d7Bc7F8aBb78F0537E8A730bDCf3) | The pay-now vendor's own `Float402Treasury`: its revenue lands here and can earn in ProofVault |
| `Float402ReceivablePool` | [`0x5d18396d5233154D2f20E9D8EAE14E501ceD4601`](https://testnet.snowtrace.io/address/0x5d18396d5233154D2f20E9D8EAE14E501ceD4601) | ERC-4626 LP pool that buys receivables at a discount; idle cash parked in ProofVault |
| `PasskeyApprover` | [`0xe6BF59A329CBE6A472Ab9434070D041D3C0098eF`](https://testnet.snowtrace.io/address/0xe6BF59A329CBE6A472Ab9434070D041D3C0098eF) | Owner of the treasury: M-of-N WebAuthn passkeys, operational threshold 1, critical threshold 2 |
| `TimelockController` | [`0x8AD2368fBEE67E9ABDA7e42AFb8aE5dfFF32B100`](https://testnet.snowtrace.io/address/0x8AD2368fBEE67E9ABDA7e42AFb8aE5dfFF32B100) | Owner of the pool (OpenZeppelin): proposer and canceller is the approver, executor open, delay 120 s in the demo |
| `Float402ControlReceiver` | [`0xB3edB595aB6Ce1DBE587F91a57D5D2572D7E8e07`](https://testnet.snowtrace.io/address/0xB3edB595aB6Ce1DBE587F91a57D5D2572D7E8e07) | ICM receiver: applies L1 control orders to the treasury, tighten-only |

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

Produced by the demo driver (`x402/demo/driver.ts`) on Fuji and listed in `hackathon.json` → `demoTransactions` by `scripts/build-manifest.mjs`. The steps, in video order: two vendors serve paid calls and each redeems ONE batch transaction; a runaway agent is refused before service and braked on chain (`AgentBraked`, cause Velocity); one passkey approval unbrakes it (`AgentUnbraked`); the term vendor sells receivable #1 to the pool (`Bought`); the keeper sweeps idle cash into ProofVault under the 110% rule; two passkeys schedule a pool parameter change on the timelock, anyone executes it after the delay; two passkeys write an ERC-8004 rating.

Fuji demo run v2 (5 Dec 2026, 06:39-06:44, after the v2 deployment): 6 of 6 paid calls per vendor; the runaway agent made 14 attempts per vendor and 8 were served and 6 refused before service (the upstream ran 16 times for 16 served calls); the second vendor's redemption tripped the on-chain hourly bucket (`AgentBraked`, cause velocity); the braked agent was refused 3 + 3 times before service; the CFO passkey unbraked it with one approval (tx [`0xb1cc5f5f67a9ac4b07aeedb24915eea0ac724172c78f9846826b02c68f22a634`](https://testnet.snowtrace.io/tx/0xb1cc5f5f67a9ac4b07aeedb24915eea0ac724172c78f9846826b02c68f22a634)); the keeper swept 97.874910 USDC into ProofVault (tx [`0x9e67675a0d71f0e1b5bc3012c6352f858f0a16e25cae8287a3ef8d9f55d2b35b`](https://testnet.snowtrace.io/tx/0x9e67675a0d71f0e1b5bc3012c6352f858f0a16e25cae8287a3ef8d9f55d2b35b)); two passkey approvals wrote an ERC-8004 rating of 90 for our vendor agent 376 (tx [`0x06dc8f27f9587b62b6cac8be9f0b58bd4baa091544fdf99e3a0b2b940453b37a`](https://testnet.snowtrace.io/tx/0x06dc8f27f9587b62b6cac8be9f0b58bd4baa091544fdf99e3a0b2b940453b37a)). The receivable sold to the pool was bought for face value 0.02991 USDC (0.03 minus the 0.3% settlement fee) with an advance of 0.02691 USDC (tx [`0x3042e0a4601b078cf95ef6f4a5563529396b541016b8e0de7a91b7b68f6e006a`](https://testnet.snowtrace.io/tx/0x3042e0a4601b078cf95ef6f4a5563529396b541016b8e0de7a91b7b68f6e006a), `Bought` event).

Maturity: with the demo term unit (one term day = 60 seconds, 30 term days = 30 minutes) the term receivable comes due on Fuji itself; the keeper settles it and the treasury writes the ERC-8004 "settled" feedback automatically. Settlement transaction: [`0x32c561776786382322be0413d9d8fd302de7c0a9a7d01106caa8d175006b8be3`](https://testnet.snowtrace.io/tx/0x32c561776786382322be0413d9d8fd302de7c0a9a7d01106caa8d175006b8be3).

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
| **Explorer** | P-Chain side on the Avalanche explorer: L1 page [subnets-test.avax.network/l1s/2ScMoX3e…](https://subnets-test.avax.network/l1s/2ScMoX3epXfzUx3qHueiFniiuwJRkBDBksvJTCcuamV4vskcQh), chain page [subnets-test.avax.network/blockchains/2U9zWz8S…](https://subnets-test.avax.network/blockchains/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5) and the three P-Chain transactions above (the site redirects to explorer-test.avax.network; its pages load their data from the Glacier API, which returns our subnet, chain name, chain ID 161901, conversion transaction and validator; checked 5 Dec 08:20). The L1's own EVM transactions are not indexed there: the Avalanche Builder Hub explorer answered "NOT FOUND" for the order transaction below (5 Dec, 06:22). For those, the live site has a read-only L1 viewer that reads the L1 RPC directly: [float402.vercel.app/l1](https://float402.vercel.app/l1) and `/l1/tx/<hash>`; it also shows a curl command that verifies a transaction without our site. |
| **Role** | Control plane. A `PasskeyPolicyGovernor` on the L1 accepts an order only with a valid passkey signature (P-256 precompile on the L1) and sends it over ICM to `Float402ControlReceiver` on C-Chain. The receiver can call exactly four things on the treasury: brake an agent, lower its limits, revoke one agent-vendor permission, write an audit marker. It cannot unbrake, raise a limit, add a vendor or move money; those stay with the M-of-N passkey approver on C-Chain. If ICM never delivers, C-Chain keeps working and nothing locks (`test_icmNeverDelivers_cchainKeepsWorking`). |
| **Why not only C-Chain** | The control plane is an institution-only permissioned L1: only allow-listed corporate keys can write policy, freeze orders and audit records, with its own gas token and no public mempool, while money and collateral stay on C-Chain. The L1 can only tighten C-Chain policy over ICM, never loosen it, and C-Chain keeps working if the L1 is down. |
| **L1 order transaction** | [`0x2887b7dc6bca51abe2fcb783907609daea3edf035840dc7909d41f47739789cb`](https://float402.vercel.app/l1/tx/0x2887b7dc6bca51abe2fcb783907609daea3edf035840dc7909d41f47739789cb) (passkey-signed "freeze agent" order; L1 block 5, status success, governor #2 `0x1D7112843B0E48290b3F088005F620CB081048Dc`; historical evidence; verifiable with `eth_getTransactionReceipt` on the RPC above) |
| **L1 governor #3 (CFO phone passkey)** | `0xD7EfC0763F70bC2472b591111238c7ed3E75234E` on chain 161901, keyed to the CFO's real phone passkey; the Fuji receiver's peer points to it (deployTx `0xfcb5426a19c7514201f5cb9068e48fafa3e83befd4af13e7c5c41f35eb5b5b2c`). CFO's own L1 order, signed with that passkey on a phone and sent without a wallet through our relay (the relayer only pays gas; the governor checks the passkey on chain): [`0x77ec8374103e60d7b173a5a7ea8e29f01e4c6d574bb6c28e6e80ed51b84f79cd`](https://float402.vercel.app/l1/tx/0x77ec8374103e60d7b173a5a7ea8e29f01e4c6d574bb6c28e6e80ed51b84f79cd) (L1 block 10, `PolicyOrderSent` nonce 0, BRAKE the L1-demo agent). |
| **Delivery to C-Chain** | Not shown: the order is signed and recorded on the L1, but delivery to C-Chain over ICM did not work. The L1's single validator runs on the Builder Console managed-node service, and no signature aggregator can reach it. On 5 Dec at 04:06 a hackathon mentor wrote in the participants' group that the console's managed-node service was failing on the service side, not because of the teams' setups. Measured: the public signature aggregation API answered HTTP 500 for our L1 on every attempt (4 and 5 Dec, last at 08:22). Ava Labs' own signature aggregator (`icm-services`, checksum verified; 0.6.1 at 07:00, 0.5.4 for macOS at 08:24) signs a Fuji C-Chain message in under a second and a message from another L1 (Dispatch to Fuji, BLS signature valid), but reaches 0 of 100 stake on our L1 (the validator is not visible to any Fuji peer, and five other single-validator managed L1s created on 4-5 Dec show the same); the managed node's own Warp signature API is disabled (`-32601`). So no ICM signature can exist yet. The relayer accepts `AGGREGATOR_URL` for this aggregator. On C-Chain the same freeze is done by the passkey owner, and nothing waits on the L1. |
| **Status** | Chain live (RPC answers chain ID 161901). Control-plane contracts built and tested (62 tests, `K7_ControlPlane.t.sol`, mock Teleporter). A real L1 order transaction is listed above and `l1Bonus` is `true` in `hackathon.json`. Wallet-less passkey relay is live on float402.vercel.app (`/api/relay/fuji`, `/api/relay/l1`): relayers pay gas only, the approver and governor verify the passkey on chain. |

## 4. Built at the event

- **First commit of the project:** 4 Dec 2026, 12:3x Istanbul (UTC+3), commit `6d5cda6`; everything before it is the unmodified template. The first hours produced a LienLink prototype (still in the repo, not part of the product); ProofVault was chosen at 16:59 on 4 Dec; Float402 was built on top of it from about 23:55 the same night (decision recorded in the team log).
- **Open-source libraries / starter kits:** [Morpho Blue](https://github.com/morpho-org/morpho-blue) (BUSL-1.1, unmodified, testnet use); [OpenZeppelin Contracts 5](https://github.com/OpenZeppelin/openzeppelin-contracts) (ERC-4626, ERC-721, P256, TimelockController, ReentrancyGuard); [forge-std](https://github.com/foundry-rs/forge-std); [viem](https://viem.sh); Next.js (`create-next-app`).
- **How you used AI:** Claude Code acted as lead engineer: it wrote the shared catalog and interfaces, split the work into task cards and wrote every test first (often with a draft implementation and mutation runs as evidence); Claude sub-agents, Codex, Mistral and Gemini (Antigravity) each implemented one card in its own git worktree, and a card was merged only after its tests passed unchanged and its report was checked. A GPT model reviewed the product and the risk model independently. Every deployment and on-chain transaction is approved by the human owner.

---

## 5. Problem

**Agents can spend, but nothing outside the model enforces the rules.** AI agents now call paid APIs, data feeds and models on their own. Payment rails were built for people: a company card cannot be split into per-agent budgets with an hourly speed limit and an approved-vendor list, and a rule written in the prompt is not a control. A looping or compromised agent shows up on the invoice at the end of the month.

**Per-call amounts are too small for per-payment fees.** An API call worth a fraction of a cent cannot carry a fixed card or transaction fee.

**Vendors finance the gap.** A vendor that sells on terms delivers today and is paid at the end of the period; meanwhile the company's cash that will pay it sits idle and earns nothing.

## 6. Solution

Float402 works like the four steps of a card network, with every rule in a contract:

| Step | Card network | Float402 | Code |
|---|---|---|---|
| **1. Issue** | A corporate card with a limit per employee | The company funds `Float402Treasury`. Each agent gets `dailyLimit`, `hourlyLimit`, `perReceiptMax` and an allow-list of vendors. Money sits in a cash drawer (sized to the agents' daily limits) and the rest in ProofVault, where it keeps earning; it is the collateral behind every promise the treasury makes. | `Float402Treasury.setAgent`, `sweep`, `refill`, `rebalance` |
| **2. Authorize + brake** | Authorization and the fraud stop | x402: the vendor proxy answers `402 Payment Required`; the agent signs an EIP-712 **cumulative** receipt; before serving, the proxy reads the on-chain `available(agent, vendor)`. On redemption the treasury checks, in a fixed order: signature, deadline, agent active, vendor allowed, increment, per-receipt cap, price gate, brake, daily bucket, hourly bucket. If the hourly bucket is short, nothing is paid and the agent is **braked in the same transaction** (`AgentBraked`, cause Velocity); the receipt stays valid. Only the company's passkeys unbrake (one approval: it is an operational action). | `IFloat402Treasury.redeem` NatSpec, `x402/src/proxy.ts`, `x402/src/vendor.ts` |
| **3. Settle + early payment** | End-of-day clearing; a bank pays the merchant early | The vendor redeems only the latest cumulative receipt: **one transaction per batch**. A pay-now vendor is paid from the cash drawer (into its own Float402 treasury). A term vendor gets an **ERC-721 receivable**; the amount becomes `encumbered` (promised) and cannot be withdrawn by the company. The vendor can sell it to `Float402ReceivablePool` (ERC-4626) and is paid now: `advance = entitled − discount`, with `entitled` = amount minus the holdback (10% in the demo, the payer's dispute ceiling) and `discount = (base 8% + vendor risk premium) × days / 365`. At the due date anyone calls `settle`; the money goes to whoever holds the token, and the treasury writes payment-backed feedback to ERC-8004. | `Float402Receivables`, `Float402ReceivablePool.quote/sell/collect`, `Float402Treasury.settle/dispute` |
| **4. Cost** | Interchange fees | One redemption pays for a whole batch. Measured inputs (C-Chain mainnet, 4 Dec 2026, 20:48 UTC): median `redeem` gas 99,877 in the forge gas report (3,546 calls), gas price 7.5 nAVAX, AVAX 5.8816 USD (Chainlink) → about **$0.0044 per redemption**, about **$0.000044 per call** when 100 calls share it. A full transaction also pays the 21,000 base gas and calldata: the local rehearsal's first batch redemption used 205,581 gas, about $0.009 at the same prices, still under $0.0001 per call for 100 calls. | `web/src/lib/float402/cost.ts`, `plan/raporlar/F-08-prova.md` |

**Collateral-backed, not unsecured.** The company's treasury balance (cash + ProofVault shares) is the collateral. A receivable can only be minted while it fits inside the treasury's free assets, a pay-now payment cannot spend money that backs receivables (`ExceedsFree`), and every `sweep` into ProofVault or `ownerWithdraw` must leave the vault part of the collateral at 110% of what it must cover (`MIN_VAULT_COVERAGE_BPS = 11_000`). Minting a receivable checks free assets (100%), not the 110% buffer, so right after a large receivable the buffer can be thinner until cash comes back; we did not change this before the deadline because it would need a redeploy. The pool's LP risk is therefore collateral risk, not open credit risk on the company.

**What makes it different (checked on the competitors' own pages, 5 Dec 2026):** spending limits for agents exist elsewhere: Nevermined (daily, monthly and per-call caps in its router), Fireblocks (per-transaction and velocity caps in its policy engine, with x402), Circle Agent Wallets (per-transaction to monthly transfer caps, Avalanche supported) and Cobo (rolling-window caps with MPC signing). Their pages describe enforcement in the provider's policy engine or router; Coinbase Spend Permissions enforces an allowance in a smart contract. None of these pages shows, in one system, per-agent hourly and daily buckets with an on-chain brake, receivables that a vendor can sell into an LP pool, and the backing money earning yield as collateral. That combination is Float402: programmable working capital for agent commerce. Details and links: section 15.

## 7. Demo

The video and the live panel follow the four steps (routes of the web app):

1. **Issue** (`/` then `/panel`): the treasury with its money in ProofVault, the collateral view (promised to receivables, vault coverage), the agents with their buckets.
2. **Authorize + brake** (`/panel/payments`, `/panel/passkey`): paid calls stream in (402 → signed receipt → 200); the runaway agent is refused before service, then braked on chain; one passkey approval unbrakes it.
3. **Settle + early payment** (`/panel/vendor`): one redemption transaction for the batch; the term vendor sells its receivable to the pool and is paid now; the pool's owner is a timelock, so any change waits in public and LPs can exit first.
4. **Cost** (`/panel/cost`): the measured cost per redemption and per call; the L1 control-plane plate.

The whole flow, including maturity, also runs on a local node with `bash scripts/f402-rehearse-local.sh` (`plan/raporlar/F-08-prova.md`; after the revenue card, 31 checks passed in the default run, `plan/raporlar/K-07-prova-local-default-output.txt`).

## 8. Architecture

```mermaid
flowchart LR
    subgraph OFF["Off chain"]
        AG["AI agent<br/>signs cumulative receipts"]
        VP["x402 vendor proxy<br/>402, verify, batch redeem"]
        UP["Vendor API<br/>(stub in the demo)"]
        KP["Keeper (Python)<br/>sweep, refill, rebalance, settle"]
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
    VP -->|"available(), redeem(latest)"| T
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
| `Float402Treasury` | Agent configs and two token buckets per agent, EIP-712 receipt redemption, brake (sentinel, owner, control plane), price gate, cash drawer vs ProofVault (`sweep`, `refill`, permissionless `rebalance`), receivables issuance, `settle`, `dispute`, ERC-8004 feedback, control-plane hooks | Solidity, OpenZeppelin |
| `Float402Receivables` | ERC-721 per term receivable (amount, due date, holdback) | Solidity, OpenZeppelin ERC-721 |
| `Float402ReceivablePool` | LP deposits (ERC-4626), `quote`/`sell`/`collect`, risk premium from the vendor's payment history, NAV written down pro rata when a payer is underwater, at most 50 open positions, per-treasury exposure cap | Solidity, OpenZeppelin ERC-4626 |
| `PasskeyApprover` | Owner of the treasury: up to 5 passkeys, two thresholds, approvals accumulate on chain, critical by default, recovery by the other keys | Solidity, WebAuthn, P-256 |
| `TimelockController` | Owner of the pool: every LP-risk change is scheduled in public and waits for the delay | OpenZeppelin |
| `Float402ControlReceiver` | ICM receiver for L1 orders; checks Teleporter, source chain and sender; unordered replay protection | Solidity, Teleporter |
| `x402/` | Agent client (402 → sign receipt → retry), vendor verifier, vendor proxy for OpenAI-compatible APIs, demo driver | TypeScript, viem |
| `keeper/float402_keeper.py` | Brake on a rule-confirmed spike, rebalance, settle due receivables, keep the cash drawer in its band (dry run by default) | Python stdlib + Foundry `cast` |
| ProofVault stack | Yield and collateral layer (below) | Solidity, Morpho Blue |
| `web/` | Landing page and panel (treasury, payments and brake, vendor and pool, cost, passkey approvals); reads Fuji live; English by default with an EN/TR toggle (`?lang=tr`); wallet-less passkey relay API (`/api/relay/fuji`, `/api/relay/l1`: relayers pay gas only, the passkey is verified on chain) | Next.js 15, viem |

**ProofVault, the yield and collateral layer (built earlier in the hackathon).** An ERC-4626 USDC vault for institutions: the investment policy (reserve floor, per-market caps, stress budget, approved markets) lives in `PolicyRegistry`; every allocation into Morpho Blue is checked at the moment it happens, caps shrink with live utilization, a price gate compares each market's oracle with an independent feed, and anyone can `poke` the circuit breaker to pause a market and pull funds back to the reserve. Withdrawals are reserve-first. In Float402 the treasury's and the pool's idle money sit in ProofVault, so the collateral keeps earning under a policy that is itself enforced on chain. Tests: 216 (section 11).

**Design decisions:**
1. *Rules where the money is.* Every limit is checked inside `redeem`; a vendor proxy, a keeper or an AI can only make things safer (refuse, brake), never pay more.
2. *Cumulative receipts.* One signature per call, one transaction per batch; a replayed or older receipt pays nothing.
3. *Brake instead of revert.* A velocity breach records the brake and returns without reverting, so the evidence stays on chain and the receipt stays valid for after the review.
4. *Two classes of admin action.* Day-to-day (`unbrake`, `setAgent`) needs one passkey; anything that moves money or changes keys needs two.
5. *The L1 can only tighten.* Loosening and money stay on C-Chain; an L1 outage cannot freeze the business.

### 8.1 Security and risks

Security model in one paragraph: no single key can move the company's money (two of three passkeys for anything critical, a lost key replaced by the others); a stolen agent key can only spend inside its own buckets with allowed vendors; the pool's rules change only through a public timelock that LPs can exit before; deposits into and owner withdrawals from ProofVault must keep the collateral there at 110% of what it backs (new receivables are bounded by free assets); if the company's treasury cannot pay, the loss is written down pro rata for all LPs and nobody can exit first at the old price. No external audit (hackathon prototype).

| Risk | Applies? | How it is handled | Test |
|---|---|---|---|
| Runaway or compromised agent | Yes | Two token buckets (hourly and daily) that refill continuously, so there is no 2× burst at a clock boundary; the hourly breach brakes the agent in the same transaction; a stolen agent key cannot pay itself or change rules | `test_crisis_rogueAgent_lossBoundedByHourlyCap_thenBraked`, `test_crisis_rogueAgent_boundaryStraddle_noDoubleBurst`, `testFuzz_slidingWindow_neverMoreThanBucketPlusRefill`, `test_crisis_stolenAgentKey_cannotPayItself_cannotChangeRules_sentinelStopsIt` |
| Admin key theft or loss | Yes | M-of-N passkeys (`PasskeyApprover`): critical class by default, operational class only for listed selectors; one stolen key cannot do anything critical; a lost key is replaced by the other two; one survivor alone cannot. Limit: two compromised keys can move free assets (never promised money) | `test_stolenKey_cannotDoAnythingCriticalAlone`, `test_recovery_lostKeyIsReplacedByTheOtherTwo`, `test_recovery_oneSurvivorAlone_cannot`, `test_twoCompromisedKeys_canStillDrainFreeAssets_documentedLimit` |
| Pool owner abuse | Yes | Pool owner is an OpenZeppelin `TimelockController`; only two passkeys can schedule or cancel; every LP-risk change (new treasury, parameters, operator, ownership) waits for the delay in public; LPs can redeem between schedule and execute | `test_everyLpRiskChange_isBehindTheDelay`, `test_fakeTreasury_isNotAllowedUntilTheDelayEnds`, `test_lp_canRedeemEverything_betweenScheduleAndExecute` |
| Collateral loss in ProofVault | Yes | 110% coverage rule on `sweep` and `ownerWithdraw`; permissionless `rebalance` restores it after a loss; beyond that the pool NAV is written down pro rata (same price for every LP, no first-exit advantage, new LPs buy at the written-down price) | `test_k2_rebalance_after5pctLoss_pullsExactAmount_restoresCoverage`, `test_k2_pool_noFirstExitAdvantage_samePricePerShareForBothLPs`, `test_k2_pool_exitOrderDoesNotMatter_snapshotBothOrders`, `test_crisis_treasuryInsolvent_poolNavWrittenDown_collectReverts` |
| Promised money spent twice | Yes | `encumbered` tracks every live receivable; pay-now redemptions and owner withdrawals cannot touch it; `available()` never promises more than a redemption can pay | `test_crisis_FINDING_cashVendorPayment_mustNotSpendCashThatBacksReceivables` (fixed in K-01, pinned), `test_k2_available_equalsWhatARedeemCanActuallyPay_andOneMoreReverts`, `invariant_K2_treasuryCashPlusVaultCoversEncumbered` |
| Illiquid vault / bank run on the pool | Yes | Pool liquidity is capped by what ProofVault can really pay (`maxWithdraw`); redemptions revert cleanly instead of over-promising; pending vendor refunds are never withdrawable | `test_crisis_FINDING_poolVaultIlliquid_maxRedeemMustReflectRealLiquidity` (fixed in K-01, pinned), `test_crisis_lpBankRun_redeemLimitedToLiquidCash_noOneGetsMoreThanTheirShare` |
| Disputes | Yes | The payer can dispute up to the holdback before the due date; the holdback absorbs it before LPs; the vendor's risk premium rises | `test_crisis_dispute_upToHoldback_ok_beyondHoldback_reverts`, `test_crisis_vaultLoss_holdbackProtectsLPs_fromDisputes_notFromVaultLoss` |
| Receipt replay, cross-chain, malleability | Yes | EIP-712 domain with chain and treasury; cumulative amounts; high-s and expired signatures rejected | `test_crisis_receiptReplay_lowerAndOutOfOrder_neverPaysTwice`, `test_crisis_receipt_forOtherTreasuryOrChain_rejected`, `test_crisis_receipt_tampered_expired_wrongSigner_highS_rejected` |
| Oracle / depeg | Yes | Price gate on Chainlink USDC/USD: deviation, stale, broken, negative or future data pauses payments (fail-closed); anyone can trigger the pause, only the owner resumes and only when the feed is healthy. Wired on Fuji since 5 Dec 2026 (200 bps, 26 h; before that the gate was unset) | `test_crisis_priceFeed_stale_broken_negative_allFailClosed`, `test_crisis_pricePause_stickyUntilOwnerResumes_anyonePokes` |
| Reentrancy | Yes | `nonReentrant` on every money path of treasury and pool; hostile-token tests | `test_crisis_reentrancy_redeem_hostileTokenCannotDoublePay`, `test_crisis_reentrancy_pool_redeemCannotReenterRedeemOrWithdraw` |
| First-depositor / share inflation | Yes | OpenZeppelin virtual shares plus a dead-share seed deposit at deploy | `test_crisis_inflationDonation_attackIsUnprofitable` |
| Control plane abuse | Yes | The L1 receiver can only brake, lower, revoke one pair or record; it cannot unbrake or move money; wrong source chain, sender or target is rejected | `test_unbrake_isOwnerOnly_controlPlaneCannotLiftABrake`, `testFuzz_property_noControlSequenceCanIncreaseSpendableOrMoveMoney`, `test_reject_wrongSourceChain` |
| Keeper and sentinel powers | Yes | One-way doors: they can brake, sweep within the rule, refill and settle, never loosen a setting or take money | `test_crisis_sentinelAndKeeper_oneWayDoor_cannotLoosenAnything` |
| Upgrades | No | No proxies; a fix needs a redeploy | — |

**Invariants** (random call sequences, `K2_Invariants.t.sol`): cash + vault covers encumbered, encumbered equals live receivables, spend never exceeds budgets, pool total assets equals its parts, pool share price never below par, no token created or lost, only passkeys change admin state.

**Static analysis:** Slither on the Float402 contracts, re-run on 5 Dec at commit 2334f05: 0 high, 23 medium, 0 real after manual triage of every finding (zero-initialised accumulators and flags, ignored ERC-4626 return values where the next transfer reverts on shortfall, `== 0` sentinels, one exact division); low findings are owner-only configuration or events after external calls. Triage table: `plan/raporlar/F-22-slither.md`. Not an audit.

**Known limits:** two vendors can see the same free money at the same moment (no on-chain reservation; exposure is bounded by each vendor's redeem threshold and the agent's buckets); an LP's share of open receivables cannot be withdrawn during a timelock delay (liquidity is cash only, terms up to 90 days); restrictive emergency changes to the pool also wait for the delay; the risk premium trusts the treasury's vendor statistics.

## 9. Tech stack

| Layer | Technology | Why this choice |
|---|---|---|
| Contracts | Solidity 0.8.x, Foundry, OpenZeppelin 5 | Fast tests and fuzzing; audited ERC-4626, ERC-721, P256 and timelock bases |
| Payments | x402 v2 with our `float402` scheme (EIP-712 cumulative receipts) | Standard 402 handshake; the treasury, not an intermediary, is the trust anchor |
| Admin keys | WebAuthn passkeys, P-256 precompile | Hardware-backed keys on the CFO's own devices, cheap to verify on Avalanche |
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
(cd contracts && forge build && forge test)           # 721 tests
(cd x402 && npm ci && npm test)                       # 26 tests
python -I -B -m unittest discover -s keeper/tests     # 64 tests
(cd web && npm ci && npm test)                        # 94 tests
bash scripts/f402-rehearse-local.sh                   # fresh anvil: deploy, 19 on-chain checks, the whole demo incl. maturity
(cd web && npm run dev)                               # http://localhost:3000 (add ?mock=1 for the labeled mock dataset)
```

Fuji deployment and the live demo follow the runbook `plan/kartlar/F-08.md` (deploy script, on-chain checks, driver phases, then `node scripts/build-manifest.mjs`).

**Environment variables** (dummy values in `.env.example`; deploy-script parameters in `plan/kartlar/F-08.md`):

| Variable | Required | What it is for |
|---|---|---|
| `FUJI_RPC_URL`, `RPC_URL` | Yes | Fuji C-Chain RPC endpoint |
| `PRIVATE_KEY` | Only to deploy | Fuji-only deployer |
| `FLOAT402_TREASURY`, `FLOAT402_ASSET`, `FLOAT402_CHAIN_ID`, `FLOAT402_FROM_BLOCK` | For `keeper/` | Treasury, USDC, chain and first block to scan |
| `PROXY_UPSTREAM_BASE_URL`, `PROXY_UPSTREAM_API_KEY`, `PROXY_PRICE`, `PROXY_VENDOR_PRIVATE_KEY`, `PROXY_PORT`, `PROXY_REDEEM_EVERY`, `PROXY_REDEEM_MAX_AGE_SECONDS` | For the vendor proxy | Upstream API, price per call, vendor key (pays redeem gas), batch thresholds |
| `BOUNDLESS_BASE_URL`, `BOUNDLESS_API_KEY`, `BOUNDLESS_MODEL` | Optional | Jev advisor model for the keeper |
| `L1_RPC_URL` | For L1 orders | RPC of the control-plane L1 |

**Tests (measured 5 Dec 2026, on the revenue and demo-term-unit build that is deployed as the Fuji v2 stack):**

| Suite | Command | Result |
|---|---|---|
| Contracts, all | `cd contracts && forge test` | 721 passed, 0 failed (34 suites) |
| of which Float402 | `forge test --match-path "test/float402/*"` | 474 (derived as 721 − 216 − 31; the per-suite counts of the earlier 445 are unchanged and the K-07 revenue suites `K8_Revenue*` add 29: treasury fee, term unit, pool share) |
| of which ProofVault | `forge test --match-path "test/proofvault/*"` | 216 |
| of which the early LienLink prototype | (rest) | 31 |
| Keeper | `python -I -B -m unittest discover -s keeper/tests` | 64 |
| x402 | `cd x402 && npm test` | 26 |
| Web | `cd web && npm test` | 61 |

## 12. Project structure

```text
.
├── contracts/
│   ├── src/float402/     Float402Treasury, Float402Receivables, Float402ReceivablePool, PasskeyApprover, Float402ControlReceiver, interfaces
│   ├── src/proofvault/   ProofVault, PolicyRegistry, RiskEngine, CircuitBreaker, MorphoMarketAdapter, ProofVaultLens, JevSentinel, L1 governor
│   ├── src/icm/          IcmPeer (Teleporter base)
│   ├── test/float402/    F1–F5 unit tests, K1 crisis, K2 invariants, K3 collateral, K4 multi-passkey, K5 timelock, K6 token bucket, K7 control plane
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
| Treasury, receivables, pool, passkey approver, timelock, control-plane receiver | Works in tests (721/721) and in the local end-to-end rehearsal; Fuji addresses in section 3.1 |
| x402 agent client and vendor proxy | Works (26 tests; live in the demo driver); the upstream API behind the proxy is a stub in the demo |
| Keeper (sweep, refill, rebalance, settle, spike brake) | Works (64 tests; ran with `--send` in the rehearsal) |
| Web panel | Works on live Fuji reads (94 tests); EN/TR toggle; wallet-less passkey relay live (gas only, passkey verified on chain); mock dataset only in development, labeled |
| ProofVault stack on Fuji | Works: deployed, read back and checked on chain (4 Dec) |
| L1 control plane | Contracts built and tested with a mock Teleporter; one real passkey-signed order on the L1 (governor #2) and governor #3 keyed to the CFO phone passkey deployed (section 3.3); ICM delivery: section 3.3 |

**What is mocked or simulated (also in `hackathon.json` → `mocked`):**
- The upstream model API behind the two vendor proxies is a local stub returning a canned virtual try-on result; the x402 payment, limits, brake and settlement around it are real.
- Maturity uses a demo term unit: on Fuji one "term day" is 60 seconds (30 term days = 30 minutes), set by the deployer and frozen after the first receivable; settlement and the automatic ERC-8004 "settled" feedback happen on Fuji (tx `0x32c561776786382322be0413d9d8fd302de7c0a9a7d01106caa8d175006b8be3`).
- The demo company's CEO and backup keys are software P-256 test keys; only the CFO key is a real passkey.
- USDC is the hackathon test USDC (`0x4B0a…562a`), not Circle USDC.
- The example company in the panel ("Drobe") is a label for the demo, not a customer.
- Development-only mock dataset in the web panel (`npm run dev` with `?mock=1`), always labeled "Mock data · not on chain"; the production build contains none (`npm run check:no-mock`).

**Known limitations:** no external audit; not tested on mainnet with real USDC; two vendors can see the same free funds at the same moment; an LP cannot withdraw its share of open receivables during a timelock delay; the setup key stays registered after deployment until two passkeys remove it; x402 vendors that accept Float402 receipts are few today, which is why the demo uses our own proxy.

**Revenue model (the first two streams are in the code and deployed on Fuji; the third is planned):**

| Stream | Who pays | How | Status |
|---|---|---|---|
| Settlement fee | Vendors | The vendor pays `feeBps` of each redeemed receipt (at most 1%, `IFloat402Revenue`). Only the `protocol` role (the deployer/operator) sets it; the company that owns the treasury cannot switch it off, and the protocol cannot touch the company's money or agents. Agents and their limits see the gross amount. | In code and tests; on Fuji 30 bps. Measured on Fuji: the receivable sold in the demo has face 0.02991 USDC = 0.03 minus the 0.3% fee (tx [`0x3042e0a4…f006a`](https://testnet.snowtrace.io/tx/0x3042e0a4601b078cf95ef6f4a5563529396b541016b8e0de7a91b7b68f6e006a), `Bought` event; advance paid 0.02691 USDC) |
| Financing share | LP pool | The pool pays `protocolShareBps` of the realized discount profit on each collected receivable (at most 20%). Only the pool owner, which is the timelock, sets it, so LPs see a change coming; the value is snapshotted per position at purchase and nothing is taken on a loss. | In code and tests; on Fuji 1000 bps (10%). At the demo's tiny amounts the share rounds to 0, so the proof is the on-chain setting and the tests, not a collected amount |
| Control panel subscription | Companies running agents | Treasury, agents, approvals and audit trail as a SaaS for finance teams | Planned, not in the code |

**Next steps (roadmap):** (1) external audit and longer fuzzing; (2) mainnet with Circle USDC and a capped pilot; (3) a permissioned LP pool (allow-list, KYC) and a licensed financing partner, since buying receivables is regulated in many jurisdictions; (4) live ICM delivery from the control-plane L1 (our own signature aggregator or a second validator); (5) a guardian role for instant restrictive pool actions; (6) gateways so standard HTTP APIs accept Float402 receipts without code changes; (7) advance before delivery (not built, by decision).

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
- *What if the company cannot pay?* Promises never exceed free assets, and deposits into or withdrawals from ProofVault must keep it at 110% of what it backs; beyond that the pool writes the position down for all LPs equally and nobody exits first at the old price.

## 16. License

MIT, see [LICENSE](LICENSE). Morpho Blue (BUSL-1.1) is used unmodified as a dependency and deployed on testnet only.

---

<sub>Built at the DeFi Hackathon by 4Vision × Team1 Türkiye. Started from the DeFi Hackathon template, based on the <a href="https://github.com/Team1-Turkiye/hackathon-template">Team1 Türkiye hackathon template</a>.</sub>
