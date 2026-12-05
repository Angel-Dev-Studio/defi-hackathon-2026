import { zeroHash } from "viem";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  decodeHeader,
  encodeHeader,
  FLOAT402_SCHEME,
  MAX_RESERVATION_TTL_SECONDS,
  MIN_RESERVATION_TTL_SECONDS,
  nextRequestHash,
  parseAmount,
  receiptTypedData,
  requestDigest,
  RESERVATION_MIN_LIFE_SECONDS,
  reservationTypedData,
  responseDigest,
  runInChannel,
  toWireReservation,
} from "./receipt.ts";
import type { PaymentPayload, PaymentRequired, Receipt, Reservation } from "./receipt.ts";

const supportedNetworks = new Map([
  ["eip155:43113", 43113],
  ["eip155:43114", 43114],
]);

type ClientState = {
  cumulative: bigint;
  lastRequestHash: Hex;
  lastResponseDigest: Hex;
};

const initialState: ClientState = {
  cumulative: 0n,
  lastRequestHash: zeroHash,
  lastResponseDigest: zeroHash,
};

export type ClientOptions = {
  privateKey: Hex;
  maxAmountPerRequest: bigint;
  now?: () => number;
  /** Extra chain ids accepted besides Fuji and C-Chain; for a local anvil rehearsal (31337) only. */
  extraChainIds?: number[];
  /**
   * F-27: the largest session reservation this agent signs when a vendor's 402 asks for one (base units). Default 0:
   * a vendor that asks for a reservation is refused like a price above the per-request cap.
   */
  maxReservation?: bigint;
};

/** The agent's latest signed reservation for one vendor, and the vendor cumulative when it was signed. */
type SignedReservation = { reservation: Reservation; signature: Hex; cumulativeAtSign: bigint };

function randomNonce(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
}

export class Float402Client {
  readonly address: Address;
  readonly #account: ReturnType<typeof privateKeyToAccount>;
  readonly #maxAmountPerRequest: bigint;
  readonly #maxReservation: bigint;
  readonly #now: () => number;
  readonly #networks: Map<string, number>;
  readonly #channels = new Map<string, { current: ClientState; previous?: ClientState }>();
  readonly #reservations = new Map<string, SignedReservation>();

  constructor({ privateKey, maxAmountPerRequest, now = Date.now, extraChainIds = [], maxReservation = 0n }: ClientOptions) {
    this.#networks = new Map([...supportedNetworks, ...extraChainIds.map((id): [string, number] => [`eip155:${id}`, id])]);
    this.#account = privateKeyToAccount(privateKey);
    this.address = this.#account.address;
    this.#maxAmountPerRequest = maxAmountPerRequest;
    this.#maxReservation = maxReservation;
    this.#now = now;
  }

  /**
   * F-27: the reservation to send with this payment, or undefined when the vendor did not ask for one. A NEW one is
   * signed only when there is none for this vendor yet, the last one is about to expire, or the receipts signed since
   * it already exceed its amount (the vendor got service for all of it). Otherwise the same signed reservation is sent
   * again: the treasury accepts each nonce once, and the agent's buckets are debited at reserve time and NOT refunded on
   * release, so a vendor must not be able to collect fresh reservations at will.
   */
  async #reservationFor(
    requested: { amount: string; ttlSeconds: number },
    vendorKey: string,
    vendor: Address,
    previousCumulative: bigint,
    newCumulative: bigint,
    chainId: number,
    treasury: Address,
  ): Promise<SignedReservation> {
    const amount = parseAmount(requested.amount, "Invalid reservation amount");
    if (amount === 0n || amount > this.#maxReservation) throw new Error("Reservation amount exceeds the reservation cap");
    const ttl = requested.ttlSeconds;
    if (!Number.isSafeInteger(ttl) || ttl < MIN_RESERVATION_TTL_SECONDS || ttl > MAX_RESERVATION_TTL_SECONDS) {
      throw new Error("Invalid reservation ttl");
    }
    const nowSeconds = BigInt(Math.floor(this.#now() / 1000));
    const last = this.#reservations.get(vendorKey);
    if (
      last &&
      last.reservation.expiry - nowSeconds >= BigInt(RESERVATION_MIN_LIFE_SECONDS) &&
      newCumulative - last.cumulativeAtSign <= last.reservation.amount
    ) {
      return last;
    }
    const reservation: Reservation = { agent: this.address, vendor, amount, expiry: nowSeconds + BigInt(ttl), nonce: randomNonce() };
    const signature = await this.#account.signTypedData(reservationTypedData(reservation, chainId, treasury));
    const signed = { reservation, signature, cumulativeAtSign: previousCumulative };
    this.#reservations.set(vendorKey, signed);
    return signed;
  }

  async pay(paymentRequired: PaymentRequired, method: string, url: string): Promise<PaymentPayload> {
    const accepted = paymentRequired?.accepts?.[0];
    if (paymentRequired?.x402Version !== 2 || accepted?.scheme !== FLOAT402_SCHEME) {
      throw new Error("Unsupported payment scheme or x402 version");
    }
    const chainId = this.#networks.get(accepted.network);
    if (chainId === undefined) throw new Error("Unsupported payment network");
    const amount = parseAmount(accepted.amount, "Invalid payment price");
    if (amount > this.#maxAmountPerRequest) throw new Error("Payment price exceeds the per-request cap");

    const vendor = accepted.payTo.toLowerCase();
    const previous = this.#channels.get(vendor)?.current ?? initialState;
    const receipt: Receipt = {
      agent: this.address,
      vendor: accepted.payTo,
      cumulative: previous.cumulative + amount,
      requestHash: nextRequestHash(previous.lastRequestHash, requestDigest(method, url), previous.lastResponseDigest),
      deadline: BigInt(Math.floor(this.#now() / 1000)) + BigInt(accepted.extra.receiptTtlSeconds),
    };
    const requested = accepted.extra?.reservation;
    const reservation = requested
      ? await this.#reservationFor(requested, vendor, accepted.payTo, previous.cumulative, receipt.cumulative, chainId, accepted.extra.treasury)
      : undefined;
    const signature = await this.#account.signTypedData(receiptTypedData(receipt, chainId, accepted.extra.treasury));
    this.#channels.set(vendor, {
      current: { ...previous, cumulative: receipt.cumulative, lastRequestHash: receipt.requestHash },
      previous,
    });
    return {
      x402Version: 2,
      resource: paymentRequired.resource,
      accepted,
      payload: {
        receipt: { ...receipt, cumulative: receipt.cumulative.toString(), deadline: receipt.deadline.toString() },
        signature,
        ...(reservation
          ? { reservation: { reservation: toWireReservation(reservation.reservation), signature: reservation.signature } }
          : {}),
      },
    };
  }

  /** F-27: the latest reservation this agent signed for `vendor` (undefined if none). */
  reservation(vendor: Address): Reservation | undefined {
    return this.#reservations.get(vendor.toLowerCase())?.reservation;
  }

  onResponse(vendor: Address, body: string | Uint8Array): void {
    const channel = this.#channels.get(vendor.toLowerCase());
    if (channel) channel.current.lastResponseDigest = responseDigest(body);
  }

  cumulative(vendor: Address): bigint {
    return this.#channels.get(vendor.toLowerCase())?.current.cumulative ?? 0n;
  }

  /**
   * Continues the channel with `vendor` from what the treasury already paid (a new process for an agent that was paid
   * before): the request-hash chain restarts from zero, so the vendor side must start at the same cumulative.
   */
  resume(vendor: Address, paidCumulative: bigint): void {
    this.#channels.set(vendor.toLowerCase(), { current: { ...initialState, cumulative: paidCumulative } });
  }

  rollback(vendor: Address): void {
    const key = vendor.toLowerCase();
    const previous = this.#channels.get(key)?.previous;
    if (previous) this.#channels.set(key, { current: previous });
  }
}

const clientQueues = new WeakMap<Float402Client, Map<string, Promise<void>>>();

function isChargedResponse(response: Response): boolean {
  const header = response.headers.get("PAYMENT-RESPONSE");
  if (!header) return false;
  try {
    const decoded = decodeHeader<{ success?: unknown }>(header);
    return decoded !== null && typeof decoded === "object" && decoded.success === true;
  } catch {
    return false;
  }
}

export function float402Fetch(client: Float402Client, fetchImpl: typeof fetch = fetch): typeof fetch {
  const pending = clientQueues.get(client) ?? new Map<string, Promise<void>>();
  clientQueues.set(client, pending);

  return async (input, init) => {
    const request = new Request(input, init);
    const retry = request.clone();
    const response = await fetchImpl(request);
    const header = response.status === 402 ? response.headers.get("PAYMENT-REQUIRED") : null;
    if (!header) {
      void retry.body?.cancel().catch(() => {});
      return response;
    }

    const required = decodeHeader<PaymentRequired>(header);
    const vendor = required?.accepts?.[0]?.payTo?.toLowerCase() ?? "";
    void response.body?.cancel().catch(() => {});

    return runInChannel(pending, vendor, async () => {
      const payment = await client.pay(required, retry.method, retry.url);
      retry.headers.set("PAYMENT-SIGNATURE", encodeHeader(payment));
      let paid: Response;
      try {
        paid = await fetchImpl(retry);
      } catch (err) {
        client.rollback(payment.accepted.payTo);
        throw err;
      }
      if (!isChargedResponse(paid)) {
        client.rollback(payment.accepted.payTo);
        return paid;
      }

      const bytes = await paid.arrayBuffer();
      client.onResponse(payment.accepted.payTo, new Uint8Array(bytes));
      const bodyless = paid.body === null || paid.status === 204 || paid.status === 205 || paid.status === 304;
      return new Response(bodyless ? null : bytes, {
        status: paid.status,
        statusText: paid.statusText,
        headers: paid.headers,
      });
    });
  };
}
