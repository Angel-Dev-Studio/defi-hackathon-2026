"use client";

// Chunked log scan of the Float402 contracts (card F-07 §2): 2,000 blocks per eth_getLogs, from deployBlock, else the last
// 20,000 blocks. Same pattern as proofvault/use-audit-feed. Newest first.
import { useEffect, useState } from "react";
import { decodeFunctionData, type Abi, type AbiEvent, type Address, type Hash, type Hex } from "viem";
import { deployBlock, poolAddress, treasuryAddress } from "./config";
import { approverAbi, poolAbi, publicClient, timelockAbi, treasuryAbi } from "./chain";

const CHUNK = 2_000n;
const CHUNKS_PER_TICK = 10;
const FALLBACK_WINDOW = 20_000n;
const KEEP = 400;

type Base = { id: string; block: bigint; logIndex: number; tx: Hash; time: bigint | null };
export type Activity = Base & (
  | { kind: "redeemed"; agent: Address; vendor: Address; cumulative: bigint; amount: bigint; requestHash: Hex }
  | { kind: "braked"; agent: Address; cause: number; by: Address; attempted: bigint }
  | { kind: "unbraked"; agent: Address; by: Address }
  | { kind: "agentSet"; agent: Address; dailyLimit: bigint; hourlyLimit: bigint; perReceiptMax: bigint }
  | { kind: "vendorSet"; vendor: Address; allowed: boolean }
  | { kind: "agentVendorSet"; agent: Address; vendor: Address; allowed: boolean }
  | { kind: "funded"; assets: bigint }
  | { kind: "swept"; assets: bigint }
  | { kind: "refilled"; assets: bigint }
  | { kind: "rebalanced"; assets: bigint }
  | { kind: "paused"; deviationBps: bigint }
  | { kind: "resumed" }
  | { kind: "receivableCreated"; rid: bigint; agent: Address; vendor: Address; amount: bigint; dueAt: bigint }
  | { kind: "receivableDisputed"; rid: bigint; amount: bigint }
  | { kind: "receivableSettled"; rid: bigint; holder: Address; paid: bigint }
  | { kind: "reputation"; vendor: Address; agentId: bigint; value: bigint; ok: boolean }
  | { kind: "bought"; rid: bigint; seller: Address; face: bigint; entitled: bigint; advance: bigint }
  | { kind: "collected"; rid: bigint; received: bigint; refund: bigint }
  | { kind: "executed"; nonce: bigint; target: Address; selector: Hex }
  | { kind: "approval"; actionHash: Hex; qx: Hex; qy: Hex; count: bigint; required: bigint; critical: boolean }
  | { kind: "scheduled"; opId: Hex; target: Address; data: Hex; delay: bigint }
  | { kind: "tlExecuted"; opId: Hex }
  | { kind: "tlCancelled"; opId: Hex }
);

function events(abi: readonly unknown[], names: string[]): AbiEvent[] {
  return names.map((n) => (abi as AbiEvent[]).find((x) => x.type === "event" && x.name === n)!).filter(Boolean);
}

const TREASURY_EVENTS = events(treasuryAbi, [
  "AgentSet", "VendorSet", "AgentVendorSet", "Funded", "Redeemed", "AgentBraked", "AgentUnbraked", "PaymentsPaused",
  "PaymentsResumed", "Swept", "Refilled", "Rebalanced", "ReceivableCreated", "ReceivableDisputed", "ReceivableSettled",
  "ReputationWritten",
]);
const POOL_EVENTS = events(poolAbi, ["Bought", "Collected"]);
const APPROVER_EVENTS = events(approverAbi, ["Executed", "ApprovalRecorded"]);
const TIMELOCK_EVENTS = events(timelockAbi, ["CallScheduled", "CallExecuted", "Cancelled"]);

type RawLog = { eventName: string; args: Record<string, unknown>; blockNumber: bigint; logIndex: number; transactionHash: Hash };

function toActivity(log: RawLog): Activity | null {
  const base: Base = { id: `${log.transactionHash}-${log.logIndex}`, block: log.blockNumber, logIndex: log.logIndex, tx: log.transactionHash, time: null };
  const a = log.args;
  const b = (k: string) => BigInt(a[k] as bigint | number);
  switch (log.eventName) {
    case "Redeemed": return { ...base, kind: "redeemed", agent: a.agent as Address, vendor: a.vendor as Address, cumulative: b("cumulative"), amount: b("amount"), requestHash: a.requestHash as Hex };
    case "AgentBraked": return { ...base, kind: "braked", agent: a.agent as Address, cause: Number(a.cause), by: a.by as Address, attempted: b("attemptedAmount") };
    case "AgentUnbraked": return { ...base, kind: "unbraked", agent: a.agent as Address, by: a.by as Address };
    case "AgentSet": return { ...base, kind: "agentSet", agent: a.agent as Address, dailyLimit: b("dailyLimit"), hourlyLimit: b("hourlyLimit"), perReceiptMax: b("perReceiptMax") };
    case "VendorSet": return { ...base, kind: "vendorSet", vendor: a.vendor as Address, allowed: Boolean(a.allowed) };
    case "AgentVendorSet": return { ...base, kind: "agentVendorSet", agent: a.agent as Address, vendor: a.vendor as Address, allowed: Boolean(a.allowed) };
    case "Funded": return { ...base, kind: "funded", assets: b("assets") };
    case "Swept": return { ...base, kind: "swept", assets: b("assets") };
    case "Refilled": return { ...base, kind: "refilled", assets: b("assets") };
    case "Rebalanced": return { ...base, kind: "rebalanced", assets: b("assets") };
    case "PaymentsPaused": return { ...base, kind: "paused", deviationBps: b("deviationBps") };
    case "PaymentsResumed": return { ...base, kind: "resumed" };
    case "ReceivableCreated": return { ...base, kind: "receivableCreated", rid: b("id"), agent: a.agent as Address, vendor: a.vendor as Address, amount: b("amount"), dueAt: b("dueAt") };
    case "ReceivableDisputed": return { ...base, kind: "receivableDisputed", rid: b("id"), amount: b("amount") };
    case "ReceivableSettled": return { ...base, kind: "receivableSettled", rid: b("id"), holder: a.holder as Address, paid: b("paid") };
    case "ReputationWritten": return { ...base, kind: "reputation", vendor: a.vendor as Address, agentId: b("agentId"), value: b("value"), ok: Boolean(a.ok) };
    case "Bought": return { ...base, kind: "bought", rid: b("id"), seller: a.seller as Address, face: b("face"), entitled: b("entitled"), advance: b("advance") };
    case "Collected": return { ...base, kind: "collected", rid: b("id"), received: b("received"), refund: b("refund") };
    case "Executed": return { ...base, kind: "executed", nonce: b("nonce"), target: a.target as Address, selector: a.selector as Hex };
    case "ApprovalRecorded": return { ...base, kind: "approval", actionHash: a.actionHash as Hex, qx: a.qx as Hex, qy: a.qy as Hex, count: b("count"), required: b("required"), critical: Number(a.class_) === 1 };
    case "CallScheduled": return { ...base, kind: "scheduled", opId: a.id as Hex, target: a.target as Address, data: a.data as Hex, delay: b("delay") };
    case "CallExecuted": return { ...base, kind: "tlExecuted", opId: a.id as Hex };
    case "Cancelled": return { ...base, kind: "tlCancelled", opId: a.id as Hex };
    default: return null;
  }
}

export type ActivityFeed = { status: "waiting" | "loading" | "success" | "error"; items: Activity[]; partialHistory: boolean };

const blockTimes = new Map<bigint, bigint>();

async function stampTimes(items: Activity[]) {
  const missing = [...new Set(items.slice(0, 60).filter((x) => !blockTimes.has(x.block)).map((x) => x.block))].slice(0, 20);
  await Promise.all(missing.map(async (n) => {
    const blk = await publicClient.getBlock({ blockNumber: n });
    blockTimes.set(n, blk.timestamp);
  }));
  for (const x of items) if (x.time === null && blockTimes.has(x.block)) x.time = blockTimes.get(x.block)!;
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
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let cursor: bigint | null = null;
    let items: Activity[] = [];
    setFeed((prev) => ({ ...prev, status: prev.items.length ? prev.status : "loading" }));
    async function tick() {
      try {
        const latest = await publicClient.getBlockNumber();
        if (cursor === null) cursor = deployBlock ?? (latest > FALLBACK_WINDOW ? latest - FALLBACK_WINDOW : 0n);
        for (let i = 0; i < CHUNKS_PER_TICK && cursor <= latest && !stopped; i++) {
          const to: bigint = cursor + CHUNK - 1n < latest ? cursor + CHUNK - 1n : latest;
          const batches = await Promise.all(sources.map((s) => publicClient.getLogs({ address: s.address, events: s.events, fromBlock: cursor!, toBlock: to })));
          const fresh = batches.flat().map((l) => toActivity(l as unknown as RawLog)).filter((x): x is Activity => x !== null);
          items = [...fresh, ...items]
            .sort((x, y) => (x.block === y.block ? y.logIndex - x.logIndex : x.block > y.block ? -1 : 1))
            .slice(0, KEEP);
          cursor = to + 1n;
        }
        await stampTimes(items);
        if (!stopped) setFeed({ status: "success", items: [...items], partialHistory: deployBlock === null });
      } catch {
        if (!stopped) setFeed((prev) => ({ ...prev, status: "error" }));
      } finally {
        if (!stopped) timer = setTimeout(tick, everyMs);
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
  for (let from = deployBlock; from <= latest; from += CHUNK) {
    const to = from + CHUNK - 1n < latest ? from + CHUNK - 1n : latest;
    const logs = await publicClient.getLogs({ address: treasury, events: ev, fromBlock: from, toBlock: to });
    for (const l of logs as unknown as RawLog[]) {
      if (kind === "agents") seen.set(l.args.agent as Address, BigInt(l.args.dailyLimit as bigint) !== 0n);
      else seen.set(l.args.vendor as Address, Boolean(l.args.allowed));
    }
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
