/** Pure helpers for the Price Gate panel (card G2-07). Mirrors CircuitBreaker.sol (card G2-06). No React, no network. */

const BPS = 10_000n;
const ZERO_ADDRESS_RE = /^0x0{40}$/i;

export type GateState = "off" | "ok" | "blocked" | "reference-down";

export type GateInput = {
  oracle: string | null;
  maxDeviationBps: number | bigint;
  marketPrice: bigint;
  referencePrice: bigint | null;
};

/**
 * Deviation between market price and independent reference price, in basis points:
 * |market - reference| * 10_000 / reference, rounded down (same as CircuitBreaker.oracleDeviationBps).
 * Returns null when reference is missing or zero (contract returns type(uint256).max).
 */
export function deviationBps(market: bigint, reference: bigint | null): bigint | null {
  if (reference === null || reference <= 0n) return null;
  const diff = market >= reference ? market - reference : reference - market;
  return (diff * BPS) / reference;
}

/** Price Gate state for a market; strict `deviation > maxDeviationBps` blocks allocation and allows anyone to poke. */
export function gateState({ oracle, maxDeviationBps, marketPrice, referencePrice }: GateInput): GateState {
  if (!oracle || ZERO_ADDRESS_RE.test(oracle)) return "off";
  const dev = deviationBps(marketPrice, referencePrice);
  if (dev === null) return "reference-down";
  return dev > BigInt(maxDeviationBps) ? "blocked" : "ok";
}

const GATE_TEXT: Record<GateState, string> = {
  off: "Price gate off: no independent price bound to this market",
  ok: "Prices agree: new money allowed",
  blocked: "Prices disagree: new money blocked, anyone can pull the funds",
  "reference-down": "Independent price unavailable: new money blocked (fail-closed)",
};

/** Plain-language explanation for the Price Gate panel. */
export function gateText(state: GateState): string {
  return GATE_TEXT[state];
}
