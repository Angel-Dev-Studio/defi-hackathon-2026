// One panel Activity per decoded Float402 contract log (card F-07 §2; F-27 adds the treasury v3 reservation events
// Reserved / ReservationUsed / ReservationReleased). Pure: no network, no browser. events.ts scans the logs and uses this;
// activity.test.ts checks the classification against the real treasury ABI.
import type { Address, Hash, Hex } from "viem";

export type ActivityBase = { id: string; block: bigint; logIndex: number; tx: Hash; time: bigint | null };
export type Activity = ActivityBase & (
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
  | { kind: "reserved"; agent: Address; vendor: Address; amount: bigint; expiry: bigint; nonce: bigint; payNow: boolean }
  | { kind: "reservationUsed"; agent: Address; vendor: Address; used: bigint; remaining: bigint }
  | { kind: "reservationReleased"; agent: Address; vendor: Address; amount: bigint; by: Address }
  | { kind: "bought"; rid: bigint; seller: Address; face: bigint; entitled: bigint; advance: bigint }
  | { kind: "collected"; rid: bigint; received: bigint; refund: bigint }
  | { kind: "executed"; nonce: bigint; target: Address; selector: Hex }
  | { kind: "approval"; actionHash: Hex; qx: Hex; qy: Hex; count: bigint; required: bigint; critical: boolean }
  | { kind: "scheduled"; opId: Hex; target: Address; data: Hex; delay: bigint }
  | { kind: "tlExecuted"; opId: Hex }
  | { kind: "tlCancelled"; opId: Hex }
);

/** The treasury events the panel scans (a v1/v2 treasury simply never emits the F-23 reservation events). */
export const TREASURY_EVENT_NAMES = [
  "AgentSet", "VendorSet", "AgentVendorSet", "Funded", "Redeemed", "AgentBraked", "AgentUnbraked", "PaymentsPaused",
  "PaymentsResumed", "Swept", "Refilled", "Rebalanced", "ReceivableCreated", "ReceivableDisputed", "ReceivableSettled",
  "ReputationWritten", "Reserved", "ReservationUsed", "ReservationReleased",
];

export type RawLog = { eventName: string; args: Record<string, unknown>; blockNumber: bigint; logIndex: number; transactionHash: Hash };

export function toActivity(log: RawLog): Activity | null {
  const base: ActivityBase = { id: `${log.transactionHash}-${log.logIndex}`, block: log.blockNumber, logIndex: log.logIndex, tx: log.transactionHash, time: null };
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
    case "Reserved": return { ...base, kind: "reserved", agent: a.agent as Address, vendor: a.vendor as Address, amount: b("amount"), expiry: b("expiry"), nonce: b("nonce"), payNow: Boolean(a.payNow) };
    case "ReservationUsed": return { ...base, kind: "reservationUsed", agent: a.agent as Address, vendor: a.vendor as Address, used: b("used"), remaining: b("remaining") };
    case "ReservationReleased": return { ...base, kind: "reservationReleased", agent: a.agent as Address, vendor: a.vendor as Address, amount: b("amount"), by: a.by as Address };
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

/** deployment.json label of the dedicated L1-demo agent (F-08b decision 3). */
const L1_DEMO_LABEL = "l1 demo agent";

/** F-12: agents the L1 may freeze = active agents on the treasury (AgentSet, newest first, daily limit > 0) that are not
 *  the demo's main agents from deployment.json. An agent deployment.json labels "L1 demo agent" stays eligible: 6a5db52
 *  listed it there for its panel name, which had hidden the L1 freeze order. */
export function l1FreezeAgents(items: Activity[], configAgents: { address: Address; label: string }[]): { address: Address; dailyLimit: bigint }[] {
  const main = new Set(configAgents.filter((a) => a.label.trim().toLowerCase() !== L1_DEMO_LABEL).map((a) => a.address.toLowerCase()));
  const seen = new Set<string>();
  const out: { address: Address; dailyLimit: bigint }[] = [];
  for (const x of items) {
    if (x.kind !== "agentSet" || seen.has(x.agent.toLowerCase())) continue;
    seen.add(x.agent.toLowerCase());
    if (x.dailyLimit > 0n && !main.has(x.agent.toLowerCase())) out.push({ address: x.agent, dailyLimit: x.dailyLimit });
  }
  return out;
}
