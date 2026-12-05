// Float402 view formatting (card F-07). Pure, bigint only; amounts are asset units with 6 decimals (test USDC).
import { getAddress, isAddress } from "viem";
import type { Address, Hex } from "viem";
import { fixed } from "../format.ts";
import type { PluralBase, TKey, TParams } from "../i18n/index.ts";

export const DECIMALS = 6;

const ONE = 10n ** BigInt(DECIMALS);

/** 1,234.56 (truncated, never rounded up: a balance must not look bigger than it is).
 *  Below 1 USDC (default places) every non-zero decimal shows, up to 6: 0.005 stays 0.005, 0.02991 stays 0.02991, never "0.00". */
export function usdc(units: bigint, places = 2): string {
  if (places === 2 && units !== 0n && units > -ONE && units < ONE) return usdcExact(units);
  return fixed(units, DECIMALS, places);
}

/** Every non-zero decimal, at least 2 places (per-call prices like 0.001). */
export function usdcExact(units: bigint): string {
  const full = fixed(units, DECIMALS, DECIMALS);
  return full.replace(/(\.\d\d\d*?)0+$/, "$1");
}

/** How many paid calls an amount covers at a per-call price (floor); null without a price. */
export function callsIn(amount: bigint, pricePerCall: bigint): bigint | null {
  return pricePerCall === 0n ? null : amount / pricePerCall;
}

/** part / whole in basis points (floor), not capped; 0 when whole is 0. */
export function shareBps(part: bigint, whole: bigint): bigint {
  return whole === 0n ? 0n : (part * 10_000n) / whole;
}

export function pct(bps: bigint): string {
  return `${fixed(bps, 2, 2)}%`;
}

const CAUSES = ["none", "velocity", "sentinel", "owner", "controlPlane"] as const;
export type BrakeCauseName = (typeof CAUSES)[number] | "unknown";

/** IFloat402Treasury.BrakeCause {None, Velocity, Sentinel, Owner, ControlPlane} (append-only; K-06 added ControlPlane = 4). */
export function brakeCauseName(n: number): BrakeCauseName {
  return Number.isInteger(n) && n >= 0 && n < CAUSES.length ? CAUSES[n] : "unknown";
}

const CAUSE_LABELS: Record<BrakeCauseName, string> = {
  none: "Active",
  velocity: "Braked by the velocity rule",
  sentinel: "Braked by the sentinel",
  owner: "Braked by the owner",
  controlPlane: "Frozen by the L1 control plane",
  unknown: "Braked on-chain",
};

/** The human label of a brake cause, wherever the panel shows one. An unknown (newer) cause degrades to "Braked on-chain". */
export function brakeCauseLabel(n: number): string {
  return CAUSE_LABELS[brakeCauseName(n)];
}

/** The same label through the i18n dictionary (`cause.<name>`), for the panel in either language. */
export function brakeCauseText(n: number, t: (key: TKey | PluralBase, params?: TParams) => string): string {
  return t(`cause.${brakeCauseName(n)}`);
}

/** x402/src/receipt.ts Receipt (bigints, checksummed addresses). */
export type Receipt = { agent: Address; vendor: Address; cumulative: bigint; requestHash: Hex; deadline: bigint };

function decimal(value: unknown, field: string): bigint {
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new Error(`${field}: expected a decimal string`);
  return BigInt(value);
}

function addr(value: unknown, field: string): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) throw new Error(`${field}: not an address`);
  return getAddress(value);
}

/** The wire receipt (decimal strings) -> Receipt; throws with the field name on anything malformed. */
export function parseWireReceipt(x: unknown): Receipt {
  if (typeof x !== "object" || x === null || Array.isArray(x)) throw new Error("receipt: expected an object");
  const o = x as Record<string, unknown>;
  const agent = addr(o.agent, "agent");
  const vendor = addr(o.vendor, "vendor");
  const cumulative = decimal(o.cumulative, "cumulative");
  if (typeof o.requestHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(o.requestHash)) {
    throw new Error("requestHash: expected 32 bytes of hex");
  }
  const deadline = decimal(o.deadline, "deadline");
  return { agent, vendor, cumulative, requestHash: o.requestHash.toLowerCase() as Hex, deadline };
}
