// Card F-13: read-only viewer helpers for our own Avalanche L1 (ProofVault Policy, chain 161901).
// The L1 has no public block explorer, so the site reads its public RPC. Pure: fetch is injected, no browser, no wallet.
import { decodeEventLog, parseAbi, type Abi } from "viem";

export const L1_CHAIN_ID = 161901;
export const L1_NAME = "ProofVault Policy";
export const L1_GAS_TOKEN = "PVLT";
export const L1_RPC_URL = "https://managed-nodes.avax.network/ext/bc/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5/rpc";

const TX = /^0x[0-9a-fA-F]{64}$/;
const MAX_BLOCK = 2 ** 48;

export const isTxHash = (v: unknown): v is string => typeof v === "string" && TX.test(v);

export type L1Query = { kind: "tx"; hash: string } | { kind: "block"; number: number };

/** Search box input: a 32-byte tx hash or a block number ("5" or "#5"). Anything else is null. */
export function parseL1Query(input: string): L1Query | null {
  const t = input.trim();
  if (isTxHash(t)) return { kind: "tx", hash: t };
  const m = /^#?(\d{1,15})$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]);
  return n <= MAX_BLOCK ? { kind: "block", number: n } : null;
}

export function formatUtc(seconds: bigint): string {
  const d = new Date(Number(seconds) * 1000);
  const p = (x: number, n = 2) => String(x).padStart(n, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} UTC`;
}

export function inputSelector(input: string): string | null {
  return /^0x[0-9a-fA-F]{8}/.test(input) ? input.slice(0, 10) : null;
}

/** A copy-pasteable command so a judge can check the receipt without our site. */
export function curlReceipt(hash: string, url: string = L1_RPC_URL): string {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] });
  return `curl -s -X POST -H 'content-type: application/json' --data '${body}' ${url}`;
}

/* ---------- JSON-RPC over an injected fetch ---------- */

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; cache?: "no-store" }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

export class L1RpcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "L1RpcError";
  }
}

export async function rpcCall(method: string, params: unknown[], fetchFn: FetchLike, url: string = L1_RPC_URL): Promise<unknown> {
  let res;
  try {
    res = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), cache: "no-store" });
  } catch (e) {
    throw new L1RpcError(`L1 RPC unreachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok) throw new L1RpcError(`L1 RPC answered HTTP ${res.status}`);
  let json: { result?: unknown; error?: { message?: string } };
  try {
    json = (await res.json()) as typeof json;
  } catch {
    throw new L1RpcError("L1 RPC answered something that is not JSON");
  }
  if (json.error) throw new L1RpcError(`L1 RPC error: ${json.error.message ?? "unknown"}`);
  return json.result ?? null;
}

const big = (v: unknown): bigint | null => (typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v) ? BigInt(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const hex = (n: bigint) => `0x${n.toString(16)}`;

/* ---------- views ---------- */

export type L1Log = { address: string; topics: string[]; data: string; logIndex: number };

export type L1TxView = {
  hash: string;
  status: "success" | "failed" | "pending";
  blockNumber: bigint | null;
  blockHash: string | null;
  timestamp: bigint | null;
  from: string | null;
  to: string | null;
  gasUsed: bigint | null;
  selector: string | null;
  logs: L1Log[];
};

type Raw = Record<string, unknown>;

function toLog(raw: unknown, i: number): L1Log {
  const l = (raw ?? {}) as Raw;
  return {
    address: str(l.address) ?? "",
    topics: Array.isArray(l.topics) ? l.topics.filter((t): t is string => typeof t === "string") : [],
    data: str(l.data) ?? "0x",
    logIndex: Number(big(l.logIndex) ?? BigInt(i)),
  };
}

export async function loadTx(hash: string, fetchFn: FetchLike): Promise<L1TxView | null> {
  const [txRaw, rcRaw] = await Promise.all([
    rpcCall("eth_getTransactionByHash", [hash], fetchFn),
    rpcCall("eth_getTransactionReceipt", [hash], fetchFn),
  ]);
  const tx = txRaw as Raw | null;
  const rc = rcRaw as Raw | null;
  if (!tx && !rc) return null;
  const blockNumber = big(rc?.blockNumber) ?? big(tx?.blockNumber);
  let timestamp: bigint | null = null;
  if (blockNumber !== null) {
    try {
      const b = (await rpcCall("eth_getBlockByNumber", [hex(blockNumber), false], fetchFn)) as Raw | null;
      timestamp = big(b?.timestamp);
    } catch {
      timestamp = null; // the receipt is the evidence; a missing timestamp must not hide it
    }
  }
  const statusHex = big(rc?.status);
  return {
    hash,
    status: !rc ? "pending" : statusHex === 1n ? "success" : "failed",
    blockNumber,
    blockHash: str(rc?.blockHash) ?? str(tx?.blockHash),
    timestamp,
    from: str(rc?.from) ?? str(tx?.from),
    to: str(rc?.to) ?? str(tx?.to),
    gasUsed: big(rc?.gasUsed),
    selector: inputSelector(str(tx?.input) ?? "0x"),
    logs: Array.isArray(rc?.logs) ? (rc.logs as unknown[]).map(toLog) : [],
  };
}

export type L1BlockView = { number: bigint; hash: string | null; timestamp: bigint | null; gasUsed: bigint | null; transactions: string[] };

export async function loadBlock(number: number, fetchFn: FetchLike): Promise<L1BlockView | null> {
  const b = (await rpcCall("eth_getBlockByNumber", [hex(BigInt(number)), false], fetchFn)) as Raw | null;
  if (!b) return null;
  return {
    number: big(b.number) ?? BigInt(number),
    hash: str(b.hash),
    timestamp: big(b.timestamp),
    gasUsed: big(b.gasUsed),
    transactions: Array.isArray(b.transactions) ? (b.transactions as unknown[]).filter((t): t is string => typeof t === "string") : [],
  };
}

export async function loadLatestBlock(fetchFn: FetchLike): Promise<bigint> {
  const n = big(await rpcCall("eth_blockNumber", [], fetchFn));
  if (n === null) throw new L1RpcError("L1 RPC returned no block number");
  return n;
}

/* ---------- log decoding ---------- */

// Warp precompile and Teleporter events plus the Float402 ones whose ABIs ship in src/abi/float402 (control receiver, control plane).
const KNOWN: Abi = parseAbi([
  "event SendWarpMessage(address indexed sender, bytes32 indexed messageID, bytes message)",
  "event SendCrossChainMessage(bytes32 indexed messageID, bytes32 indexed destinationBlockchainID, (uint256 messageNonce, address originSenderAddress, bytes32 destinationBlockchainID, address destinationAddress, uint256 requiredGasLimit, address[] allowedRelayerAddresses, (uint256 receivedMessageNonce, address relayerRewardAddress)[] receipts, bytes message) message, (address feeTokenAddress, uint256 amount) feeInfo)",
  "event ControlOrderApplied(uint256 indexed nonce, uint8 indexed action, address indexed agent)",
  "event ControlRecorded(bytes32 indexed ref, address indexed by)",
  "event IcmSent(bytes32 indexed messageId, uint8 indexed kind)",
  "event PeerSet(bytes32 indexed chainId, address indexed peer)",
  "event GasLimitSet(uint256 gasLimit)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
]);

export type DecodedLog = { name: string; args: Record<string, string> };

/** Decodes a log against the known event ABIs; null when the topic is unknown or the data does not fit (never throws). */
export function decodeL1Log(log: L1Log): DecodedLog | null {
  if (log.topics.length === 0) return null;
  try {
    const d = decodeEventLog({ abi: KNOWN, data: log.data as `0x${string}`, topics: log.topics as [`0x${string}`, ...`0x${string}`[]] });
    const args: Record<string, string> = {};
    const raw = (d.args ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(raw)) args[k] = typeof v === "object" && v !== null ? JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)) : String(v);
    return { name: d.eventName as string, args };
  } catch {
    return null;
  }
}
