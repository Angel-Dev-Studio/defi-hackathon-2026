"use client";

// One viem public client and the typed reads of the Float402 panel (card F-07 §2). Every number a screen shows comes from
// readSnapshot() (or the event scan in events.ts); a failed read throws, so the screen says "Read unavailable", never stale.
import { createPublicClient, http, type Abi, type Address, type Hex } from "viem";
import treasuryJson from "@/abi/float402/Float402Treasury.json";
import receivablesJson from "@/abi/float402/Float402Receivables.json";
import approverJson from "@/abi/float402/PasskeyApprover.json";
import timelockJson from "@/abi/float402/TimelockController.json";
import poolJson from "@/abi/float402/Float402ReceivablePool.json";
import { transportFor } from "../rpc-transport";
import {
  chain, network, configAgents, configVendors, isLocal, logSource, poolAddress, treasuryAddress, vendorTreasuryAddress,
  type AgentEntry, type VendorEntry,
} from "./config";

export const treasuryAbi = treasuryJson as Abi;
export const receivablesAbi = receivablesJson as Abi;
export const approverAbi = approverJson as Abi;
export const poolAbi = poolJson as Abi;
/** OpenZeppelin TimelockController (K-04: the pool owner), the compiled ABI from contracts/out (scripts/export-abi.mjs). */
export const timelockAbi = timelockJson as Abi;

// F-14 (merged with F-12): reads use the ordered Fuji RPC list (publicnode first) with fallback; a throttled endpoint's HTTP 429
// has no CORS header (a failed fetch), so the next endpoint answers.
export const publicClient = createPublicClient({
  chain,
  transport: transportFor(isLocal ? [network.rpcUrl] : network.rpcUrls, { timeout: 8_000, retryCount: 1 }),
  batch: isLocal ? undefined : { multicall: true },
});

/** Event logs (F-12): wide eth_getLogs ranges on logSource (config.ts); events.ts falls back to 100-block windows on publicClient. */
export const logClient = createPublicClient({ chain, transport: http(logSource.url) });

export type AgentView = AgentEntry & {
  dailyLimit: bigint;
  hourlyLimit: bigint;
  perReceiptMax: bigint;
  agentId: bigint;
  /** IFloat402TokenBucket: whole units the agent may pay right now (buckets refill continuously, no clock reset). */
  dailyAvailable: bigint;
  hourlyAvailable: bigint;
  brakeCause: number;
  allowedVendors: Address[];
};

export type VendorView = VendorEntry & {
  termsDays: number;
  holdbackBps: number;
  agentId: bigint;
  settledCount: bigint;
  disputedCount: bigint;
  paidVolume: bigint;
};

export type TreasuryView = {
  address: Address;
  owner: Address;
  receivables: Address | null;
  reputationRegistry: Address | null;
  totalValue: bigint;
  floatBalance: bigint;
  floatTarget: bigint;
  vaultAssets: bigint;
  vaultShares: bigint;
  encumbered: bigint;
  freeAssets: bigint;
  /** K-02 collateral views; null on a treasury deployed before K-02. */
  collateralInVault: bigint | null;
  vaultCoverageBps: bigint | null;
  rebalanceNeeded: bigint | null;
  gateOk: boolean;
  deviationBps: bigint;
  paymentsPaused: boolean;
  /** K-06: the single address allowed to tighten (the C-Chain control receiver); null when unset or on a treasury before K-06. */
  controlPlane: Address | null;
};

export type PoolView = {
  address: Address;
  owner: Address;
  totalAssets: bigint;
  totalSupply: bigint;
  liquidAssets: bigint;
  exposure: bigint;
  maxExposure: bigint;
  openPositions: bigint;
  baseRateBps: bigint;
  /** K-02 write-down factor for our treasury, 1e18 = fully covered. */
  treasuryCoverage: bigint | null;
  /** K-04: set when the pool owner is a TimelockController. */
  timelock: { address: Address; minDelay: bigint } | null;
};

export type Key = { qx: Hex; qy: Hex };

export type ApproverView = {
  address: Address;
  nonce: bigint;
  opThreshold: bigint;
  critThreshold: bigint;
  keys: Key[];
  /** K-03 flags for the two everyday treasury actions (single approval when true). */
  unbrakeOperational: boolean;
  setAgentOperational: boolean;
};

export const SELECTOR = { unbrake: '0x61f658b5', setAgent: '0x9a32bbc0' } as const;

export type VendorTreasuryView = { address: Address; floatBalance: bigint; vaultAssets: bigint; totalValue: bigint };

export type Snapshot = {
  block: bigint;
  /** latest block timestamp (seconds) */
  time: bigint;
  treasury: TreasuryView;
  agents: AgentView[];
  vendors: VendorView[];
  pool: PoolView | null;
  /** null when treasury.owner() is not a PasskeyApprover yet */
  approver: ApproverView | null;
  vendorTreasury: VendorTreasuryView | null;
};

type Read = (address: Address, abi: Abi, functionName: string, args?: readonly unknown[]) => Promise<unknown>;
const read: Read = (address, abi, functionName, args = []) => publicClient.readContract({ address, abi, functionName, args });

/** An optional view: null when it reverts or does not exist on this deployment. */
async function opt<T>(p: Promise<unknown>): Promise<T | null> {
  try {
    return (await p) as T;
  } catch {
    return null;
  }
}

async function discovered(kind: "agents" | "vendors", t: Address): Promise<Address[]> {
  // Fallback when deployment.json lists none: the events tell who was configured (events.ts scans the same logs).
  const { discoverParticipants } = await import("./events");
  return discoverParticipants(kind, t);
}

async function readAgent(t: Address, a: AgentEntry, vendors: Address[]): Promise<AgentView> {
  const [cfg, dailyAvailable, hourlyAvailable, brakeCause, allowed] = await Promise.all([
    read(t, treasuryAbi, "agentConfig", [a.address]) as Promise<{ dailyLimit: bigint; hourlyLimit: bigint; perReceiptMax: bigint; agentId: bigint }>,
    read(t, treasuryAbi, "dailyAvailable", [a.address]) as Promise<bigint>,
    read(t, treasuryAbi, "hourlyAvailable", [a.address]) as Promise<bigint>,
    read(t, treasuryAbi, "brakeCause", [a.address]) as Promise<number>,
    Promise.all(vendors.map((v) => read(t, treasuryAbi, "isVendorAllowed", [a.address, v]) as Promise<boolean>)),
  ]);
  return {
    ...a,
    dailyLimit: cfg.dailyLimit,
    hourlyLimit: cfg.hourlyLimit,
    perReceiptMax: cfg.perReceiptMax,
    agentId: cfg.agentId,
    dailyAvailable,
    hourlyAvailable,
    brakeCause: Number(brakeCause),
    allowedVendors: vendors.filter((_, i) => allowed[i]),
  };
}

async function readVendor(t: Address, v: VendorEntry): Promise<VendorView> {
  const [terms, stats] = await Promise.all([
    read(t, treasuryAbi, "vendorTerms", [v.address]) as Promise<{ termsDays: number; holdbackBps: number; agentId: bigint }>,
    read(t, treasuryAbi, "vendorStats", [v.address]) as Promise<{ settledCount: bigint; disputedCount: bigint; paidVolume: bigint }>,
  ]);
  return {
    ...v,
    termsDays: Number(terms.termsDays),
    holdbackBps: Number(terms.holdbackBps),
    agentId: terms.agentId,
    settledCount: stats.settledCount,
    disputedCount: stats.disputedCount,
    paidVolume: stats.paidVolume,
  };
}

async function readApprover(owner: Address, treasury: Address): Promise<ApproverView | null> {
  const code = await publicClient.getCode({ address: owner });
  if (!code || code === "0x") return null;
  const [nonce, opThreshold, critThreshold, keyCount] = await Promise.all([
    opt<bigint>(read(owner, approverAbi, "nonce")),
    opt<bigint>(read(owner, approverAbi, "opThreshold")),
    opt<bigint>(read(owner, approverAbi, "critThreshold")),
    opt<bigint>(read(owner, approverAbi, "keyCount")),
  ]);
  if (nonce === null || keyCount === null) return null; // not a PasskeyApprover
  const keys = await Promise.all(
    Array.from({ length: Number(keyCount) }, (_, i) => read(owner, approverAbi, "keyAt", [BigInt(i)]) as Promise<readonly [Hex, Hex]>),
  );
  const [unbrakeOperational, setAgentOperational] = await Promise.all([
    opt<boolean>(read(owner, approverAbi, "isOperational", [treasury, SELECTOR.unbrake])),
    opt<boolean>(read(owner, approverAbi, "isOperational", [treasury, SELECTOR.setAgent])),
  ]);
  return {
    address: owner,
    nonce,
    unbrakeOperational: unbrakeOperational === true,
    setAgentOperational: setAgentOperational === true,
    opThreshold: opThreshold ?? 1n,
    critThreshold: critThreshold ?? 1n,
    keys: keys.map(([qx, qy]) => ({ qx, qy })),
  };
}

async function readPool(p: Address, t: Address): Promise<PoolView> {
  const [owner, totalAssets, totalSupply, liquidAssets, exposure, maxExposure, openPositions, baseRateBps, treasuryCoverage] = await Promise.all([
    read(p, poolAbi, "owner") as Promise<Address>,
    read(p, poolAbi, "totalAssets") as Promise<bigint>,
    read(p, poolAbi, "totalSupply") as Promise<bigint>,
    read(p, poolAbi, "liquidAssets") as Promise<bigint>,
    read(p, poolAbi, "exposure", [t]) as Promise<bigint>,
    read(p, poolAbi, "maxExposure", [t]) as Promise<bigint>,
    read(p, poolAbi, "openPositions") as Promise<bigint>,
    read(p, poolAbi, "baseRateBps") as Promise<number>,
    opt<bigint>(read(p, poolAbi, "treasuryCoverage", [t])),
  ]);
  const minDelay = await opt<bigint>(read(owner, timelockAbi as Abi, "getMinDelay"));
  return {
    address: p,
    owner,
    totalAssets,
    totalSupply,
    liquidAssets,
    exposure,
    maxExposure,
    openPositions,
    baseRateBps: BigInt(baseRateBps),
    treasuryCoverage,
    timelock: minDelay === null ? null : { address: owner, minDelay },
  };
}

/** Everything the panel shows that is not an event. Throws if a required read fails. */
export async function readSnapshot(): Promise<Snapshot> {
  const t = treasuryAddress;
  if (!t) throw new Error("not deployed");
  const block = await publicClient.getBlock();
  const [owner, receivables, reputationRegistry, totalValue, floatBalance, floatTarget, vaultAssets, vaultShares, encumbered, freeAssets,
    collateralInVault, vaultCoverageBps, rebalanceNeeded, gate, paymentsPaused, controlPlane] = await Promise.all([
    read(t, treasuryAbi, "owner") as Promise<Address>,
    opt<Address>(read(t, treasuryAbi, "receivables")),
    opt<Address>(read(t, treasuryAbi, "reputationRegistry")),
    read(t, treasuryAbi, "totalValue") as Promise<bigint>,
    read(t, treasuryAbi, "floatBalance") as Promise<bigint>,
    read(t, treasuryAbi, "floatTarget") as Promise<bigint>,
    read(t, treasuryAbi, "vaultAssets") as Promise<bigint>,
    read(t, treasuryAbi, "vaultShares") as Promise<bigint>,
    read(t, treasuryAbi, "encumbered") as Promise<bigint>,
    read(t, treasuryAbi, "freeAssets") as Promise<bigint>,
    opt<bigint>(read(t, treasuryAbi, "collateralInVault")),
    opt<bigint>(read(t, treasuryAbi, "vaultCoverageBps")),
    opt<bigint>(read(t, treasuryAbi, "rebalanceNeeded")),
    read(t, treasuryAbi, "priceGateStatus") as Promise<readonly [boolean, bigint]>,
    read(t, treasuryAbi, "paymentsPaused") as Promise<boolean>,
    opt<Address>(read(t, treasuryAbi, "controlPlane")),
  ]);
  const vendorEntries: VendorEntry[] = configVendors.length
    ? configVendors
    : (await discovered("vendors", t)).map((address, i) => ({ address, label: `vendor ${i + 1}`, pricePerCall: null }));
  const agentEntries: AgentEntry[] = configAgents.length
    ? configAgents
    : (await discovered("agents", t)).map((address, i) => ({ address, label: `agent ${i + 1}` }));
  const vendorAddresses = vendorEntries.map((v) => v.address);
  const [agents, vendors, pool, approver, vendorTreasury] = await Promise.all([
    Promise.all(agentEntries.map((a) => readAgent(t, a, vendorAddresses))),
    Promise.all(vendorEntries.map((v) => readVendor(t, v))),
    poolAddress ? readPool(poolAddress, t) : Promise.resolve(null),
    readApprover(owner, t),
    vendorTreasuryAddress
      ? Promise.all([
        read(vendorTreasuryAddress, treasuryAbi, "floatBalance") as Promise<bigint>,
        read(vendorTreasuryAddress, treasuryAbi, "vaultAssets") as Promise<bigint>,
        read(vendorTreasuryAddress, treasuryAbi, "totalValue") as Promise<bigint>,
      ]).then(([fb, va, tv]) => ({ address: vendorTreasuryAddress!, floatBalance: fb, vaultAssets: va, totalValue: tv }))
      : Promise.resolve(null),
  ]);
  const zero = (a: Address | null) => (a && !/^0x0{40}$/i.test(a) ? a : null);
  return {
    block: block.number,
    time: block.timestamp,
    treasury: {
      address: t, owner, receivables: zero(receivables), reputationRegistry: zero(reputationRegistry),
      totalValue, floatBalance, floatTarget, vaultAssets, vaultShares, encumbered, freeAssets,
      collateralInVault, vaultCoverageBps, rebalanceNeeded,
      gateOk: gate[0], deviationBps: gate[1], paymentsPaused, controlPlane: zero(controlPlane),
    },
    agents,
    vendors,
    pool,
    approver,
    vendorTreasury,
  };
}

/** Receivable token state for one id (vendor screen). */
export type ReceivableView = {
  id: bigint;
  agent: Address;
  vendor: Address;
  amount: bigint;
  disputed: bigint;
  createdAt: bigint;
  dueAt: bigint;
  holdbackBps: bigint;
  holder: Address;
  outstanding: bigint;
  quote: { advance: bigint; entitled: bigint; discount: bigint; holdbackRoom: bigint } | null;
};

export async function readReceivable(id: bigint): Promise<ReceivableView | null> {
  const t = treasuryAddress;
  if (!t) return null;
  const token = (await read(t, treasuryAbi, "receivables")) as Address;
  const exists = (await read(token, receivablesAbi, "exists", [id])) as boolean;
  if (!exists) return null;
  const [r, holder, outstanding] = await Promise.all([
    read(token, receivablesAbi, "receivable", [id]) as Promise<{ agent: Address; vendor: Address; amount: bigint; disputed: bigint; createdAt: bigint; dueAt: bigint; holdbackBps: number }>,
    read(token, receivablesAbi, "ownerOf", [id]) as Promise<Address>,
    read(token, receivablesAbi, "outstanding", [id]) as Promise<bigint>,
  ]);
  const q = poolAddress ? await opt<readonly [bigint, bigint, bigint, bigint]>(read(poolAddress, poolAbi, "quote", [t, id])) : null;
  return {
    id, agent: r.agent, vendor: r.vendor, amount: r.amount, disputed: r.disputed, createdAt: BigInt(r.createdAt), dueAt: BigInt(r.dueAt),
    holdbackBps: BigInt(r.holdbackBps), holder, outstanding,
    quote: q ? { advance: q[0], entitled: q[1], discount: q[2], holdbackRoom: q[3] } : null,
  };
}

/** gasUsed of one transaction (the vendor's batch redeem). */
export async function readGasUsed(hash: Hex): Promise<bigint> {
  return (await publicClient.getTransactionReceipt({ hash })).gasUsed;
}

/** ETA of a TimelockController operation: 0 unset/cancelled, 1 done, else the unix second it becomes executable. */
export async function readTimelockTimestamp(timelock: Address, id: Hex): Promise<bigint> {
  return (await read(timelock, timelockAbi as Abi, "getTimestamp", [id])) as bigint;
}
