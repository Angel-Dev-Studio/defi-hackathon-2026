// Mirror of the IFloat402ReceivablePool pricing (card F-03 NatSpec). Live screens read pool.quote() from the chain; this
// mirror feeds the labeled mock data and a cross-check, so both always follow the same formula.
const DAY = 86_400n;

/** max(0, 500 - 50 s) + (s + d > 0 ? 2000 d / (s + d) : 0), floor. */
export function riskPremiumBps(settled: bigint, disputed: bigint): bigint {
  let p = 500n - 50n * settled;
  if (p < 0n) p = 0n;
  if (settled + disputed > 0n) p += (2_000n * disputed) / (settled + disputed);
  return p;
}

export type ReceivableTerms = { amount: bigint; disputed: bigint; holdbackBps: bigint; dueAt: bigint };
export type PoolQuote = { advance: bigint; entitled: bigint; discount: bigint; holdbackRoom: bigint };

/** advance = entitled - entitled * rate * ceil(days) / (365 * 10_000); throws when the receivable is already due. */
export function poolQuote(r: ReceivableTerms, now: bigint, rateBps: bigint): PoolQuote {
  if (r.dueAt <= now) throw new Error("receivable is already due (AlreadyDue)");
  const face = r.amount - r.disputed;
  const holdbackRoom = (r.amount * r.holdbackBps) / 10_000n - r.disputed;
  const entitled = face - holdbackRoom;
  const days = (r.dueAt - now + DAY - 1n) / DAY;
  const discount = (entitled * rateBps * days) / (365n * 10_000n);
  return { advance: entitled - discount, entitled, discount, holdbackRoom };
}
