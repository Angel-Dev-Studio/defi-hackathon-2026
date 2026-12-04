# F-08 · Local rehearsal report ("local fork rehearsal")

Özet (TR): Dağıtım betiği + canlı demo sürücüsü yerel anvil'de baştan sona iki kez koştu: (a) yerel mod (31337, zaman ileri sarma dahil, 21 işlem),
(b) Fuji yolu provası (31338: ortam değişkeni adlarıyla parametre, taze rastgele anahtarlar, 4 onaylayıcı anahtarı, gerçek bekleme; 15 işlem).
Zincir üstü son durum denetimi her ikisinde 19/19 geçti. Fuji'ye ve başka hiçbir kamusal ağa işlem gönderilmedi. Burada gösterilen her şey
`local fork rehearsal` etiketlidir ve aşağıdaki `mocked` listesine girer; sabah gerçek Fuji koşusu `plan/kartlar/F-08.md` ile yapılır.

## What was run (all on a throw-away local anvil node; no public network)

```
bash scripts/f402-rehearse-local.sh        # chain 31337: fresh anvil -> deploy -> on-chain checks -> driver, all phases (incl. time travel)
bash scripts/f402-rehearse-fuji-path.sh    # chain 31338: the non-local code path exactly as on Fuji (env-var parameters, random keys, no time travel)
```
The first is, in order:
1. `cd contracts && forge script script/DeployFloat402.s.sol --rpc-url http://127.0.0.1:8545 --broadcast`
2. `node scripts/float402-deployments.mjs 31337 --rpc http://127.0.0.1:8545`  (adds deploy tx hashes, per-step gas, on-chain end-state checks)
3. `cd x402 && node --experimental-strip-types demo/driver.ts --deployment ../contracts/deployments/31337-float402.json --rpc http://127.0.0.1:8545 --log ../plan/raporlar/F-08-prova-txs.json`

Transcripts: `F-08-prova-output.txt` (+ `-txs.json`, every driver tx with gas) and `F-08-prova-fuji-path-output.txt` (+ `-txs.json`).
`forge test`: 605/605 (contracts/src and tests untouched). The only change outside new files: `x402/src/client.ts` gets a backward-compatible
`extraChainIds` option so the agent client accepts a local chain id (`npm test` in x402: 26/26); `scripts/build-manifest.mjs` also reads the Float402 deployment
JSON and the driver log for 43113/43114.

## Local deployment (chain 31337, deterministic for anvil account 0)

| Contract | Address | deployTx |
|---|---|---|
| MockERC20 (USDC, MOCK) | 0x5FbDB2315678afecb367f032d93F642f64180aa3 | 0xc648ecd2…337d |
| TestVault (ProofVault stand-in, MOCK) | 0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0 | 0x2920751c…1ac2 |
| MockReputation (ERC-8004, MOCK) | 0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9 | 0x4fc51e91…e012 |
| Float402Treasury (company "Drobe") | 0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9 | 0x8bed16c9…2899 |
| Float402Receivables (created inside the treasury constructor) | 0x856e4424f806D16E8CBC702B3c0F2ede5468eae5 | same tx as the treasury |
| VendorTreasury (pay-now vendor's own treasury) | 0x5FC8d32690cc91D4c39d9d3abcBD16989F875707 | 0x14806ee3…a3ca3c |
| Float402ReceivablePool | 0x0165878A594ca255338adfa4d48449f69242Eb8F | 0x49ff5e0a…57b9 |
| PasskeyApprover | 0xa513E6E4b8f2a923D98304ec87F64353C4D5C853 | 0x5b487334…fc61 |
| TimelockController (delay 120 s) | 0xc5a5C42992dECbae36851359345FE25997F5C42d | 0xd0e35b43…9425 |

Recipe followed exactly (K-04 card): approver 1-of-1 -> keys -> operational selectors (`unbrake`, `setAgent`) -> timelock
(proposers `[approver]`, executors `[address(0)]`, admin 0) -> approver allow-lists timelock -> `pool.transferOwnership(timelock)` -> thresholds 1/2 last.
D7: before any LP the deployer deposits the seed (10 USDC) with the shares sent to `0x…dEaD` (dead shares: ERC-4626 inflation guard).
On-chain end-state checks after the broadcast (`cast call`, run by `scripts/float402-deployments.mjs`): **19/19 ok** on both chains (pool owner == timelock,
treasury owner == approver, delay 120, approver is proposer and canceller, executor open, deployer and approver are NOT timelock admin, thresholds 1/2,
timelock allowed on the approver, operators, sentinel, treasury allowed in the pool, pool seed present, float funded, receivables link, key count).

## Driver run (chain 31337): what each phase proved

| Phase | Result |
|---|---|
| calls | 6 calls per vendor at 0.005 USDC; each vendor redeems ONE batch tx: pay-now `0x04e326d0…` (205,581 gas, paid 0.03 USDC for 6 calls), term `0xefd39299…` (302,695 gas, ReceivableCreated #1 0.03 USDC due in 1 day) |
| runaway | hourly limit 0.10 USDC across two vendors: 14 attempts each -> 8 served, **6 refused BEFORE service** per vendor (`insufficient_available`; the upstream service ran 16x for 16 served calls). Redeems: pay-now `0x3b6b61b1…` paid 0.04; term `0x7c22101f…` -> **AgentBraked cause Velocity**, refused 0.04 (the on-chain spend gate; the receipt stays valid). Next 6 attempts: `agent_braked`, upstream ran 0x |
| unbrake | CFO key, ONE approval (operational): `0xfddce9db…` AgentUnbraked (140,425 gas). Same hour: still refused (limit used). After one hour (local time travel) calls resume; term batch `0x3771d2c4…` creates receivable #2 (0.055 USDC) |
| sell | term vendor sells receivable #1: quote advance 0.026991 now, entitled 0.027 (holdback room 0.003); `0x7adc9129…` (336,526 gas); wallet 0 -> 0.026991 USDC; pool exposure 0.027 |
| keeper | `python keeper/float402_keeper.py` dry run `sweep 97930000`, then `--send`: treasury float 99.93 -> 2 USDC (= floatTarget), 97.93 USDC into the vault stand-in under the 110% collateral rule (`0x61e22fb8…`, 130,668 gas) |
| govern | two passkeys (setup + CEO) schedule `pool.setParams(900,90)` on the timelock: CallScheduled (public, LP can exit); after the 120 s delay anyone executes `0x1a630fa5…` (48,056 gas); base rate 800 -> 900 bps |
| maturity (local only) | anvil +1 day +1 h; keeper `--send` settles receivables #1 and #2 and refills 85,000 from the vault; `pool.collect(treasury,1)` `0x38c4071a…` books received 0.03, refund to the seller (holdback) 0.003; promised 0.085 -> 0; pool totalAssets 1010 -> 1010.000009 (LP stake 1000.000008) |
| ERC-8004 | settlement wrote automatic feedback (mock registry: value 100, tag `settled`); manual `rateVendor(payNowVendor, 90, "quality")` with two passkeys: `0x92a4a303…` + `0x74fb6a09…` (registry calls 3, last value 90). The pay-now vendor was given an `agentId` (terms 0 days) so this works the same day, no 1-day wait |
| receipt feed | `GET http://127.0.0.1:8402/receipts` -> `{"receipts":[{at, receipt, status}]}` (54 entries; 200 served / 402 refused), the exact shape F-07 `feed.ts` reads |

Final balances after the run (USDC): company treasury float 2, idle in vault 97.845, promised 0; pay-now vendor treasury 0.07; term vendor wallet 0.084991
(0.026991 advance + 0.055 receivable #2 + 0.003 holdback refund); pool totalAssets 1010.000009; seed shares dead; agent spent this hour 0.

## Fuji-path rehearsal (chain 31338, `scripts/f402-rehearse-fuji-path.sh`)

Same deploy script and driver with `31338` treated as "not local": all parameters from environment variable names, fresh random setup / CEO / backup keys,
a 4th approver key given as a public CFO key only (what the real passkey will be), pre-existing USDC / vault / registry contracts passed by address,
**29 transactions, 20,314,726 gas**, 19/19 checks, then driver phases liquidity, calls, runaway, unbrake, sell, keeper, govern (really waited ~2 minutes of
CHAIN time), rate (maturity skipped as on Fuji): 15 transactions, 2.69 M gas, every phase passed. Found and fixed by this rehearsal: the timelock wait must
follow chain time (a busy dev node runs ahead of the wall clock); the client must accept a non-Fuji chain id; the keeper log must be filtered to its own sender.

## What is labeled "local fork rehearsal" and must go in the `mocked` list (hackathon.json) for any submission that shows it

- Everything in this report: chains 31337 / 31338 are local nodes, not deployments. None of it may appear in `deployments` / `demoTransactions` (build-manifest reads only 43113 / 43114).
- Mock USDC, ProofVault stand-in (`TestVault`) and ERC-8004 registry (`MockReputation`): replaced by the real Fuji addresses in the Fuji run.
- Time travel (hour roll, 1-day maturity, timelock fast-forward): anvil only. On Fuji the maturity settle of the 1-day term cannot be shown before the term passes.
- The vendors' upstream model API is a stub in the driver (a canned try-on JSON); the x402 payment, limits, brake and settlement around it are real. The vendor proxy in front of a real LLM (Boundless) is not exercised (see below).
- Software P-256 keys stand in for passkeys (placeholder CEO/BACKUP keys are public test scalars locally); a real passkey signs in the browser (F-07 `/panel/passkey`).

Suggested `mocked` strings (English) for hackathon.json:
- "Upstream model API behind the two vendor proxies: a local stub returning a canned virtual try-on result (the x402 payment, limits, brake and settlement around it are real on Fuji)"
- "Maturity and settlement of the 1-day term receivable is shown only on a local anvil node ('local fork rehearsal', time-travelled), because a 1-day term cannot elapse before submission"
- "CEO and backup keys of the demo company are software test keys; only the CFO key is a real passkey"

## Boundless base URL (measured, read-only HTTP GET, no key)

- `GET https://api.boundlessapi.com/v1/models` -> **401** JSON `{"error":{"message":"Invalid token ...","type":"new_api_error"}}`: the endpoint exists and is an OpenAI-style gateway that wants a Bearer token.
- `GET https://api.boundlessapi.com/v1` -> 404 `Invalid URL (GET /v1)` (the bare base is not a route, as expected); `GET /` -> 200 HTML console page.
- So `BOUNDLESS_BASE_URL=https://api.boundlessapi.com/v1` (the keeper default) is the right base. **Still open (needs the owner's key):** the model name for `BOUNDLESS_MODEL`, that a chat completion returns 2xx, and the price per call.

## Gaps and honest limits

1. The ProofVault is a plain ERC-4626 stand-in locally. On Fuji the real ProofVault (reserve-first withdrawals) is used; the runbook's dry run (a simulation against live Fuji state, sends nothing) proves the constructors and `fund` / `deposit` accept it, but `sweep` / `rebalance` / `refill` against the real vault are first exercised in the live run.
2. The hourly limit is a fixed clock-hour window; the driver refuses to start in the last 15 minutes of an hour on a live chain (`--force` overrides) and aligns anvil's clock locally.
3. Approver keys: the software setup key (`SETUP_P256_KEY`) stays a registered key after deployment. Removing it needs two approvals (`removeKey` is critical); not automated (runbook step 11). If placeholder CEO/BACKUP keys were used on Fuji, a public scalar would let anyone satisfy 2-of-N: the runbook forbids that (`ALLOW_PLACEHOLDER_KEYS` stays off).
4. The Fuji deployer needs about 20.3 M gas for the Float402 stack: about 0.51 AVAX at an assumed 25 gwei, 0.02 AVAX at 1 gwei. Check `cast gas-price` first.
5. The receipt feed is served from the demo machine (`127.0.0.1:8402`); a browser on the Vercel site can only read it through a public tunnel, and only while the driver runs (on-chain `Redeemed` events stay).
6. ERC-8004 on Fuji: `rateVendor` writes a public rating for `VENDOR_AGENT_ID` (default 1, an agent that exists on the Fuji identity registry per DURUM but is not ours). The owner must approve this write or register an agent of their own.
