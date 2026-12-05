// Card F-48: one real x402 round against Boundless (OpenAI-compatible upstream) + optional Fuji redemption.
//
// Usage:
//   node --env-file=app/.env --env-file=app/.env.float402 --experimental-strip-types x402/demo/real-round.ts [--dry-run] [--redeem]
//   (also accepts --env-dir <dir with .env and .env.float402>, --deployment <json>, --model <id>)
//
// Default: read-only Fuji preflight + GET {base}/models + 1 paid x402 chat completion through an in-process vendor proxy.
//   --dry-run : uses a local stub upstream (no network to Boundless); if RPC_URL/FUJI_RPC_URL is unset, also stubs chain reads.
//   --redeem  : redeems the signed receipt on Fuji in ONE transaction from the vendor relayer key (KEEPER_PRIVATE_KEY).
// Secrets are read from env at runtime and never printed, logged or written.
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  defineChain,
  formatUnits,
  http,
  padHex,
  parseAbi,
} from "viem";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { avalanche, avalancheFuji } from "viem/chains";
import { Float402Client, createVendorProxy, decodeHeader, float402Fetch, newChannel } from "../src/index.ts";
import type { ChannelState, PaymentPayload, PaymentRequired, Receipt } from "../src/index.ts";

export const DEMO_PRICE = 5_000n; // 0.005 USDC (6 decimals), same as x402/demo/driver.ts
export const DEFAULT_UPSTREAM_BASE_URL = "https://api.boundlessapi.com/v1";
export const PROMPT = "Say hello from Float402 in five words.";

const CAUSES = ["none", "velocity", "sentinel", "owner", "control plane (L1)"];
const PLACEHOLDERS = new Set([
  "your-boundless-api-key",
  "your-boundless-model",
  "your-fuji-only-deployer-key",
  "your-fuji-only-vendor-private-key",
  "your-fuji-only-relayer-key",
]);
const NON_CHAT_MODEL_RE = /(?:^|[-_/:])(embed|embedding|embeddings|bge|e5|rerank|reranker|whisper|tts|audio|speech|moderation|dall-e|flux|sdxl|stable-diffusion|image)(?:$|[-_/:0-9])/i;

const treasuryAbi = parseAbi([
  "function available(address agent, address vendor) view returns (uint256)",
  "function paidCumulative(address agent, address vendor) view returns (uint256)",
  "function brakeCause(address agent) view returns (uint8)",
  "function isVendorAllowed(address agent, address vendor) view returns (bool)",
  "function paymentsPaused() view returns (bool)",
  "function priceGateStatus() view returns (bool ok, uint256 deviationBps)",
  "function redeem((address agent, address vendor, uint256 cumulative, bytes32 requestHash, uint64 deadline) receipt, bytes signature) returns (uint256 paid)",
  "event Redeemed(address indexed agent, address indexed vendor, uint256 cumulative, uint256 amount, bytes32 requestHash)",
  "event AgentBraked(address indexed agent, uint8 cause, address indexed by, uint256 attemptedAmount)",
  "event SettlementFeeCharged(address indexed vendor, address indexed agent, uint256 gross, uint256 fee)",
]);

export type ModelEntry = { id: string; type?: string; object?: string };

export type ChainAdapter = {
  chainId: number;
  now?: () => number;
  readPreflight(agent: Address, vendor: Address): Promise<{
    brakeCause: number;
    vendorAllowed: boolean;
    available: bigint;
    paidCumulative: bigint;
    paymentsPaused?: boolean;
    priceGateOk?: boolean;
    relayerBalanceWei?: bigint;
  }>;
  readAvailable(agent: Address, vendor: Address): Promise<bigint>;
  readPaid(agent: Address, vendor: Address): Promise<bigint>;
  readBrakeCause(agent: Address): Promise<number>;
  redeem?(receipt: Receipt, signature: Hex): Promise<{ txHash: Hex; status: "success" | "reverted"; brakedCause?: number }>;
};

export type RealRoundOptions = {
  env?: Record<string, string | undefined>;
  deploymentPath?: string;
  dryRun?: boolean;
  redeem?: boolean;
  envDir?: string;
  model?: string;
  price?: bigint;
  log?: (line: string) => void;
  chain?: ChainAdapter;
  fetchImpl?: typeof fetch;
};

export type RealRoundResult = {
  chainId: number;
  treasury: Address;
  asset: Address;
  agent: Address;
  vendor: Address;
  relayer: Address;
  models: string[];
  selectedModel: string;
  price402: bigint;
  signedCumulative: bigint;
  checkedAvailable: bigint;
  upstreamStatus: number;
  responseModel: string;
  answerPreview: string;
  redeem?: { txHash: Hex; status: string; paid: bigint };
};

class StopError extends Error {}

const here = dirname(fileURLToPath(import.meta.url));
const usd = (n: bigint) => `${formatUnits(n, 6)} USDC`;

function clean(v: string | undefined): string | undefined {
  const s = v?.trim();
  if (!s || PLACEHOLDERS.has(s)) return undefined;
  return s;
}

function isAddress(v: string | undefined): v is Address {
  return typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && BigInt(v) !== 0n;
}

function cleanHexKey(v: string | undefined): Hex | undefined {
  const s = clean(v);
  if (!s) return undefined;
  const normalized = s.startsWith("0x") || s.startsWith("0X") ? `0x${s.slice(2)}` : `0x${s}`;
  return /^0x[0-9a-fA-F]{64}$/.test(normalized) && BigInt(normalized) !== 0n ? (normalized as Hex) : undefined;
}

function isLocalUrl(u: string | undefined): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(u ?? "");
}

function normalizeBaseUrl(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new StopError("PROXY_UPSTREAM_BASE_URL must be an http(s) URL");
  }
  const trimmed = raw.replace(/\/+$/, "");
  return parsed.pathname.replace(/\/+$/, "") === "" ? `${trimmed}/v1` : trimmed;
}

function readDotenvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(filePath)) return out;
  for (const rawLine of readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    } else {
      val = val.replace(/\s+#.*$/, "").trim();
    }
    out[m[1]] = val;
  }
  return out;
}

function mergeEnv(baseEnv: Record<string, string | undefined>, envDir?: string): Record<string, string | undefined> {
  if (!envDir) return { ...baseEnv };
  const dir = resolve(envDir);
  const fromFiles = { ...readDotenvFile(join(dir, ".env")), ...readDotenvFile(join(dir, ".env.float402")) };
  const merged: Record<string, string | undefined> = { ...fromFiles };
  for (const [k, v] of Object.entries(baseEnv)) {
    if (clean(v) !== undefined) merged[k] = v;
  }
  return merged;
}

export function createScrubber(env: Record<string, string | undefined>, extraSecrets: (string | undefined)[] = []): (s: string) => string {
  const secretSet = new Set<string>();
  const add = (val: string | undefined) => {
    const s = val?.trim();
    if (!s || s.length < 4 || PLACEHOLDERS.has(s)) return;
    secretSet.add(s);
    if (/^0x[0-9a-fA-F]{64}$/.test(s)) secretSet.add(s.slice(2));
  };
  for (const [k, v] of Object.entries(env)) {
    if (/KEY|SECRET|TOKEN|MNEMONIC|PASSWORD|SEED|RPC_URL/i.test(k) && !/(_ADDRESS|_PASSKEY_X|_PASSKEY_Y|_AGENT_ID)$/i.test(k)) {
      add(v);
    }
  }
  for (const s of extraSecrets) add(s);
  const ordered = [...secretSet].sort((a, b) => b.length - a.length);
  return (text: string): string => {
    let out = text;
    for (const secret of ordered) {
      if (/^[0-9a-fA-F]{64}$/.test(secret) || /^0x[0-9a-fA-F]{64}$/i.test(secret)) {
        const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        out = out.replace(new RegExp(escaped, "gi"), "[redacted]");
      } else if (out.includes(secret)) {
        out = out.split(secret).join("[redacted]");
      }
    }
    return out;
  };
}

export function pickChatModel(models: ModelEntry[], preferred?: string): string {
  const want = clean(preferred);
  if (want) return want;
  if (models.length === 0) {
    throw new StopError("GET /models returned no models; set BOUNDLESS_MODEL explicitly");
  }
  const explicitChat = models.find((m) => m.type?.toLowerCase() === "chat");
  if (explicitChat) return explicitChat.id;
  const chatCandidate = models.find((m) => !NON_CHAT_MODEL_RE.test(m.id) && !NON_CHAT_MODEL_RE.test(m.type ?? ""));
  return (chatCandidate ?? models[0]).id;
}

function loadDeployment(explicitPath?: string): {
  chainId: number;
  treasury: Address;
  asset: Address;
  vendorTreasury?: Address;
  termVendor?: Address;
} {
  const defaultPath = resolve(here, "../../contracts/deployments/43113-float402.json");
  const targetPath = explicitPath ? resolve(explicitPath) : defaultPath;
  if (!existsSync(targetPath)) {
    throw new StopError(`Deployment JSON not found: ${targetPath}`);
  }
  let dep = JSON.parse(readFileSync(targetPath, "utf8")) as Record<string, unknown>;
  // If someone pointed --deployment at ProofVault's 43113.json, look up sibling 43113-float402.json for v3 addresses.
  if (!isAddress(dep.Float402Treasury as string | undefined)) {
    const chainIdGuess = Number(dep.chainId ?? 43113);
    const sibling = join(dirname(targetPath), `${chainIdGuess}-float402.json`);
    if (existsSync(sibling)) {
      const f402Dep = JSON.parse(readFileSync(sibling, "utf8")) as Record<string, unknown>;
      dep = { ...dep, ...f402Dep };
    }
  }
  const chainId = Number(dep.chainId ?? 43113);
  const treasury = dep.Float402Treasury as string | undefined;
  const asset = (dep.USDC ?? dep.LoanToken) as string | undefined;
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new StopError("Invalid chainId in deployment JSON");
  if (!isAddress(treasury)) throw new StopError(`Float402Treasury missing in ${targetPath} (expected 43113-float402.json)`);
  if (!isAddress(asset)) throw new StopError(`USDC/asset missing in ${targetPath}`);
  return {
    chainId,
    treasury,
    asset,
    vendorTreasury: isAddress(dep.VendorTreasury as string | undefined) ? (dep.VendorTreasury as Address) : undefined,
    termVendor: isAddress(dep.termVendor as string | undefined) ? (dep.termVendor as Address) : undefined,
  };
}

function startStubUpstream(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const models = [
    { id: "boundless-stub-embed-v1", object: "model", type: "embedding" },
    { id: "boundless-stub-chat-v1", object: "model", type: "chat" },
  ];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/v1/models") {
      req.resume();
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ object: "list", data: models }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => {
        let reqModel = "boundless-stub-chat-v1";
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model?: unknown };
          if (typeof parsed.model === "string" && parsed.model.trim()) reqModel = parsed.model.trim();
        } catch {
          /* keep default */
        }
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            id: "chatcmpl-dry-run-1",
            object: "chat.completion",
            model: reqModel,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "Hello there from Float402 today!" },
                finish_reason: "stop",
              },
            ],
          }),
        );
      });
      return;
    }
    req.resume();
    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: { message: "Not found" } }));
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      ok({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

function buildRpcChainAdapter(params: {
  chainId: number;
  rpcUrl: string;
  treasury: Address;
  relayerKey: Hex;
}): ChainAdapter & { syncClock(): Promise<void> } {
  const { chainId, rpcUrl, treasury, relayerKey } = params;
  const chain =
    chainId === avalancheFuji.id
      ? avalancheFuji
      : chainId === avalanche.id
        ? avalanche
        : defineChain({
            id: chainId,
            name: `EVM ${chainId}`,
            nativeCurrency: { name: "AVAX", symbol: "AVAX", decimals: 18 },
            rpcUrls: { default: { http: [rpcUrl] } },
          });
  const relayerAccount = privateKeyToAccount(relayerKey);
  const transport = http(rpcUrl, { timeout: 30_000 });
  const pub = createPublicClient({ chain, transport });
  const wallet = createWalletClient({ account: relayerAccount, chain, transport });
  let clockOffsetMs = 0;
  const now = () => Date.now() + clockOffsetMs;

  return {
    chainId,
    now,
    async syncClock() {
      const remoteChainId = await pub.getChainId();
      if (remoteChainId !== chainId) {
        throw new StopError(`RPC chainId ${remoteChainId} does not match deployment chainId ${chainId}`);
      }
      const block = await pub.getBlock();
      clockOffsetMs = Number(block.timestamp) * 1000 - Date.now();
    },
    async readPreflight(agent, vendor) {
      const [brakeCause, vendorAllowed, available, paidCumulative, paymentsPaused, gateStatus, relayerBalanceWei] =
        await Promise.all([
          pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "brakeCause", args: [agent] }),
          pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "isVendorAllowed", args: [agent, vendor] }),
          pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "available", args: [agent, vendor] }),
          pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "paidCumulative", args: [agent, vendor] }),
          pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "paymentsPaused" }),
          pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "priceGateStatus" }),
          pub.getBalance({ address: relayerAccount.address }),
        ]);
      return {
        brakeCause: Number(brakeCause),
        vendorAllowed,
        available,
        paidCumulative,
        paymentsPaused,
        priceGateOk: gateStatus[0],
        relayerBalanceWei,
      };
    },
    readAvailable: (agent, vendor) =>
      pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "available", args: [agent, vendor] }),
    readPaid: (agent, vendor) =>
      pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "paidCumulative", args: [agent, vendor] }),
    readBrakeCause: async (agent) =>
      Number(await pub.readContract({ address: treasury, abi: treasuryAbi, functionName: "brakeCause", args: [agent] })),
    async redeem(receipt, signature) {
      const { request } = await pub.simulateContract({
        address: treasury,
        abi: treasuryAbi,
        functionName: "redeem",
        args: [receipt, signature],
        account: relayerAccount,
      });
      const txHash = await wallet.writeContract(request);
      const mined = await pub.waitForTransactionReceipt({ hash: txHash });
      let brakedCause: number | undefined;
      for (const log of mined.logs) {
        try {
          const ev = decodeEventLog({ abi: treasuryAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
          if (ev.eventName === "AgentBraked") brakedCause = Number((ev.args as { cause: number }).cause);
        } catch {
          /* ignore other events */
        }
      }
      if (mined.status !== "success") {
        throw new StopError(`Redeem transaction reverted (${txHash})`);
      }
      return { txHash, status: mined.status, ...(brakedCause !== undefined ? { brakedCause } : {}) };
    },
  };
}

function buildOfflineStubChain(chainId: number): ChainAdapter {
  return {
    chainId,
    async readPreflight() {
      return {
        brakeCause: 0,
        vendorAllowed: true,
        available: 100_000n,
        paidCumulative: 0n,
        paymentsPaused: false,
        priceGateOk: true,
        relayerBalanceWei: 100_000_000_000_000_000n,
      };
    },
    readAvailable: async () => 100_000n,
    readPaid: async () => 0n,
    readBrakeCause: async () => 0,
  };
}

async function fetchModels(baseUrl: string, apiKey: string, fetchImpl: typeof fetch, scrub: (s: string) => string): Promise<ModelEntry[]> {
  const url = `${baseUrl.replace(/\/+$/, "")}/models`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "GET",
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new StopError(`GET /models request failed: ${scrub(msg)}`);
  }
  const raw = await res.text();
  if (res.status < 200 || res.status >= 300) {
    const snippet = scrub(raw.replace(/\s+/g, " ").trim().slice(0, 200));
    throw new StopError(`GET /models returned HTTP ${res.status}${snippet ? `: ${snippet}` : ""}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new StopError("GET /models did not return valid JSON");
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { data?: unknown }).data)
      ? (parsed as { data: unknown[] }).data
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { models?: unknown }).models)
        ? (parsed as { models: unknown[] }).models
        : [];
  const entries: ModelEntry[] = [];
  for (const item of list) {
    if (typeof item === "string" && item.trim()) {
      entries.push({ id: scrub(item.trim()) });
    } else if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
      const obj = item as { id: string; type?: unknown; object?: unknown };
      if (obj.id.trim()) {
        entries.push({
          id: scrub(obj.id.trim()),
          ...(typeof obj.type === "string" ? { type: obj.type } : {}),
          ...(typeof obj.object === "string" ? { object: obj.object } : {}),
        });
      }
    }
  }
  return entries;
}

function extractAnswer(body: unknown): { model?: string; content: string } {
  if (!body || typeof body !== "object") return { content: "" };
  const obj = body as {
    model?: unknown;
    choices?: { message?: { content?: unknown; reasoning_content?: unknown }; text?: unknown }[];
  };
  const model = typeof obj.model === "string" && obj.model.trim() ? obj.model.trim() : undefined;
  const first = obj.choices?.[0];
  const msg = first?.message;
  let content = "";
  if (typeof msg?.content === "string") {
    content = msg.content;
  } else if (Array.isArray(msg?.content)) {
    content = msg.content
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .join("");
  } else if (typeof msg?.reasoning_content === "string") {
    content = msg.reasoning_content;
  } else if (typeof first?.text === "string") {
    content = first.text;
  }
  return { model, content };
}

export async function runRealRound(opts: RealRoundOptions = {}): Promise<RealRoundResult> {
  const env = mergeEnv(opts.env ?? process.env, opts.envDir);
  const dryRun = Boolean(opts.dryRun);
  const doRedeem = Boolean(opts.redeem);
  const price = opts.price ?? DEMO_PRICE;
  const baseFetch = opts.fetchImpl ?? fetch;

  const rpcUrl = clean(env.RPC_URL) || clean(env.FUJI_RPC_URL);
  const rawAgentKey = cleanHexKey(env.AGENT_PRIVATE_KEY);
  const keeperKey = cleanHexKey(env.KEEPER_PRIVATE_KEY);
  const proxyVendorKey = cleanHexKey(env.PROXY_VENDOR_PRIVATE_KEY);
  const termVendorKey = cleanHexKey(env.TERM_VENDOR_PRIVATE_KEY);
  const rawVendorKey = keeperKey ?? proxyVendorKey ?? termVendorKey;
  const rawApiKey = clean(env.PROXY_UPSTREAM_API_KEY) || clean(env.BOUNDLESS_API_KEY);
  const rawBaseUrl = clean(env.PROXY_UPSTREAM_BASE_URL) || clean(env.BOUNDLESS_BASE_URL) || DEFAULT_UPSTREAM_BASE_URL;

  const scrub = createScrubber(env, [rpcUrl, rawAgentKey, rawVendorKey, rawApiKey]);
  const say = (line = "") => (opts.log ?? console.log)(scrub(line));

  if (dryRun && doRedeem && !opts.chain && !isLocalUrl(rpcUrl)) {
    throw new StopError("--dry-run cannot be combined with --redeem against a live RPC");
  }

  const dep = loadDeployment(opts.deploymentPath);
  const offlineChain = dryRun && !opts.chain && !rpcUrl;

  const agentKey = rawAgentKey ?? (offlineChain ? padHex("0xa6e47", { size: 32 }) : undefined);
  if (!agentKey) throw new StopError("Missing or invalid AGENT_PRIVATE_KEY");

  const vendorRelayerKey = rawVendorKey ?? (offlineChain ? padHex("0xbee5", { size: 32 }) : undefined);
  if (!vendorRelayerKey) {
    throw new StopError("Missing vendor key: set KEEPER_PRIVATE_KEY (pay-now vendor relayer) or PROXY_VENDOR_PRIVATE_KEY");
  }

  const agentAccount = privateKeyToAccount(agentKey);
  const relayerAccount = privateKeyToAccount(vendorRelayerKey);
  const vendorKeySource = keeperKey
    ? "KEEPER_PRIVATE_KEY"
    : proxyVendorKey
      ? "PROXY_VENDOR_PRIVATE_KEY"
      : termVendorKey
        ? "TERM_VENDOR_PRIVATE_KEY"
        : "dry-run-stub";

  // In driver.ts, the pay-now vendor's payTo is VendorTreasury and KEEPER_PRIVATE_KEY relays its redemptions.
  let payTo: Address;
  if (isAddress(clean(env.FLOAT402_VENDOR))) {
    payTo = clean(env.FLOAT402_VENDOR) as Address;
  } else if (keeperKey && dep.vendorTreasury) {
    payTo = dep.vendorTreasury;
  } else if (dep.termVendor && relayerAccount.address.toLowerCase() === dep.termVendor.toLowerCase()) {
    payTo = relayerAccount.address;
  } else {
    payTo = dep.vendorTreasury ?? relayerAccount.address;
  }

  if (!dryRun && !rawApiKey) {
    throw new StopError("Missing Boundless API key: set PROXY_UPSTREAM_API_KEY (or BOUNDLESS_API_KEY)");
  }
  if (!opts.chain && !offlineChain && !rpcUrl) {
    throw new StopError("Missing RPC_URL (or FUJI_RPC_URL)");
  }

  let stubUpstream: Awaited<ReturnType<typeof startStubUpstream>> | undefined;
  let proxyServer: ReturnType<typeof createServer> | undefined;

  try {
    const upstreamBaseUrl = dryRun
      ? ((stubUpstream = await startStubUpstream()), stubUpstream.baseUrl)
      : normalizeBaseUrl(rawBaseUrl);
    const upstreamApiKey = dryRun ? "dry-run-stub-api-key" : (rawApiKey as string);

    const chainAdapter =
      opts.chain ??
      (offlineChain
        ? buildOfflineStubChain(dep.chainId)
        : (() => {
            const rpcAdapter = buildRpcChainAdapter({
              chainId: dep.chainId,
              rpcUrl: rpcUrl as string,
              treasury: dep.treasury,
              relayerKey: vendorRelayerKey,
            });
            return rpcAdapter;
          })());

    if ("syncClock" in chainAdapter && typeof chainAdapter.syncClock === "function") {
      await chainAdapter.syncClock();
    }

    const modeLabel = dryRun
      ? `dry-run (${offlineChain ? "offline chain stub + local upstream stub" : "live RPC read-only + local upstream stub"})`
      : doRedeem
        ? "live + --redeem (1 Boundless call + 1 Fuji tx)"
        : "live (1 Boundless call, no tx)";

    say(`Float402 real-round · chain ${dep.chainId} · ${modeLabel}`);
    say(`  treasury: ${dep.treasury}`);
    say(`  asset:    ${dep.asset}`);
    say(`  agent:    ${agentAccount.address}`);
    say(`  vendor:   ${payTo} (payTo)`);
    say(`  relayer:  ${relayerAccount.address} (${vendorKeySource})`);

    // 1. Read-only preflight on chain
    const pre = await chainAdapter.readPreflight(agentAccount.address, payTo);
    const causeName = CAUSES[pre.brakeCause] ?? `cause(${pre.brakeCause})`;
    say("[preflight]");
    say(`  brakeCause:       ${pre.brakeCause} (${causeName})`);
    say(`  vendorAllowed:    ${pre.vendorAllowed}`);
    say(`  available:        ${pre.available} (${usd(pre.available)})`);
    say(`  paidCumulative:   ${pre.paidCumulative} (${usd(pre.paidCumulative)})`);

    if (pre.brakeCause !== 0) {
      throw new StopError(`Agent ${agentAccount.address} is braked on chain (cause ${pre.brakeCause}: ${causeName}); stopping without unbraking`);
    }
    if (!pre.vendorAllowed) {
      throw new StopError(`Vendor ${payTo} is not allowed for agent ${agentAccount.address} on treasury ${dep.treasury}`);
    }
    if (pre.available === 0n || pre.available < price) {
      const detail =
        pre.priceGateOk === false
          ? " (priceGateStatus is NOT ok)"
          : pre.paymentsPaused === true
            ? " (paymentsPaused is true)"
            : "";
      throw new StopError(
        `Insufficient available(agent, vendor): ${pre.available} (${usd(pre.available)}), need ${price} (${usd(price)})${detail}`,
      );
    }
    if (doRedeem && pre.relayerBalanceWei !== undefined && pre.relayerBalanceWei === 0n) {
      throw new StopError(`Relayer ${relayerAccount.address} has 0 native gas balance on chain ${dep.chainId}`);
    }

    // 2. Upstream models check
    const models = await fetchModels(upstreamBaseUrl, upstreamApiKey, baseFetch, scrub);
    const modelIds = models.map((m) => m.id);
    const preferredModel = clean(opts.model) || clean(env.BOUNDLESS_MODEL);
    const selectedModel = pickChatModel(models, preferredModel);
    say(`  models (${modelIds.length}):     ${modelIds.join(", ") || "(none)"}`);
    say(`  selected model:   ${selectedModel}`);

    // 3. Start vendor proxy in-process & send one x402 paid chat completion
    const nowFn = chainAdapter.now ?? Date.now;
    const channels = new Map<string, ChannelState>();
    if (pre.paidCumulative > 0n) {
      channels.set(agentAccount.address.toLowerCase(), { ...newChannel(), lastCumulative: pre.paidCumulative });
    }

    let checkedAvailable: bigint | undefined;
    let upstreamStatus: number | undefined;
    let upstreamErrorSnippet = "";
    let lastRedeemMeta: { status: string; brakedCause?: number } | undefined;

    const proxyFetch: typeof fetch = async (input, init) => {
      const res = await baseFetch(input, init);
      upstreamStatus = res.status;
      if (res.status < 200 || res.status >= 300) {
        try {
          upstreamErrorSnippet = scrub((await res.clone().text()).replace(/\s+/g, " ").trim().slice(0, 200));
        } catch {
          /* ignore */
        }
      }
      return res;
    };

    const proxy = createVendorProxy({
      upstreamBaseUrl,
      upstreamApiKey,
      price,
      chainId: dep.chainId,
      treasury: dep.treasury,
      asset: dep.asset,
      payTo,
      thresholds: { maxUnredeemed: price, maxAgeSeconds: 600 },
      channels,
      fetch: proxyFetch,
      deps: {
        now: nowFn,
        readAvailable: async (a, v) => {
          const avail = await chainAdapter.readAvailable(a, v);
          checkedAvailable = avail;
          return avail;
        },
        readPaid: (a, v) => chainAdapter.readPaid(a, v),
        readBrakeCause: (a) => chainAdapter.readBrakeCause(a),
        redeem: async (receipt, signature) => {
          if (!doRedeem) throw new StopError("Internal guard: redeem invoked without --redeem");
          if (!chainAdapter.redeem) throw new StopError("Chain adapter does not support redeem");
          const res = await chainAdapter.redeem(receipt, signature);
          lastRedeemMeta = { status: res.status, ...(res.brakedCause !== undefined ? { brakedCause: res.brakedCause } : {}) };
          return res.txHash;
        },
      },
    });

    proxyServer = createServer((req, res) => void proxy.handler(req, res));
    await new Promise<void>((ok, fail) => {
      proxyServer!.once("error", fail);
      proxyServer!.listen(0, "127.0.0.1", () => ok());
    });
    const proxyPort = (proxyServer.address() as AddressInfo).port;

    const client = new Float402Client({
      privateKey: agentKey,
      maxAmountPerRequest: price,
      now: nowFn,
      extraChainIds: [43113, 43114].includes(dep.chainId) ? [] : [dep.chainId],
    });
    if (pre.paidCumulative > 0n) {
      client.resume(payTo, pre.paidCumulative);
      say(`  channel resumed:  paidCumulative ${pre.paidCumulative} (${usd(pre.paidCumulative)})`);
    }

    let price402: bigint | undefined;
    let signedCumulative: bigint | undefined;
    const observedAgentFetch: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const sigHeader = req.headers.get("payment-signature");
      if (sigHeader) {
        const payment = decodeHeader<PaymentPayload>(sigHeader);
        signedCumulative = BigInt(payment.payload.receipt.cumulative);
      }
      const res = await fetch(req);
      if (!sigHeader && res.status === 402) {
        const reqHeader = res.headers.get("payment-required");
        if (reqHeader) {
          const pr = decodeHeader<PaymentRequired>(reqHeader);
          price402 = BigInt(pr.accepts[0].amount);
        }
      }
      return res;
    };

    const payFetch = float402Fetch(client, observedAgentFetch);
    const completionRes = await payFetch(`http://127.0.0.1:${proxyPort}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: selectedModel,
        messages: [{ role: "user", content: PROMPT }],
      }),
    });

    const rawCompletion = await completionRes.text();
    const paymentResHeader = completionRes.headers.get("payment-response");
    const charged = paymentResHeader ? decodeHeader<{ success?: boolean }>(paymentResHeader).success === true : false;
    if (!charged || completionRes.status < 200 || completionRes.status >= 300) {
      const upstreamNote =
        upstreamStatus !== undefined
          ? ` (upstream HTTP ${upstreamStatus}${upstreamErrorSnippet ? `: ${upstreamErrorSnippet}` : ""})`
          : "";
      throw new StopError(
        `Paid completion failed with proxy HTTP ${completionRes.status}${upstreamNote}: ${scrub(rawCompletion.slice(0, 200))}`,
      );
    }

    let parsedCompletion: unknown;
    try {
      parsedCompletion = JSON.parse(rawCompletion);
    } catch {
      throw new StopError("Upstream completion response is not valid JSON");
    }
    const { model: returnedModel, content } = extractAnswer(parsedCompletion);
    const responseModel = scrub(returnedModel ?? selectedModel);
    const answerPreview = scrub(content.replace(/\s+/g, " ").trim().slice(0, 200));

    if (price402 === undefined || signedCumulative === undefined || checkedAvailable === undefined || upstreamStatus === undefined) {
      throw new StopError("Incomplete x402 observation state");
    }

    say("[call]");
    say(`  402 received:     price ${price402} (${usd(price402)})`);
    say(`  receipt signed:   cumulative ${signedCumulative} (${usd(signedCumulative)})`);
    say(`  proxy available:  ${checkedAvailable} (${usd(checkedAvailable)})`);
    say(`  upstream status:  ${upstreamStatus}`);
    say(`  model id:         ${responseModel}`);
    say(`  answer (<=200c):  ${answerPreview}`);

    // 4. Optional on-chain redemption (--redeem only)
    let redeemResult: RealRoundResult["redeem"];
    if (doRedeem) {
      const outcomes = await proxy.redeemDue();
      const first = outcomes[0];
      if (!first) throw new StopError("redeemDue() found no unredeemed receipt to settle");
      if (first.error || !first.txHash) {
        throw new StopError(`Redeem failed${first.txHash ? ` (${first.txHash})` : ""}: ${scrub(first.error ?? "unknown error")}`);
      }
      const status =
        lastRedeemMeta?.brakedCause !== undefined
          ? `${lastRedeemMeta.status} (AgentBraked cause ${lastRedeemMeta.brakedCause})`
          : (lastRedeemMeta?.status ?? "success");
      redeemResult = { txHash: first.txHash, status, paid: first.paid };
      say("[redeem]");
      say(`  tx hash:          ${redeemResult.txHash}`);
      say(`  status:           ${redeemResult.status}`);
      say(`  paid amount:      ${redeemResult.paid} (${usd(redeemResult.paid)})`);
    } else {
      say("[redeem] skipped (pass --redeem to send 1 transaction on chain; nothing sent)");
    }

    return {
      chainId: dep.chainId,
      treasury: dep.treasury,
      asset: dep.asset,
      agent: agentAccount.address,
      vendor: payTo,
      relayer: relayerAccount.address,
      models: modelIds,
      selectedModel,
      price402,
      signedCumulative,
      checkedAvailable,
      upstreamStatus,
      responseModel,
      answerPreview,
      ...(redeemResult ? { redeem: redeemResult } : {}),
    };
  } finally {
    if (proxyServer) {
      proxyServer.closeAllConnections();
      await new Promise<void>((done) => proxyServer!.close(() => done()));
    }
    if (stubUpstream) {
      await stubUpstream.close();
    }
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const flag = (name: string) => argv.includes(name);
  const opt = (name: string): string | undefined => {
    const idx = argv.indexOf(name);
    return idx >= 0 ? argv[idx + 1] : undefined;
  };

  const envDir = opt("--env-dir");
  const deploymentPath = opt("--deployment");
  const model = opt("--model");
  const dryRun = flag("--dry-run");
  const redeem = flag("--redeem");

  const scrub = createScrubber(mergeEnv(process.env, envDir));
  try {
    await runRealRound({ env: process.env, envDir, deploymentPath, model, dryRun, redeem });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`STOP: ${scrub(msg)}`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  void main();
}
