// Float402 live-demo driver (card F-08): the Drobe try-on agent scenario against a deployment written by
// contracts/script/DeployFloat402.s.sol (+ scripts/float402-deployments.mjs).
//
//   node --experimental-strip-types demo/driver.ts --deployment ../contracts/deployments/31337-float402.json \
//        --rpc http://127.0.0.1:8545 [--phases all] [--feed-port 8402] [--keeper-dir <dir>] [--log <file>] [--keep] [--force]
//
// Phases (comma list or "all"): liquidity, calls, runaway, unbrake, sell, keeper, govern, maturity, rate
//   liquidity  an LP deposits into the pool (after the timelock handoff)
//   calls      the agent pays per call at two vendor proxies; each proxy redeems in ONE batch transaction
//   runaway    the agent spends faster than its hourly limit across both vendors: calls beyond what is available are refused
//              BEFORE the upstream service runs; the second vendor's redeem trips the on-chain spend gate (velocity brake);
//              then every further call is refused with agent_braked
//   unbrake    the CFO passkey (operational, 1 approval) lifts the brake; the hourly limit still holds; next hour calls resume
//   sell       the term vendor sells its receivable to the pool for an advance
//   keeper     python keeper (dry run, then --send): sweeps idle cash into the ProofVault under the 110% collateral rule
//   govern     two passkeys schedule a pool change on the timelock, anyone executes it after the delay
//   maturity   (local only: anvil time travel) the receivables mature, keeper settles, pool collects, ERC-8004 feedback
//   rate       a manual ERC-8004 rating of the pay-now vendor by two passkeys (payment-proof gated: it was paid, so it works on day 1)
// Keys: local (chain 31337) = anvil default accounts; any other chain reads the key from the environment variable NAMES
// DEPLOYER_PRIVATE_KEY KEEPER_PRIVATE_KEY AGENT_PRIVATE_KEY TERM_VENDOR_PRIVATE_KEY SETUP_P256_KEY CEO_P256_KEY.
// The receipt feed (what the web reads as receiptFeedUrl) is served at GET http://127.0.0.1:<feed-port>/receipts.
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
import { Float402Client, createVendorProxy, decodeHeader, float402Fetch } from "../src/index.ts";
import type { Receipt, VendorProxy, WireReceipt } from "../src/index.ts";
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
const ALL = ["liquidity", "calls", "runaway", "unbrake", "sell", "keeper", "govern", "maturity", "rate"];
const phases = new Set((arg("--phases", "all") === "all" ? ALL : arg("--phases")!.split(",")).map((s) => s.trim()));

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

const PRICE = 5_000n; // 0.005 USDC per call (6 decimals)
const REDEEM_EVERY = 5n;

// ------------------------------------------------------------------ keys (never printed)

const DEV_WORDS = "test test test test test test test test test test test junk";
function account(index: number, envName: string) {
  if (local) return mnemonicToAccount(DEV_WORDS, { addressIndex: index });
  const v = process.env[envName];
  if (!v) throw new Error(`environment variable ${envName} is required on chain ${chainId}`);
  return privateKeyToAccount(v as Hex);
}
const deployer = account(0, "DEPLOYER_PRIVATE_KEY"); // also the LP
const keeper = account(1, "KEEPER_PRIVATE_KEY"); // operator, and relayer of the pay-now vendor's redeems
const termVendor = account(4, "TERM_VENDOR_PRIVATE_KEY");
const agent = account(5, "AGENT_PRIVATE_KEY");
const agentKey = local ? toHex(mnemonicToAccount(DEV_WORDS, { addressIndex: 5 }).getHdKey().privateKey!) : (process.env.AGENT_PRIVATE_KEY as Hex);
const softKey = (name: string, localScalar: bigint): SoftPasskey | undefined => {
  const v = process.env[name] ?? (local ? String(localScalar) : undefined);
  return v ? softPasskey(BigInt(v)) : undefined;
};
const setupKey = softKey("SETUP_P256_KEY", 0xcf0n);
const ceoKey = softKey("CEO_P256_KEY", 0xce0n);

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
  "function floatBalance() view returns (uint256)",
  "function floatTarget() view returns (uint256)",
  "function vaultAssets() view returns (uint256)",
  "function encumbered() view returns (uint256)",
  "function freeAssets() view returns (uint256)",
  "function totalValue() view returns (uint256)",
  "function redeem((address agent, address vendor, uint256 cumulative, bytes32 requestHash, uint64 deadline) receipt, bytes signature) returns (uint256 paid)",
  "function unbrake(address agent)",
  "function rateVendor(address vendor, int128 value, string tag)",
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
const allAbi = [...treasuryAbi, ...poolAbi, ...approverAbi, ...timelockAbi];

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

async function startVendor(label: string, payTo: Address, port: number, relayer: ReturnType<typeof account>): Promise<Vendor> {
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
    deps: {
      now,
      readAvailable: (a, v) => pub.readContract({ address: T, abi: treasuryAbi, functionName: "available", args: [a, v] }),
      readPaid: (a, v) => pub.readContract({ address: T, abi: treasuryAbi, functionName: "paidCumulative", args: [a, v] }),
      readBrakeCause: (a) => pub.readContract({ address: T, abi: treasuryAbi, functionName: "brakeCause", args: [a] }),
      redeem: async (receipt: Receipt, signature: Hex) => {
        const rc = await send(`${label} redeems ONE batch (cumulative ${receipt.cumulative})`, relayer, {
          address: T,
          abi: treasuryAbi,
          functionName: "redeem",
          args: [receipt, signature],
        });
        for (const e of events(rc)) {
          if (e.eventName === "Redeemed") say(`      Redeemed: paid ${usd(e.args.amount as bigint)} for ${(e.args.amount as bigint) / PRICE} calls in one tx`);
          if (e.eventName === "AgentBraked") say(`      AgentBraked: cause ${["None", "Velocity", "Sentinel", "Owner"][Number(e.args.cause)]}, refused to pay ${usd(e.args.attemptedAmount as bigint)}`);
          if (e.eventName === "ReceivableCreated") say(`      ReceivableCreated #${e.args.id} amount ${usd(e.args.amount as bigint)} due ${new Date(Number(e.args.dueAt) * 1000).toISOString()}`);
        }
        return rc.transactionHash;
      },
    },
  });
  const server = createServer((req, res) => void withFeed(proxy.handler)(req, res));
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
  return { label, payTo, port, proxy, upstream: up.upstream, stop: () => { server.close(); up.close(); } };
}

const client = new Float402Client({ privateKey: agentKey, maxAmountPerRequest: PRICE, now, extraChainIds: [43113, 43114].includes(chainId) ? [] : [chainId] });
const pay = float402Fetch(client);

type CallResult = { served: boolean; status: number; reason?: string };
async function call(v: Vendor): Promise<CallResult> {
  const res = await pay(`http://127.0.0.1:${v.port}/v1/chat/completions`, {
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
  const [flt, vault, enc, free, spentH, brakeC, vtBal, tvBal, poolTa, poolLiq, expo, open, lpShares] = await Promise.all([
    r(T, treasuryAbi, "floatBalance"),
    r(T, treasuryAbi, "vaultAssets"),
    r(T, treasuryAbi, "encumbered"),
    r(T, treasuryAbi, "freeAssets"),
    r(T, treasuryAbi, "spentInHour", [agent.address]),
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
  say(`    agent: spent this hour ${usd(spentH)} of ${usd(BigInt(dep.agentHourlyLimit))} · brake cause ${["none", "velocity", "sentinel", "owner"][Number(brakeC)]}`);
  say(`    pay-now vendor treasury USDC ${usd(vtBal)} · term vendor wallet USDC ${usd(tvBal)}`);
  say(`    pool: totalAssets ${usd(poolTa)} · liquid ${usd(poolLiq)} · exposure to company ${usd(expo)} · open positions ${open} · LP stake ${usd(lpAssets)}`);
  return { flt, vault, enc, free, spentH, brakeC, vtBal, tvBal, poolTa, poolLiq, expo, open, lpAssets };
}

// ------------------------------------------------------------------ main

async function main() {
  say(`Float402 demo driver · chain ${chainId}${local ? " (LOCAL FORK REHEARSAL: anvil, mocks, time travel)" : ""} · phases: ${[...phases].join(", ")}`);
  say(`  treasury ${T}\n  pool ${P}\n  approver ${AP}\n  timelock ${TL}`);
  await syncClock();
  {
    // the hourly limit is a fixed clock-hour window: do not start a run that would straddle an hour boundary
    const sec = Math.floor(now() / 1000) % 3600;
    if (sec > 2700) {
      if (local) {
        say(`  local: aligning anvil to the start of the next hour (${3600 - sec}s ahead) so the hourly window does not split the run`);
        await timeTravel(3600 - sec + 30);
      } else if (!args.includes("--force")) {
        throw new Error(`only ${3600 - sec}s left in this clock hour: the hourly limit window would split the demo. Wait for the next hour or pass --force`);
      }
    }
  }

  const a = await startVendor("Pay-now vendor", VT, proxyPorts[0], keeper);
  const b = await startVendor("Term vendor", termVendor.address, proxyPorts[1], termVendor);
  const feedServer = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    if (req.url === "/receipts" || req.url === "/") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ receipts: feed }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((ok) => feedServer.listen(feedPort, "127.0.0.1", ok));
  say(`  vendor proxies: ${a.label} :${a.port} -> payTo VendorTreasury ${VT} · ${b.label} :${b.port} -> payTo wallet ${termVendor.address}`);
  say(`  receipt feed (receiptFeedUrl): http://127.0.0.1:${feedPort}/receipts`);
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

  await phase("runaway", "runaway agent: spends fast across both vendors, hourly limit 0.10 USDC", async () => {
    const before = [a.upstream.hits, b.upstream.hits];
    const ra = await calls(a, 14, "pay-now vendor");
    const rb = await calls(b, 14, "term vendor");
    say(`    -> upstream service ran ${a.upstream.hits - before[0] + (b.upstream.hits - before[1])}x for ${ra.served + rb.served} served calls: refused calls never reached the service`);
    say("  both vendors redeem what they served; the second one overruns the hour and trips the on-chain spend gate:");
    await a.proxy.redeemDue();
    await b.proxy.redeemDue();
    await snapshot("after the velocity brake");
    say("  the agent keeps trying:");
    const hits = a.upstream.hits + b.upstream.hits;
    const r1 = await calls(a, 3, "pay-now vendor");
    const r2 = await calls(b, 3, "term vendor");
    say(`    -> upstream ran ${a.upstream.hits + b.upstream.hits - hits}x for ${r1.served + r2.served} served: braked agent is refused BEFORE service`);
  });

  await phase("unbrake", "the CFO passkey lifts the brake (operational: one approval); the hourly limit still holds", async () => {
    if (!setupKey) throw new Error("SETUP_P256_KEY is required for this phase");
    const rc = await viaApprover("approver.execute(treasury.unbrake(agent))", T, encodeFunctionData({ abi: treasuryAbi, functionName: "unbrake", args: [agent.address] }), [setupKey]);
    for (const e of events(rc)) if (e.eventName === "AgentUnbraked") say("      AgentUnbraked");
    await calls(a, 2, "pay-now vendor (same hour, limit already used)");
    if (local) {
      say("  local: anvil jumps one hour ahead (the hourly window resets)");
      await timeTravel(3700);
      await calls(a, 3, "pay-now vendor");
      await calls(b, 3, "term vendor");
      for (const v of [a, b]) await v.proxy.redeemDue();
    } else {
      say("  live chain: calls resume when the next hour starts; re-run the 'calls' phase then");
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
    if (!setupKey || !ceoKey) throw new Error("SETUP_P256_KEY and CEO_P256_KEY are required for this phase");
    const payload = encodeFunctionData({ abi: poolAbi, functionName: "setParams", args: [900, 90] });
    const salt = keccak256(toHex(`f402-demo-${Date.now()}`));
    const delay = BigInt(dep.timelockDelay);
    const sched = encodeFunctionData({ abi: timelockAbi, functionName: "schedule", args: [P, 0n, payload, zeroHash, salt, delay] });
    const rc = await viaApprover("approver.execute(timelock.schedule(pool.setParams(900,90)))", TL, sched, [setupKey, ceoKey]);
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
    if (!setupKey || !ceoKey) throw new Error("SETUP_P256_KEY and CEO_P256_KEY are required for this phase");
    const data = encodeFunctionData({ abi: treasuryAbi, functionName: "rateVendor", args: [VT, 90n, "quality"] });
    await viaApprover("approver.execute(treasury.rateVendor(payNowVendor, 90, quality))", T, data, [setupKey, ceoKey]);
    if (local) {
      const reg = (fn: "calls" | "lastValue") => pub.readContract({ address: REGISTRY, abi: registryAbi, functionName: fn });
      say(`    registry (mock): calls ${await reg("calls")}, last value ${await reg("lastValue")}`);
    }
  });

  say(`\nreceipt feed: ${feed.length} per-call receipts recorded (statuses: ${[...new Set(feed.map((f) => f.status))].join(", ")})`);
  const probe = await fetch(`http://127.0.0.1:${feedPort}/receipts`).then((r) => r.json() as Promise<{ receipts: unknown[] }>);
  say(`GET /receipts -> ${probe.receipts.length} entries (newest last)`);
  say(`\n${steps.length} transactions recorded.`);
  if (logPath) {
    mkdirSync(dirname(resolve(logPath)), { recursive: true });
    writeFileSync(resolve(logPath), JSON.stringify({ chainId, local, steps }, null, 2) + "\n");
    say(`step log: ${resolve(logPath)}`);
  }
  if (keep) {
    say("servers stay up (Ctrl+C to stop): vendor proxies, receipt feed");
    await new Promise(() => {});
  }
  a.stop();
  b.stop();
  feedServer.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
