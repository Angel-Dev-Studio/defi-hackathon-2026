// Settlement frequency advisor: from an agent's usage profile, suggest limits and how often the vendor should redeem.
// Pure and client-side; it never touches the chain. Cost per redemption comes from the measured estimate in cost.ts.
import { MEASURED, redeemCostE8 } from "./cost.ts";

/** USD cost of one redeem on C-Chain mainnet, from the same measured inputs the cost page uses. */
export const REDEEM_COST_USD = Number(redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8)) / 1e8;

export const MIN_INTERVAL_MIN = 5;
export const MAX_INTERVAL_MIN = 24 * 60;
/** redemption cost target: at most 1% of what the batched calls are worth */
export const COST_SHARE = 0.01;
export const HEADROOM = 1.2;

export type Profile = { callsPerDay: number; price: number; hours: number };
export type AdvisorError = "calls" | "price" | "hours";
export type Advice =
  | { ok: false; error: AdvisorError }
  | {
      ok: true;
      hourlyLimit: number;
      receiptCap: number;
      intervalMin: number;
      batch: number;
      costPerCall: number;
      /** false when even a 24 h wait cannot spread the redemption cost under 1% of the calls' value */
      costTargetMet: boolean;
    };

/** round up to 2 significant digits (tolerant to float noise), e.g. 25.0000001 -> 25, 0.445 -> 0.45 */
export function roundUp2(x: number): number {
  if (!(x > 0)) return 0;
  const exp = Math.floor(Math.log10(x)) - 1;
  const step = 10 ** exp;
  return Number((Math.ceil(x / step - 1e-9) * step).toPrecision(12));
}

export function advise(p: Profile, redeemCostUsd: number = REDEEM_COST_USD): Advice {
  if (!Number.isFinite(p.callsPerDay) || p.callsPerDay <= 0) return { ok: false, error: "calls" };
  if (!Number.isFinite(p.price) || p.price <= 0) return { ok: false, error: "price" };
  if (!Number.isFinite(p.hours) || p.hours <= 0 || p.hours > 24) return { ok: false, error: "hours" };

  const callsPerHour = p.callsPerDay / p.hours;
  const peakHourlySpend = callsPerHour * p.price;
  const minBatch = Math.ceil(redeemCostUsd / (COST_SHARE * p.price) - 1e-9);

  const wantMin = (minBatch / callsPerHour) * 60;
  const intervalMin = Math.min(MAX_INTERVAL_MIN, Math.max(MIN_INTERVAL_MIN, wantMin));
  const batch = Math.max(1, Math.floor((callsPerHour * intervalMin) / 60 + 1e-9));
  const receiptCap = roundUp2(batch * p.price);
  // A redemption lands in one hourly bucket, so the hourly limit must also hold one full receipt.
  const hourlyLimit = roundUp2(Math.max(peakHourlySpend * HEADROOM, receiptCap));
  const costPerCall = redeemCostUsd / batch;
  return { ok: true, hourlyLimit, receiptCap, intervalMin, batch, costPerCall, costTargetMet: batch >= minBatch };
}
