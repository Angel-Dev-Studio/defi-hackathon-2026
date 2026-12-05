// F-39: the /pitch deck as data. Eleven video slides (1280x720) for the jury video and the PDF. Pure (no React, no JSON
// import, no viem) so node --test can check it. Every figure on a slide comes from here, and every figure here comes from
// a source module (cost.ts, deployment.json, competitors.ts) or from a contract constant / README measurement named next
// to it; the dictionaries only carry {placeholders} for them (pitch.test.ts checks both).
import { MEASURED, redeemCostE8, usdSig } from "./cost.ts";
import { CHECKED } from "./competitors.ts";

export const PITCH_SLIDES = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10", "s11"] as const;
export type SlideId = (typeof PITCH_SLIDES)[number];

/** The calls that share one batch redemption in the cost example (README §6 step 4, landing "fact" line). */
export const BATCH_CALLS = 100n;

/** A full batch-redemption transaction (21,000 base gas and calldata included): 205,581 gas, the local rehearsal's first
 *  batch redemption (README §6 step 4, plan/raporlar/F-08-prova.md), priced with cost.ts's measured inputs. */
export const FULL_TX_GAS = 205_581n;
/** The per-call ceiling README §6 states for that full transaction shared by BATCH_CALLS calls: under $0.0001 (USD * 1e8). */
export const PER_CALL_CEILING_E8 = 10_000n;

/** Contract constants (contracts/src/float402): MAX_FEE_BPS = 100 and MIN_VAULT_COVERAGE_BPS = 11_000 in
 *  Float402Treasury.sol, MAX_PROTOCOL_SHARE_BPS = 2_000 in Float402ReceivablePool.sol. pitch.test.ts reads the sources. */
export const CONTRACT = { maxFeeBps: 100, minVaultCoverageBps: 11_000, maxProtocolShareBps: 2_000 } as const;

/** README measurements from the header (tests), §2 (P-256 gas) and §8.1 (Slither). */
export const README_FACTS = {
  /** §2: one precompile call, about 30.8k gas (Fuji, 4 Dec 2026). */
  p256PrecompileGas: "30.8k",
  /** §2: an entire execute call including Solidity P-256 verification, about 380k gas (forge tests). */
  p256SolidityGas: "380k",
  foundryTests: 781,
  keeperTests: 74,
  x402Tests: 41,
  relayerTests: 4,
  slitherHigh: 0,
} as const;

const EVENT_DATE = "2026-12-05"; // Organizer's pitch template, cover slide.
const WEB_TESTS = 125; // npm test in web/ on the F-39b worktree.
const WEEKLY_HOURS = 20; // Jury notes, answer 8: more than 20 hours per week.
const FUJI_YIELD_PCT = 0; // README, opening example and §13.
const FUJI_APPROVALS = { unbrake: 1, critical: 2, device: 1 } as const; // README §3.2, §7 and §8.1.

/** README §3.2 and hackathon.json demoTransactions: one live Boundless x402 redemption. */
const BOUNDLESS_ROUND = {
  paid: "0.005",
  vendor: "0.004985",
  tx: "0x8e6478688b9d3e9c0222181e303903e3606fba0714f276b5e41f321f7c55466e",
} as const;
const FUJI_EXPLORER = "https://testnet.snowtrace.io";

/** The deployment.json fields the deck shows. */
export type PitchDeployment = {
  chainId: number;
  Float402Treasury: string;
  feeBps: number;
  protocolShareBps: number;
  l1: { chainId: number; name: string; orderTx: string | null };
};

/** "0xDE7E0d…F51D" -> "0xde7e…f51d" (lower case, as on the explorers' search). */
export function shortHex(value: string): string {
  const v = value.toLowerCase();
  return `${v.slice(0, 6)}…${v.slice(-4)}`;
}

/** basis points -> percent text without trailing zeros: 30 -> "0.3", 1000 -> "10", 11000 -> "110". */
export function bpsPct(bps: number): string {
  return String(Math.round(bps) / 100);
}

/** "2026-12-05" -> "5 Dec 2026" (en) / "5 Ara 2026" (tr), UTC. */
export function deckDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
}

export type PitchFigures = ReturnType<typeof pitchFigures>;

/** Every number the deck shows, as text, built from the source modules. */
export function pitchFigures(dep: PitchDeployment) {
  const perRedeemE8 = redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8);
  return {
    /** cost.ts: one batch redemption at measured mainnet prices, USD */
    perRedeem: usdSig(perRedeemE8),
    /** cost.ts: that redemption shared by BATCH_CALLS calls, USD (the landing's "fact" figure) */
    perCall: usdSig(perRedeemE8 / BATCH_CALLS),
    batchCalls: BATCH_CALLS.toString(),
    /** cost.ts prices x FULL_TX_GAS / BATCH_CALLS, USD * 1e8 (pitch.test.ts: below PER_CALL_CEILING_E8) */
    perCallFullE8: redeemCostE8(FULL_TX_GAS, MEASURED.gasPriceWei, MEASURED.avaxUsdE8) / BATCH_CALLS,
    /** the ceiling s4 shows: "under $0.0001 per call" for a full transaction */
    perCallCeiling: usdSig(PER_CALL_CEILING_E8),
    measuredAt: MEASURED.measuredAt,
    /** deployment.json */
    fujiChainId: String(dep.chainId),
    treasury: shortHex(dep.Float402Treasury),
    treasuryFull: dep.Float402Treasury,
    treasuryUrl: `${FUJI_EXPLORER}/address/${dep.Float402Treasury}`,
    feePct: bpsPct(dep.feeBps),
    sharePct: bpsPct(dep.protocolShareBps),
    l1ChainId: String(dep.l1.chainId),
    l1Name: dep.l1.name,
    l1Order: dep.l1.orderTx ? shortHex(dep.l1.orderTx) : null,
    /** contract constants */
    maxFeePct: bpsPct(CONTRACT.maxFeeBps),
    maxSharePct: bpsPct(CONTRACT.maxProtocolShareBps),
    coveragePct: bpsPct(CONTRACT.minVaultCoverageBps),
    /** README measurements */
    p256Gas: README_FACTS.p256PrecompileGas,
    solidityGas: README_FACTS.p256SolidityGas,
    foundryTests: String(README_FACTS.foundryTests),
    keeperTests: String(README_FACTS.keeperTests),
    x402Tests: String(README_FACTS.x402Tests),
    webTests: String(WEB_TESTS),
    relayerTests: String(README_FACTS.relayerTests),
    slitherHigh: String(README_FACTS.slitherHigh),
    unbrakeApprovals: String(FUJI_APPROVALS.unbrake),
    criticalApprovals: String(FUJI_APPROVALS.critical),
    deviceApprovals: String(FUJI_APPROVALS.device),
    fujiYieldPct: String(FUJI_YIELD_PCT),
    boundlessPaid: BOUNDLESS_ROUND.paid,
    boundlessVendor: BOUNDLESS_ROUND.vendor,
    boundlessTx: shortHex(BOUNDLESS_ROUND.tx),
    boundlessUrl: `${FUJI_EXPLORER}/tx/${BOUNDLESS_ROUND.tx}`,
    weeklyHours: String(WEEKLY_HOURS),
    eventDate: EVENT_DATE,
    /** competitors.ts: the day the positioning was checked */
    checked: CHECKED,
  };
}

/** Live site and deck links shown on the slides (host only, no scheme). */
export const SITE_HOST = "float402.vercel.app";
export const DECK_PATH = "/pitch";
