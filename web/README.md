# LienLink web

Read-only Next.js 15 App Router dashboard. No wallet, secrets or environment variables are required.

```sh
npm install
npm run dev
```

Production: `npm run build` then `npm run start`. Checks: `npm run lint`, `npm test` (Node 22.18+).
Set Vercel's root directory to `web`; standard Next.js detection handles the build.

All chain IDs, public RPC URLs, explorers, contract addresses, market ID and LLTV are read from
`src/config/deployments.json`. ABI files under `src/abi` are supplied by the contracts role.
Null addresses display **Not deployed yet**, never fabricated balances or prices.

The browser reads public RPC endpoints, which must permit browser CORS requests. Reads refresh four seconds
after the prior request finishes, never overlap, and time out after 3.5 seconds per RPC call. Network IDs are
checked before publishing data. Individual read failures clear that value and retry; other cards stay usable.
The live indicator describes a recently successful block read, not a guarantee about every contract read.

Oracle countdowns use the browser clock between snapshots. NORMAL expires locally after `navAsOf + maxAge`;
FUSED takes precedence. Eligibility for actual transactions is always enforced by the contracts.
Morpho totals are the stored `market()` values (no offchain interest accrual simulation). The collateral
receipt metric is `LienReceiver.totalSupply()`, not collateral deposited into a particular Morpho position.

Phase 1 has no writes. tUSDC is a mock test token; the UI explicitly discloses this. No demo values are used.

## Float402 (card F-07)

Routes: `/` landing · `/panel` treasury · `/panel/payments` payments, brake and passkey unbrake · `/panel/vendor` one-transaction
redeem, receivable sale to the pool, settlement, ERC-8004 history and the pool's timelock · `/panel/cost` why Avalanche (measured
cost) · `/panel/passkey` approvals (K-03 M-of-N) and the CFO passkey of this device. `/proofvault` is unchanged.
Design: `hazirlik/tasarim/TASARIM-v2.md` (tokens at the top of `src/app/(float402)/float402.module.css`; Funnel Display, Funnel Sans
and Martian Mono through `next/font`, self-hosted at build time).

**Live by default.** Every number comes from Fuji reads (`src/lib/float402/chain.ts`; `events.ts` scans logs in 2,000-block chunks
from `deployBlock`, else the last 20,000 blocks), the optional receipt feed, or `cost.ts` `MEASURED` (the why-Avalanche inputs with
their source). A missing address shows **Not deployed yet**; a failed read shows **Read unavailable · retrying**, never a stale value.

`src/lib/float402/deployment.json` is written by F-08's deploy step, same shape:

```json
{"chainId": 43113, "deployBlock": null, "Float402Treasury": null, "Float402ReceivablePool": null, "VendorTreasury": null,
 "agents": [{"address": "0x…", "label": "try-on-agent"}],
 "vendors": [{"address": "0x…", "label": "Try-on API", "pricePerCall": "200000"}],
 "receiptFeedUrl": null}
```

Everything else is read from the chain: `owner` (the PasskeyApprover: keys, thresholds, operational flags, nonce), `receivables`,
`reputationRegistry`, the token buckets (`hourlyAvailable`, `dailyAvailable`; no clock reset), the collateral views
(`collateralInVault`, `vaultCoverageBps`, `rebalanceNeeded`), the pool (`totalAssets`, `liquidAssets`, `exposure`, `treasuryCoverage`,
`quote`) and, when the pool owner is a TimelockController, its delay and `CallScheduled` operations with their ETA. `chainId` 31337
points the panel at a local anvil (badge **Local rehearsal**). `src/lib/float402/site.ts` holds the repo and video links, the L1 plate
link (`L1_CONTROL_PLANE.txUrl`, now only the fallback) and optional passkey names.

F-10 adds two optional keys to `deployment.json` (a missing key is null): `"Float402ControlReceiver": "0x…"` and
`"l1": {"chainId": 161901, "name": "…", "governor": "0x…", "orderTx": "0x…", "orderTxUrl": "https://…", "deliveryTx": "0x…"}`. The Why
Avalanche L1 plate reads them: no order tx = **preview** chip; order tx without `deliveryTx` = "Freeze order signed and recorded on our L1
(link); on C-Chain the same freeze is applied by passkey"; `deliveryTx` = "Delivered to C-Chain over ICM (link)". Delivery is never
claimed without `deliveryTx`. A treasury with a non-zero `controlPlane()` shows it on the Treasury screen, and `BrakeCause` 4 reads
"Frozen by the L1 control plane" everywhere. ABIs: `node scripts/export-abi.mjs` after `forge build` (writes `src/abi/float402/*`).
In dev, `?mock=1&l1=none|delivered` switches the mock plate state.

**Mock only in development:** `npm run dev`, then any route with `?mock=1`. The dataset (`src/lib/float402/mock.ts`) is loaded by a
dynamic import inside a `NODE_ENV !== "production"` branch; every mock screen shows **Mock data · not on chain** (`data-mock="true"`)
and mock transactions say *not sent*. Checks: `npm run build && npm run check:no-mock` (no mock dataset in the production build);
`npm run check:viewport -- http://localhost:3000` against `npm run start` (live, `?mock=1` ignored) and with `--mock` against
`npm run dev` (1280x720 and 1920x1080, screenshots in `.next/viewport/`). Never run both servers together; build again after `dev`.

**Passkeys.** The CFO creates the passkey on `/panel/passkey` (P-256, user verification required). The page keeps only the credential
id and the public key (`localStorage` key `float402.passkey`) and shows `qx`/`qy` to copy for the deploy or for `addKey`. A passkey
works only on the origin that created it (localhost and the hosted domain are different relying parties): create it on the origin used
for the demo. Approving computes `actionHash` locally and on chain (they must match), asks for the passkey, then the connected wallet
relays `PasskeyApprover.execute` (it pays the gas; nothing secret is in the page). Below the threshold the approval is only recorded
and the Approvals screen shows k of M.
