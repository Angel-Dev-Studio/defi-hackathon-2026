import { zeroHash } from "viem";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  decodeHeader,
  encodeHeader,
  FLOAT402_SCHEME,
  nextRequestHash,
  parseAmount,
  receiptTypedData,
  requestDigest,
  responseDigest,
  runInChannel,
} from "./receipt.ts";
import type { PaymentPayload, PaymentRequired, Receipt } from "./receipt.ts";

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
};

export class Float402Client {
  readonly address: Address;
  readonly #account: ReturnType<typeof privateKeyToAccount>;
  readonly #maxAmountPerRequest: bigint;
  readonly #now: () => number;
  readonly #networks: Map<string, number>;
  readonly #channels = new Map<string, { current: ClientState; previous?: ClientState }>();

  constructor({ privateKey, maxAmountPerRequest, now = Date.now, extraChainIds = [] }: ClientOptions) {
    this.#networks = new Map([...supportedNetworks, ...extraChainIds.map((id): [string, number] => [`eip155:${id}`, id])]);
    this.#account = privateKeyToAccount(privateKey);
    this.address = this.#account.address;
    this.#maxAmountPerRequest = maxAmountPerRequest;
    this.#now = now;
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
      },
    };
  }

  onResponse(vendor: Address, body: string | Uint8Array): void {
    const channel = this.#channels.get(vendor.toLowerCase());
    if (channel) channel.current.lastResponseDigest = responseDigest(body);
  }

  cumulative(vendor: Address): bigint {
    return this.#channels.get(vendor.toLowerCase())?.current.cumulative ?? 0n;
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
