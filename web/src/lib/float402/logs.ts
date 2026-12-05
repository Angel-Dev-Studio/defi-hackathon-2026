// Log-scan helpers (card F-12). Pure: no network, no browser global, so node --test runs them.
// The public Fuji RPC refuses eth_getLogs over more than 100 blocks (measured 5 Dec 2026 on api.avax-test.network:
// -32602 "block range too large ... maximum of 100 blocks"; 100 ok in ~0.47 s, 101 refused), so every scan is cut into
// inclusive windows of at most 100 blocks and run with a small concurrency limit.

export const MAX_LOG_RANGE = 100n;

/** Inclusive [from, to] windows of at most `size` blocks covering from..to (at most `max` windows, oldest first). */
export function logWindows(from: bigint, to: bigint, size: bigint = MAX_LOG_RANGE, max = Number.POSITIVE_INFINITY): [bigint, bigint][] {
  if (size < 1n) throw new Error("logWindows: size must be >= 1");
  const out: [bigint, bigint][] = [];
  for (let a = from; a <= to && out.length < max; a += size) out.push([a, a + size - 1n < to ? a + size - 1n : to]);
  return out;
}

/** Runs fn over items with at most `limit` in flight; results keep the input order; the first error rejects. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  async function worker() {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/** JSON with bigints (tagged), for the scan cache in localStorage. */
export function toCacheJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? { $big: v.toString() } : v));
}

export function fromCacheJson<T>(text: string): T {
  return JSON.parse(text, (_k, v) => (v && typeof v === "object" && typeof v.$big === "string" && Object.keys(v).length === 1 ? BigInt(v.$big) : v)) as T;
}
