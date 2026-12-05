import type { IncomingMessage, ServerResponse } from "node:http";
import { zeroHash } from "viem";
import type { Address, Hex } from "viem";
import {
  decodeHeader,
  encodeHeader,
  FLOAT402_SCHEME,
  MAX_RESERVATION_TTL_SECONDS,
  nextRequestHash,
  parseAmount,
  parseReceipt,
  parseReservation,
  recoverReceiptSigner,
  recoverReservationSigner,
  requestDigest,
  RESERVATION_MIN_LIFE_SECONDS,
  responseDigest,
  runInChannel,
} from "./receipt.ts";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, Receipt, Reservation } from "./receipt.ts";

/** F-27: a vendor that serves only inside an on-chain hold (IFloat402Reservation) asks for `amount` for `ttlSeconds`. */
export type ReservationPolicy = { amount: bigint; ttlSeconds: number };

export type PaymentRequiredOptions = {
  url: string;
  description: string;
  chainId: number;
  treasury: Address;
  asset: Address;
  payTo: Address;
  amount: bigint;
  reservation?: ReservationPolicy;
};

export function buildPaymentRequired(options: PaymentRequiredOptions): PaymentRequired {
  const { url, description, chainId, treasury, asset, payTo, amount, reservation } = options;
  return {
    x402Version: 2,
    resource: { url, description },
    accepts: [{
      scheme: FLOAT402_SCHEME,
      network: `eip155:${chainId}`,
      amount: amount.toString(),
      asset,
      payTo,
      maxTimeoutSeconds: 300,
      extra: {
        treasury,
        name: "Float402",
        version: "1",
        receiptTtlSeconds: 86400,
        ...(reservation ? { reservation: { amount: reservation.amount.toString(), ttlSeconds: reservation.ttlSeconds } } : {}),
      },
    }],
  };
}

export type ReservationCheck =
  | { ok: true; reservation: Reservation; signature: Hex }
  | { ok: false; reason: "reservation_required" | "invalid_reservation" };

/**
 * F-27: off-chain check of the reservation sent with an already verified payment, before the vendor spends gas on
 * reserve(): signed by the receipt's agent for this vendor and treasury, at least the amount asked for, nonzero, and an
 * expiry the treasury accepts (now + RESERVATION_MIN_LIFE_SECONDS .. now + MAX_RESERVATION_TTL_SECONDS).
 */
export async function checkReservation(
  payment: PaymentPayload,
  requirements: PaymentRequirements,
  policy: ReservationPolicy,
  nowMs: number,
): Promise<ReservationCheck> {
  const attached = payment.payload?.reservation;
  if (!attached) return { ok: false, reason: "reservation_required" };
  const chainId = Number(/^eip155:([1-9]\d*)$/.exec(requirements.network)?.[1]);
  try {
    const reservation = parseReservation(attached.reservation);
    const agent = payment.payload.receipt.agent;
    if (typeof agent !== "string" || reservation.agent.toLowerCase() !== agent.toLowerCase()) throw new Error("agent");
    if (reservation.vendor.toLowerCase() !== requirements.payTo.toLowerCase()) throw new Error("vendor");
    if (reservation.amount === 0n || reservation.amount < policy.amount) throw new Error("amount");
    const nowSeconds = BigInt(Math.floor(nowMs / 1000));
    if (
      reservation.expiry < nowSeconds + BigInt(RESERVATION_MIN_LIFE_SECONDS) ||
      reservation.expiry > nowSeconds + BigInt(MAX_RESERVATION_TTL_SECONDS)
    ) {
      throw new Error("expiry");
    }
    const signer = await recoverReservationSigner(reservation, chainId, requirements.extra.treasury, attached.signature);
    if (signer.toLowerCase() !== reservation.agent.toLowerCase()) throw new Error("signature");
    return { ok: true, reservation, signature: attached.signature };
  } catch {
    return { ok: false, reason: "invalid_reservation" };
  }
}

export type ChannelState = {
  lastCumulative: bigint;
  lastRequestHash: Hex;
  lastResponseDigest: Hex;
  latest?: { receipt: Receipt; signature: Hex };
  firstUnredeemedAt?: number;
};

export function newChannel(): ChannelState {
  return {
    lastCumulative: 0n,
    lastRequestHash: zeroHash,
    lastResponseDigest: zeroHash,
    latest: undefined,
    firstUnredeemedAt: undefined,
  };
}

export type VendorDeps = {
  readAvailable: (agent: Address, vendor: Address) => bigint | Promise<bigint>;
  readPaid: (agent: Address, vendor: Address) => bigint | Promise<bigint>;
  now?: () => number;
};

export type InvalidReason =
  | "invalid_scheme"
  | "invalid_network"
  | "invalid_pay_to"
  | "invalid_signature"
  | "invalid_cumulative"
  | "invalid_request_hash"
  | "receipt_expiring"
  | "insufficient_available";

export type VerificationResult = { isValid: true; payer: Address } | { isValid: false; invalidReason: InvalidReason };

export async function verifyPayment(
  payment: PaymentPayload,
  requirements: PaymentRequirements,
  channel: ChannelState,
  deps: VendorDeps,
  method: string,
  url: string,
): Promise<VerificationResult> {
  if (payment?.x402Version !== 2 || payment.accepted?.scheme !== FLOAT402_SCHEME || requirements.scheme !== FLOAT402_SCHEME) {
    return { isValid: false, invalidReason: "invalid_scheme" };
  }
  const chainId = Number(/^eip155:([1-9]\d*)$/.exec(requirements.network)?.[1]);
  if (payment.accepted.network !== requirements.network || !Number.isSafeInteger(chainId)) {
    return { isValid: false, invalidReason: "invalid_network" };
  }
  const wire = payment.payload?.receipt;
  if (typeof wire?.vendor !== "string" || wire.vendor.toLowerCase() !== requirements.payTo.toLowerCase()) {
    return { isValid: false, invalidReason: "invalid_pay_to" };
  }

  let receipt: Receipt;
  let payer: Address;
  try {
    receipt = parseReceipt(wire);
    payer = await recoverReceiptSigner(receipt, chainId, requirements.extra.treasury, payment.payload.signature);
    if (payer.toLowerCase() !== receipt.agent.toLowerCase()) {
      return { isValid: false, invalidReason: "invalid_signature" };
    }
  } catch {
    return { isValid: false, invalidReason: "invalid_signature" };
  }

  if (receipt.cumulative !== channel.lastCumulative + parseAmount(requirements.amount)) {
    return { isValid: false, invalidReason: "invalid_cumulative" };
  }
  const expectedHash = nextRequestHash(channel.lastRequestHash, requestDigest(method, url), channel.lastResponseDigest);
  if (receipt.requestHash.toLowerCase() !== expectedHash) {
    return { isValid: false, invalidReason: "invalid_request_hash" };
  }
  const nowSeconds = BigInt(Math.floor((deps.now ?? Date.now)() / 1000));
  if (receipt.deadline - nowSeconds < BigInt(requirements.maxTimeoutSeconds)) {
    return { isValid: false, invalidReason: "receipt_expiring" };
  }
  const paid = await deps.readPaid(receipt.agent, receipt.vendor);
  const available = await deps.readAvailable(receipt.agent, receipt.vendor);
  if (receipt.cumulative - paid > available) {
    return { isValid: false, invalidReason: "insufficient_available" };
  }
  return { isValid: true, payer };
}

export function applyPayment(channel: ChannelState, payment: PaymentPayload, nowMs: number): void {
  const receipt = parseReceipt(payment.payload.receipt);
  channel.lastCumulative = receipt.cumulative;
  channel.lastRequestHash = receipt.requestHash;
  channel.latest = { receipt, signature: payment.payload.signature };
  channel.firstUnredeemedAt ??= nowMs;
}

export type RedeemThresholds = {
  paidOnchain: bigint;
  maxUnredeemed: bigint;
  maxAgeSeconds: number;
  now: number;
};

export function shouldRedeem(channel: ChannelState, thresholds: RedeemThresholds): boolean {
  const { paidOnchain, maxUnredeemed, maxAgeSeconds, now } = thresholds;
  const unredeemed = channel.lastCumulative - paidOnchain;
  if (unredeemed <= 0n) return false;
  return unredeemed >= maxUnredeemed ||
    (channel.firstUnredeemedAt !== undefined && now - channel.firstUnredeemedAt >= maxAgeSeconds * 1000);
}

export type HandlerOptions = {
  paymentRequired: (url: string) => PaymentRequired;
  deps: VendorDeps;
  channels: Map<string, ChannelState>;
  serve: (req: IncomingMessage) => VendorResponse | Promise<VendorResponse>;
};

type VendorResponse = { status: number; body: string | Uint8Array };

function sendPaymentRequired(res: ServerResponse, required: PaymentRequired, error: string): void {
  const body = { ...required, error };
  res.writeHead(402, {
    "Content-Type": "application/json; charset=utf-8",
    "PAYMENT-REQUIRED": encodeHeader(body),
  });
  res.end(JSON.stringify(body));
}

export function createFloat402Handler({ paymentRequired, deps, channels, serve }: HandlerOptions) {
  const pending = new Map<string, Promise<void>>();
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const target = req.url ?? "/";
      const url = target.startsWith("/") ? `http://${req.headers.host ?? "localhost"}${target}` : target;
      const required = paymentRequired(url);
      const header = req.headers["payment-signature"];
      if (!header) {
        sendPaymentRequired(res, required, "PAYMENT-SIGNATURE header is required");
        return;
      }
      let payment: PaymentPayload;
      try {
        if (typeof header !== "string") throw new Error("Expected a single PAYMENT-SIGNATURE header");
        payment = decodeHeader<PaymentPayload>(header);
      } catch {
        sendPaymentRequired(res, required, "invalid_signature");
        return;
      }

      const agent = payment?.payload?.receipt?.agent;
      const key = typeof agent === "string" ? agent.toLowerCase() : "";
      const method = req.method ?? "GET";
      const requirements = required.accepts[0];
      await runInChannel(pending, key, async () => {
        const channel = channels.get(key) ?? newChannel();
        const result = await verifyPayment(payment, requirements, channel, deps, method, url);
        if (!result.isValid) {
          sendPaymentRequired(res, required, result.invalidReason);
          return;
        }

        const { status, body } = await serve(req);
        const bodyless = method === "HEAD" || status === 204 || status === 205 || status === 304;
        const digest = responseDigest(bodyless ? "" : body);
        const servedAt = (deps.now ?? Date.now)();
        const responseHeader = encodeHeader({
          success: true,
          transaction: "",
          network: requirements.network,
          payer: result.payer,
          extra: { chargedAmount: requirements.amount, cumulative: payment.payload.receipt.cumulative },
        });
        res.writeHead(status, { "PAYMENT-RESPONSE": responseHeader });
        applyPayment(channel, payment, servedAt);
        channel.lastResponseDigest = digest;
        channels.set(key, channel);
        res.end(bodyless ? undefined : body);
      });
    } catch {
      if (res.headersSent) {
        res.destroy();
      } else {
        res.writeHead(500);
        res.end();
      }
    }
  };
}
