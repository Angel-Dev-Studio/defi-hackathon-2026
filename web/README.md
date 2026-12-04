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
