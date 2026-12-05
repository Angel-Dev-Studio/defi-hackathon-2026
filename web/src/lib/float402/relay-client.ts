"use client";

// Browser side of the gasless relay (card F-12): status of /api/relay/{fuji,l1} and one relayed call. No key here: the page
// sends only the passkey-signed calldata; the server pays the gas.
import { useEffect, useState } from "react";
import type { Address, Hash, Hex } from "viem";

export type RelayKind = "fuji" | "l1";

export type RelayStatus = {
  enabled: boolean;
  reason: string | null;
  relayer?: Address | null;
  /** l1 only: the governor the order goes to, its key and the nonce the next order is signed at */
  governor?: Address;
  receiver?: Address;
  chainId?: number;
  nonce?: string | null;
  qx?: Hex;
  qy?: Hex;
};

const cache = new Map<RelayKind, Promise<RelayStatus>>();

export function relayStatus(kind: RelayKind, fresh = false): Promise<RelayStatus> {
  const hit = cache.get(kind);
  if (hit && !fresh) return hit;
  const p = fetch(`/api/relay/${kind}`, { cache: "no-store" })
    .then(async (r) => {
      const body = (await r.json().catch(() => ({}))) as Partial<RelayStatus>;
      return { ...body, enabled: r.ok && body.enabled === true, reason: body.reason ?? (r.ok ? null : `relay unavailable (HTTP ${r.status})`) } as RelayStatus;
    })
    .catch(() => ({ enabled: false, reason: "relay unreachable" }) as RelayStatus);
  cache.set(kind, p);
  return p;
}

/** null while loading. */
export function useRelayStatus(kind: RelayKind, enabled = true): RelayStatus | null {
  const [s, setS] = useState<RelayStatus | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    void relayStatus(kind).then((v) => { if (!stop) setS(v); });
    return () => { stop = true; };
  }, [kind, enabled]);
  return s;
}

export type RelayResponse = {
  hash: Hash;
  /** l1 only (the server waits for the receipt) */
  status?: "success" | "reverted" | "pending";
  order?: { nonce: string; target: Address; actionHash: Hex; messageId: Hex } | null;
};

/** POST the signed calldata; throws with the server's reason (refused before sending, rate limit, relay off). */
export async function relaySend(kind: RelayKind, to: Address, data: Hex): Promise<RelayResponse> {
  const r = await fetch(`/api/relay/${kind}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, data }),
  });
  const body = (await r.json().catch(() => ({}))) as { error?: string; hash?: Hash } & RelayResponse;
  if (!r.ok && r.status !== 202) throw new Error(`Relay: ${body.error ?? `HTTP ${r.status}`}`);
  if (!body.hash) throw new Error("Relay: no transaction hash returned");
  return body;
}
