"use client";

import { useEffect, useState } from "react";
import { createPublicClient, http, type AbiEvent, type Address, type Hash, type Hex } from "viem";
import jevSentinelJson from "@/abi/proofvault/JevSentinel.json";
import { address, deployBlock, jevSentinelAddress, network } from "./config";
import { breakerAbi, publicClient, registryAbi, vaultAbi } from "./chain";

/** One row of the audit trail (K07/K11): money moves, policy changes, breaker trips and Jev decisions. */
export type AuditEntry =
  | (Base & { kind: "move"; reason: number; marketId: Hex; actor: Address; requested: bigint; moved: bigint; shortfall: bigint; idleAfter: bigint })
  | (Base & { kind: "policy"; field: number; key: Hex; oldValue: bigint; newValue: bigint; by: Address })
  | (Base & { kind: "trip"; marketId: Hex; cause: number; utilizationBps: bigint; caller: Address })
  | (Base & { kind: "jev"; marketId: Hex; modelId: Hex; confidenceBps: number; summaryHash: Hex; action: number; executed: boolean; reason: number });
type Base = { id: string; blockNumber: bigint; logIndex: number; txHash: Hash };

export type AuditFeed = {
  status: "waiting" | "loading" | "success" | "error";
  entries: AuditEntry[];
  scannedFrom?: bigint;
  scannedTo?: bigint;
  partialHistory: boolean;
};

/** F-12: the public Fuji RPC caps eth_getLogs at 100 blocks per call and throttles bursts (measured 5 Dec 2026: 101 is refused
 *  with -32602; about 9 getLogs, then HTTP 429 without CORS for 20-60 s). Logs are read from publicnode's Fuji RPC (50,000-block
 *  ranges, CORS *, measured the same day) in 10,000-block chunks; other chains use 100-block chunks on the main RPC. */
const WIDE_LOGS = network.chainId === 43113 ? "https://avalanche-fuji-c-chain-rpc.publicnode.com" : null;
const logClient = WIDE_LOGS ? createPublicClient({ transport: http(WIDE_LOGS) }) : publicClient;
const CHUNK = WIDE_LOGS ? 10_000n : 100n;
const CHUNKS_PER_TICK = 6;
/** Without a deployBlock, look back this many blocks (~11 h on Fuji). */
const FALLBACK_WINDOW = 20_000n;
const KEEP = 250;

function event(abi: readonly unknown[], name: string) {
  return (abi as AbiEvent[]).find((item) => item.type === "event" && item.name === name)!;
}

const CORE_EVENTS = [event(vaultAbi, "AuditMove"), event(registryAbi, "PolicyChanged"), event(breakerAbi, "Tripped")];
const JEV_EVENT = event(jevSentinelJson, "JevDecision");

function toEntry(log: { eventName: string; args: Record<string, unknown>; blockNumber: bigint; logIndex: number; transactionHash: Hash }): AuditEntry | null {
  const base = { id: `${log.transactionHash}-${log.logIndex}`, blockNumber: log.blockNumber, logIndex: log.logIndex, txHash: log.transactionHash };
  const a = log.args;
  if (log.eventName === "AuditMove") {
    return { ...base, kind: "move", reason: Number(a.reason), marketId: a.marketId as Hex, actor: a.actor as Address, requested: a.requested as bigint, moved: a.moved as bigint, shortfall: a.shortfall as bigint, idleAfter: a.idleAfter as bigint };
  }
  if (log.eventName === "PolicyChanged") {
    return { ...base, kind: "policy", field: Number(a.field), key: a.key as Hex, oldValue: a.oldValue as bigint, newValue: a.newValue as bigint, by: a.by as Address };
  }
  if (log.eventName === "Tripped") {
    return { ...base, kind: "trip", marketId: a.marketId as Hex, cause: Number(a.cause), utilizationBps: a.utilizationBps as bigint, caller: a.caller as Address };
  }
  if (log.eventName === "JevDecision") {
    return {
      ...base,
      kind: "jev",
      marketId: a.marketId as Hex,
      modelId: a.modelId as Hex,
      confidenceBps: Number(a.confidenceBps),
      summaryHash: a.summaryHash as Hex,
      action: Number(a.action),
      executed: Boolean(a.executed),
      reason: Number(a.reason),
    };
  }
  return null;
}

/** Incrementally scans AuditMove / PolicyChanged / Tripped (and JevDecision when connected) logs, newest first. */
export function useAuditFeed(): AuditFeed {
  const [feed, setFeed] = useState<AuditFeed>({ status: "waiting", entries: [], partialHistory: false });

  useEffect(() => {
    const sources = [address("ProofVault"), address("PolicyRegistry"), address("CircuitBreaker")];
    if (sources.some((item) => item === null)) return;
    const addresses: Address[] = jevSentinelAddress
      ? [...(sources as Address[]), jevSentinelAddress]
      : (sources as Address[]);
    const events = jevSentinelAddress ? [...CORE_EVENTS, JEV_EVENT] : CORE_EVENTS;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let cursor: bigint | null = null;
    let start: bigint | null = null;
    let entries: AuditEntry[] = [];
    setFeed((prev) => ({ ...prev, status: "loading" }));

    async function tick() {
      try {
        const latest = await publicClient.getBlockNumber();
        if (cursor === null) {
          start = deployBlock ?? (latest > FALLBACK_WINDOW ? latest - FALLBACK_WINDOW : 0n);
          cursor = start;
        }
        for (let i = 0; i < CHUNKS_PER_TICK && cursor <= latest && !stopped; i++) {
          const to: bigint = cursor + CHUNK - 1n < latest ? cursor + CHUNK - 1n : latest;
          const logs = await logClient.getLogs({ address: addresses, events, fromBlock: cursor, toBlock: to });
          const fresh = logs.map((log) => toEntry(log as never)).filter((item): item is AuditEntry => item !== null);
          entries = [...fresh, ...entries]
            .sort((x, y) => x.blockNumber === y.blockNumber ? y.logIndex - x.logIndex : x.blockNumber > y.blockNumber ? -1 : 1)
            .slice(0, KEEP);
          cursor = to + 1n;
          if (!stopped) setFeed({ status: "success", entries, scannedFrom: start!, scannedTo: to, partialHistory: deployBlock === null });
        }
        if (!stopped && cursor > latest) setFeed({ status: "success", entries, scannedFrom: start!, scannedTo: latest, partialHistory: deployBlock === null });
      } catch {
        // Keep what we already have; the next tick resumes from the same cursor.
        if (!stopped) setFeed((prev) => ({ ...prev, status: "error" }));
      } finally {
        if (!stopped) timer = setTimeout(tick, 6_000);
      }
    }
    void tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);

  return feed;
}
