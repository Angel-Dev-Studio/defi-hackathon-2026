// Float402 mock dataset (card F-07 §2, TASARIM-v2 §9). DEV ONLY: loaded exclusively by `await import("@/lib/float402/mock")`
// inside a `process.env.NODE_ENV !== "production"` branch, so the production build drops it (scripts/check-no-mock.mjs looks
// for the marker below). Numbers follow the real formulas (poolQuote, riskPremiumBps, cost.ts, token buckets); addresses are
// obviously fake (…F402) and get no explorer link; mock "transactions" are labeled "not sent".
import type { Address, Hash, Hex } from "viem";
import type { Snapshot } from "./chain";
import type { Activity } from "./events";
import { poolQuote, riskPremiumBps } from "./quote.ts";

export const MOCK_DATASET = "float402-mock-dataset";

const u = (s: string): bigint => {
  const [w, f = ""] = s.replace(/,/g, "").split(".");
  return BigInt(w) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
};
const fake = (n: number): Address => `0x${n.toString(16).padStart(36, "0")}F402` as Address;
const ftx = (n: number): Hash => `0x${n.toString(16).padStart(60, "0")}f402` as Hash;
const at = (h: number, m: number, s = 0) => BigInt(Date.UTC(2026, 11, 5, h, m, s) / 1000);

export const T0 = at(14, 30);
export const ADDR = {
  treasury: fake(0x6e1d),
  approver: fake(0xa11),
  pool: fake(0x9001),
  vendorTreasury: fake(0x7e5),
  tryOnAgent: fake(0x7a3f),
  researchAgent: fake(0x5ea),
  catalogAgent: fake(0xca7),
  tryOnApi: fake(0x7a91),
  searchApi: fake(0x5e1),
  dataApi: fake(0xda7a),
  operating: fake(0x3c1f),
  controlReceiver: fake(0xc7a1),
};

const KEYS = {
  cfo: { qx: `0x${"c0".repeat(31)}f4` as Hex, qy: `0x${"c1".repeat(31)}02` as Hex },
  ceo: { qx: `0x${"ce".repeat(31)}f4` as Hex, qy: `0x${"cf".repeat(31)}02` as Hex },
  backup: { qx: `0x${"ba".repeat(31)}f4` as Hex, qy: `0x${"bb".repeat(31)}02` as Hex },
};
export const KEY_NAMES: { qx: string; label: string }[] = [
  { qx: KEYS.ceo.qx, label: "CEO" },
  { qx: KEYS.cfo.qx, label: "CFO" },
  { qx: KEYS.backup.qx, label: "Backup" },
];

let n = 0;
function act<T extends Omit<Activity, "id" | "block" | "logIndex" | "tx" | "time">>(time: bigint, x: T, tx?: Hash): Activity {
  n++;
  return { ...x, id: `mock-${n}`, block: BigInt(n), logIndex: 0, tx: tx ?? ftx(n), time } as unknown as Activity;
}

// Pool pricing for receivable #7 (Data API, Net 30, 10% holdback): base 8.00%, Data API 11 settled / 0 disputed.
const RECEIVABLE_7 = { amount: u("2,300.00"), disputed: 0n, holdbackBps: 1_000n, dueAt: at(14, 30) + 30n * 86_400n };
export const DATA_API_SETTLED = 11n;
const RATE = 800n + riskPremiumBps(DATA_API_SETTLED, 0n);
const Q7 = poolQuote(RECEIVABLE_7, T0, RATE);

/** The treasury at 14:30 after the keeper's sweep (TASARIM-v2 §9). floatTarget = sum of daily limits (contract formula). */
export function snapshot(): Snapshot {
  return {
    block: 1n,
    time: T0,
    treasury: {
      address: ADDR.treasury, owner: ADDR.approver, receivables: fake(0x721), reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
      totalValue: u("25,000.00"), floatBalance: u("2,380.00"), floatTarget: u("650.00"), vaultAssets: u("22,620.00"), vaultShares: u("22,410.00"),
      encumbered: RECEIVABLE_7.amount, freeAssets: u("25,000.00") - RECEIVABLE_7.amount,
      collateralInVault: 0n, vaultCoverageBps: 2n ** 256n - 1n, rebalanceNeeded: 0n,
      gateOk: true, deviationBps: 4n, paymentsPaused: false, controlPlane: ADDR.controlReceiver,
    },
    agents: [
      { address: ADDR.tryOnAgent, label: "try-on-agent", dailyLimit: u("400"), hourlyLimit: u("40"), perReceiptMax: u("2"), agentId: 0n,
        dailyAvailable: u("400") - u("182.36"), hourlyAvailable: u("40") - u("36.60"), brakeCause: 0, allowedVendors: [ADDR.tryOnApi] },
      { address: ADDR.researchAgent, label: "research-agent", dailyLimit: u("150"), hourlyLimit: u("15"), perReceiptMax: u("1"), agentId: 0n,
        dailyAvailable: u("150") - u("41.85"), hourlyAvailable: u("15") - u("3.10"), brakeCause: 0, allowedVendors: [ADDR.searchApi] },
      { address: ADDR.catalogAgent, label: "catalog-agent", dailyLimit: u("100"), hourlyLimit: u("10"), perReceiptMax: u("5"), agentId: 0n,
        dailyAvailable: u("100"), hourlyAvailable: u("10"), brakeCause: 4, allowedVendors: [ADDR.dataApi] },
    ],
    vendors: [
      { address: ADDR.tryOnApi, label: "Try-on API", pricePerCall: u("0.20"), termsDays: 0, holdbackBps: 0, agentId: 0n, settledCount: 0n, disputedCount: 0n, paidVolume: u("1,004.48") },
      { address: ADDR.searchApi, label: "Search API", pricePerCall: u("0.05"), termsDays: 0, holdbackBps: 0, agentId: 0n, settledCount: 0n, disputedCount: 0n, paidVolume: u("311.20") },
      { address: ADDR.dataApi, label: "Data API", pricePerCall: null, termsDays: 30, holdbackBps: 1_000, agentId: 42n, settledCount: DATA_API_SETTLED, disputedCount: 0n, paidVolume: u("17,940.00") },
    ],
    pool: {
      address: ADDR.pool, owner: fake(0x71c), totalAssets: u("48,200.00"), totalSupply: u("47,410.00"), liquidAssets: u("31,940.00"),
      exposure: u("14,160.00"), maxExposure: u("30,000.00"), openPositions: 7n, baseRateBps: 800n, treasuryCoverage: 10n ** 18n,
      timelock: { address: fake(0x71c), minDelay: 120n },
    },
    approver: { address: ADDR.approver, nonce: 4n, opThreshold: 1n, critThreshold: 2n, keys: [KEYS.ceo, KEYS.cfo, KEYS.backup], unbrakeOperational: true, setAgentOperational: true },
    vendorTreasury: { address: ADDR.vendorTreasury, floatBalance: u("1,846.20"), vaultAssets: 0n, totalValue: u("1,846.20") },
  };
}

/** L1 control plane (K-06). Default: a freeze order is signed and recorded on the L1, not yet delivered (fake hash, no link).
 *  `?mock=1&l1=none` shows the preview chip, `&l1=delivered` the delivered state (to look at all three plates). */
export function l1Input(search: string) {
  const mode = new URLSearchParams(search).get("l1");
  if (mode === "none") return { orderTx: null, orderTxUrl: null, deliveryTx: null, fallbackUrl: null };
  return { orderTx: ftx(0x11a), orderTxUrl: null, deliveryTx: mode === "delivered" ? ftx(0x11b) : null, fallbackUrl: null };
}

/** Treasury beat: the keeper sweeps 220.00 above what the drawer needs back into ProofVault. */
export const sweep = {
  amount: u("220.00"),
  before: { vault: u("22,400.00"), cash: u("2,600.00") },
  after: { vault: u("22,620.00"), cash: u("2,380.00") },
};

export function auditLog(): Activity[] {
  return [
    act(at(14, 30), { kind: "swept", assets: sweep.amount }),
    act(at(13, 41), { kind: "braked", agent: ADDR.catalogAgent, cause: 4, by: ADDR.controlReceiver, attempted: 0n }),
    act(at(11, 5), { kind: "receivableCreated", rid: 7n, agent: ADDR.catalogAgent, vendor: ADDR.dataApi, amount: RECEIVABLE_7.amount, dueAt: RECEIVABLE_7.dueAt }),
    act(at(9, 12), { kind: "agentSet", agent: ADDR.researchAgent, dailyLimit: u("150"), hourlyLimit: u("15"), perReceiptMax: u("1") }),
    act(at(8, 2), { kind: "funded", assets: u("5,000.00") }),
  ];
}

export type Line = { time: bigint; label: string; amount: bigint; no: number };

/** One receipt channel try-on-agent -> Try-on API: cumulative 1,026.88 at #4,212 (landing + payments continue it). */
export const channel = {
  startCumulative: u("1,026.88"),
  startNo: 4_212,
  sig: "0x8f2c…91ab",
  rows: [
    [at(14, 36, 29), "try-on render", "0.20"], [at(14, 36, 27), "try-on render", "0.20"], [at(14, 36, 24), "batch render", "0.40"],
    [at(14, 36, 22), "try-on render", "0.20"], [at(14, 36, 19), "try-on render", "0.20"], [at(14, 36, 16), "batch render", "0.40"],
    [at(14, 36, 12), "try-on render", "0.20"], [at(14, 36, 9), "try-on render", "0.20"],
  ].map(([t, l, a], i) => ({ time: t as bigint, label: l as string, amount: u(a as string), no: 4_212 - i })) as Line[],
  landingSeq: [["try-on render", "0.20"], ["try-on render", "0.20"], ["batch render", "0.40"], ["try-on render", "0.20"]].map(([l, a]) => ({ label: l, amount: u(a) })),
};

/** Payments beat (~15 s): hour 36.60 -> 4 x 0.20 -> 6 x 0.40 -> 39.80 -> a 0.40 attempt would be 40.20 > 40.00 -> braked. */
export type Step = { amount: bigint; label: string; out?: string; refused?: boolean; brake?: boolean; gapMs: number; speed: number; burst?: boolean };
export const payments = {
  hourStartUsed: u("36.60"),
  startTime: at(14, 36, 31),
  others: [{ label: "research-agent", used: u("3.10"), limit: u("15.00") }, { label: "catalog-agent", used: 0n, limit: u("10.00") }],
  plan: [
    ...Array.from({ length: 4 }, (): Step => ({ amount: u("0.20"), label: "try-on render", out: "1 image", gapMs: 700, speed: 0.85 })),
    ...Array.from({ length: 6 }, (): Step => ({ amount: u("0.40"), label: "batch render", out: "4 images", gapMs: 80, speed: 0.3, burst: true })),
    { amount: u("0.40"), label: "batch render", refused: true, brake: true, gapMs: 1100, speed: 0.3 },
    { amount: u("0.40"), label: "batch render", refused: true, gapMs: 1100, speed: 0.55 },
    { amount: u("0.40"), label: "batch render", refused: true, gapMs: 0, speed: 0.55 },
  ] as Step[],
  after: [{ amount: u("0.20"), label: "try-on render", out: "1 image", gapMs: 900, speed: 1 }] as Step[],
  brakeTx: ftx(0x9c1e),
  unbrakeTx: ftx(0x2d4a),
};

/** Vendor beat (each step answers a click): redeem 100 receipts, sell receivable #7, settle on the due date. */
export const vendor = {
  redeem: {
    firstNo: 4_124, lastNo: 4_223, latestCumulative: u("1,030.28"), alreadyPaid: u("1,004.48"),
    tx: ftx(0x5b7e), gasUsed: 99_877n, pricePerCall: u("0.20"),
    treasuryBefore: u("1,846.20"),
  },
  receivable: { id: 7n, ...RECEIVABLE_7, payer: "Drobe", vendorLabel: "Data API", rateBps: RATE, quote: Q7 },
  pool: {
    before: { totalAssets: u("48,200.00"), liquid: u("31,940.00"), held: 7n },
    // sell: the advance leaves the pool's cash; the position is valued at the advance (totalAssets unchanged)
    sold: { totalAssets: u("48,200.00"), liquid: u("31,940.00") - Q7.advance, held: 8n },
    // collect: the treasury pays the face (no dispute); the pool keeps `entitled`, refunds the holdback room to the seller
    settled: { totalAssets: u("48,200.00") + Q7.discount, liquid: u("31,940.00") - Q7.advance + Q7.entitled, held: 7n },
  },
  history: [
    { id: 6n, amount: u("1,940.00"), date: "28 Nov" },
    { id: 5n, amount: u("2,120.00"), date: "14 Nov" },
    { id: 4n, amount: u("860.00"), date: "2 Nov" },
  ],
  settleTx: ftx(0xe402),
  sellTx: ftx(0x5e11),
  scheduled: [{ what: "Raise Drobe's pool exposure cap to 40,000.00", eta: at(14, 42), status: "waiting" as const }],
};

/** Why Avalanche: the 100-receipt redeem of the vendor beat. */
export const cost = { firstNo: 4_124, lastNo: 4_223, total: u("1,030.28"), tx: ftx(0x5b7e), gasUsed: 99_877n, receipts: 100 };

/** Approvals (K-03): CFO, CEO, backup; operational 1, critical 2. */
export const approvals = {
  keys: KEYS,
  items: [
    {
      key: "critical", critical: true, title: "Withdraw 2,000.00 USDC to Drobe's operating wallet",
      sub: "Takes cash out of the treasury. Collateral drops to 23,000.00.",
      facts: [["From", "Float402Treasury cash drawer"], ["To", "Drobe operating 0x…3c1F"], ["Collateral after", "23,000.00 USDC"], ["Expires", "15:02 UTC"]],
      approvedBy: ["CEO"], approvedAt: "14:52", count: 1n, required: 2n, line: "CEO approved at 14:52 · expires 15:02 UTC",
    },
    {
      key: "operational", critical: false, title: "Unbrake try-on-agent", sub: "Lift the brake. Limits stay as they are.",
      facts: [["Change", "Lift brake"], ["Agent", "try-on-agent 0x…F402"], ["Hourly limit", "40.00 USDC, unchanged"], ["Available now", "0.20 USDC"]],
      approvedBy: [] as string[], approvedAt: "", count: 0n, required: 1n, line: "Braked at 14:36:48 · hourly limit 40.00",
    },
  ],
  done: [{ title: "Raise research-agent hourly limit to 15.00", line: "CFO · 09:12 UTC", tx: ftx(0x6a0d) }],
  executedTx: ftx(0x8b31),
};
