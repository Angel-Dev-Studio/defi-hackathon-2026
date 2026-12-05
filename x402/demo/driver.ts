// Float402 live-demo driver (card F-08): the Drobe try-on agent scenario against a deployment written by
// contracts/script/DeployFloat402.s.sol (+ scripts/float402-deployments.mjs).
//
//   node --experimental-strip-types demo/driver.ts --deployment ../contracts/deployments/31337-float402.json \
//        --rpc http://127.0.0.1:8545 [--phases all] [--feed-port 8402] [--keeper-dir <dir>] [--log <file>] [--keep] [--force]
//
// Phases (comma list or "all"): liquidity, calls, reserve, runaway, unbrake, sell, keeper, govern, maturity, rate
//   liquidity  an LP deposits into the pool (after the timelock handoff)
//   calls      the agent pays per call at two vendor proxies; each proxy redeems in ONE batch transaction
//   reserve    F-27 session reservation (treasury v3): a session proxy of the term vendor asks in its 402 for a 0.02 USDC hold
//              for 10 min; the agent signs it (EIP-712 Reservation) with its first receipt; the proxy sends reserve() and
//              serves only after it is mined (Reserved); 3 calls; the session ends: ONE redeem drawn from the hold
//              (ReservationUsed) and the vendor releases the unused rest (ReservationReleased). The hold is debited from the
//              agent hourly/daily buckets at reserve time (not refunded on release), so the runaway phase starts lower.
//   runaway    the agent spends faster than its hourly token bucket across both vendors (K-05): calls beyond what is available
//              are refused BEFORE the upstream service runs; the second vendor's redeem trips the on-chain spend gate (velocity
//              brake); then every further call is refused with agent_braked
//   unbrake    the CFO passkey (operational, 1 approval) lifts the brake; the bucket is nearly empty and refills continuously
//              (hourlyLimit per hour = one 0.005 USDC call every 180 s): no clock-hour reset
//   sell       the term vendor sells its receivable to the pool for an advance
//   keeper     python keeper (dry run, then --send): sweeps idle cash into the ProofVault under the 110% collateral rule
//   govern     two passkeys schedule a pool change on the timelock, anyone executes it after the delay
//   maturity   (local only: anvil time travel) the receivables mature, keeper settles, pool collects, ERC-8004 feedback
//   rate       a manual ERC-8004 rating of the pay-now vendor by two passkeys (payment-proof gated: it was paid, so it works on day 1)
// Admin phases (F-08b; never part of "all"; each is a CRITICAL approver action = two software approvals):
//   wire-l1    receiver.setPeer(L1 blockchainID, L1 governor) from --l1-deployment <json> (K-06 control plane)
//   add-cfo    approver.addKey(CFO_PASSKEY_X, CFO_PASSKEY_Y): the real CFO passkey, created later on the Vercel origin
//   replace-ceo approver.replaceKey(software CEO, device CEO): pass --qx/--qy or CEO_DEVICE_PASSKEY_X/Y
//   harden     approver.removeKey(setup key): the software setup key stops being an approver key
//   price-gate F-25: treasury.setPriceGate(--price-feed, --max-deviation-bps, --max-staleness) (the Chainlink USDC/USD gate)
// Keys: local (chain 31337) = anvil default accounts; any other chain reads the key from the environment variable NAMES
// DEPLOYER_PRIVATE_KEY KEEPER_PRIVATE_KEY AGENT_PRIVATE_KEY TERM_VENDOR_PRIVATE_KEY SETUP_P256_KEY CEO_P256_KEY BACKUP_P256_KEY.
// Approvals use the registered software keys in the order SETUP, CEO, BACKUP (a key removed by `harden` is skipped).
// The receipt feed (what the web reads as receiptFeedUrl) is served at GET http://127.0.0.1:<feed-port>/receipts.
import { ECDH } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  encodeFunctionData,
  formatUnits,
  http,
  keccak256,
  parseAbi,
  toHex,
  zeroHash,
} from "viem";
import type { Address, Hex } from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { Float402Client, createVendorProxy, decodeHeader, float402Fetch, newChannel } from "../src/index.ts";
import type { ChannelState, Receipt, ReservationPolicy, VendorProxy, WireReceipt } from "../src/index.ts";
import { assertion, softPasskey } from "./passkey.ts";
import type { SoftPasskey } from "./passkey.ts";

// ------------------------------------------------------------------ arguments and deployment

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name: string, fallback?: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const deploymentPath = resolve(arg("--deployment", join(here, "../../contracts/deployments/31337-float402.json"))!);
const rpcUrl = arg("--rpc", process.env.RPC_URL ?? "http://127.0.0.1:8545")!;
const feedPort = Number(arg("--feed-port", "8402"));
const proxyPorts = [Number(arg("--port-a", "8411")), Number(arg("--port-b", "8412"))];
const logPath = arg("--log");
const keeperDir = arg("--keeper-dir");
const keep = args.includes("--keep");
const l1DeploymentPath = arg("--l1-deployment");
const refillWait = !args.includes("--no-refill-wait");
const ALL = ["liquidity", "calls", "reserve", "runaway", "unbrake", "sell", "keeper", "govern", "maturity", "rate"];
const ADMIN = ["wire-l1", "add-cfo", "replace-ceo", "harden", "price-gate"];
const phases = new Set((arg("--phases", "all") === "all" ? ALL : arg("--phases")!.split(",")).map((s) => s.trim()));
for (const p of phases) if (!ALL.includes(p) && !ADMIN.includes(p)) throw new Error(`unknown phase ${p}`);
const adminOnly = [...phases].every((p) => ADMIN.includes(p));

const dep = JSON.parse(readFileSync(deploymentPath, "utf8"));
const chainId: number = dep.chainId;
const local = chainId === 31337;
const T = dep.Float402Treasury as Address;
const VT = dep.VendorTreasury as Address;
const P = dep.Float402ReceivablePool as Address;
const AP = dep.PasskeyApprover as Address;
const TL = dep.TimelockController as Address;
const USDC = dep.USDC as Address;
const RCV = dep.Float402Receivables as Address;
const REGISTRY = dep.ReputationRegistry as Address;
const CTRL = dep.Float402ControlReceiver as Address | undefined; // K-06 receiver (F-08b deployments)
const CAUSES = ["none", "velocity", "sentinel", "owner", "control plane (L1)"];

const PRICE = 5_000n; // 0.005 USDC per call (6 decimals)
const REDEEM_EVERY = 5n;
// F-27 reserve phase: a hold of 4 calls for 10 minutes, 3 calls served inside it (0.015 used, 0.005 released)
const RESERVE_AMOUNT = PRICE * 4n;
const RESERVE_TTL_SECONDS = 600;
const RESERVE_CALLS = 3;

// ------------------------------------------------------------------ keys (never printed)

const DEV_WORDS = "test test test test test test test test test test test junk";
function account(index: number, envName: string) {
  if (local) return mnemonicToAccount(DEV_WORDS, { addressIndex: index });
  const v = process.env[envName];
  if (!v) throw new Error(`environment variable ${envName} is required on chain ${chainId}`);
  return privateKeyToAccount(v as Hex);
}
const deployer = account(0, "DEPLOYER_PRIVATE_KEY"); // also the LP
// Admin-only runs need only the deployer (it relays the approvals) and the software P-256 keys.
const keeper = adminOnly ? deployer : account(1, "KEEPER_PRIVATE_KEY"); // operator, and relayer of the pay-now vendor's redeems
const termVendor = adminOnly ? deployer : account(4, "TERM_VENDOR_PRIVATE_KEY");
const agent = adminOnly ? deployer : account(5, "AGENT_PRIVATE_KEY");
const agentKey = adminOnly ? undefined : local ? toHex(mnemonicToAccount(DEV_WORDS, { addressIndex: 5 }).getHdKey().privateKey!) : (process.env.AGENT_PRIVATE_KEY as Hex);
const softKey = (name: string, localScalar: bigint): SoftPasskey | undefined => {
  const v = process.env[name] ?? (local ? String(localScalar) : undefined);
  return v ? softPasskey(BigInt(v)) : undefined;
};
const setupKey = softKey("SETUP_P256_KEY", 0xcf0n);
const ceoKey = softKey("CEO_P256_KEY", 0xce0n);
const backupKey = softKey("BACKUP_P256_KEY", 0xbacn);
const SOFT_KEYS: [string, SoftPasskey | undefined][] = [["setup", setupKey], ["CEO", ceoKey], ["backup", backupKey]];

const chain = defineChain({
  id: chainId,
  name: local ? "Anvil (local rehearsal)" : `EVM ${chainId}`,
  nativeCurrency: { name: "AVAX", symbol: "AVAX", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
});
const pub = createPublicClient({ chain, transport: http(rpcUrl) });
const wallet = (a: ReturnType<typeof account>) => createWalletClient({ account: a, chain, transport: http(rpcUrl) });

// ------------------------------------------------------------------ ABIs

const treasuryAbi = parseAbi([
  "function available(address agent, address vendor) view returns (uint256)",
  "function paidCumulative(address agent, address vendor) view returns (uint256)",
  "function brakeCause(address agent) view returns (uint8)",
  "function spentInHour(address agent) view returns (uint256)",
  "function spentInDay(address agent) view returns (uint256)",
  "function hourlyAvailable(address agent) view returns (uint256)",
  "function dailyAvailable(address agent) view returns (uint256)",
  "function floatBalance() view returns (uint256)",
  "function floatTarget() view returns (uint256)",
  "function vaultAssets() view returns (uint256)",
  "function encumbered() view returns (uint256)",
  "function freeAssets() view returns (uint256)",
  "function totalValue() view returns (uint256)",
  "function redeem((address agent, address vendor, uint256 cumulative, bytes32 requestHash, uint64 deadline) receipt, bytes signature) returns (uint256 paid)",
  "function unbrake(address agent)",
  "function rateVendor(address vendor, int128 value, string tag)",
  // F-27: session reservations (treasury v3, IFloat402Reservation)
  "function reservation(address agent, address vendor) view returns ((uint128 amount, uint64 expiry, bool payNow))",
  "function reservedTotal() view returns (uint128)",
  "function reserve((address agent, address vendor, uint256 amount, uint64 expiry, uint256 nonce) r, bytes signature)",
  "function release(address agent, address vendor) returns (uint256 released)",
  "event Reserved(address indexed agent, address indexed vendor, uint256 amount, uint64 expiry, uint256 nonce, bool payNow)",
  "event ReservationUsed(address indexed agent, address indexed vendor, uint256 used, uint256 remaining)",
  "event ReservationReleased(address indexed agent, address indexed vendor, uint256 amount, address indexed by)",
  "event Redeemed(address indexed agent, address indexed vendor, uint256 cumulative, uint256 amount, bytes32 requestHash)",
  "event AgentBraked(address indexed agent, uint8 cause, address indexed by, uint256 attemptedAmount)",
  "event AgentUnbraked(address indexed agent, address indexed by)",
  "event ReceivableCreated(uint256 indexed id, address indexed agent, address indexed vendor, uint256 amount, uint64 dueAt)",
]);
const poolAbi = parseAbi([
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function totalAssets() view returns (uint256)",
  "function liquidAssets() view returns (uint256)",
  "function exposure(address treasury) view returns (uint256)",
  "function openPositions() view returns (uint256)",
  "function baseRateBps() view returns (uint16)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function quote(address treasury, uint256 id) view returns (uint256 advance, uint256 entitled, uint256 discount, uint256 holdbackRoom)",
  "function sell(address treasury, uint256 id, uint256 minAdvance) returns (uint256 advance)",
  "function collect(address treasury, uint256 id) returns (uint256 received)",
  "function setParams(uint16 baseRateBps_, uint16 maxTenorDays_)",
  "event Bought(address indexed treasury, uint256 indexed id, address indexed seller, uint256 face, uint256 entitled, uint256 advance)",
  "event Collected(address indexed treasury, uint256 indexed id, uint256 received, uint256 refund)",
]);
const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
]);
const rcvAbi = parseAbi([
  "function ownerOf(uint256 id) view returns (address)",
  "function approve(address to, uint256 id)",
  "function nextId() view returns (uint256)",
]);
const approverAbi = parseAbi([
  "function nonce() view returns (uint256)",
  "function isKey(bytes32 qx, bytes32 qy) view returns (bool)",
  "function keyCount() view returns (uint256)",
  "function critThreshold() view returns (uint256)",
  "function addKey(bytes32 qx, bytes32 qy)",
  "function replaceKey(bytes32 oldQx, bytes32 oldQy, bytes32 newQx, bytes32 newQy)",
  "function removeKey(bytes32 qx, bytes32 qy)",
  "function setPriceGate(address feed, uint16 maxDeviationBps, uint32 maxStaleness)",
  "event ApprovalRecorded(bytes32 indexed actionHash, bytes32 qx, bytes32 qy, uint256 count, uint256 required, uint8 class_)",
  "event PublicKeySet(bytes32 qx, bytes32 qy)",
  "event KeyRemoved(bytes32 qx, bytes32 qy)",
  "function actionHash(address target, bytes data, uint256 deadline, uint256 n) view returns (bytes32)",
  "function execute(address target, bytes data, uint256 deadline, (bytes authenticatorData, string clientDataJSON, uint256 challengeIndex, uint256 typeIndex, bytes32 r, bytes32 s) auth) returns (bytes)",
]);
const timelockAbi = parseAbi([
  "function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function execute(address target, uint256 value, bytes payload, bytes32 predecessor, bytes32 salt)",
  "event CallScheduled(bytes32 indexed id, uint256 indexed index, address target, uint256 value, bytes data, bytes32 predecessor, uint256 delay)",
]);
const registryAbi = parseAbi([
  "function calls() view returns (uint256)",
  "function lastValue() view returns (int128)",
  "function lastTag2() view returns (string)",
]);
const receiverAbi = parseAbi([
  "function peer() view returns (address)",
  "function peerChainId() view returns (bytes32)",
  "function owner() view returns (address)",
  "function setPeer(bytes32 chainId, address peer_)",
  "event PeerSet(bytes32 indexed chainId, address indexed peer)",
]);
const allAbi = [...treasuryAbi, ...poolAbi, ...approverAbi, ...timelockAbi, ...receiverAbi];

// ------------------------------------------------------------------ output, clock, step log

type Step = { step: string; what: string; chainId: number; txHash: Hex; gasUsed: string; note?: string };
const steps: Step[] = [];
let phaseName = "";
const say = (s = "") => console.log(s);
const usd = (n: bigint) => `${formatUnits(n, 6)} USDC`;
let clockOffsetMs = 0;
const now = () => Date.now() + clockOffsetMs;
async function syncClock() {
  const b = await pub.getBlock();
  clockOffsetMs = Number(b.timestamp) * 1000 - Date.now();
}
async function timeTravel(seconds: number) {
  if (!local) throw new Error("time travel is local-only");
  await pub.request({ method: "evm_increaseTime", params: [toHex(seconds)] } as never);
  await pub.request({ method: "evm_mine", params: [] } as never);
  await syncClock();
}

async function send(what: string, a: ReturnType<typeof account>, req: Parameters<typeof pub.simulateContract>[0]) {
  const { request } = await pub.simulateContract({ ...req, account: a } as never);
  const hash = await wallet(a).writeContract(request as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${what} reverted (${hash})`);
  record(what, hash, rc.gasUsed);
  return rc;
}
function record(what: string, hash: Hex, gas: bigint, note?: string) {
  steps.push({ step: phaseName, what, chainId, txHash: hash, gasUsed: gas.toString(), ...(note ? { note } : {}) });
  say(`    tx ${hash}  gas ${gas}  ${what}${note ? `  (${note})` : ""}`);
}
/** Labels the last recorded step with what its transaction emitted (the step log keeps it as `note`). */
function tag(note: string) {
  const last = steps[steps.length - 1];
  if (last) last.note = last.note ? `${last.note}; ${note}` : note;
}
function events(rc: { logs: readonly { data: Hex; topics: readonly Hex[] }[] }) {
  const out: { eventName: string; args: Record<string, unknown> }[] = [];
  for (const log of rc.logs) {
    try {
      const d = decodeEventLog({ abi: allAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      out.push({ eventName: d.eventName as string, args: d.args as Record<string, unknown> });
    } catch {
      /* not one of ours */
    }
  }
  return out;
}

// ------------------------------------------------------------------ approver (passkey) execution

/** The first `n` software keys (setup, CEO, backup order) that are still registered on the approver. */
async function signers(n: number, why: string): Promise<SoftPasskey[]> {
  const out: SoftPasskey[] = [];
  const names: string[] = [];
  for (const [name, k] of SOFT_KEYS) {
    if (!k || out.length === n) continue;
    if (await pub.readContract({ address: AP, abi: approverAbi, functionName: "isKey", args: [k.qx, k.qy] })) {
      out.push(k);
      names.push(name);
    }
  }
  if (out.length < n) {
    throw new Error(`${why} needs ${n} registered software approver keys; found ${names.join(", ") || "none"} (set SETUP_P256_KEY / CEO_P256_KEY / BACKUP_P256_KEY)`);
  }
  say(`    approvals by: ${names.join(" + ")} (software P-256 keys)`);
  return out;
}

async function viaApprover(what: string, target: Address, data: Hex, signers: SoftPasskey[]) {
  const deadline = BigInt(Math.floor(now() / 1000) + 3600);
  const n = await pub.readContract({ address: AP, abi: approverAbi, functionName: "nonce" });
  const challenge = await pub.readContract({ address: AP, abi: approverAbi, functionName: "actionHash", args: [target, data, deadline, n] });
  let last;
  for (const [i, key] of signers.entries()) {
    last = await send(`${what} (passkey approval ${i + 1}/${signers.length})`, deployer, {
      address: AP,
      abi: approverAbi,
      functionName: "execute",
      args: [target, data, deadline, assertion(key, challenge)],
    });
  }
  return last!;
}

// ------------------------------------------------------------------ vendors: upstream stubs, proxies, receipt feed

type Upstream = { hits: number };
function startUpstream(label: string): Promise<{ upstream: Upstream; url: string; close: () => void }> {
  const upstream: Upstream = { hits: 0 };
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      upstream.hits++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `${label}-${upstream.hits}`, object: "chat.completion", choices: [{ message: { role: "assistant", content: `${label}: virtual try-on #${upstream.hits}` } }] }));
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ upstream, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, close: () => server.close() })));
}

const feed: { at: number; receipt: WireReceipt; status: number }[] = [];
function withFeed(handler: VendorProxy["handler"]) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const sig = req.headers["payment-signature"];
    let receipt: WireReceipt | undefined;
    if (typeof sig === "string") {
      try {
        receipt = decodeHeader<{ payload: { receipt: WireReceipt } }>(sig).payload.receipt;
      } catch {
        /* not a payment */
      }
    }
    if (receipt) {
      res.on("finish", () => {
        feed.push({ at: Date.now(), receipt: receipt!, status: res.statusCode });
        if (feed.length > 200) feed.shift();
      });
    }
    return handler(req, res);
  };
}

type Vendor = { label: string; payTo: Address; port: number; proxy: VendorProxy; upstream: Upstream; stop: () => void };
/** F-27: a session proxy asks for a reservation; it shares the receipt channel of the vendor's plain proxy (same payTo). */
type Session = { reservation: ReservationPolicy; channels: Map<string, ChannelState> };

async function startVendor(label: string, payTo: Address, port: number, relayer: ReturnType<typeof account>, session?: Session): Promise<Vendor> {
  const up = await startUpstream(label);
  const proxy = createVendorProxy({
    upstreamBaseUrl: up.url,
    upstreamApiKey: "demo-upstream-key",
    price: PRICE,
    chainId,
    treasury: T,
    asset: USDC,
    payTo,
    thresholds: { maxUnredeemed: PRICE * REDEEM_EVERY, maxAgeSeconds: 3600 },
    ...(session ? { reservation: session.reservation, channels: session.channels } : {}),
    deps: {
      now,
      readAvailable: (a, v) => pub.readContract({ address: T, abi: treasuryAbi, functionName: "available", args: [a, v] }),
      readPaid: (a, v) => pub.readContract({ address: T, abi: treasuryAbi, functionName: "paidCumulative", args: [a, v] }),
      readBrakeCause: (a) => pub.readContract({ address: T, abi: treasuryAbi, functionName: "brakeCause", args: [a] }),
      redeem: async (receipt: Receipt, signature: Hex) => {
        const rc = await send(`${label} redeems ONE batch${session ? ", drawn from the reservation first" : ""} (cumulative ${receipt.cumulative})`, relayer, {
          address: T,
          abi: treasuryAbi,
          functionName: "redeem",
          args: [receipt, signature],
        });
        for (const e of events(rc)) {
          if (e.eventName === "Redeemed") say(`      Redeemed: paid ${usd(e.args.amount as bigint)} for ${(e.args.amount as bigint) / PRICE} calls in one tx`);
          if (e.eventName === "AgentBraked") say(`      AgentBraked: cause ${CAUSES[Number(e.args.cause)]}, refused to pay ${usd(e.args.attemptedAmount as bigint)}`);
          if (e.eventName === "ReceivableCreated") say(`      ReceivableCreated #${e.args.id} amount ${usd(e.args.amount as bigint)} due ${new Date(Number(e.args.dueAt) * 1000).toISOString()}`);
          if (e.eventName === "ReservationUsed") {
            say(`      ReservationUsed: ${usd(e.args.used as bigint)} of this batch paid from the hold, ${usd(e.args.remaining as bigint)} left in it`);
            tag(`ReservationUsed ${usd(e.args.used as bigint)}, ${usd(e.args.remaining as bigint)} left`);
          }
          if (e.eventName === "ReservationReleased") {
            say(`      ReservationReleased: ${usd(e.args.amount as bigint)} (an expired hold, released before the redeem)`);
            tag(`ReservationReleased ${usd(e.args.amount as bigint)} (expired)`);
          }
        }
        return rc.transactionHash;
      },
      readReservation: async (a, v) => {
        const h = await pub.readContract({ address: T, abi: treasuryAbi, functionName: "reservation", args: [a, v] });
        return { amount: h.amount, expiry: BigInt(h.expiry) };
      },
      reserve: async (r, signature) => {
        const ttl = Number(r.expiry) - Math.floor(now() / 1000);
        const rc = await send(`${label} submits the agent's signed reservation: reserve ${usd(r.amount)} for ${ttl} s (before serving)`, relayer, {
          address: T,
          abi: treasuryAbi,
          functionName: "reserve",
          args: [r, signature],
        });
        for (const e of events(rc)) {
          if (e.eventName !== "Reserved") continue;
          say(`      Reserved: ${usd(e.args.amount as bigint)} held for the ${e.args.payNow ? "pay-now" : "term"} vendor until ${new Date(Number(e.args.expiry) * 1000).toISOString()} (buckets debited now); the proxy serves only after this`);
          tag(`Reserved ${usd(e.args.amount as bigint)}, nonce ${String(e.args.nonce).slice(0, 10)}…`);
        }
        return rc.transactionHash;
      },
      release: async (a, v) => {
        const rc = await send(`${label} releases the unused rest of the reservation`, relayer, {
          address: T,
          abi: treasuryAbi,
          functionName: "release",
          args: [a, v],
        });
        for (const e of events(rc)) {
          if (e.eventName !== "ReservationReleased") continue;
          say(`      ReservationReleased: ${usd(e.args.amount as bigint)} back to the free assets (the agent buckets are not refunded)`);
          tag(`ReservationReleased ${usd(e.args.amount as bigint)}`);
        }
        return rc.transactionHash;
      },
    },
  });
  const server = createServer((req, res) => void withFeed(proxy.handler)(req, res));
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
  const bound = (server.address() as { port: number }).port; // port 0 = any free port (the session proxy)
  return { label, payTo, port: bound, proxy, upstream: up.upstream, stop: () => { server.close(); up.close(); } };
}

let pay: ReturnType<typeof float402Fetch> | undefined;
let agentClient: Float402Client | undefined;
function payer() {
  if (!agentKey) throw new Error("AGENT_PRIVATE_KEY is required for the call phases");
  // F-27: the agent signs a session reservation up to RESERVE_AMOUNT when a vendor 402 asks for one
  agentClient ??= new Float402Client({ privateKey: agentKey, maxAmountPerRequest: PRICE, maxReservation: RESERVE_AMOUNT, now, extraChainIds: [43113, 43114].includes(chainId) ? [] : [chainId] });
  pay ??= float402Fetch(agentClient);
  return pay;
}

type CallResult = { served: boolean; status: number; reason?: string };
async function call(v: Vendor): Promise<CallResult> {
  const res = await payer()(`http://127.0.0.1:${v.port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "drobe-tryon", messages: [{ role: "user", content: "try on the linen shirt" }] }),
  });
  const header = res.headers.get("PAYMENT-RESPONSE");
  const charged = header ? decodeHeader<{ success?: boolean }>(header).success === true : false;
  if (charged) return { served: true, status: res.status };
  let reason = "unknown";
  try {
    reason = ((await res.json()) as { error?: string }).error ?? reason;
  } catch {
    /* no body */
  }
  return { served: false, status: res.status, reason };
}

async function calls(v: Vendor, n: number, label: string) {
  const before = v.upstream.hits;
  const reasons = new Map<string, number>();
  let served = 0;
  for (let i = 0; i < n; i++) {
    const r = await call(v);
    if (r.served) served++;
    else reasons.set(r.reason!, (reasons.get(r.reason!) ?? 0) + 1);
  }
  const refused = [...reasons.entries()].map(([k, c]) => `${c} x ${k}`).join(", ") || "none";
  say(`    ${label}: ${n} attempts -> ${served} served (upstream ran ${v.upstream.hits - before}x), refused before service: ${refused}`);
  return { served, refused: n - served, upstreamRuns: v.upstream.hits - before };
}

// keeper (python, cast): run it and record the transactions it sent (the keeper itself prints no hashes)
async function runKeeper(dir: string, mode: string[], note: string) {
  const script = resolve(here, "../../keeper/float402_keeper.py");
  const fromBlock = await pub.getBlockNumber({ cacheTime: 0 });
  const r = spawnSync("python", ["-B", script, ...mode], { cwd: dir, encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" } });
  for (const line of `${r.stdout}${r.stderr}`.split("\n").filter(Boolean)) say(`      ${line}`);
  if (r.status !== 0) say(`      keeper exit code ${r.status}`);
  const toBlock = await pub.getBlockNumber({ cacheTime: 0 });
  for (let n = fromBlock + 1n; n <= toBlock; n++) {
    const block = await pub.getBlock({ blockNumber: n, includeTransactions: true });
    for (const tx of block.transactions) {
      if (tx.from.toLowerCase() !== keeper.address.toLowerCase()) continue; // other people's transactions in the same block
      const rc = await pub.getTransactionReceipt({ hash: tx.hash });
      record(`keeper tx to ${tx.to?.toLowerCase() === T.toLowerCase() ? "treasury" : tx.to}`, tx.hash, rc.gasUsed, note);
    }
  }
}

// ------------------------------------------------------------------ snapshot

async function snapshot(title: string) {
  const r = (address: Address, abi: unknown, functionName: string, a?: readonly unknown[]) =>
    pub.readContract({ address, abi, functionName, args: a } as never) as Promise<bigint>;
  const [flt, vault, enc, free, hourAvail, brakeC, vtBal, tvBal, poolTa, poolLiq, expo, open, lpShares] = await Promise.all([
    r(T, treasuryAbi, "floatBalance"),
    r(T, treasuryAbi, "vaultAssets"),
    r(T, treasuryAbi, "encumbered"),
    r(T, treasuryAbi, "freeAssets"),
    r(T, treasuryAbi, "hourlyAvailable", [agent.address]),
    r(T, treasuryAbi, "brakeCause", [agent.address]),
    r(USDC, erc20Abi, "balanceOf", [VT]),
    r(USDC, erc20Abi, "balanceOf", [termVendor.address]),
    r(P, poolAbi, "totalAssets"),
    r(P, poolAbi, "liquidAssets"),
    r(P, poolAbi, "exposure", [T]),
    r(P, poolAbi, "openPositions"),
    r(P, poolAbi, "balanceOf", [deployer.address]),
  ]);
  const lpAssets = await r(P, poolAbi, "convertToAssets", [lpShares]);
  say(`  [state] ${title}`);
  say(`    company treasury: float ${usd(flt)} · idle in ProofVault ${usd(vault)} · promised (receivables) ${usd(enc)} · free ${usd(free)}`);
  say(`    agent: hourly bucket available ${usd(hourAvail)} of ${usd(BigInt(dep.agentHourlyLimit))} (refills continuously) · brake cause ${CAUSES[Number(brakeC)]}`);
  say(`    pay-now vendor treasury USDC ${usd(vtBal)} · term vendor wallet USDC ${usd(tvBal)}`);
  say(`    pool: totalAssets ${usd(poolTa)} · liquid ${usd(poolLiq)} · exposure to company ${usd(expo)} · open positions ${open} · LP stake ${usd(lpAssets)}`);
  return { flt, vault, enc, free, hourAvail, brakeC, vtBal, tvBal, poolTa, poolLiq, expo, open, lpAssets };
}

const hourlyAvailable = () => pub.readContract({ address: T, abi: treasuryAbi, functionName: "hourlyAvailable", args: [agent.address] });
/** On a dev node eth_call sees the LAST block's timestamp; mine one so the bucket view is current (a real chain ignores this). */
const mineIfDev = () => pub.request({ method: "evm_mine", params: [] } as never).catch(() => {});

// ------------------------------------------------------------------ admin phases (F-08b): critical approver actions, two approvals each

async function admin() {
  const phase = async (name: string, title: string, body: () => Promise<void>) => {
    if (!phases.has(name)) return;
    phaseName = name;
    say(`\n== ${name}: ${title}`);
    await body();
  };
  const isKey = (k: { qx: Hex; qy: Hex }) => pub.readContract({ address: AP, abi: approverAbi, functionName: "isKey", args: [k.qx, k.qy] });
  const keyCount = () => pub.readContract({ address: AP, abi: approverAbi, functionName: "keyCount" });

  await phase("add-cfo", "register the real CFO passkey on the approver (critical: two approvals)", async () => {
    const qx = process.env.CFO_PASSKEY_X as Hex | undefined;
    const qy = process.env.CFO_PASSKEY_Y as Hex | undefined;
    if (!qx || !qy) throw new Error("CFO_PASSKEY_X and CFO_PASSKEY_Y are required (public key from the web page /panel/passkey)");
    if (await isKey({ qx, qy })) {
      say("    the CFO passkey is already registered: nothing to do");
      return;
    }
    const data = encodeFunctionData({ abi: approverAbi, functionName: "addKey", args: [qx, qy] });
    const rc = await viaApprover("approver.execute(approver.addKey(CFO passkey))", AP, data, await signers(2, "addKey"));
    for (const e of events(rc)) if (e.eventName === "PublicKeySet") say(`      PublicKeySet: CFO passkey ${(e.args.qx as string).slice(0, 10)}… registered`);
    if (!(await isKey({ qx, qy }))) throw new Error("CFO key not registered after addKey");
    say(`    approver keys: ${await keyCount()}`);
  });

  await phase("wire-l1", "point the K-06 control-plane receiver at the L1 governor (critical: two approvals)", async () => {
    if (!CTRL) throw new Error("this deployment has no Float402ControlReceiver (deployed before F-08b)");
    if (!l1DeploymentPath) throw new Error("--l1-deployment <path to the L1 governor JSON> is required");
    const l1 = JSON.parse(readFileSync(resolve(l1DeploymentPath), "utf8"));
    const governor = l1.PasskeyPolicyGovernor as Address;
    const l1Id = l1.l1BlockchainId as Hex;
    if (!governor || !/^0x[0-9a-fA-F]{64}$/.test(l1Id ?? "") || BigInt(l1Id) === 0n) throw new Error("L1 JSON needs PasskeyPolicyGovernor and l1BlockchainId (read from the L1 Teleporter)");
    const [peer, peerChain] = await Promise.all([
      pub.readContract({ address: CTRL, abi: receiverAbi, functionName: "peer" }),
      pub.readContract({ address: CTRL, abi: receiverAbi, functionName: "peerChainId" }),
    ]);
    if (peer.toLowerCase() === governor.toLowerCase() && peerChain.toLowerCase() === l1Id.toLowerCase()) {
      say("    receiver already points at this governor: nothing to do");
      return;
    }
    const data = encodeFunctionData({ abi: receiverAbi, functionName: "setPeer", args: [l1Id, governor] });
    const rc = await viaApprover("approver.execute(receiver.setPeer(L1, governor))", CTRL, data, await signers(2, "setPeer"));
    for (const e of events(rc)) if (e.eventName === "PeerSet") say(`      PeerSet: L1 ${e.args.chainId} governor ${e.args.peer}`);
    const after = await pub.readContract({ address: CTRL, abi: receiverAbi, functionName: "peer" });
    if (after.toLowerCase() !== governor.toLowerCase()) throw new Error("receiver peer not set");
  });

  await phase("price-gate", "open the price gate on the Chainlink USDC/USD feed (critical: two approvals)", async () => {
    const feedAddr = arg("--price-feed") as Address | undefined;
    const maxDev = Number(arg("--max-deviation-bps", "0"));
    const maxStale = Number(arg("--max-staleness", "0"));
    if (!feedAddr || !/^0x[0-9a-fA-F]{40}$/.test(feedAddr) || !(maxDev > 0 && maxDev <= 10_000) || !(maxStale > 0)) {
      throw new Error("--price-feed <address> --max-deviation-bps <1..10000> --max-staleness <seconds> are required");
    }
    const gateAbi = parseAbi([
      "function priceGate() view returns (address feed, uint16 maxDeviationBps, uint32 maxStaleness)",
      "function priceGateStatus() view returns (bool ok, uint256 deviationBps)",
    ]);
    const [cur, st0] = await Promise.all([
      pub.readContract({ address: T, abi: gateAbi, functionName: "priceGate" }),
      pub.readContract({ address: T, abi: gateAbi, functionName: "priceGateStatus" }),
    ]);
    if (cur[0].toLowerCase() === feedAddr.toLowerCase() && cur[1] === maxDev && cur[2] === maxStale) {
      say("    the price gate already has these values: nothing to do");
      return;
    }
    if (!st0[0] && cur[0] !== "0x0000000000000000000000000000000000000000") say("    note: the current gate is NOT ok (this change replaces it)");
    const data = encodeFunctionData({ abi: approverAbi, functionName: "setPriceGate", args: [feedAddr, maxDev, maxStale] });
    await viaApprover("approver.execute(treasury.setPriceGate(USDC/USD feed))", T, data, await signers(2, "setPriceGate"));
    const [after, st] = await Promise.all([
      pub.readContract({ address: T, abi: gateAbi, functionName: "priceGate" }),
      pub.readContract({ address: T, abi: gateAbi, functionName: "priceGateStatus" }),
    ]);
    if (after[0].toLowerCase() !== feedAddr.toLowerCase() || after[1] !== maxDev || after[2] !== maxStale) throw new Error("price gate not set as requested");
    say(`    priceGate(): feed ${after[0]} maxDeviationBps ${after[1]} maxStaleness ${after[2]} s; priceGateStatus(): ok=${st[0]} deviationBps=${st[1]}`);
    if (!st[0]) throw new Error("price gate set but priceGateStatus() is NOT ok: payments are paused (fail-closed); see the numbers above");
  });

  await phase("replace-ceo", "replace the software CEO key with the new device passkey (critical: two approvals)", async () => {
    const qx = arg("--qx", process.env.CEO_DEVICE_PASSKEY_X) as Hex | undefined;
    const qy = arg("--qy", process.env.CEO_DEVICE_PASSKEY_Y) as Hex | undefined;
    const hex32 = /^0x[0-9a-fA-F]{64}$/;
    if (!qx || !qy || !hex32.test(qx) || !hex32.test(qy)) throw new Error("replace-ceo needs 32-byte hex coordinates (--qx/--qy or CEO_DEVICE_PASSKEY_X/Y)");
    try {
      ECDH.convertKey(Buffer.from(`04${qx.slice(2)}${qy.slice(2)}`, "hex"), "prime256v1");
    } catch {
      throw new Error("qx/qy is not a point on P-256");
    }
    const device = { qx, qy };
    if (await isKey(device)) {
      say("    the supplied key is already registered: nothing to do");
      return;
    }
    if (!ceoKey) throw new Error("CEO_P256_KEY is required (the key to replace)");
    if (!(await isKey(ceoKey))) {
      say("    the software CEO key is not registered: nothing to do");
      return;
    }
    if (!setupKey || setupKey.qx === ceoKey.qx && setupKey.qy === ceoKey.qy || !(await isKey(setupKey))) {
      throw new Error("replace-ceo needs the registered software SETUP and CEO keys; run it before harden");
    }
    const crit = await pub.readContract({ address: AP, abi: approverAbi, functionName: "critThreshold" });
    if (crit !== 2n) throw new Error(`replace-ceo expects a critical threshold of 2; found ${crit}`);
    const data = encodeFunctionData({ abi: approverAbi, functionName: "replaceKey", args: [ceoKey.qx, ceoKey.qy, qx, qy] });
    say("    approvals by: setup + CEO (software P-256 keys)");
    await viaApprover("approver.execute(approver.replaceKey(software CEO, device CEO))", AP, data, [setupKey, ceoKey]);
    if (await isKey(ceoKey) || !(await isKey(device))) throw new Error("CEO key replacement was not confirmed on chain");
    const current = JSON.parse(readFileSync(deploymentPath, "utf8"));
    writeFileSync(deploymentPath, JSON.stringify({ ...current, ceoDeviceKey: device }, null, 2) + "\n");
    say(`    CEO = device passkey; software CEO removed; approver keys: ${await keyCount()}`);
  });

  await phase("harden", "remove the software setup key from the approver (critical: two approvals)", async () => {
    if (!setupKey) throw new Error("SETUP_P256_KEY is required (the key to remove)");
    if (!(await isKey(setupKey))) {
      say("    the setup key is not registered (already removed): nothing to do");
      return;
    }
    const [count, crit] = await Promise.all([keyCount(), pub.readContract({ address: AP, abi: approverAbi, functionName: "critThreshold" })]);
    if (count - 1n < crit) throw new Error(`removing the setup key would leave ${count - 1n} keys < critical threshold ${crit}`);
    const data = encodeFunctionData({ abi: approverAbi, functionName: "removeKey", args: [setupKey.qx, setupKey.qy] });
    const rc = await viaApprover("approver.execute(approver.removeKey(setup key))", AP, data, await signers(2, "removeKey"));
    for (const e of events(rc)) if (e.eventName === "KeyRemoved") say("      KeyRemoved: the software setup key is no longer an approver key");
    if (await isKey(setupKey)) throw new Error("setup key still registered");
    say(`    approver keys: ${await keyCount()} (critical threshold ${crit})`);
  });
}

// ------------------------------------------------------------------ main

async function main() {
  say(`Float402 demo driver · chain ${chainId}${local ? " (LOCAL FORK REHEARSAL: anvil, mocks, time travel)" : ""} · phases: ${[...phases].join(", ")}`);
  say(`  treasury ${T}\n  pool ${P}\n  approver ${AP}\n  timelock ${TL}${CTRL ? `\n  control-plane receiver ${CTRL}` : ""}`);
  await syncClock();
  if ([...phases].some((p) => ADMIN.includes(p))) await admin();
  if (adminOnly) {
    say(`\n${steps.length} transactions recorded.`);
    if (logPath) writeLog();
    return;
  }
  if (phases.has("calls") || phases.has("runaway")) {
    // K-05 token bucket: no clock hour any more. The expected counts assume a FULL hourly bucket at the start, and a fresh
    // receipt channel (the channel lives in this process: an agent key that was already redeemed must not be reused).
    const used = (await Promise.all([VT, termVendor.address].map((v) => pub.readContract({ address: T, abi: treasuryAbi, functionName: "paidCumulative", args: [agent.address, v as Address] })))).some((x) => x > 0n);
    if (used && !args.includes("--force")) {
      throw new Error("this agent key was already paid by a vendor in an earlier driver process: the receipt channel restarts at 0 per process, so use a NEW agent key (setAgent + setAgentVendor for it) or pass --force");
    }
    await mineIfDev();
    const avail = await hourlyAvailable();
    const cap = BigInt(dep.agentHourlyLimit);
    if (avail < cap) {
      const wait = Number(((cap - avail) * 3600n + cap - 1n) / cap);
      if (local) {
        say(`  local: the hourly bucket is not full (${usd(avail)} of ${usd(cap)}); anvil jumps ${wait}s so it refills`);
        await timeTravel(wait + 1);
      } else if (!args.includes("--force")) {
        throw new Error(`the hourly bucket is not full (${usd(avail)} of ${usd(cap)}): the expected counts assume a full bucket; wait ${wait}s or pass --force`);
      }
    }
  }

  // vendor proxies and the receipt feed only when a phase makes calls (rate / govern / sell / keeper alone must not collide with
  // a `--keep` run that still serves the feed on the same ports)
  const serving = ["calls", "reserve", "runaway", "unbrake"].some((p) => phases.has(p)) || keep;
  let a!: Vendor;
  let b!: Vendor;
  let feedServer: ReturnType<typeof createServer> | undefined;
  if (serving) {
    a = await startVendor("Pay-now vendor", VT, proxyPorts[0], keeper);
    b = await startVendor("Term vendor", termVendor.address, proxyPorts[1], termVendor);
    feedServer = createServer((req, res) => {
      res.setHeader("access-control-allow-origin", "*");
      if (req.url === "/receipts" || req.url === "/") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ receipts: feed }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((ok) => feedServer!.listen(feedPort, "127.0.0.1", ok));
    say(`  vendor proxies: ${a.label} :${a.port} -> payTo VendorTreasury ${VT} · ${b.label} :${b.port} -> payTo wallet ${termVendor.address}`);
    say(`  receipt feed (receiptFeedUrl): http://127.0.0.1:${feedPort}/receipts`);
  }
  await snapshot("start");

  const phase = async (name: string, title: string, body: () => Promise<void>) => {
    if (!phases.has(name)) return;
    phaseName = name;
    say(`\n== ${name}: ${title}`);
    await body();
  };
  const kdir = resolve(keeperDir ?? (local ? join(here, "../../plan/raporlar/.keeper-rehearsal") : "."));

  await phase("liquidity", "an LP deposits into the pool (after the timelock handoff)", async () => {
    const amount = BigInt(process.env.LP_USDC ?? (local ? 1_000_000_000 : 300_000_000));
    if (local) await send("local mock USDC mint to the LP", deployer, { address: USDC, abi: erc20Abi, functionName: "mint", args: [deployer.address, amount] });
    await send("LP approves the pool", deployer, { address: USDC, abi: erc20Abi, functionName: "approve", args: [P, amount] });
    await send(`LP deposits ${usd(amount)}`, deployer, { address: P, abi: poolAbi, functionName: "deposit", args: [amount, deployer.address] });
  });

  await phase("calls", "the Drobe try-on agent pays per call (0.005 USDC), vendors redeem one batch per 5 calls", async () => {
    for (let i = 0; i < 3; i++) {
      await calls(a, 2, "pay-now vendor");
      await calls(b, 2, "term vendor");
    }
    say("  vendors redeem in batches:");
    for (const v of [a, b]) {
      const out = await v.proxy.redeemDue();
      if (out.length === 0) say(`    ${v.label}: nothing due`);
    }
    await snapshot("after the first batches");
  });

  await phase("reserve", "session reservation (treasury v3): the term vendor serves only inside an on-chain hold; reserve -> serve -> redeem from the hold -> release the rest", async () => {
    payer();
    const key = agent.address.toLowerCase();
    const paidTerm = await pub.readContract({ address: T, abi: treasuryAbi, functionName: "paidCumulative", args: [agent.address, termVendor.address] });
    if (agentClient!.cumulative(termVendor.address) < paidTerm) {
      // a new driver process for an agent the term vendor was already paid by: both sides continue from the paid amount
      agentClient!.resume(termVendor.address, paidTerm);
      b.proxy.channels.set(key, { ...newChannel(), lastCumulative: paidTerm });
      say(`    receipt channel resumed at the on-chain paid amount ${usd(paidTerm)} (new driver process)`);
    }
    await mineIfDev();
    const avail = await hourlyAvailable();
    if (avail < RESERVE_AMOUNT) {
      const wait = Number(((RESERVE_AMOUNT - avail) * 3600n + BigInt(dep.agentHourlyLimit) - 1n) / BigInt(dep.agentHourlyLimit));
      if (!local) throw new Error(`the hourly bucket holds ${usd(avail)} < the reservation ${usd(RESERVE_AMOUNT)}: wait ${wait}s and run --phases reserve again`);
      say(`  local: the hourly bucket holds ${usd(avail)} < ${usd(RESERVE_AMOUNT)}; anvil jumps ${wait}s`);
      await timeTravel(wait + 1);
    }
    const before = (await pub.readContract({ address: T, abi: treasuryAbi, functionName: "reservation", args: [agent.address, termVendor.address] })).amount;
    if (before !== 0n) throw new Error(`the agent already has a hold of ${usd(before)} for the term vendor: release it first (vendor, or anyone after its expiry)`);
    const s = await startVendor("Term vendor (session)", termVendor.address, 0, termVendor, {
      reservation: { amount: RESERVE_AMOUNT, ttlSeconds: RESERVE_TTL_SECONDS },
      channels: b.proxy.channels,
    });
    try {
      say(`    session proxy :${s.port}: its 402 asks for a hold of ${usd(RESERVE_AMOUNT)} for ${RESERVE_TTL_SECONDS / 60} min; the agent signs an EIP-712 Reservation with its first receipt`);
      const r = await calls(s, RESERVE_CALLS, "term vendor session");
      if (r.served !== RESERVE_CALLS) throw new Error(`the session served ${r.served} of ${RESERVE_CALLS} calls`);
      const h = await pub.readContract({ address: T, abi: treasuryAbi, functionName: "reservation", args: [agent.address, termVendor.address] });
      say(`    on chain now: hold ${usd(h.amount)} until ${new Date(Number(h.expiry) * 1000).toISOString()}; ${RESERVE_CALLS} served calls are unredeemed receipts the hold guarantees`);
      say("  the session ends: the vendor redeems ONE batch (drawn from the hold first) and releases the unused rest");
      const end = await s.proxy.endSession(agent.address);
      if (end.error) throw new Error(`session end failed: ${end.error}`);
      const after = await pub.readContract({ address: T, abi: treasuryAbi, functionName: "reservation", args: [agent.address, termVendor.address] });
      const reserved = await pub.readContract({ address: T, abi: treasuryAbi, functionName: "reservedTotal" });
      say(`    hold after the session: ${usd(after.amount)} (released ${usd(end.released)}); treasury reservedTotal ${usd(reserved)}`);
      if (after.amount !== 0n) throw new Error("the hold is not empty after the session end");
      await snapshot("after the reservation session");
    } finally {
      s.stop();
    }
  });

  await phase("runaway", "runaway agent: spends fast across both vendors, hourly token bucket 0.10 USDC (refills 0.005 every 180 s)", async () => {
    const before = [a.upstream.hits, b.upstream.hits];
    await mineIfDev();
    const avail = await hourlyAvailable();
    // each proxy sees the same on-chain availability and only its own unredeemed receipts: both serve up to it
    // both vendors redeemed everything in 'calls', so each sees the whole bucket as available
    const expected = Number(avail / PRICE > 14n ? 14n : avail / PRICE);
    say(`    bucket now ${usd(avail)} -> expected per vendor: ${expected} served + ${14 - expected} refused (one more served per 180 s of refill during the run)`);
    const ra = await calls(a, 14, "pay-now vendor");
    const rb = await calls(b, 14, "term vendor");
    for (const [v, r] of [[a, ra], [b, rb]] as const) {
      if (r.served < expected || r.served > expected + 1) say(`    NOTE ${v.label}: served ${r.served}, expected ${expected} (+1 with refill)`);
    }
    say(`    -> upstream service ran ${a.upstream.hits - before[0] + (b.upstream.hits - before[1])}x for ${ra.served + rb.served} served calls: refused calls never reached the service`);
    say("  both vendors redeem what they served (now, even below the 5-call batch); the second one overruns the hour and trips the on-chain spend gate:");
    // F-27: the reserve phase leaves a smaller bucket (the hold was debited at reserve time), so a vendor may serve fewer
    // than REDEEM_EVERY calls here: endSession redeems what is owed whatever the batch threshold (no hold on these proxies:
    // nothing is released)
    for (const v of [a, b]) {
      const end = await v.proxy.endSession(agent.address);
      if (end.error) say(`    ${v.label}: ${end.error}`);
    }
    const s1 = await snapshot("after the velocity brake");
    if (Number(s1.brakeC) === 0) say("    NOTE: the agent is NOT braked (the second redeem fit the bucket); the unbrake phase has nothing to lift");
    say("  the agent keeps trying:");
    const hits = a.upstream.hits + b.upstream.hits;
    const r1 = await calls(a, 3, "pay-now vendor");
    const r2 = await calls(b, 3, "term vendor");
    say(`    -> upstream ran ${a.upstream.hits + b.upstream.hits - hits}x for ${r1.served + r2.served} served: braked agent is refused BEFORE service`);
  });

  await phase("unbrake", "the CFO passkey lifts the brake (operational: one approval); the token bucket still holds", async () => {
    const rc = await viaApprover("approver.execute(treasury.unbrake(agent))", T, encodeFunctionData({ abi: treasuryAbi, functionName: "unbrake", args: [agent.address] }), await signers(1, "unbrake"));
    for (const e of events(rc)) if (e.eventName === "AgentUnbraked") say("      AgentUnbraked");
    await mineIfDev();
    say(`    hourly bucket right after the unbrake: ${usd(await hourlyAvailable())} (it was emptied by the runaway; refills ${usd(BigInt(dep.agentHourlyLimit) / 3600n)} per second)`);
    await calls(a, 2, "pay-now vendor (bucket nearly empty)");
    if (local) {
      say("  local: anvil jumps one hour ahead (the bucket refills completely; there is no clock-hour reset)");
      await timeTravel(3700);
      await calls(a, 3, "pay-now vendor");
      await calls(b, 3, "term vendor");
      for (const v of [a, b]) await v.proxy.redeemDue();
    } else if (refillWait) {
      // live chain: wait until the bucket holds one more call for the pay-now vendor, then show it being served
      const t0 = Date.now();
      for (;;) {
        await mineIfDev();
        const avail = await pub.readContract({ address: T, abi: treasuryAbi, functionName: "available", args: [agent.address, VT] });
        if (avail >= PRICE) break;
        if (Date.now() - t0 > 300_000) {
          say("    bucket did not refill one call within 300 s (a dev node whose clock runs ahead of the wall clock): skipping the resume call");
          break;
        }
        const wait = Math.min(30, Number(((PRICE - avail) * 3600n) / BigInt(dep.agentHourlyLimit)) + 2);
        say(`    waiting ${wait}s for the bucket to refill one call (available ${usd(avail)})`);
        await new Promise((ok) => setTimeout(ok, wait * 1000));
      }
      await calls(a, 1, `pay-now vendor (after ${Math.round((Date.now() - t0) / 1000)}s of refill)`);
      // below the batch threshold: redeem the latest receipt now so the vendor is not left with an unpaid call
      for (const ch of a.proxy.channels.values()) {
        if (!ch.latest) continue;
        const paid = await pub.readContract({ address: T, abi: treasuryAbi, functionName: "paidCumulative", args: [agent.address, VT] });
        if (ch.lastCumulative <= paid) continue;
        const rc = await send(`${a.label} redeems the resumed call (cumulative ${ch.latest.receipt.cumulative})`, keeper, { address: T, abi: treasuryAbi, functionName: "redeem", args: [ch.latest.receipt, ch.latest.signature] });
        for (const e of events(rc)) if (e.eventName === "Redeemed") say(`      Redeemed: paid ${usd(e.args.amount as bigint)}`);
      }
    } else {
      say("  live chain: one more call fits every 180 s (bucket refill); the full 0.10 USDC is back 1 h after the runaway");
    }
    await snapshot("after unbrake");
  });

  await phase("sell", "the term vendor sells its receivable to the pool", async () => {
    const next = await pub.readContract({ address: RCV, abi: rcvAbi, functionName: "nextId" });
    let id = 0n;
    for (let i = 1n; i < next; i++) {
      const holder = await pub.readContract({ address: RCV, abi: rcvAbi, functionName: "ownerOf", args: [i] }).catch(() => null);
      if (holder && holder.toLowerCase() === termVendor.address.toLowerCase()) {
        id = i;
        break;
      }
    }
    if (id === 0n) throw new Error("the term vendor holds no receivable (run the calls phase first)");
    const [advance, entitled, discount, holdbackRoom] = await pub.readContract({ address: P, abi: poolAbi, functionName: "quote", args: [T, id] });
    say(`    receivable #${id}: pool quote -> advance ${usd(advance)} now, entitled ${usd(entitled)} at maturity, discount ${usd(discount)}, holdback room ${usd(holdbackRoom)}`);
    await send(`term vendor approves receivable #${id} to the pool`, termVendor, { address: RCV, abi: rcvAbi, functionName: "approve", args: [P, id] });
    const before = await pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [termVendor.address] });
    const rc = await send(`term vendor sells receivable #${id} to the pool`, termVendor, { address: P, abi: poolAbi, functionName: "sell", args: [T, id, (advance * 99n) / 100n] });
    const after = await pub.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [termVendor.address] });
    for (const e of events(rc)) if (e.eventName === "Bought") say(`      Bought: face ${usd(e.args.face as bigint)}, advance paid ${usd(e.args.advance as bigint)}`);
    say(`    term vendor wallet: ${usd(before)} -> ${usd(after)} (cash today instead of waiting ${dep.termDays} day)`);
    await snapshot("after the sale");
  });

  await phase("keeper", "the keeper rebalances and sweeps idle cash (python keeper/float402_keeper.py)", async () => {
    if (local) {
      mkdirSync(kdir, { recursive: true });
      const keeperPk = toHex(mnemonicToAccount(DEV_WORDS, { addressIndex: 1 }).getHdKey().privateKey!);
      writeFileSync(join(kdir, ".env"), `RPC_URL=${rpcUrl}\nFLOAT402_TREASURY=${T}\nFLOAT402_FROM_BLOCK=${dep.deployBlock}\nPRIVATE_KEY=${keeperPk}\n`);
    }
    for (const mode of [[], ["--send"]]) {
      say(`  $ python keeper/float402_keeper.py ${mode.join(" ")}  (cwd ${local ? "rehearsal dir with a throw-away .env (anvil test key)" : kdir})`);
      await runKeeper(kdir, mode, mode.length ? "keeper --send" : "dry run");
    }
    await snapshot("after the keeper");
  });

  await phase("govern", "pool governance: two passkeys schedule a change, the timelock delay passes, anyone executes", async () => {
    const payload = encodeFunctionData({ abi: poolAbi, functionName: "setParams", args: [900, 90] });
    const salt = keccak256(toHex(`f402-demo-${Date.now()}`));
    const delay = BigInt(dep.timelockDelay);
    const sched = encodeFunctionData({ abi: timelockAbi, functionName: "schedule", args: [P, 0n, payload, zeroHash, salt, delay] });
    const rc = await viaApprover("approver.execute(timelock.schedule(pool.setParams(900,90)))", TL, sched, await signers(2, "timelock.schedule"));
    for (const e of events(rc)) if (e.eventName === "CallScheduled") say(`      CallScheduled: ready in ${e.args.delay}s, public on chain: an LP can redeem before it runs`);
    say(`    pool base rate before: ${await pub.readContract({ address: P, abi: poolAbi, functionName: "baseRateBps" })} bps`);
    if (local) await timeTravel(Number(delay) + 5);
    else {
      // wait on CHAIN time (a busy dev node runs ahead of the wall clock; a real chain does not): ready when block time >= the operation's timestamp
      const tlAbi = parseAbi(["function getTimestamp(bytes32) view returns (uint256)", "function hashOperation(address,uint256,bytes,bytes32,bytes32) view returns (bytes32)"]);
      const id = await pub.readContract({ address: TL, abi: tlAbi, functionName: "hashOperation", args: [P, 0n, payload, zeroHash, salt] });
      const ready = await pub.readContract({ address: TL, abi: tlAbi, functionName: "getTimestamp", args: [id] });
      for (;;) {
        await pub.request({ method: "evm_mine", params: [] } as never).catch(() => {}); // dev nodes mine on demand; a real chain just keeps producing blocks
        const blk = await pub.getBlock({ blockTag: "latest" });
        if (blk.timestamp >= ready) break;
        const wait = Number(ready - blk.timestamp) + 2;
        say(`    waiting ${wait}s for the delay (chain time ${blk.timestamp}, ready at ${ready})`);
        await new Promise((ok) => setTimeout(ok, wait * 1000));
      }
    }
    await send("anyone executes the matured timelock call", keeper, { address: TL, abi: timelockAbi, functionName: "execute", args: [P, 0n, payload, zeroHash, salt] });
    say(`    pool base rate after: ${await pub.readContract({ address: P, abi: poolAbi, functionName: "baseRateBps" })} bps`);
  });

  await phase("maturity", "LOCAL ONLY: time travel to maturity; keeper settles, pool collects, ERC-8004 feedback", async () => {
    if (!local) {
      say("    skipped: a live chain cannot be fast-forwarded (term is 1 day: settle by hand after it passes)");
      return;
    }
    const before = await snapshot("before maturity");
    await timeTravel(dep.termDays * 86400 + 3600);
    say(`  anvil time jumped ${dep.termDays} day(s) + 1 hour`);
    say("  $ python keeper/float402_keeper.py --send   (settles every due receivable)");
    await runKeeper(kdir, ["--send"], "keeper --send");
    // the pool's position (receivable sold earlier): the keeper already settled it on the treasury; collect() only books it
    const rc = await send("anyone calls pool.collect(treasury, 1)", keeper, { address: P, abi: poolAbi, functionName: "collect", args: [T, 1n] });
    for (const e of events(rc)) if (e.eventName === "Collected") say(`      Collected: received ${usd(e.args.received as bigint)}, refund to seller ${usd(e.args.refund as bigint)}`);
    const after = await snapshot("after maturity");
    say(`    pool totalAssets ${usd(before.poolTa)} -> ${usd(after.poolTa)}; open positions ${before.open} -> ${after.open}; promised ${usd(before.enc)} -> ${usd(after.enc)}`);
    const reg = (fn: "calls" | "lastValue" | "lastTag2") => pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: fn });
    say(`    ERC-8004 registry (mock): feedback calls ${await reg("calls")}, last value ${await reg("lastValue")}, tag ${await reg("lastTag2")} (written by the treasury at settlement)`);
  });

  await phase("rate", "manual ERC-8004 rating (two passkeys, only after a payment proof exists)", async () => {
    const data = encodeFunctionData({ abi: treasuryAbi, functionName: "rateVendor", args: [VT, 90n, "quality"] });
    await viaApprover(`approver.execute(treasury.rateVendor(payNowVendor, 90, quality)) -> ERC-8004 agent ${dep.vendorAgentId}`, T, data, await signers(2, "rateVendor"));
    if (local) {
      const reg = (fn: "calls" | "lastValue") => pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: fn });
      say(`    registry (mock): calls ${await reg("calls")}, last value ${await reg("lastValue")}`);
    }
  });

  if (serving) {
    say(`\nreceipt feed: ${feed.length} per-call receipts recorded (statuses: ${[...new Set(feed.map((f) => f.status))].join(", ")})`);
    const probe = await fetch(`http://127.0.0.1:${feedPort}/receipts`).then((r) => r.json() as Promise<{ receipts: unknown[] }>);
    say(`GET /receipts -> ${probe.receipts.length} entries (newest last)`);
  }
  say(`\n${steps.length} transactions recorded.`);
  if (logPath) writeLog();
  if (keep) {
    say("servers stay up (Ctrl+C to stop): vendor proxies, receipt feed");
    await new Promise(() => {});
  }
  a?.stop();
  b?.stop();
  feedServer?.close();
}

/** Writes this run's steps to the --log file; with --append-log it keeps the steps already there (several invocations,
 *  e.g. demo then rate then harden, share one log for build-manifest). */
function writeLog() {
  const p = resolve(logPath!);
  mkdirSync(dirname(p), { recursive: true });
  let prior: Step[] = [];
  if (args.includes("--append-log")) {
    try {
      const old = JSON.parse(readFileSync(p, "utf8"));
      if (old.chainId === chainId && Array.isArray(old.steps)) prior = old.steps;
    } catch {
      /* new log */
    }
  }
  const seen = new Set(prior.map((s) => s.txHash.toLowerCase()));
  writeFileSync(p, JSON.stringify({ chainId, local, steps: [...prior, ...steps.filter((s) => !seen.has(s.txHash.toLowerCase()))] }, null, 2) + "\n");
  say(`step log: ${p}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
