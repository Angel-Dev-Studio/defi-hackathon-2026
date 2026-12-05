import type { IncomingMessage, ServerResponse } from "node:http";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  decodeHeader,
  encodeHeader,
  MAX_RESERVATION_TTL_SECONDS,
  MIN_RESERVATION_TTL_SECONDS,
  RESERVATION_MIN_LIFE_SECONDS,
  responseDigest,
  runInChannel,
} from "./receipt.ts";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, Receipt, Reservation } from "./receipt.ts";
import { applyPayment, buildPaymentRequired, checkReservation, newChannel, shouldRedeem, verifyPayment } from "./vendor.ts";
import type { ChannelState, ReservationPolicy, VendorDeps } from "./vendor.ts";

/** IFloat402Reservation.Hold as the proxy needs it: amount = remainder; live while amount > 0 and now <= expiry. */
export type HoldView = { amount: bigint; expiry: bigint };

export type ProxyDeps = VendorDeps & {
  readBrakeCause?: (agent: Address) => number | bigint | Promise<number | bigint>;
  redeem: (receipt: Receipt, signature: Hex) => Promise<Hex>;
  /** F-27, required with `reservation`: treasury.reservation(agent, vendor). */
  readReservation?: (agent: Address, vendor: Address) => HoldView | Promise<HoldView>;
  /** F-27, required with `reservation`: sends treasury.reserve(r, sig); resolves with the hash once it is mined successfully. */
  reserve?: (reservation: Reservation, signature: Hex) => Promise<Hex>;
  /** F-27, required with `reservation`: sends treasury.release(agent, vendor) from the vendor; resolves once mined. */
  release?: (agent: Address, vendor: Address) => Promise<Hex>;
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
  /**
   * F-27 session reservation: the 402 asks for a hold of `amount` for `ttlSeconds`; before serving an agent that has no
   * live hold for this vendor, the proxy submits the agent's signed reservation on chain (reserve) and serves only after
   * it is mined. Unset = today's flow (no reservation, nothing changes).
   */
  reservation?: ReservationPolicy;
};

export type RedeemOutcome = {
  agent: Address;
  cumulative: bigint;
  paid: bigint;
  txHash?: Hex;
  error?: string;
};

/** F-27: what ending a session did: the last receipts redeemed (from the hold first), then the rest released. */
export type SessionEnd = {
  agent: Address;
  redeem?: RedeemOutcome;
  released: bigint;
  releaseTx?: Hex;
  error?: string;
};

export type VendorProxy = {
  handler(req: IncomingMessage, res: ServerResponse): Promise<void>;
  channels: Map<string, ChannelState>;
  redeemDue(): Promise<RedeemOutcome[]>;
  /** F-27: redeem what this agent still owes (drawn from its hold first), then release the unused rest of the hold. */
  endSession(agent: Address): Promise<SessionEnd>;
  /** F-27: endSession for every hold this proxy placed whose expiry has passed. */
  endExpiredSessions(): Promise<SessionEnd[]>;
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
  /** F-27: set when PROXY_RESERVATION_AMOUNT is set. */
  reservation?: ReservationPolicy;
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
  const now = () => (o.deps.now ?? Date.now)();
  const policy = o.reservation;
  if (policy) {
    if (policy.amount <= 0n) throw new Error("reservation.amount must be positive");
    if (
      !Number.isSafeInteger(policy.ttlSeconds) ||
      policy.ttlSeconds < MIN_RESERVATION_TTL_SECONDS ||
      policy.ttlSeconds > MAX_RESERVATION_TTL_SECONDS
    ) {
      throw new Error(`reservation.ttlSeconds must be ${MIN_RESERVATION_TTL_SECONDS}..${MAX_RESERVATION_TTL_SECONDS}`);
    }
    if (!o.deps.readReservation || !o.deps.reserve || !o.deps.release) {
      throw new Error("a reservation policy needs deps.readReservation, deps.reserve and deps.release");
    }
  }
  /** F-27: holds this proxy placed (or found live), per agent key, until the session ends. */
  const holds = new Map<string, { agent: Address; expiry: bigint }>();
  // chain writes (redeem passes, session ends) one at a time: never two transactions for the same receipt
  let chainWork: Promise<unknown> = Promise.resolve();
  function serialized<T>(work: () => Promise<T>): Promise<T> {
    const result = chainWork.then(work);
    chainWork = result.catch(() => {});
    return result;
  }

  /**
   * F-27: an agent without a live hold for this vendor must send a valid signed reservation; the proxy submits it and
   * waits for it to be mined BEFORE the upstream runs. A live hold (this proxy's or one found on chain) is used as is.
   */
  async function ensureHold(
    payment: PaymentPayload,
    requirements: PaymentRequirements,
    key: string,
  ): Promise<{ ok: true; txHash?: Hex } | { ok: false; reason: string }> {
    const agent = payment.payload.receipt.agent;
    const nowMs = now();
    const hold = await o.deps.readReservation!(agent, o.payTo);
    if (hold.amount > 0n && hold.expiry >= BigInt(Math.floor(nowMs / 1000))) {
      if (!holds.has(key)) holds.set(key, { agent, expiry: hold.expiry });
      return { ok: true };
    }
    const check = await checkReservation(payment, requirements, policy!, nowMs);
    if (!check.ok) return check;
    try {
      const txHash = await o.deps.reserve!(check.reservation, check.signature);
      holds.set(key, { agent, expiry: check.reservation.expiry });
      return { ok: true, txHash };
    } catch {
      return { ok: false, reason: "reservation_failed" };
    }
  }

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
        ...(policy ? { reservation: policy } : {}),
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

        let reserveTx: Hex | undefined;
        if (policy) {
          const held = await ensureHold(payment, requirements, key);
          if (!held.ok) {
            sendPaymentRequired(res, required, held.reason);
            return;
          }
          reserveTx = held.txHash;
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
            ...(reserveTx ? { reservationTransaction: reserveTx } : {}),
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
      const nowMs = now();
      const until = backoffUntil.get(key);
      if (until !== undefined && nowMs < until) continue;

      let before: bigint;
      try {
        before = await o.deps.readPaid(snapshot.receipt.agent, snapshot.receipt.vendor);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        outcomes.push({ agent: snapshot.receipt.agent, cumulative: snapshot.receipt.cumulative, paid: 0n, error: message });
        backoffUntil.set(key, nowMs + o.thresholds.maxAgeSeconds * 1000);
        continue;
      }

      // F-27: a hold this proxy placed is drawn only by a redeem BEFORE its expiry; redeem in time whatever the thresholds
      const hold = holds.get(key);
      const holdDue =
        hold !== undefined &&
        channel.lastCumulative > before &&
        nowMs >= Number(hold.expiry - BigInt(RESERVATION_MIN_LIFE_SECONDS)) * 1000;
      if (
        !holdDue &&
        !shouldRedeem(channel, {
          paidOnchain: before,
          maxUnredeemed: o.thresholds.maxUnredeemed,
          maxAgeSeconds: o.thresholds.maxAgeSeconds,
          now: nowMs,
        })
      ) {
        continue;
      }

      outcomes.push(await redeemLatest(key, channel, channel.latest ?? snapshot, before));
    }
    return outcomes;
  }

  async function redeemLatest(
    key: string,
    channel: ChannelState,
    target: NonNullable<ChannelState["latest"]>,
    before: bigint,
  ): Promise<RedeemOutcome> {
    let txHash: Hex | undefined;
    try {
      txHash = await o.deps.redeem(target.receipt, target.signature);
      const after = await o.deps.readPaid(target.receipt.agent, target.receipt.vendor);
      const paid = after > before ? after - before : 0n;
      const settledAt = now();
      if (after >= target.receipt.cumulative) {
        backoffUntil.delete(key);
        channel.firstUnredeemedAt = channel.lastCumulative > after ? settledAt : undefined;
      } else {
        backoffUntil.set(key, settledAt + o.thresholds.maxAgeSeconds * 1000);
      }
      return { agent: target.receipt.agent, cumulative: target.receipt.cumulative, paid, txHash };
    } catch (err) {
      const failedAt = now();
      const message = err instanceof Error ? err.message : String(err);
      backoffUntil.set(key, failedAt + o.thresholds.maxAgeSeconds * 1000);
      return {
        agent: target.receipt.agent,
        cumulative: target.receipt.cumulative,
        paid: 0n,
        ...(txHash ? { txHash } : {}),
        error: message,
      };
    }
  }

  function redeemDue(): Promise<RedeemOutcome[]> {
    if (inFlightRedeem) return inFlightRedeem;
    inFlightRedeem = serialized(runRedeemPass).finally(() => {
      inFlightRedeem = undefined;
    });
    return inFlightRedeem;
  }

  /** F-27: redeem what the agent still owes this vendor (the hold pays first), then release the unused rest. */
  async function closeSession(key: string, agent: Address): Promise<SessionEnd> {
    const out: SessionEnd = { agent, released: 0n };
    try {
      const channel = channels.get(key);
      const latest = channel?.latest;
      if (channel && latest) {
        const before = await o.deps.readPaid(latest.receipt.agent, latest.receipt.vendor);
        if (latest.receipt.cumulative > before) {
          out.redeem = await redeemLatest(key, channel, latest, before);
          if (out.redeem.error) {
            out.error = out.redeem.error;
            return out; // keep the hold: what was served must be paid first
          }
        }
      }
      if (o.deps.readReservation && o.deps.release) {
        const { amount } = await o.deps.readReservation(agent, o.payTo);
        if (amount > 0n) {
          out.releaseTx = await o.deps.release(agent, o.payTo);
          out.released = amount;
        }
      }
      holds.delete(key);
    } catch (err) {
      out.error = err instanceof Error ? err.message : String(err);
    }
    return out;
  }

  function endSession(agent: Address): Promise<SessionEnd> {
    return serialized(() => closeSession(agent.toLowerCase(), agent));
  }

  function endExpiredSessions(): Promise<SessionEnd[]> {
    return serialized(async () => {
      const ended: SessionEnd[] = [];
      const nowSeconds = BigInt(Math.floor(now() / 1000));
      for (const [key, hold] of [...holds.entries()]) {
        const until = backoffUntil.get(key);
        if (until !== undefined && now() < until) continue; // a failed redeem waits like in redeemDue
        if (nowSeconds > hold.expiry) ended.push(await closeSession(key, hold.agent));
      }
      return ended;
    });
  }

  return { handler, channels, redeemDue, endSession, endExpiredSessions };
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

  // F-27: optional session reservation (base units); unset = no reservation, today's flow
  let reservation: ReservationPolicy | undefined;
  const reservationRaw = env.PROXY_RESERVATION_AMOUNT?.trim();
  if (reservationRaw !== undefined && reservationRaw !== "") {
    let ttlSeconds = 600;
    const ttlRaw = env.PROXY_RESERVATION_TTL_SECONDS?.trim();
    if (ttlRaw !== undefined && ttlRaw !== "") {
      const parsed = parsePositiveSafeInt(ttlRaw);
      if (parsed === null || parsed < MIN_RESERVATION_TTL_SECONDS || parsed > MAX_RESERVATION_TTL_SECONDS) {
        invalid.push("PROXY_RESERVATION_TTL_SECONDS");
      } else {
        ttlSeconds = parsed;
      }
    }
    if (!/^[1-9]\d*$/.test(reservationRaw)) invalid.push("PROXY_RESERVATION_AMOUNT");
    else reservation = { amount: BigInt(reservationRaw), ttlSeconds };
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
    ...(reservation ? { reservation } : {}),
  };
}
