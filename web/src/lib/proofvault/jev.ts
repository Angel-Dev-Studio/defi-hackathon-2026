/** Pure helpers for the Jev AI risk analyst panel and audit feed (K11). No React, no network. */

const ACTION_LABELS = ["Hold", "Reduce", "Exit"] as const;

const REASON_LABELS = [
  "Hold: recorded only",
  "Below confidence threshold: advisory only",
  "Reduce: advisory only",
  "Exited: market paused, funds pulled to reserve",
  "Exit retried: funds pulled again",
  "Nothing to do: market already paused and empty",
] as const;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS_RE = /^0x0{40}$/i;

export type JevRecordInput = {
  modelId: string;
  summaryHash: string;
  confidenceBps: number | bigint;
  action: number | bigint;
  executed: boolean;
  reason: number | bigint;
  timestamp: number | bigint;
};

export type JevDecisionSummary = {
  action: string;
  confidence: string;
  model: string;
  executed: boolean;
  reason: string;
  summaryHash: string;
  timestamp: number;
};

/** JevAction enum label, matching contracts/src/proofvault/IJevSentinel.sol order. */
export function actionLabel(action: number): string {
  return Number.isInteger(action) && action >= 0 && action < ACTION_LABELS.length
    ? ACTION_LABELS[action]
    : "Unknown";
}

/** JevReason enum label, matching contracts/src/proofvault/IJevSentinel.sol order. */
export function reasonLabel(reason: number): string {
  return Number.isInteger(reason) && reason >= 0 && reason < REASON_LABELS.length
    ? REASON_LABELS[reason]
    : "Unknown";
}

/** Decode a bytes32 model identifier as UTF-8 text with trailing zero bytes removed. */
export function modelName(modelId: string): string {
  const hex = modelId.startsWith("0x") || modelId.startsWith("0X") ? modelId.slice(2) : modelId;
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return "";
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(parseInt(hex.slice(i, i + 2), 16));
  }
  while (bytes.length > 0 && bytes[bytes.length - 1] === 0) bytes.pop();
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Confidence in basis points formatted as a percentage with one decimal (truncated). */
export function confidenceText(bps: number | bigint): string {
  const numeric = typeof bps === "bigint" ? Number(bps) : bps;
  const clamped = Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
  const tenths = Math.floor(clamped / 10);
  return `${Math.floor(tenths / 10)}.${tenths % 10}%`;
}

/** Summarize an on-chain JevRecord for display, or null when timestamp is 0 (no decision yet). */
export function describeJevRecord(record: JevRecordInput): JevDecisionSummary | null {
  const ts = typeof record.timestamp === "bigint" ? record.timestamp : BigInt(record.timestamp);
  if (ts === 0n) return null;
  return {
    action: actionLabel(Number(record.action)),
    confidence: confidenceText(record.confidenceBps),
    model: modelName(record.modelId),
    executed: Boolean(record.executed),
    reason: reasonLabel(Number(record.reason)),
    summaryHash: record.summaryHash,
    timestamp: Number(ts),
  };
}

/** Read JevSentinel address from a deployment object; null when missing, malformed, or zero. */
export function jevAddress(deployment: { JevSentinel?: unknown } | null | undefined): `0x${string}` | null {
  const value = deployment?.JevSentinel;
  if (typeof value !== "string") return null;
  if (!ADDRESS_RE.test(value) || ZERO_ADDRESS_RE.test(value)) return null;
  return value as `0x${string}`;
}
