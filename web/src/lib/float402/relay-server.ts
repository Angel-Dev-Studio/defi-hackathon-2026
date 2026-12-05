// Gasless relay, server side (card F-12). Imported ONLY by the route handlers in src/app/api/relay/*: it reads the relayer keys
// from the server environment. The keys are never logged, never put in a response and never reach the browser bundle.
//
//   Fuji:  RELAYER_PRIVATE_KEY     (+ FUJI_RPC_URL, default the public Fuji RPC)  relays PasskeyApprover.execute
//   L1:    L1_RELAYER_PRIVATE_KEY  (+ L1_RPC_URL, default the managed L1 node)     relays PasskeyPolicyGovernor.submit
//
// Missing key -> 503 {fallback: "wallet"}: the panel then uses the browser wallet path (unchanged). The passkey signature is
// verified on chain by the approver / governor (see relay.ts), so the relayer cannot forge or change an approval or an order.
import {
  BaseError, createPublicClient, createWalletClient, decodeErrorResult, defineChain, getAddress, http, isAddress, parseAbi, parseEventLogs,
  type Abi, type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import approverJson from "@/abi/float402/PasskeyApprover.json";
import treasuryJson from "@/abi/float402/Float402Treasury.json";
import receiverJson from "@/abi/float402/Float402ControlReceiver.json";
import chainConfig from "@/config/deployments.json";
import deployment from "./deployment.json";
import {
  checkApproverCall, checkGovernorCall, clientIp, governorAbi, rateLimiter, relayCall, validKey, type RelayDeps, type RelayResult,
} from "./relay.ts";

const PUBLIC_FUJI_RPC = chainConfig.cChain.rpcUrl ?? "https://api.avax-test.network/ext/bc/C/rpc";
/** Our L1's managed node (the same default as scripts/f402-fuji-run.mjs). */
const DEFAULT_L1_RPC = "https://managed-nodes.avax.network/ext/bc/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5/rpc";
const TX_ALLOWLIST = "0x0200000000000000000000000000000000000002";

/** Caps: a passkey execute costs ~0.25-0.45 M gas on Fuji, an L1 freeze order ~0.19 M (eth_estimateGas, 5 Dec). */
const LIMITS = {
  fuji: { maxGas: 1_200_000n, maxGasPrice: 100_000_000_000n }, // 100 gwei: Fuji runs at ~160 wei today; refuse a spike
  l1: { maxGas: 800_000n, maxGasPrice: 50_000_000_000n }, // our L1: 1 gwei measured
};

type Dep = {
  chainId: number;
  Float402Treasury?: string | null;
  PasskeyApprover?: string | null;
  Float402ControlReceiver?: string | null;
  l1?: { chainId?: number | null; governor?: string | null } | null;
};
const dep = deployment as Dep;
const addr = (v: unknown): Address | null => (typeof v === "string" && isAddress(v, { strict: false }) && !/^0x0{40}$/i.test(v) ? getAddress(v) : null);

const errorAbi: Abi = [...(approverJson as Abi), ...(treasuryJson as Abi), ...(receiverJson as Abi), ...governorAbi]
  .filter((x) => x.type === "error")
  .filter((x, i, all) => all.findIndex((y) => y.type === "error" && x.type === "error" && y.name === x.name) === i);

/** The decoded custom error (e.g. BadSignature, Expired, InvalidPasskeySignature) or the node's short message. */
function reason(e: unknown): string {
  if (e instanceof BaseError) {
    let data: Hex | undefined;
    e.walk((x) => {
      const d = (x as { data?: unknown }).data;
      if (typeof d === "string" && /^0x[0-9a-fA-F]{8,}$/.test(d)) data = d as Hex;
      return false;
    });
    if (data) {
      try {
        return decodeErrorResult({ abi: errorAbi, data }).errorName;
      } catch {
        return `revert ${data.slice(0, 10)}`;
      }
    }
    return e.shortMessage.split("\n")[0];
  }
  return e instanceof Error ? e.message.split("\n")[0] : "unknown error";
}

/** One send at a time per instance, so two approvals never race for the relayer's nonce. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

const limiter = { fuji: rateLimiter({ perIp: 6, global: 60, windowMs: 60_000 }), l1: rateLimiter({ perIp: 3, global: 20, windowMs: 60_000 }) };

function cached<T>(ms: number, load: () => Promise<T>): () => Promise<T> {
  let at = 0;
  let value: Promise<T> | null = null;
  return () => {
    if (!value || Date.now() - at > ms) {
      at = Date.now();
      value = load().catch((e) => {
        value = null;
        throw e;
      });
    }
    return value;
  };
}

// ---------------------------------------------------------------- Fuji: PasskeyApprover.execute

function fujiSetup() {
  const key = process.env.RELAYER_PRIVATE_KEY?.trim();
  const rpc = process.env.FUJI_RPC_URL?.trim() || PUBLIC_FUJI_RPC;
  const chain = defineChain({ id: dep.chainId, name: `chain ${dep.chainId}`, nativeCurrency: { name: "AVAX", symbol: "AVAX", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
  const pub = createPublicClient({ chain, transport: http(rpc, { timeout: 20_000 }) });
  const account = validKey(key) ? privateKeyToAccount(key) : null;
  return { pub, chain, rpc, account };
}

const fujiApprover = cached(10 * 60_000, async (): Promise<Address | null> => {
  // deployment.json "PasskeyApprover" when present; else the treasury's owner on chain (only the approver itself can change it)
  const explicit = addr(dep.PasskeyApprover);
  const treasury = addr(dep.Float402Treasury);
  const { pub } = fujiSetup();
  if (explicit) return explicit;
  if (!treasury) return null;
  const owner = (await pub.readContract({ address: treasury, abi: parseAbi(["function owner() view returns (address)"]), functionName: "owner" })) as Address;
  const code = await pub.getCode({ address: owner });
  if (!code || code === "0x") return null; // an EOA owner is not a passkey approver: nothing to relay
  await pub.readContract({ address: owner, abi: parseAbi(["function keyCount() view returns (uint256)"]), functionName: "keyCount" });
  return getAddress(owner);
});

export async function fujiStatus(): Promise<RelayResult> {
  const { pub, account } = fujiSetup();
  if (!account) return { status: 503, body: { enabled: false, reason: "RELAYER_PRIVATE_KEY is not set on the server", fallback: "wallet" } };
  try {
    const [approver, balance, chainId] = await Promise.all([fujiApprover(), pub.getBalance({ address: account.address }), pub.getChainId()]);
    if (chainId !== dep.chainId) return { status: 503, body: { enabled: false, reason: `FUJI_RPC_URL serves chain ${chainId}, not ${dep.chainId}`, fallback: "wallet" } };
    return { status: 200, body: { enabled: !!approver && balance > 0n, reason: !approver ? "no PasskeyApprover on this deployment" : balance === 0n ? "the relayer has no AVAX for gas" : null, relayer: account.address, chainId, approver, balance: String(balance) } };
  } catch (e) {
    return { status: 503, body: { enabled: false, reason: `Fuji RPC unavailable: ${reason(e)}`, fallback: "wallet" } };
  }
}

export async function fujiRelay(body: unknown, headers: Headers): Promise<RelayResult> {
  const { pub, chain, rpc, account } = fujiSetup();
  const approver = account ? await fujiApprover().catch(() => null) : null;
  const deps: RelayDeps = {
    configured: !!account,
    allow: limiter.fuji,
    simulate: async (to, data) => void (await pub.call({ account: account!.address, to, data, value: 0n })),
    estimateGas: (to, data) => pub.estimateGas({ account: account!.address, to, data, value: 0n }),
    gasPrice: () => pub.getGasPrice(),
    send: (to, data, gas) => serial(() => createWalletClient({ account: account!, chain, transport: http(rpc) }).sendTransaction({ to, data, gas, value: 0n })),
    reason,
    ...LIMITS.fuji,
  };
  return relayCall(body, clientIp((n) => headers.get(n)), deps, (b) => checkApproverCall(b, approver));
}

// ---------------------------------------------------------------- L1: PasskeyPolicyGovernor.submit

function l1Setup() {
  const key = process.env.L1_RELAYER_PRIVATE_KEY?.trim();
  const rpc = process.env.L1_RPC_URL?.trim() || DEFAULT_L1_RPC;
  const id = dep.l1?.chainId ?? 161901;
  const chain = defineChain({ id, name: `L1 ${id}`, nativeCurrency: { name: "PVLT", symbol: "PVLT", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
  const pub = createPublicClient({ chain, transport: http(rpc, { timeout: 20_000 }) });
  const account = validKey(key) ? privateKeyToAccount(key) : null;
  return { pub, chain, rpc, account, governor: addr(dep.l1?.governor), receiver: addr(dep.Float402ControlReceiver) };
}

/** On-chain facts the L1 relay depends on (cached 30 s): chain id, governor code + peer + key, relayer on the tx allow-list. The
 *  governor nonce is read fresh in l1Status (the page signs over it). */
const l1Facts = cached(30_000, async () => {
  const { pub, account, governor, receiver, chain } = l1Setup();
  if (!governor || !receiver) return { problem: "deployment.json has no l1.governor / Float402ControlReceiver" } as const;
  const chainId = await pub.getChainId();
  if (chainId !== chain.id) return { problem: `L1_RPC_URL serves chain ${chainId}, not ${chain.id}` } as const;
  const code = await pub.getCode({ address: governor });
  if (!code || code === "0x") return { problem: `no governor contract at ${governor} on chain ${chainId}` } as const;
  const [peer, qx, qy] = await Promise.all([
    pub.readContract({ address: governor, abi: governorAbi, functionName: "peer" }),
    pub.readContract({ address: governor, abi: governorAbi, functionName: "qx" }),
    pub.readContract({ address: governor, abi: governorAbi, functionName: "qy" }),
  ]);
  let role: bigint | null = null;
  if (account) {
    try {
      role = (await pub.readContract({ address: TX_ALLOWLIST, abi: parseAbi(["function readAllowList(address) view returns (uint256)"]), functionName: "readAllowList", args: [account.address] })) as bigint;
    } catch {
      role = null; // no tx allow-list precompile on this chain
    }
  }
  const balance = account ? await pub.getBalance({ address: account.address }) : 0n;
  const problem = peer.toLowerCase() !== receiver.toLowerCase() ? `the L1 governor's peer is ${peer}, not the control receiver`
    : role === 0n ? "the L1 relayer is not enabled on our L1's transaction allow-list (the deployer runs l1-cfo)"
      : account && balance === 0n ? "the L1 relayer has no gas token" : null;
  return { problem, chainId, governor, receiver, peer, qx, qy, relayerRole: role === null ? null : String(role), balance: String(balance) } as const;
});

export async function l1Status(): Promise<RelayResult> {
  const { account, pub, governor } = l1Setup();
  try {
    const f = await l1Facts();
    const nonce = governor && "peer" in f ? await pub.readContract({ address: governor, abi: governorAbi, functionName: "nonce" }) : null;
    const off = !account ? "L1_RELAYER_PRIVATE_KEY is not set on the server" : f.problem;
    return { status: off ? 503 : 200, body: { ...f, nonce: nonce === null ? null : String(nonce), enabled: !off, reason: off, relayer: account?.address ?? null } };
  } catch (e) {
    return { status: 503, body: { enabled: false, reason: `L1 RPC unavailable: ${reason(e)}` } };
  }
}

export async function l1Relay(body: unknown, headers: Headers): Promise<RelayResult> {
  const { pub, chain, rpc, account, governor, receiver } = l1Setup();
  const deps: RelayDeps = {
    configured: !!account,
    unusable: async () => {
      try {
        return (await l1Facts()).problem;
      } catch (e) {
        return `L1 RPC unavailable: ${reason(e)}`;
      }
    },
    allow: limiter.l1,
    simulate: async (to, data) => void (await pub.call({ account: account!.address, to, data, value: 0n })),
    estimateGas: (to, data) => pub.estimateGas({ account: account!.address, to, data, value: 0n }),
    gasPrice: () => pub.getGasPrice(),
    send: (to, data, gas) => serial(() => createWalletClient({ account: account!, chain, transport: http(rpc) }).sendTransaction({ to, data, gas, value: 0n })),
    reason,
    ...LIMITS.l1,
  };
  const r = await relayCall(body, clientIp((n) => headers.get(n)), deps, (b) => checkGovernorCall(b, { governor, receiver }));
  if (r.status !== 200) return r;
  // our L1 has no public explorer the page can link: wait for the receipt here and return the verified order
  const hash = r.body.hash as Hex;
  try {
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 25_000 });
    const ev = parseEventLogs({ abi: governorAbi, logs: rc.logs, eventName: "PolicyOrderSent" }).find((l) => l.address.toLowerCase() === governor!.toLowerCase());
    return {
      status: 200,
      body: {
        ...r.body, chainId: chain.id, status: rc.status, block: String(rc.blockNumber), gasUsed: String(rc.gasUsed),
        order: ev ? { nonce: String(ev.args.nonce), target: ev.args.target, actionHash: ev.args.actionHash, messageId: ev.args.messageId } : null,
      },
    };
  } catch {
    return { status: 202, body: { ...r.body, chainId: chain.id, status: "pending" } };
  }
}
