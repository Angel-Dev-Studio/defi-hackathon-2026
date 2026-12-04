import {
  concat,
  encodeFunctionData,
  hashTypedData,
  keccak256,
  parseAbi,
  recoverTypedDataAddress,
  stringToBytes,
} from "viem";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const FLOAT402_SCHEME = "float402";
export const RECEIPT_TYPEHASH = keccak256(
  stringToBytes("Receipt(address agent,address vendor,uint256 cumulative,bytes32 requestHash,uint64 deadline)"),
);

const receiptTypes = {
  Receipt: [
    { name: "agent", type: "address" },
    { name: "vendor", type: "address" },
    { name: "cumulative", type: "uint256" },
    { name: "requestHash", type: "bytes32" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

const treasuryAbi = parseAbi([
  "function redeem((address agent, address vendor, uint256 cumulative, bytes32 requestHash, uint64 deadline) receipt, bytes signature) returns (uint256 paid)",
]);

export type Receipt = {
  agent: Address;
  vendor: Address;
  cumulative: bigint;
  requestHash: Hex;
  deadline: bigint;
};

export type WireReceipt = Omit<Receipt, "cumulative" | "deadline"> & {
  cumulative: string;
  deadline: string;
};

export type PaymentRequirements = {
  scheme: string;
  network: string;
  amount: string;
  asset: Address;
  payTo: Address;
  maxTimeoutSeconds: number;
  extra: {
    treasury: Address;
    name: string;
    version: string;
    receiptTtlSeconds: number;
  };
};

export type PaymentRequired = {
  x402Version: 2;
  resource: { url: string; description: string };
  accepts: PaymentRequirements[];
  error?: string;
};

export type PaymentPayload = {
  x402Version: 2;
  resource: PaymentRequired["resource"];
  accepted: PaymentRequirements;
  payload: { receipt: WireReceipt; signature: Hex };
};

export function receiptTypedData(receipt: Receipt, chainId: number, treasury: Address) {
  return {
    domain: { name: "Float402", version: "1", chainId, verifyingContract: treasury },
    types: receiptTypes,
    primaryType: "Receipt",
    message: receipt,
  } as const;
}

export function hashReceipt(receipt: Receipt, chainId: number, treasury: Address): Hex {
  return hashTypedData(receiptTypedData(receipt, chainId, treasury));
}

export function signReceipt(privateKey: Hex, receipt: Receipt, chainId: number, treasury: Address): Promise<Hex> {
  return privateKeyToAccount(privateKey).signTypedData(receiptTypedData(receipt, chainId, treasury));
}

export function recoverReceiptSigner(receipt: Receipt, chainId: number, treasury: Address, signature: Hex): Promise<Address> {
  return recoverTypedDataAddress({ ...receiptTypedData(receipt, chainId, treasury), signature });
}

export function parseReceipt(wire: WireReceipt): Receipt {
  return { ...wire, cumulative: parseAmount(wire.cumulative), deadline: parseAmount(wire.deadline) };
}

export function parseAmount(value: string, errorMessage = "Expected an unsigned decimal string"): bigint {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new Error(errorMessage);
  }
  return BigInt(value);
}

export function requestDigest(method: string, url: string): Hex {
  const { pathname, search } = new URL(url, "http://localhost");
  return keccak256(stringToBytes(`${method.toUpperCase()} ${pathname}${search}`));
}

export function responseDigest(body: string | Uint8Array): Hex {
  return keccak256(typeof body === "string" ? stringToBytes(body) : body);
}

export function nextRequestHash(previous: Hex, request: Hex, previousResponse: Hex): Hex {
  return keccak256(concat([previous, request, previousResponse]));
}

export function encodeHeader(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

export function decodeHeader<T>(value: string): T {
  return JSON.parse(Buffer.from(value, "base64").toString("utf8")) as T;
}

export function redeemCalldata(receipt: Receipt, signature: Hex): Hex {
  return encodeFunctionData({ abi: treasuryAbi, functionName: "redeem", args: [receipt, signature] });
}

export async function runInChannel<T>(pending: Map<string, Promise<void>>, key: string, work: () => T | Promise<T>): Promise<T> {
  const previous = pending.get(key) ?? Promise.resolve();
  const result = previous.then(work);
  // A rejected request still releases the next request in the channel.
  const tail = result.then(() => {}, () => {});
  pending.set(key, tail);
  try {
    return await result;
  } finally {
    if (pending.get(key) === tail) pending.delete(key);
  }
}
