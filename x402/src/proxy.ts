import type { IncomingMessage, ServerResponse } from "node:http";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { decodeHeader, encodeHeader, responseDigest, runInChannel } from "./receipt.ts";
import type { PaymentPayload, PaymentRequired, Receipt } from "./receipt.ts";
import { applyPayment, buildPaymentRequired, newChannel, shouldRedeem, verifyPayment } from "./vendor.ts";
import type { ChannelState, VendorDeps } from "./vendor.ts";

export type ProxyDeps = VendorDeps & {
  readBrakeCause?: (agent: Address) => number | bigint | Promise<number | bigint>;
  redeem: (receipt: Receipt, signature: Hex) => Promise<Hex>;
};

export type VendorProxyOptions = {
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  price: bigint;
  chainId: number;
  treasury: Address;
  asset: Address;
  payTo: Address;
  description?: string;
  thresholds: { maxUnredeemed: bigint; maxAgeSeconds: number };
  deps: ProxyDeps;
  fetch?: typeof fetch;
  channels?: Map<string, ChannelState>;
  maxBodyBytes?: number;
  upstreamTimeoutMs?: number;
};

export type RedeemOutcome = {
  agent: Address;
  cumulative: bigint;
  paid: bigint;
  txHash?: Hex;
  error?: string;
};

export type VendorProxy = {
  handler(req: IncomingMessage, res: ServerResponse): Promise<void>;
  channels: Map<string, ChannelState>;
  redeemDue(): Promise<RedeemOutcome[]>;
};

export type ProxyConfig = {
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  price: bigint;
  chainId: number;
  treasury: Address;
  asset: Address;
  vendorPrivateKey: Hex;
  payTo: Address;
  rpcUrl: string;
  host: string;
  port: number;
  thresholds: { maxUnredeemed: bigint; maxAgeSeconds: number };
  pollSeconds: number;
};

const DEFAULT_MAX_BODY_BYTES = 1_048_576;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 60_000;
const CHAT_COMPLETIONS_PATH = "/v1/chat/completions";

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function sendPaymentRequired(res: ServerResponse, required: PaymentRequired, error: string): void {
  const body = { ...required, error };
  sendJson(res, 402, body, { "PAYMENT-REQUIRED": encodeHeader(body) });
}

async function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  let exceeded = false;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      exceeded = true;
      chunks.length = 0;
      if (total > maxBytes + 65_536) {
        req.resume();
        break;
      }
      continue;
    }
    chunks.push(buf);
  }
  return exceeded ? null : Buffer.concat(chunks, total);
}

export function createVendorProxy(o: VendorProxyOptions): VendorProxy {
  const channels = o.channels ?? new Map<string, ChannelState>();
  const fetchImpl = o.fetch ?? fetch;
  const maxBodyBytes = o.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const upstreamTimeoutMs = o.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const description = o.description ?? "OpenAI-compatible chat completions";
  const upstreamUrl = `${o.upstreamBaseUrl.replace(/\/+$/, "")}/chat/completions`;
  const pending = new Map<string, Promise<void>>();
  const backoffUntil = new Map<string, number>();
  let inFlightRedeem: Promise<RedeemOutcome[]> | undefined;

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const target = req.url ?? "/";
      const url = target.startsWith("/") ? `http://${req.headers.host ?? "localhost"}${target}` : target;
      const { pathname } = new URL(url, "http://localhost");
      if (pathname !== CHAT_COMPLETIONS_PATH) {
        req.resume();
        sendJson(res, 404, { error: { type: "not_found", message: "Not found" } });
        return;
      }
      const method = (req.method ?? "GET").toUpperCase();
      if (method !== "POST") {
        req.resume();
        sendJson(res, 405, { error: { type: "method_not_allowed", message: "Method not allowed" } }, { Allow: "POST" });
        return;
      }

      const rawBody = await readRequestBody(req, maxBodyBytes);
      if (rawBody === null) {
        sendJson(res, 413, { error: { type: "payload_too_large", message: "Request body exceeds maxBodyBytes" } });
        return;
      }

      const required = buildPaymentRequired({
        url,
        description,
        chainId: o.chainId,
        treasury: o.treasury,
        asset: o.asset,
        payTo: o.payTo,
        amount: o.price,
      });

      const sigHeader = req.headers["payment-signature"];
      if (!sigHeader) {
        sendPaymentRequired(res, required, "PAYMENT-SIGNATURE header is required");
        return;
      }
      let payment: PaymentPayload;
      try {
        if (typeof sigHeader !== "string") throw new Error("Expected a single PAYMENT-SIGNATURE header");
        payment = decodeHeader<PaymentPayload>(sigHeader);
        if (!payment || typeof payment !== "object") throw new Error("Invalid payment payload");
      } catch {
        sendPaymentRequired(res, required, "invalid_signature");
        return;
      }

      const agent = payment?.payload?.receipt?.agent;
      const key = typeof agent === "string" ? agent.toLowerCase() : "";
      const requirements = required.accepts[0];

      await runInChannel(pending, key, async () => {
        const channel = channels.get(key) ?? newChannel();
        const verification = await verifyPayment(payment, requirements, channel, o.deps, "POST", url);
        if (!verification.isValid) {
          let reason: string = verification.invalidReason;
          if (reason === "insufficient_available" && o.deps.readBrakeCause) {
            const cause = await o.deps.readBrakeCause(payment.payload.receipt.agent);
            if (BigInt(cause) !== 0n) {
              reason = "agent_braked";
            }
          }
          sendPaymentRequired(res, required, reason);
          return;
        }

        let upstreamRes: Response;
        let upstreamBytes: Uint8Array;
        let upstreamStatus: number | null = null;
        try {
          upstreamRes = await fetchImpl(upstreamUrl, {
            method: "POST",
            headers: {
              authorization: `Bearer ${o.upstreamApiKey}`,
              "content-type": "application/json",
            },
            body: new Uint8Array(rawBody),
            signal: AbortSignal.timeout(upstreamTimeoutMs),
          });
          upstreamStatus = upstreamRes.status;
          if (upstreamRes.status < 200 || upstreamRes.status >= 300) {
            void upstreamRes.body?.cancel().catch(() => {});
            throw new Error("Upstream non-2xx");
          }
          upstreamBytes = new Uint8Array(await upstreamRes.arrayBuffer());
        } catch {
          const paymentResponse = encodeHeader({
            success: false,
            errorReason: "upstream_error",
            transaction: "",
            network: requirements.network,
            payer: verification.payer,
          });
          const message =
            upstreamStatus !== null ? `Upstream returned HTTP ${upstreamStatus}` : "Upstream request failed";
          sendJson(
            res,
            502,
            { error: { type: "upstream_error", message, upstreamStatus } },
            { "PAYMENT-RESPONSE": paymentResponse },
          );
          return;
        }

        const servedAt = (o.deps.now ?? Date.now)();
        applyPayment(channel, payment, servedAt);
        channel.lastResponseDigest = responseDigest(upstreamBytes);
        channels.set(key, channel);

        const paymentResponse = encodeHeader({
          success: true,
          transaction: "",
          network: requirements.network,
          payer: verification.payer,
          extra: {
            chargedAmount: requirements.amount,
            cumulative: payment.payload.receipt.cumulative,
          },
        });
        const contentType = upstreamRes.headers.get("content-type") ?? "application/json; charset=utf-8";
        const bodyless = upstreamRes.status === 204 || upstreamRes.status === 205 || upstreamRes.status === 304;
        res.writeHead(upstreamRes.status, {
          "Content-Type": contentType,
          "PAYMENT-RESPONSE": paymentResponse,
        });
        res.end(bodyless ? undefined : Buffer.from(upstreamBytes));
      });
    } catch {
      if (res.headersSent) {
        res.destroy();
      } else {
        res.writeHead(500);
        res.end();
      }
    }
  }

  async function runRedeemPass(): Promise<RedeemOutcome[]> {
    const outcomes: RedeemOutcome[] = [];
    for (const [key, channel] of channels.entries()) {
      const snapshot = channel.latest;
      if (!snapshot) continue;
      const now = (o.deps.now ?? Date.now)();
      const until = backoffUntil.get(key);
      if (until !== undefined && now < until) continue;

      let before: bigint;
      try {
        before = await o.deps.readPaid(snapshot.receipt.agent, snapshot.receipt.vendor);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        outcomes.push({ agent: snapshot.receipt.agent, cumulative: snapshot.receipt.cumulative, paid: 0n, error: message });
        backoffUntil.set(key, now + o.thresholds.maxAgeSeconds * 1000);
        continue;
      }

      if (
        !shouldRedeem(channel, {
          paidOnchain: before,
          maxUnredeemed: o.thresholds.maxUnredeemed,
          maxAgeSeconds: o.thresholds.maxAgeSeconds,
          now,
        })
      ) {
        continue;
      }

      const target = channel.latest ?? snapshot;
      let txHash: Hex | undefined;
      try {
        txHash = await o.deps.redeem(target.receipt, target.signature);
        const after = await o.deps.readPaid(target.receipt.agent, target.receipt.vendor);
        const paid = after > before ? after - before : 0n;
        outcomes.push({
          agent: target.receipt.agent,
          cumulative: target.receipt.cumulative,
          paid,
          txHash,
        });
        const settledAt = (o.deps.now ?? Date.now)();
        if (after >= target.receipt.cumulative) {
          backoffUntil.delete(key);
          channel.firstUnredeemedAt = channel.lastCumulative > after ? settledAt : undefined;
        } else {
          backoffUntil.set(key, settledAt + o.thresholds.maxAgeSeconds * 1000);
        }
      } catch (err) {
        const failedAt = (o.deps.now ?? Date.now)();
        const message = err instanceof Error ? err.message : String(err);
        outcomes.push({
          agent: target.receipt.agent,
          cumulative: target.receipt.cumulative,
          paid: 0n,
          ...(txHash ? { txHash } : {}),
          error: message,
        });
        backoffUntil.set(key, failedAt + o.thresholds.maxAgeSeconds * 1000);
      }
    }
    return outcomes;
  }

  function redeemDue(): Promise<RedeemOutcome[]> {
    if (inFlightRedeem) return inFlightRedeem;
    inFlightRedeem = runRedeemPass().finally(() => {
      inFlightRedeem = undefined;
    });
    return inFlightRedeem;
  }

  return { handler, channels, redeemDue };
}

function isHttpUrl(value: string, allowWs = false): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return true;
    return allowWs && (parsed.protocol === "ws:" || parsed.protocol === "wss:");
  } catch {
    return false;
  }
}

function isNonZeroAddress(value: string): value is Address {
  return /^0x[0-9a-fA-F]{40}$/.test(value) && BigInt(value) !== 0n;
}

function parsePositiveSafeInt(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value)) return null;
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : null;
}

export function readProxyConfig(env: Record<string, string | undefined>): ProxyConfig {
  const missing: string[] = [];
  const invalid: string[] = [];

  const upstreamBaseUrlRaw = env.PROXY_UPSTREAM_BASE_URL?.trim();
  if (!upstreamBaseUrlRaw) missing.push("PROXY_UPSTREAM_BASE_URL");
  else if (!isHttpUrl(upstreamBaseUrlRaw, false)) invalid.push("PROXY_UPSTREAM_BASE_URL");

  const upstreamApiKeyRaw = env.PROXY_UPSTREAM_API_KEY?.trim();
  if (!upstreamApiKeyRaw) missing.push("PROXY_UPSTREAM_API_KEY");

  let price = 0n;
  const priceRaw = env.PROXY_PRICE?.trim();
  if (!priceRaw) {
    missing.push("PROXY_PRICE");
  } else if (!/^[1-9]\d*$/.test(priceRaw)) {
    invalid.push("PROXY_PRICE");
  } else {
    price = BigInt(priceRaw);
  }

  let vendorPrivateKey = "0x" as Hex;
  let payTo = "0x0000000000000000000000000000000000000000" as Address;
  const pkRaw = env.PROXY_VENDOR_PRIVATE_KEY?.trim();
  if (!pkRaw) {
    missing.push("PROXY_VENDOR_PRIVATE_KEY");
  } else if (!/^0x[0-9a-fA-F]{64}$/.test(pkRaw)) {
    invalid.push("PROXY_VENDOR_PRIVATE_KEY");
  } else {
    try {
      payTo = privateKeyToAccount(pkRaw as Hex).address;
      vendorPrivateKey = pkRaw as Hex;
    } catch {
      invalid.push("PROXY_VENDOR_PRIVATE_KEY");
    }
  }

  let treasury = "0x0000000000000000000000000000000000000000" as Address;
  const treasuryRaw = env.FLOAT402_TREASURY?.trim();
  if (!treasuryRaw) missing.push("FLOAT402_TREASURY");
  else if (!isNonZeroAddress(treasuryRaw)) invalid.push("FLOAT402_TREASURY");
  else treasury = treasuryRaw;

  let asset = "0x0000000000000000000000000000000000000000" as Address;
  const assetRaw = env.FLOAT402_ASSET?.trim();
  if (!assetRaw) missing.push("FLOAT402_ASSET");
  else if (!isNonZeroAddress(assetRaw)) invalid.push("FLOAT402_ASSET");
  else asset = assetRaw;

  const rpcUrlRaw = env.RPC_URL?.trim();
  if (!rpcUrlRaw) missing.push("RPC_URL");
  else if (!isHttpUrl(rpcUrlRaw, true)) invalid.push("RPC_URL");

  let chainId = 43113;
  const chainIdRaw = env.FLOAT402_CHAIN_ID?.trim();
  if (chainIdRaw !== undefined && chainIdRaw !== "") {
    const parsed = parsePositiveSafeInt(chainIdRaw);
    if (parsed === null) invalid.push("FLOAT402_CHAIN_ID");
    else chainId = parsed;
  }

  const hostRaw = env.PROXY_HOST?.trim();
  const host = hostRaw && hostRaw.length > 0 ? hostRaw : "127.0.0.1";

  let port = 8402;
  const portRaw = env.PROXY_PORT?.trim();
  if (portRaw !== undefined && portRaw !== "") {
    const parsed = parsePositiveSafeInt(portRaw);
    if (parsed === null || parsed > 65_535) invalid.push("PROXY_PORT");
    else port = parsed;
  }

  let redeemEvery = 10n;
  const redeemEveryRaw = env.PROXY_REDEEM_EVERY?.trim();
  if (redeemEveryRaw !== undefined && redeemEveryRaw !== "") {
    if (!/^[1-9]\d*$/.test(redeemEveryRaw)) invalid.push("PROXY_REDEEM_EVERY");
    else redeemEvery = BigInt(redeemEveryRaw);
  }

  let maxAgeSeconds = 600;
  const maxAgeRaw = env.PROXY_REDEEM_MAX_AGE_SECONDS?.trim();
  if (maxAgeRaw !== undefined && maxAgeRaw !== "") {
    const parsed = parsePositiveSafeInt(maxAgeRaw);
    if (parsed === null) invalid.push("PROXY_REDEEM_MAX_AGE_SECONDS");
    else maxAgeSeconds = parsed;
  }

  let pollSeconds = 5;
  const pollRaw = env.PROXY_REDEEM_POLL_SECONDS?.trim();
  if (pollRaw !== undefined && pollRaw !== "") {
    const parsed = parsePositiveSafeInt(pollRaw);
    if (parsed === null) invalid.push("PROXY_REDEEM_POLL_SECONDS");
    else pollSeconds = parsed;
  }

  if (missing.length > 0 || invalid.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing: ${missing.join(", ")}`);
    if (invalid.length > 0) parts.push(`invalid: ${invalid.join(", ")}`);
    throw new Error(`Invalid vendor proxy configuration (${parts.join("; ")})`);
  }

  return {
    upstreamBaseUrl: upstreamBaseUrlRaw as string,
    upstreamApiKey: upstreamApiKeyRaw as string,
    price,
    chainId,
    treasury,
    asset,
    vendorPrivateKey,
    payTo,
    rpcUrl: rpcUrlRaw as string,
    host,
    port,
    thresholds: {
      maxUnredeemed: redeemEvery * price,
      maxAgeSeconds,
    },
    pollSeconds,
  };
}
