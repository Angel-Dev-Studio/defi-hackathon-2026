// Gasless relay (card F-12): pure request checks, the L1 order builder and the relay procedure with the chain access injected,
// so node --test covers all of it without a network or a key. src/lib/float402/relay-server.ts wires it to viem and the env;
// the route handlers are src/app/api/relay/{fuji,l1}/route.ts.
//
// Why the relayer cannot forge or alter anything: PasskeyApprover.execute and PasskeyPolicyGovernor.submit verify the WebAuthn
// (P-256) assertion ON CHAIN against the registered passkey(s), over a challenge that binds chain id, contract, nonce, target
// and data. Neither checks msg.sender. The relayer only pays the gas of a call whose authority is the passkey signature inside
// it; changing one byte of target, data or deadline breaks that signature and the call reverts (and is refused before sending,
// because every call is simulated first). The worst a stolen relayer key can do is spend the relayer's own gas balance.
import {
  decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, getAddress, keccak256, parseAbi, toFunctionSelector,
  type Address, type Hex,
} from "viem";

/** The WebAuthnAuth struct is ABI-identical in IPasskeyApprover and PasskeyPolicyGovernor. */
export const approverRelayAbi = parseAbi([
  "function execute(address target, bytes data, uint256 deadline, (bytes authenticatorData, string clientDataJSON, uint256 challengeIndex, uint256 typeIndex, bytes32 r, bytes32 s) auth) returns (bytes result)",
]);

export const governorAbi = parseAbi([
  "function submit(address target, bytes data, (bytes authenticatorData, string clientDataJSON, uint256 challengeIndex, uint256 typeIndex, bytes32 r, bytes32 s) auth) returns (bytes32 messageId)",
  "function nonce() view returns (uint256)",
  "function peer() view returns (address)",
  "function qx() view returns (bytes32)",
  "function qy() view returns (bytes32)",
  "function actionHash(address target, bytes data, uint256 n) view returns (bytes32)",
  "error InvalidPasskeySignature()",
  "event PolicyOrderSent(uint256 indexed nonce, address indexed target, bytes4 selector, bytes32 actionHash, bytes32 messageId)",
]);

export const EXECUTE_SELECTOR = toFunctionSelector(approverRelayAbi[0]);
export const SUBMIT_SELECTOR = toFunctionSelector(governorAbi[0]);

/** Float402ControlActions (K-06 D5): the only L1 order this relay forwards is BRAKE (freeze one agent). */
export const BRAKE = 1;

export type WebAuthnAuthArg = {
  authenticatorData: Hex;
  clientDataJSON: string;
  challengeIndex: bigint;
  typeIndex: bigint;
  r: Hex;
  s: Hex;
};

/** The K-06 order payload, exactly as Float402L1.s.sol builds it: abi.encode(uint8(1), abi.encode(agent)). */
export function freezeOrderData(agent: Address): Hex {
  return encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [BRAKE, encodeAbiParameters([{ type: "address" }], [agent])]);
}

/** Inverse of freezeOrderData; null for anything that is not a well-formed, canonical BRAKE order for a non-zero agent. */
export function decodeFreezeOrder(data: Hex): { agent: Address } | null {
  try {
    const [action, payload] = decodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], data);
    if (action !== BRAKE) return null;
    const [agent] = decodeAbiParameters([{ type: "address" }], payload);
    if (/^0x0{40}$/i.test(agent)) return null;
    return freezeOrderData(agent).toLowerCase() === data.toLowerCase() ? { agent: getAddress(agent) } : null;
  } catch {
    return null;
  }
}

/** PasskeyPolicyGovernor.actionHash: keccak256(abi.encode(block.chainid, governor, n, target, data)) (data itself, not its hash). */
export function governorActionHash(chainId: bigint, governor: Address, nonce: bigint, target: Address, data: Hex): Hex {
  return keccak256(encodeAbiParameters(
    [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }, { type: "bytes" }],
    [chainId, governor, nonce, target, data],
  ));
}

export function submitCalldata(target: Address, data: Hex, auth: WebAuthnAuthArg): Hex {
  return encodeFunctionData({ abi: governorAbi, functionName: "submit", args: [target, data, auth] });
}

export function executeCalldata(target: Address, data: Hex, deadline: bigint, auth: WebAuthnAuthArg): Hex {
  return encodeFunctionData({ abi: approverRelayAbi, functionName: "execute", args: [target, data, deadline, auth] });
}

// ---------------------------------------------------------------- request checks (the allow-list)

export type Refusal = { ok: false; status: number; error: string };
export type Accepted = { ok: true; to: Address; data: Hex; summary: string };
const refuse = (status: number, error: string): Refusal => ({ ok: false, status, error });

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x(?:[0-9a-fA-F]{2})*$/;
/** A passkey-signed execute/submit is ~1.3 KB; anything near this cap is not one. */
export const MAX_CALLDATA_BYTES = 8_192;

function shape(body: unknown): Refusal | { to: Address; data: Hex } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return refuse(400, "JSON body {to, data} expected");
  const b = body as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => k !== "to" && k !== "data" && k !== "value");
  if (extra.length) return refuse(400, `unexpected field(s): ${extra.join(", ")}`);
  if (b.value !== undefined && !(b.value === 0 || b.value === "0" || b.value === "0x0")) return refuse(400, "value must be 0: the relay never sends native tokens");
  if (typeof b.to !== "string" || !ADDR.test(b.to)) return refuse(400, "to: a 20-byte hex address is required");
  if (typeof b.data !== "string" || !HEX.test(b.data) || b.data.length < 10) return refuse(400, "data: hex calldata is required");
  if ((b.data.length - 2) / 2 > MAX_CALLDATA_BYTES) return refuse(413, "calldata too large");
  return { to: getAddress(b.to), data: b.data.toLowerCase() as Hex };
}

/** Fuji relay: only PasskeyApprover.execute(...) on the deployed approver, canonical calldata. */
export function checkApproverCall(body: unknown, approver: Address | null): Refusal | Accepted {
  if (!approver) return refuse(503, "no PasskeyApprover is known for this deployment");
  const s = shape(body);
  if ("ok" in s) return s;
  if (s.to.toLowerCase() !== approver.toLowerCase()) return refuse(403, "target is not the Float402 PasskeyApprover");
  if (s.data.slice(0, 10) !== EXECUTE_SELECTOR) return refuse(403, "only PasskeyApprover.execute (a passkey-signed call) is relayed");
  try {
    const d = decodeFunctionData({ abi: approverRelayAbi, data: s.data });
    const canonical = encodeFunctionData({ abi: approverRelayAbi, functionName: "execute", args: d.args });
    if (canonical.toLowerCase() !== s.data) return refuse(400, "calldata is not canonically encoded");
    return { ok: true, to: getAddress(approver), data: canonical, summary: `execute(${d.args[0]}, ${d.args[1].slice(0, 10)}…)` };
  } catch {
    return refuse(400, "calldata does not decode as execute(target, data, deadline, auth)");
  }
}

/** L1 relay: only PasskeyPolicyGovernor.submit(receiver, BRAKE(agent), auth) on the deployed governor, canonical calldata. */
export function checkGovernorCall(body: unknown, o: { governor: Address | null; receiver: Address | null }): Refusal | Accepted {
  if (!o.governor || !o.receiver) return refuse(503, "no L1 governor / control receiver is known for this deployment");
  const s = shape(body);
  if ("ok" in s) return s;
  if (s.to.toLowerCase() !== o.governor.toLowerCase()) return refuse(403, "target is not the Float402 L1 governor");
  if (s.data.slice(0, 10) !== SUBMIT_SELECTOR) return refuse(403, "only PasskeyPolicyGovernor.submit (a passkey-signed order) is relayed");
  try {
    const d = decodeFunctionData({ abi: governorAbi, data: s.data });
    if (d.functionName !== "submit") return refuse(403, "only submit is relayed");
    const [target, data, auth] = d.args;
    if (target.toLowerCase() !== o.receiver.toLowerCase()) return refuse(403, "the order must be addressed to the Float402 control receiver");
    const order = decodeFreezeOrder(data);
    if (!order) return refuse(403, "only a BRAKE (freeze one agent) order is relayed");
    const canonical = submitCalldata(target, data, auth);
    if (canonical.toLowerCase() !== s.data) return refuse(400, "calldata is not canonically encoded");
    return { ok: true, to: getAddress(o.governor), data: canonical, summary: `submit(receiver, BRAKE ${order.agent})` };
  } catch {
    return refuse(400, "calldata does not decode as submit(target, data, auth)");
  }
}

// ---------------------------------------------------------------- the relay procedure (chain access injected)

export type RelayDeps = {
  /** relayer key present and well-formed (RELAYER_PRIVATE_KEY / L1_RELAYER_PRIVATE_KEY) */
  configured: boolean;
  /** why the relay is off when not configured or not usable (e.g. relayer not on the L1 tx allow-list); null = fine */
  unusable?: () => Promise<string | null>;
  allow: (ip: string) => boolean;
  /** eth_call from the relayer; throws on revert (the error carries the reason) */
  simulate: (to: Address, data: Hex) => Promise<void>;
  estimateGas: (to: Address, data: Hex) => Promise<bigint>;
  gasPrice: () => Promise<bigint>;
  send: (to: Address, data: Hex, gas: bigint) => Promise<Hex>;
  /** short reason of a simulation failure (decoded custom error name when possible) */
  reason: (e: unknown) => string;
  maxGas: bigint;
  maxGasPrice: bigint;
};

export type RelayResult = { status: number; body: Record<string, unknown> };

/** Off -> rate limit -> allow-list -> eth_call -> eth_estimateGas -> caps -> send. Nothing is sent unless every step passed. */
export async function relayCall(body: unknown, ip: string, deps: RelayDeps, check: (body: unknown) => Refusal | Accepted): Promise<RelayResult> {
  if (!deps.configured) return { status: 503, body: { error: "gasless relay is off (no relayer key on the server): use a browser wallet", fallback: "wallet" } };
  if (!deps.allow(ip)) return { status: 429, body: { error: "too many relay requests: wait a minute" } };
  const c = check(body);
  if (!c.ok) return { status: c.status, body: { error: c.error } };
  const off = deps.unusable ? await deps.unusable() : null;
  if (off) return { status: 503, body: { error: off, fallback: "wallet" } };
  try {
    await deps.simulate(c.to, c.data);
  } catch (e) {
    return { status: 422, body: { error: `refused, it would revert: ${deps.reason(e)}`, refused: true } };
  }
  let gas: bigint;
  try {
    gas = await deps.estimateGas(c.to, c.data);
  } catch (e) {
    return { status: 422, body: { error: `refused, gas estimation failed: ${deps.reason(e)}`, refused: true } };
  }
  if (gas > deps.maxGas) return { status: 422, body: { error: `refused: ${gas} gas is over the relay cap of ${deps.maxGas}`, refused: true } };
  const price = await deps.gasPrice();
  if (price > deps.maxGasPrice) return { status: 503, body: { error: "gas price spike: the relay waits; use a browser wallet or retry later", fallback: "wallet" } };
  const limit = (gas * 13n) / 10n > deps.maxGas ? deps.maxGas : (gas * 13n) / 10n;
  const hash = await deps.send(c.to, c.data, limit);
  return { status: 200, body: { hash, gasLimit: String(limit), call: c.summary } };
}

/** Sliding-window limiter per client IP plus a global ceiling (in memory: per server instance, best effort). */
export function rateLimiter(o: { perIp: number; global: number; windowMs: number; now?: () => number }): (ip: string) => boolean {
  const now = o.now ?? Date.now;
  const hits = new Map<string, number[]>();
  let all: number[] = [];
  return (ip: string) => {
    const t = now();
    const cut = t - o.windowMs;
    all = all.filter((x) => x > cut);
    if (hits.size > 5_000) for (const [k, v] of hits) if (!v.some((x) => x > cut)) hits.delete(k);
    const mine = (hits.get(ip) ?? []).filter((x) => x > cut);
    if (mine.length >= o.perIp || all.length >= o.global) {
      hits.set(ip, mine);
      return false;
    }
    mine.push(t);
    all.push(t);
    hits.set(ip, mine);
    return true;
  };
}

/** The client IP behind Vercel's proxy (first x-forwarded-for hop), else x-real-ip, else "unknown". */
export function clientIp(get: (name: string) => string | null): string {
  const fwd = get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd || get("x-real-ip")?.trim() || "unknown";
}

/** RELAYER_PRIVATE_KEY shape check (never logged, never returned). */
export function validKey(value: string | undefined): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value.trim()) && !/^0x0{64}$/.test(value.trim());
}
