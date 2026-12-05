# V3-KURULUM: Float402 v3 on Fuji, L1 re-point, live demo, settle

Status: **DONE up to step 6** (steps 1-6 of the brief); step 7 (the CFO's new L1 order from the phone) is the chief's, after the
Vercel release. Branch `gelistirme` in the main checkout `app`, local commits only (no push, no Vercel). Approval: Serdar 08:43
("Önce vekile bağla, sonra v3": Fuji v3 deploy + demo + 30 min maturity settle; the one L1 `setPeer`). No other network, no
mainnet. Secrets were never printed: the runner redacts its child output, the L1 `cast send` read the key from `.env` inside a
command substitution. Logs: `hazirlik/kayitlar/v3-*.log` (outside the repo).

## 1. Balances

| Wallet | Before (09:07) | After (09:46) |
|---|---|---|
| deployer `0xc3deEafb…6ddC` AVAX | 0.685538 | 0.685538 |
| deployer USDC | 180.000315 | 10.000615 (-170 = seed 10 + fund 100 + LP 60; +0.0003 settlement fees: 0.3% of 0.10 USDC redeemed, deployer is feeRecipient) |
| keeper `0x1df6E8F6…F1C6` AVAX | 0.049641 | 0.049105 |
| term vendor `0x0FdcA33f…1508` AVAX | 0.050000 | 0.050000 |
| deployer PVLT (L1) | 999998.994380 | 999998.994347 |
| L1 relayer `0x3161A5d6…6c58` PVLT | 0.999809 | unchanged (no top-up, see 3) |

Fuji gas price 160 wei the whole time: the 38-tx deploy cost about 0.000000004 AVAX. USDC: seed 10 + treasury fund 100 at the
deploy, LP 60 in the demo = 170 (`LP_USDC=60000000` added to `.env`; faucet locked until 6 Dec 02:56 UTC).

## 2. Deploy (Fuji 43113)

- `dryrun` (forge simulation on live Fuji, env `PROTOCOL_FEE_BPS=30 POOL_PROTOCOL_SHARE_BPS=1000 TERM_UNIT_SECONDS=60 TERM_DAYS=30`,
  CFO passkey from `.env.float402`): 38 transactions, 34.46 M gas estimated, "dry run ok (with the CFO passkey) · VENDOR_AGENT_ID 376"
  (`v3-dryrun.log`; the forge `etherscan` ERROR lines are trace decoding of the Chainlink feed source, harmless).
- v2 records kept before the deploy: `contracts/deployments/43113-float402-v2.json`, `43113-float402-demo-v2.json` (the old demo log,
  v1+v2 steps); the new demo log starts empty.
- `deploy --force --go` 09:09:04-09:11:08: **ONCHAIN EXECUTION COMPLETE & SUCCESSFUL**, 38 transactions, 25,324,230 gas, first block
  62129260 (`v3-deploy.log`). Then `checks`: 35 ok + the 2 expected L1 FAILs (`receiver.peer() == L1 governor`, `peerChainId`): the new
  receiver had no peer yet (same as v2); fixed in step 3.

| Contract | Address | deployTx |
|---|---|---|
| Float402Treasury | `0xde7e0d7d04655b466ffbfc1f64cbe4b8b133f51d` | `0x513e2a3463d21e706719948449cfea6af583d72a9d357048c5785cfa1571f69b` |
| Float402Receivables (company) | `0xa01e19dfcecd74b9ecd7dd45d56bc5bcb79a13b8` | same as the treasury |
| VendorTreasury | `0x28edd25c1a72785eed27b58e0220ea80b18441ea` | `0x01e9eaccbf03e81aacf5c989ded6a92210f5ff415dc4e3d9e1449cdd5a0662e6` |
| Float402Receivables (vendor treasury) | `0x4aaab1c46e631d1f56db75013deb5481fef4bb43` | same as the vendor treasury |
| Float402ReceivablePool | `0x8d33b34e4d02595ad1e5b66bd92d0d27753b6712` | `0x762b614947d3145a6c5d2f1c08c2b51a846f65e3e774705a5f148d66f55915ab` |
| PasskeyApprover | `0xe5a7866ad54ca3fea647d2370093e71a149ce155` | `0x208d3d0dd161662445a15d8fe64626b092dcf815cf56d9dabd78f861486e1a22` |
| TimelockController | `0x4770f50795497b119e77e495c7bdf0878859f241` | `0xc133d209525312d78b3977f64b36593e18fa88059bdb35a8ff3889d8a4a26e88` |
| Float402ControlReceiver | `0x7efab9c735c28ef63515b50edcee2f54d4292e24` | `0xca3938a2842752da5d8f990472976b0115f13deec469c0e8b4b099f40f2fc501` |

Measured on chain right after the deploy (`cast call`):
- price gate: `priceGate()` = (0x97FE42a7…EB73, 200, 93600), `priceGateStatus()` = (true, 0); set in the deploy, tx
  `0xcd5889449655cddc9dae53f9daba6a48bd9948d3709e6a75d416323e0f84163a`.
- `treasury.protocol()` = approver `0xE5A7866A…e155`; `transferProtocol(approver)` tx
  `0x0792266a497c951f46e517ef652daccb0c485546fd1245b65ef116a1327b7f84` (the last of the 38).
- `approver.isOperational(treasury, setAgent)` = **false** (limit change = 2 passkeys); `isOperational(treasury, unbrake)` = true.
- CFO passkey `isKey` = true (registered at deploy, `cfoKeyAtDeploy: true`; no add-cfo); `keyCount` 4 (setup, CEO, backup, CFO).
- fee 30 bps, feeRecipient deployer, termUnit 60, pool protocolShare 1000, timelock delay 120, `reservedTotal` 0.

## 3. L1 re-point (governor #3) and Fuji receiver.setPeer

- Simulation first (`cast call … --from deployer`: ok, `cast estimate` 33,633 gas).
- **L1 (161901) `setPeer(0x7fc93d85…10d5, 0x7efab9c7…2e24)` on governor #3 `0xd7efc0763f70bc2472b591111238c7ed3e75234e` from the
  deployer: tx `0xf84a43530526bf74d2adddab5e6d546de7372232b16e6709b2b576a1c3bcfe06`**, L1 block 11, status 1, gas 33,276, event
  `PeerSet`. Before: peer `0xB3edB595…8e07` (v2 receiver); after: `0x7efAb9c7…2E24`, peerChainId unchanged (C-Chain).
  (`v3-l1-setpeer.log`)
- `l1-cfo` dry run first: plan = only "[Fuji] receiver.setPeer(L1, governor #3) via 2 approvals". The L1 relayer had 0.999809 PVLT,
  below the runner's 1 PVLT top-up target, so the run used `F402_L1_RELAYER_GAS=0.5` (an existing option) to avoid a second,
  unapproved L1 transaction. Allow-list role 1 already, governor deploy step done.
- `l1-cfo --go`: Fuji `approver.execute(receiver.setPeer(L1, governor))` 1/2 `0x57de9e0cf6e7c43e95951f493919bf6ee1ed6644ddd7eee2f997045983be4e97`,
  2/2 `0xa23caba0ddced50069893670fc06232e6a341cc00ea98a5a6eaa61d0c9a3a255` (`PeerSet` L1 0xc15adb65…8723, governor #3).
  Then `checks` with the governor #3 JSON: **37 ok, 0 FAIL** (`v3-l1-cfo-go.log`), including `receiver.peer() == L1 governor`,
  `receiver.peerChainId() == L1 blockchainID`, price gate set/ok, `protocol() == approver`, `isOperational(setAgent) == false`.
- `contracts/deployments/161901-float402-cfo.json`: `peer` = v3 receiver, `peerSetTx` = the L1 tx above, `peerSetBlock` 11; the old
  pair (v2 receiver, `0x3669…39db`) and the old CFO order (`0x77ec…79cd`, sent to the v2 receiver) moved into `previousPeers` /
  `previousOrders`. The current `orderTx` field still holds `0x77ec…` (so the web plate still links it) until `l1-cfo --record`
  replaces it with the new order.

## 4. Demo (`demo --go`, 09:12-09:17) and rate

Default phases liquidity, calls, reserve, runaway, unbrake, sell, keeper (`v3-demo.log`, exit 0, 14 transactions):

| Phase | Tx | What |
|---|---|---|
| liquidity | `0x92dc30864e7f1e4cd6e6cc69f5f4bd71a0e05984fade9bea1626d8c4099d858b` | LP approves the pool |
| liquidity | `0xf6ef87cdc387308c85b22a74d0be172ea3d10651ffaaa0b1ef90b8b7f4cfd954` | LP deposits 60 USDC |
| calls | `0x848aaf41c94fe2e370aae45b92e1782821dcd944d355bce42a6e09d667f13867` | pay-now redeems ONE batch (6 calls, 0.03) |
| calls | `0xe2bfd4207046fd27581ba1279903452c9377773366a5ffff1dc7bf84b623b079` | term redeems ONE batch, receivable #1 0.02991 due 06:43:17Z |
| reserve | `0x70c6f3f5379bac3cc59eadee835ddd5249352a16b4b614584f557e6106f865a9` | `Reserved` 0.02 USDC for 600 s, before serving |
| reserve | `0x22a16a96d3ca388660e7495e32cc1b8d754f93022ab7b70efad1971f8d6d958b` | redeem from the hold: `ReservationUsed` 0.015, receivable #2 0.014955 due 06:43:27Z |
| reserve | `0x55c9080ffe0bbe32ea3ba1726d2191fce6fe977565ce60ee14c41f115936156a` | `ReservationReleased` 0.005; `reservedTotal` 0 |
| runaway | `0x9440587f0565229d3cfa8c21fd3ffe09d646ad9964b2f93b3dd6c32f1b9ec5ca` | pay-now redeems 4 calls (0.02) |
| runaway | `0xd9ef6eb365c74f1c3a63af10d011e28214e879e5bedd24627018c2bc8c733dba` | term redeem -> `AgentBraked` cause velocity, 0.02 refused |
| unbrake | `0x8a4b923d81fe9a59a613b27616595ee14e8020c415edd3ffaa942d4cdd54db5e` | `approver.execute(unbrake)` 1/1 (signed by the software setup key) |
| unbrake | `0x2c78beafc6d520a1eedcaf33871f6793a737e4e66d784ff905528ab0ea2f8d31` | resumed call redeemed after 140 s refill |
| sell | `0x730f961e66ca01bb48044f1cafcc1c45188072a5ab30171edcdb002c04bb3b4f` | approve receivable #1 to the pool |
| sell | `0x2d419e9a850667ea3c61f00a9063c44fb18388556434e5f3111a55f71b29c78c` | `Bought` face 0.02991, advance 0.02691 |
| keeper | `0x4ef3aad653dbf3815f9f268f859769af22cd076facbd4cf8fcdf180092f3b987` | sweep 97.894865 USDC into ProofVault |

Numbers: calls 6/6 per vendor; reserve session 3 served inside the hold; runaway 14 attempts per vendor -> **4 served + 10 refused
before service** (`insufficient_available`, upstream 8x for 8 served; F-27 predicted 4), term vendor's redeem braked the agent,
then 3 + 3 `agent_braked` refusals (upstream 0x); unbrake; sale; sweep. 52 receipts in the feed.

`rate --go` (09:18): `0xff95f3cba3cea73c05926fe2a57f1c2b1cae23dcc21fa27040dd7acc7eb3dcd4` (1/2) +
`0xdc842c4564a408fa67e1ae2f01189f5f012699df286c1a56a74fdf9794cacae0` (2/2), ERC-8004 agent 376, value 90; the receipt has a log of the
reputation registry `0x8004B663…8713` (`v3-rate.log`). `harden` was NOT run (KARARLASTIRILACAKLAR #8 still open).

## 5. Maturity: keeper settle

Watcher (`hazirlik/kayitlar/v3-keeper-settle.log`): waited for chain time >= dueAt(#2) + 45 s, then at 09:44:29 ran
`demo --phases keeper --go` once (exit 0, 09:44:58). The keeper (dry run first, then `--send`) sent 3 transactions from the keeper wallet
`0x1df6e8f6…f1c6` to the treasury; receipts checked with `cast receipt` (`v3-settle-receipts.log`):

| Tx | Block | What (decoded from the receipt) |
|---|---|---|
| `0x4c464752ae638aa17fb2e376f6c9c7f1a1415c11d18e51611e4c454ba01e3084` | 62130474 | `settle(1)`: `ReceivableSettled(1, holder = pool 0x8d33…6712, paid 29910)`, receivable burned, ERC-8004 `NewFeedback` on the registry `0x8004b663…8713` (agent 376), `ReputationWritten(term vendor, 376, 100, ok)` |
| `0x911d1e46c3261f869309d526b64d06d3b33870207cc489a786e0ee7168e7a527` | 62130477 | `settle(2)`: `ReceivableSettled(2, holder = term vendor 0x0fdca33f…1508, paid 14955)`, `NewFeedback` (agent 376), `ReputationWritten(…, 100, ok)` |
| `0x4ff0def046fc02f62351ccf32bb5d23e8c8ded1bf0793fe3a0f60af989bd91c7` | 62130481 | `refill(44865)`: ProofVault withdraw back into the cash drawer, `Refilled` |

After: company promised (receivables) 0, ProofVault 97.85 USDC, pool liquid 70.000009 USDC (paid 0.026919 more), term vendor wallet
0.095766 USDC (+0.014955). The pool still lists position #1 as open: `collect` was not called (open item 3).

## 6. Routescan source verification

`forge verify-contract … --chain 43113 --watch` with the constructor args from `broadcast/…/run-latest.json`
(`v3-verify.log`): Treasury and Pool "Pass - Verified"; Receivables x2, VendorTreasury, PasskeyApprover, ControlReceiver and
Timelock "already verified" (same bytecode as v2, Routescan matched them). Check with `getsourcecode` on the LOWER-CASE address:
**8/8 VERIFIED** (Float402Treasury x2, Float402Receivables x2, Float402ReceivablePool, PasskeyApprover, Float402ControlReceiver,
TimelockController; solc 0.8.39). Side effect: forge also submitted the "already verified" ones to Sourcify (public, no secret).

## 7. Files changed (this commit)

- `contracts/deployments/43113-float402.json` (v3, written by the deploy script + `checks`), `43113-float402-demo.json` (v3 demo log:
  wire-l1, demo, rate, keeper settle), new `43113-float402-v2.json` + `43113-float402-demo-v2.json` (v2 records),
  `161901-float402-cfo.json` (peer = v3 receiver, history fields).
- `contracts/broadcast/DeployFloat402.s.sol/43113/` (forge broadcast + dry-run JSON): left untracked, NOT committed (no Float402 broadcast
  was committed for v1/v2 either; only the ProofVault one is tracked). A scan for the `.env` / `.env.float402` secret values in it
  and in every committed file found 0 hits. The chief can commit it as deploy evidence if wanted.
- `web/src/lib/float402/deployment.json` (v3 addresses, deployBlock 62129260, receiver v3, l1.governor #3, l1.orderTx still `0x77ec…`),
  `web/src/lib/float402/competitors.ts` (the Float402 source link pointed at the v2 treasury; now v3). web 99/99 after the change.
- `README.md`: L5 + §11 test counts (766 / 74 / 38 / 99; Float402 519 in 22 suites), §1 status, §3.1 v3 table with deploy txs and the
  previous deployments line, §3.2 v3 run (reserve phase, new runaway numbers, settle), §3.3 governor #3 re-pointed (L1 tx, Fuji
  approvals; 0x77ec marked historical v2; CHIEF comment for the new order), §6 redeem order with the hold, 110% at mint/reserve,
  §8 Mermaid (proxy `reserve`/`release`, keeper releases holds), components, design decision 4 (limits = 2 passkeys), §8.1 (security
  paragraph, admin-key row, collateral row + K9 tests, promised-money row, new "Reservations misused" row, reentrancy row C12 closed,
  reservation invariants, known limits), §11 env table (`PROXY_RESERVATION_*`), §12 test list, §13 (status rows, mocked settle tx,
  known limitations, fee row: protocol role = approver), §15 FAQ.
- `hackathon.json`: deployments rebuilt by `manifest` (ProofVault stack + Float402 v3 + L1 governors #2/#3), Float402 addresses
  lower case + `verified: true` (Routescan `getsourcecode` on the lower-case address), demoTransactions 29 -> 23: 3 historical rows
  (0x2887 governor #2, 0x32c5 v2 settle, 0x77ec CFO order to the v2 receiver, all labeled "Historical"), the L1 setPeer `0xf84a…`, and
  19 from the v3 demo log (wire-l1 2, LP deposit, redeems, reserve/redeem/release, unbrake, sale, sweep, rating 2, settle 2, refill);
  the 25 other v1/v2 rows were removed (the v2 ones stay in `43113-float402-demo-v2.json`). Description mentions reservations; `mocked`:
  maturity note (v3 settle txs, v2 historical), L1 note (0x77ec sent to the v2 receiver; re-pair tx), setup key signs the demo unbrake.
- `plan/raporlar/V3-KURULUM.md` (this report). `.env`: `LP_USDC=60000000` (gitignored, not committed).

## 8. Checks

- Tests on this checkout (09:20-09:48): forge **766/766** (38 suites; Float402 519, ProofVault 216, LienLink 31), x402 **38/38**, keeper
  **74/74**, web **99/99** (after the deployment.json + competitors.ts change).
- `node scripts/check-submission.mjs`: 80 ✓; only the 2 expected video ✗ (README "Demo video" row, `links.demoVideo`) and 1 warning (Float402Receivables deployTx created the treasury: it is created by the treasury constructor, README says so) (`v3-check-submission.log`).

## 9. Open items (for the chief)

1. **Vercel** release with the v3 `web/src/lib/float402/deployment.json` (the live site still reads v2), then Serdar's phone order
   (/panel/passkey -> "Freeze agent from our L1"); then `node scripts/f402-fuji-run.mjs l1-cfo --record <L1 tx>` (rewrites
   `orderTx` in the cfo JSON and the web plate), `manifest` again (then lower-case the Float402 addresses again and set `verified`),
   README §3.3 CHIEF comment and the `mocked` L1 note.
2. Until the new order: the web plate (`l1.orderTx`) still links `0x77ec…`, which went to the v2 receiver.
3. Pool `collect(treasury, 1)` was not called on Fuji (permissionless; books the settled position, refunds the 10% holdback to the
   seller, takes the protocol share). README does not claim it on Fuji; the local rehearsal does it.
4. `harden` (remove the software setup key) not run: KARARLASTIRILACAKLAR #8.
5. Texts outside the repo README still name v2 (SUNUM-5DK, VIDEO-OKUMA, JURI-SORULAR in `hazirlik/`): not touched here.
6. The v2 contracts were not touched (no transaction to them).
