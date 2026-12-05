// Ordered list of JSON-RPC endpoints for browser reads (card F-14). Pure: no viem, no env access, so node:test can run it.
// Order: env override, config rpcUrls, config rpcUrl, then the viem default chain URLs. De-duplicated and http(s) only.

export type RpcUrlInput = {
  /** Comma-separated override (NEXT_PUBLIC_FUJI_RPC_URLS). */
  env?: string | null;
  /** deployments.json cChain.rpcUrls */
  urls?: readonly unknown[] | null;
  /** deployments.json cChain.rpcUrl */
  primary?: string | null;
  /** viem chain default URLs, last resort */
  fallback?: readonly string[] | null;
};

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? text : null;
  } catch {
    return null;
  }
}

function key(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
}

export function rpcUrlList({ env, urls, primary, fallback }: RpcUrlInput): string[] {
  const candidates: unknown[] = [
    ...(typeof env === "string" ? env.split(",") : []),
    ...(Array.isArray(urls) ? urls : []),
    primary,
    ...(Array.isArray(fallback) ? fallback : []),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    const url = clean(candidate);
    if (!url) continue;
    const k = key(url);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(url);
  }
  return out;
}
