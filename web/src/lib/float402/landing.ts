// F-24: the home page (/) as data: section order, the money-flow animation's steps and timing, and the proof links built
// from deployment.json. Pure (no React, no JSON import, no viem) so node --test can check it.

/** Page order: hazirlik/Float402_Landing_Page_Tasarim.html §6. F-20's positioning chart (redrawn as a quadrant) sits right
 *  after the proof strip; the three engines and the money flow are one section. */
export const SECTION_IDS = ["top", "proof", "positioning", "engines", "controls", "avalanche", "dev", "start"] as const;
export type SectionId = (typeof SECTION_IDS)[number];

/* ---------- positioning quadrant: F-20's three discrete levels per axis, evenly spaced, axes crossing at level 1 ---------- */
export type Level = 0 | 1 | 2;
/** Marker centre of a level, percent of the plot (x from the left, y from the bottom). */
export const LEVEL_POS: readonly [number, number, number] = [100 / 6, 50, 500 / 6];
/** Distance between the centres of two products in the same cell, percent of the plot width. */
export const SPREAD = 12;
/** Marker centres stay this far from the plot's left and right edges (percent). */
export const EDGE = 6;
const BAND = 100 / 3;

export type Placed = { id: string; left: number; top: number };

/** Places the products of one cell side by side on their level, centred on it and shifted (never past the level's band)
 *  so no marker leaves the plot. `top` is percent from the top. */
export function placeCell(x: Level, y: Level, ids: readonly string[]): Placed[] {
  const n = ids.length;
  if (!n) return [];
  const centre = LEVEL_POS[x];
  let xs = ids.map((_, k) => centre + (k - (n - 1) / 2) * SPREAD);
  const lo = Math.max(EDGE, x * BAND + 1);
  const hi = Math.min(100 - EDGE, (x + 1) * BAND - 1);
  const min = xs[0];
  const max = xs[n - 1];
  if (max - min > hi - lo) throw new RangeError(`${n} products do not fit in one level band`);
  const shift = min < lo ? lo - min : max > hi ? hi - max : 0;
  xs = xs.map((v) => Math.round((v + shift) * 100) / 100);
  const top = Math.round((100 - LEVEL_POS[y]) * 100) / 100;
  return ids.map((id, k) => ({ id, left: xs[k], top }));
}

/** The money flow, left to right (top to bottom on a phone). Treasury carries the yield loop, vendor the early-pay branch. */
export const FLOW_STEPS = ["company", "treasury", "agent", "vendor"] as const;
export type FlowStep = (typeof FLOW_STEPS)[number];

/**
 * One cycle: each step is lit for `litMs`, then a packet runs on the link to the next step for `linkMs`; after the last
 * step one more beat lights the early-pay branch. The yield loop turns all the time (the capital keeps earning).
 * The CSS keyframes use these numbers as percentages of the cycle (float402.module.css, ".flow").
 */
export const FLOW = { stepMs: 2000, litMs: 1600, linkStartMs: 1000, linkMs: 900 } as const;
export const FLOW_CYCLE_MS = FLOW.stepMs * (FLOW_STEPS.length + 1);

export type FlowTiming = { litDelayMs: number; linkDelayMs: number | null };

/** Delays of step i's highlight and of the packet on the link after it (null: the last step has no link). */
export function flowTiming(i: number): FlowTiming {
  if (!Number.isInteger(i) || i < 0 || i >= FLOW_STEPS.length) throw new RangeError(`flow step ${i}`);
  const at = i * FLOW.stepMs;
  return { litDelayMs: at, linkDelayMs: i < FLOW_STEPS.length - 1 ? at + FLOW.linkStartMs : null };
}

/** The early-pay branch lights in the extra beat after the last step. */
export const BRANCH_DELAY_MS = FLOW_STEPS.length * FLOW.stepMs;

/** Keyframe stop (percent of the cycle) where a highlight or packet ends; the CSS uses the same numbers. */
export const pct = (ms: number) => Math.round((ms / FLOW_CYCLE_MS) * 1000) / 10;

export type ProofId = "treasury" | "pool" | "vendorTreasury" | "controlReceiver" | "l1Order";
export type ProofInput = {
  /** block explorer base (no trailing slash); null on a local rehearsal: then contracts get no link */
  explorer: string | null;
  treasury: string | null;
  pool: string | null;
  vendorTreasury: string | null;
  controlReceiver: string | null;
  /** the L1 control order (deployment.json l1.orderTx); opened in our own /l1 viewer (the L1 has no public explorer) */
  l1OrderTx: string | null;
};
export type ProofLink = { id: ProofId; value: string; href: string | null; internal: boolean };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = /^0x0{40}$/;
const TX = /^0x[0-9a-fA-F]{64}$/;
const isAddress = (v: string | null): v is string => typeof v === "string" && ADDRESS.test(v) && !ZERO.test(v);

/** The deployed contracts and the L1 order, each with its link; anything missing or malformed is left out, never invented. */
export function proofLinks(input: ProofInput): ProofLink[] {
  const explorer = input.explorer && /^https?:\/\/\S+$/.test(input.explorer) ? input.explorer.replace(/\/$/, "") : null;
  const out: ProofLink[] = [];
  for (const id of ["treasury", "pool", "vendorTreasury", "controlReceiver"] as const) {
    const value = input[id];
    if (isAddress(value)) out.push({ id, value, href: explorer ? `${explorer}/address/${value}` : null, internal: false });
  }
  const tx = input.l1OrderTx;
  if (typeof tx === "string" && TX.test(tx)) out.push({ id: "l1Order", value: tx, href: `/l1/tx/${tx}`, internal: true });
  return out;
}

/** GitHub folder of the x402 package (the developer section links it). */
export function x402PackageUrl(repoUrl: string): string {
  return `${repoUrl.replace(/\/$/, "")}/tree/main/x402`;
}
