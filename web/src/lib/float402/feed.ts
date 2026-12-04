"use client";

// Optional per-call receipt feed (card F-07 §2): {"receipts": [{"at": ms, "receipt": WireReceipt, "status": http}]}, newest
// last, at most 200. Every entry is validated with parseWireReceipt; invalid ones are dropped; (agent, vendor, cumulative)
// de-duplicates. Who serves it is the F-08 demo agent; without it the payments screen shows on-chain redemptions only.
import { useEffect, useState } from "react";
import { parseWireReceipt, type Receipt } from "./format";
import { receiptFeedUrl } from "./config";

export type FeedEntry = { at: number; status: number; receipt: Receipt };

export function parseFeed(json: unknown): FeedEntry[] {
  const list = (json as { receipts?: unknown })?.receipts;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: FeedEntry[] = [];
  for (const item of list.slice(-200)) {
    try {
      const o = item as { at?: unknown; status?: unknown; receipt?: unknown };
      if (typeof o.at !== "number" || typeof o.status !== "number") continue;
      const receipt = parseWireReceipt(o.receipt);
      const key = `${receipt.agent}-${receipt.vendor}-${receipt.cumulative}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ at: o.at, status: o.status, receipt });
    } catch {
      // invalid entry: dropped
    }
  }
  return out;
}

export function useReceiptFeed(enabled: boolean): { status: "off" | "ok" | "error"; entries: FeedEntry[] } {
  const [state, setState] = useState<{ status: "off" | "ok" | "error"; entries: FeedEntry[] }>({ status: "off", entries: [] });
  useEffect(() => {
    if (!enabled || !receiptFeedUrl) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const res = await fetch(receiptFeedUrl!, { cache: "no-store" });
        const entries = parseFeed(await res.json());
        if (!stopped) setState({ status: "ok", entries });
      } catch {
        if (!stopped) setState((p) => ({ ...p, status: "error" }));
      } finally {
        if (!stopped) timer = setTimeout(poll, 1_000);
      }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [enabled]);
  return state;
}
