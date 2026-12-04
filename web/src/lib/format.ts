/** Fixed-point formatting stays in bigint; token totals never pass through Number. */
export function fixed(value: bigint, decimals: number, places = 2): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const whole = (absolute / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (absolute % scale).toString().padStart(decimals, "0");
  return `${negative ? "-" : ""}${whole}${places ? `.${fraction.slice(0, places).padEnd(places, "0")}` : ""}`;
}

export function utilization(supply: bigint, borrowed: bigint): string {
  if (supply === 0n) return borrowed === 0n ? "0.00" : "Unavailable";
  return fixed(borrowed * 10_000n / supply, 2, 2);
}

export function deviation(current: bigint, pending: bigint): string {
  if (current === 0n) return "Unavailable";
  const change = (pending - current) * 10_000n / current;
  return `${change > 0n ? "+" : ""}${fixed(change, 2, 2)}%`;
}

export function secondsLeft(deadline: bigint, now: number): number {
  return Math.max(0, Number(deadline) - now);
}

export function shortAddress(value: string): string {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}
