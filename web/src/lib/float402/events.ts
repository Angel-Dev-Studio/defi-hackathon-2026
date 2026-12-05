"use client";

// Chunked log scan of the Float402 contracts (card F-07 §2, F-12): from deployBlock (else the last 20,000 blocks), one
// eth_getLogs per window for all watched contracts. Windows: logSource.range blocks on the log RPC (publicnode, 10,000), and
// if that fails, at most 100 blocks on the main RPC (the public Fuji RPC refuses wider ranges and throttles bursts: measured
// 5 Dec, see config.ts), 2 in flight, a few per tick. The scanned range and its events are cached (module + localStorage), so
// polling and page reloads only read new blocks. Newest first.
import { useEffect, useState } from "react";
import { decodeFunctionData, type Abi, type AbiEvent, type Address, type Hash, type Hex } from "viem";
import { deployBlock, logSource, network, poolAddress, treasuryAddress } from "./config";
import { approverAbi, logClient, poolAbi, publicClient, timelockAbi, treasuryAbi } from "./chain";
import { fromCacheJson, logWindows, mapLimited, MAX_LOG_RANGE, toCacheJson } from "./logs.ts";
import { toActivity, TREASURY_EVENT_NAMES, type Activity, type RawLog } from "./activity.ts";

const WIDE_WINDOWS_PER_TICK = 6; // 60,000 blocks per tick on the log RPC
const NARROW_WINDOWS_PER_TICK = 6; // fallback: 600 blocks per tick on the throttled public RPC
const PARALLEL = 2;
const FALLBACK_WINDOW = 20_000n;
const KEEP = 400;
const CACHE_PREFIX = "float402.logs.v1";

export type { Activity } from "./activity.ts";

function events(abi: readonly unknown[], names: string[]): AbiEvent[] {
  return names.map((n) => (abi as AbiEvent[]).find((x) => x.type === "event" && x.name === n)!).filter(Boolean);
}

const TREASURY_EVENTS = events(treasuryAbi, TREASURY_EVENT_NAMES);
const POOL_EVENTS = events(poolAbi, ["Bought", "Collected"]);
const APPROVER_EVENTS = events(approverAbi, ["Executed", "ApprovalRecorded"]);
const TIMELOCK_EVENTS = events(timelockAbi, ["CallScheduled", "CallExecuted", "Cancelled"]);

export type ActivityFeed = { status: "waiting" | "loading" | "success" | "error"; items: Activity[]; partialHistory: boolean };

const blockTimes = new Map<bigint, bigint>();

async function stampTimes(items: Activity[]) {
  const missing = [...new Set(items.slice(0, 60).filter((x) => !blockTimes.has(x.block)).map((x) => x.block))].slice(0, 20);
  await Promise.all(missing.map(async (n) => {
    const blk = await logClient.getBlock({ blockNumber: n });
    blockTimes.set(n, blk.timestamp);
  }));
  for (const x of items) if (x.time === null && blockTimes.has(x.block)) x.time = blockTimes.get(x.block)!;
}

type ScanState = { cursor: bigint | null; items: Activity[] };
/** Scan progress per set of watched contracts: survives a provider remount (module) and a reload (localStorage). */
const scans = new Map<string, ScanState>();

function loadScan(key: string): ScanState {
  const hit = scans.get(key);
  if (hit) return hit;
  let state: ScanState = { cursor: null, items: [] };
  try {
    const raw = window.localStorage.getItem(`${CACHE_PREFIX}:${key}`);
    if (raw) {
      const v = fromCacheJson<ScanState>(raw);
      if (typeof v.cursor === "bigint" && Array.isArray(v.items)) state = v;
    }
  } catch {
    // no storage (private mode) or a stale format: scan again
  }
  scans.set(key, state);
  return state;
}

function saveScan(key: string, state: ScanState) {
  try {
    window.localStorage.setItem(`${CACHE_PREFIX}:${key}`, toCacheJson(state));
  } catch {
    // quota or private mode: the module cache still holds it
  }
}

/** Scans treasury, pool, approver (and the pool's timelock when there is one) logs; refreshes every `everyMs`. */
export function useActivity(enabled: boolean, extra: { approver: Address | null; timelock: Address | null }, everyMs = 4_000): ActivityFeed {
  const [feed, setFeed] = useState<ActivityFeed>({ status: "waiting", items: [], partialHistory: false });
  const approver = extra.approver;
  const timelock = extra.timelock;
  useEffect(() => {
    if (!enabled || !treasuryAddress) return;
    const sources: { address: Address; events: AbiEvent[] }[] = [{ address: treasuryAddress, events: TREASURY_EVENTS }];
    if (poolAddress) sources.push({ address: poolAddress, events: POOL_EVENTS });
    if (approver) sources.push({ address: approver, events: APPROVER_EVENTS });
    if (timelock) sources.push({ address: timelock, events: TIMELOCK_EVENTS });
    // one eth_getLogs per window for every source; a log is kept only if its event belongs to the contract that emitted it
    const addresses = sources.map((s) => s.address);
    const allEvents = sources.flatMap((s) => s.events).filter((e, i, all) => all.findIndex((x) => x.name === e.name) === i);
    const owns = new Map(sources.map((s) => [s.address.toLowerCase(), new Set(s.events.map((e) => e.name))]));
    const key = `${network.chainId}:${String(deployBlock)}:${addresses.map((a) => a.toLowerCase()).sort().join(",")}`;
    const state = loadScan(key);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    if (state.items.length || state.cursor !== null) setFeed({ status: "success", items: [...state.items], partialHistory: deployBlock === null });
    else setFeed((prev) => ({ ...prev, status: prev.items.length ? prev.status : "loading" }));
    async function tick() {
      let behind = false;
      try {
        const latest = await publicClient.getBlockNumber();
        if (state.cursor === null) state.cursor = deployBlock ?? (latest > FALLBACK_WINDOW ? latest - FALLBACK_WINDOW : 0n);
        let wins = logWindows(state.cursor, latest, logSource.range, WIDE_WINDOWS_PER_TICK);
        let batches: unknown[][] = [];
        try {
          batches = await mapLimited(wins, PARALLEL, ([fromBlock, toBlock]) =>
            logClient.getLogs({ address: addresses, events: allEvents, fromBlock, toBlock }));
        } catch {
          // log RPC down or refusing the range: <=100-block windows on the main RPC
          wins = logWindows(state.cursor, latest, MAX_LOG_RANGE, NARROW_WINDOWS_PER_TICK);
          batches = await mapLimited(wins, PARALLEL, ([fromBlock, toBlock]) =>
            publicClient.getLogs({ address: addresses, events: allEvents, fromBlock, toBlock }));
        }
        if (wins.length) {
          const seen = new Set(state.items.map((x) => x.id));
          const fresh = (batches.flat() as unknown as (RawLog & { address: Address })[])
            .filter((l) => owns.get(l.address.toLowerCase())?.has(l.eventName))
            .map((l) => toActivity(l))
            .filter((x): x is Activity => x !== null && !seen.has(x.id));
          state.items = [...fresh, ...state.items]
            .sort((x, y) => (x.block === y.block ? y.logIndex - x.logIndex : x.block > y.block ? -1 : 1))
            // the newest KEEP, plus every agent/vendor configuration event (the L1 freeze item and discovery need them all)
            .filter((x, i) => i < KEEP || x.kind === "agentSet" || x.kind === "vendorSet" || x.kind === "agentVendorSet");
          state.cursor = wins[wins.length - 1][1] + 1n;
          behind = state.cursor <= latest;
        }
        await stampTimes(state.items);
        saveScan(key, state);
        if (!stopped) setFeed({ status: "success", items: [...state.items], partialHistory: deployBlock === null });
      } catch {
        // keep what we have; the next tick resumes from the same cursor
        if (!stopped) setFeed((prev) => ({ ...prev, status: "error" }));
      } finally {
        if (!stopped) timer = setTimeout(tick, behind ? 0 : everyMs);
      }
    }
    void tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [enabled, approver, timelock, everyMs]);
  return feed;
}

/** Agents / vendors configured on the treasury, from AgentSet / VendorSet (used when deployment.json lists none). */
export async function discoverParticipants(kind: "agents" | "vendors", treasury: Address): Promise<Address[]> {
  if (deployBlock === null) return [];
  const latest = await publicClient.getBlockNumber();
  const ev = events(treasuryAbi, [kind === "agents" ? "AgentSet" : "VendorSet"]);
  const seen = new Map<Address, boolean>();
  const batches = await mapLimited(logWindows(deployBlock, latest, logSource.range), PARALLEL, ([fromBlock, toBlock]) =>
    logClient.getLogs({ address: treasury, events: ev, fromBlock, toBlock }));
  for (const l of batches.flat() as unknown as RawLog[]) {
    if (kind === "agents") seen.set(l.args.agent as Address, BigInt(l.args.dailyLimit as bigint) !== 0n);
    else seen.set(l.args.vendor as Address, Boolean(l.args.allowed));
  }
  return [...seen].filter(([, on]) => on).map(([a]) => a);
}

/** The (target, data, deadline) of an approval, decoded from the execute() call that recorded it. */
export async function decodeExecuteTx(tx: Hash): Promise<{ target: Address; data: Hex; deadline: bigint } | null> {
  try {
    const t = await publicClient.getTransaction({ hash: tx });
    const d = decodeFunctionData({ abi: approverAbi as Abi, data: t.input });
    if (d.functionName !== "execute" || !d.args) return null;
    const [target, data, deadline] = d.args as readonly [Address, Hex, bigint];
    return { target, data, deadline };
  } catch {
    return null; // relayed through another contract: the panel cannot co-sign it, it only shows the count
  }
}
