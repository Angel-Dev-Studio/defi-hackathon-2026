import { fallback, http, type Transport } from "viem";
import { rpcUrlList } from "./rpc-urls.ts";

export type TransportOptions = { timeout?: number; retryCount?: number };

/** One http transport when a single URL is left, otherwise an ordered viem fallback (no ranking: the list order is the priority). */
export function transportFor(urls: readonly string[], { timeout = 8_000, retryCount = 0 }: TransportOptions = {}): Transport {
  if (urls.length <= 1) return http(urls[0], { timeout, retryCount });
  return fallback(urls.map((url) => http(url, { timeout, retryCount })), { rank: false, retryCount: 0 });
}

/** The Fuji C-Chain list: NEXT_PUBLIC_FUJI_RPC_URLS first, then deployments.json, then viem's default. */
export function fujiRpcUrls(config: { rpcUrl?: string | null; rpcUrls?: readonly string[] | null }, viemDefault: readonly string[]): string[] {
  return rpcUrlList({ env: process.env.NEXT_PUBLIC_FUJI_RPC_URLS, urls: config.rpcUrls, primary: config.rpcUrl, fallback: viemDefault });
}
