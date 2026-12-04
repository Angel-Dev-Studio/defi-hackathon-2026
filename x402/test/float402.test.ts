// Float402 x402 binding · card F-04 · test-first (written by the chief before the code).
// Wire format follows x402 v2 (specs/x402-specification-v2.md + transports-v2/http.md): base64 JSON in the
// PAYMENT-REQUIRED (402 response), PAYMENT-SIGNATURE (request) and PAYMENT-RESPONSE (response) headers.
// Scheme id "float402": the on-chain credit-backed binding of x402 `batch-settlement`. The agent signs a cumulative EIP-712
// receipt per request (same digest as contracts/src/float402 Float402Treasury.hashReceipt, asserted by the shared vector);
// the vendor verifies off-chain + reads `available` on-chain, serves, and later redeems only the latest receipt.
// Delivery evidence: requestHash_n = keccak256(requestHash_{n-1} ‖ requestDigest_n ‖ responseDigest_{n-1}), so every receipt
// also acknowledges that the previous response arrived.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { concat, keccak256, toFunctionSelector, stringToBytes, zeroHash, privateKeyToAccount } from "./deps.ts";
import {
  FLOAT402_SCHEME,
  RECEIPT_TYPEHASH,
  hashReceipt,
  signReceipt,
  recoverReceiptSigner,
  nextRequestHash,
  requestDigest,
  responseDigest,
  encodeHeader,
  decodeHeader,
  buildPaymentRequired,
  Float402Client,
  newChannel,
  verifyPayment,
  applyPayment,
  shouldRedeem,
  redeemCalldata,
  createFloat402Handler,
  float402Fetch,
} from "../src/index.ts";
import type { Receipt, PaymentRequired, PaymentPayload, ChannelState } from "../src/index.ts";

const AGENT_PK = "0x00000000000000000000000000000000000000000000000000000000000a6e47" as const;
const OTHER_PK = "0x0000000000000000000000000000000000000000000000000000000000000b0b" as const;
const AGENT = "0x007563bC6eb5F66d47EF9A9a7ac220c64F8Fa8Df" as const;
const VECTOR_TREASURY = "0x00000000000000000000000000000000f4020001" as const;
const VENDOR = "0x000000000000000000000000000000000000bEEF" as const;
const USDC = "0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a" as const;
const CHAIN_ID = 43113;
const NOW_MS = 1_800_000_000_000;
const now = () => NOW_MS;

// ---- shared vector with contracts/test/float402/F1_Treasury.t.sol::test_hashReceipt_crossLanguageVector

const VECTOR_RECEIPT: Receipt = {
  agent: AGENT,
  vendor: VENDOR,
  cumulative: 1_234_567n,
  requestHash: keccak256(stringToBytes("float402-request-0")),
  deadline: 1_900_000_000n,
};

test("vector: typehash, digest and signature equal the Solidity treasury's", async () => {
  assert.equal(RECEIPT_TYPEHASH, "0xa2192c776aaf39100bf6dbc96aa23d86cf65e252e33fe64e4a3fb8cc18b42b14");
  assert.equal(privateKeyToAccount(AGENT_PK).address, AGENT);
  assert.equal(
    hashReceipt(VECTOR_RECEIPT, CHAIN_ID, VECTOR_TREASURY),
    "0x4736948d12fcdb96d96a97b7d05ff213b7b43bf95bd604b37a02def115e9e3f4",
  );
  const sig = await signReceipt(AGENT_PK, VECTOR_RECEIPT, CHAIN_ID, VECTOR_TREASURY);
  assert.equal(
    sig,
    "0x22fe06c1c35c7fa89de7c2b438ee41053779d61353b6cb40d7357ae30ada871b76ffb1256bc6828dbb158bab9dcb081b0106c1385c3838d72805257f25d499711b",
  );
  assert.equal(await recoverReceiptSigner(VECTOR_RECEIPT, CHAIN_ID, VECTOR_TREASURY, sig), AGENT);
});

test("digest binds chain and treasury", () => {
  const other = hashReceipt(VECTOR_RECEIPT, 43114, VECTOR_TREASURY);
  assert.notEqual(other, hashReceipt(VECTOR_RECEIPT, CHAIN_ID, VECTOR_TREASURY));
});

// ---- delivery evidence chain

test("request/response digests and the hash chain", () => {
  assert.equal(requestDigest("post", "https://api.x.dev/v1/chat?model=a"), keccak256(stringToBytes("POST /v1/chat?model=a")));
  assert.equal(responseDigest("hello"), keccak256(stringToBytes("hello")));
  assert.equal(responseDigest(new TextEncoder().encode("hello")), keccak256(stringToBytes("hello")));
  const rd = requestDigest("GET", "http://h/a");
  const rs = responseDigest("prev");
  assert.equal(nextRequestHash(zeroHash, rd, rs), keccak256(concat([zeroHash, rd, rs])));
});

// ---- headers and the 402 body

test("header codec: base64 JSON round trip, UTF-8 safe", () => {
  const o = { a: 1, s: "İğüş ✓", n: "123" };
  const h = encodeHeader(o);
  assert.match(h, /^[A-Za-z0-9+/=]+$/);
  assert.deepEqual(decodeHeader(h), o);
});

function requirements(price = 10_000n, treasury = VECTOR_TREASURY): PaymentRequired {
  return buildPaymentRequired({
    url: "https://vendor.example/v1/chat",
    description: "LLM chat completion",
    chainId: CHAIN_ID,
    treasury,
    asset: USDC,
    payTo: VENDOR,
    amount: price,
  });
}

test("buildPaymentRequired: x402 v2 shape with the float402 scheme", () => {
  const pr = requirements();
  assert.equal(pr.x402Version, 2);
  assert.equal(pr.resource.url, "https://vendor.example/v1/chat");
  assert.equal(pr.resource.description, "LLM chat completion");
  assert.equal(pr.accepts.length, 1);
  const a = pr.accepts[0];
  assert.equal(a.scheme, FLOAT402_SCHEME);
  assert.equal(FLOAT402_SCHEME, "float402");
  assert.equal(a.network, "eip155:43113");
  assert.equal(a.amount, "10000");
  assert.equal(a.asset, USDC);
  assert.equal(a.payTo, VENDOR);
  assert.equal(a.maxTimeoutSeconds, 300);
  assert.deepEqual(a.extra, { treasury: VECTOR_TREASURY, name: "Float402", version: "1", receiptTtlSeconds: 86400 });
});

// ---- client: cumulative receipts per vendor, local price cap

test("client: cumulative grows per vendor and receipts chain the previous response", async () => {
  const c = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: 50_000n, now });
  assert.equal(c.address, AGENT);
  const pr = requirements();
  const p1: PaymentPayload = await c.pay(pr, "POST", "https://vendor.example/v1/chat");
  assert.equal(p1.x402Version, 2);
  assert.deepEqual(p1.accepted, pr.accepts[0]);
  assert.deepEqual(p1.resource, pr.resource);
  const r1 = p1.payload.receipt;
  assert.equal(r1.agent, AGENT);
  assert.equal(r1.vendor, VENDOR);
  assert.equal(r1.cumulative, "10000");
  assert.equal(r1.deadline, String(NOW_MS / 1000 + 86400));
  const d1 = requestDigest("POST", "https://vendor.example/v1/chat");
  assert.equal(r1.requestHash, nextRequestHash(zeroHash, d1, zeroHash));
  const rec1: Receipt = { ...r1, cumulative: BigInt(r1.cumulative), deadline: BigInt(r1.deadline) } as Receipt;
  assert.equal(await recoverReceiptSigner(rec1, CHAIN_ID, VECTOR_TREASURY, p1.payload.signature), AGENT);

  c.onResponse(VENDOR, "first answer");
  const p2 = await c.pay(pr, "POST", "https://vendor.example/v1/chat");
  assert.equal(p2.payload.receipt.cumulative, "20000");
  assert.equal(p2.payload.receipt.requestHash, nextRequestHash(r1.requestHash, d1, responseDigest("first answer")));
});

test("client: refuses a price above its local cap and unknown schemes/networks", async () => {
  const c = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: 5_000n, now });
  await assert.rejects(() => c.pay(requirements(10_000n), "GET", "https://vendor.example/v1/chat"), /price/i);
  const c2 = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: 50_000n, now });
  const wrongScheme = requirements();
  wrongScheme.accepts[0].scheme = "exact";
  await assert.rejects(() => c2.pay(wrongScheme, "GET", "https://vendor.example/v1/chat"), /scheme/i);
  const wrongNet = requirements();
  wrongNet.accepts[0].network = "eip155:1";
  await assert.rejects(() => c2.pay(wrongNet, "GET", "https://vendor.example/v1/chat"), /network/i);
});

// ---- vendor side: verify, apply, when to redeem

const okDeps = { readAvailable: async () => 1_000_000n, readPaid: async () => 0n, now };

test("verify: valid payment, then apply moves the channel forward", async () => {
  const c = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: 50_000n, now });
  const pr = requirements();
  const url = "https://vendor.example/v1/chat";
  const ch: ChannelState = newChannel();
  const p = await c.pay(pr, "POST", url);
  const v = await verifyPayment(p, pr.accepts[0], ch, okDeps, "POST", url);
  assert.deepEqual(v, { isValid: true, payer: AGENT });
  applyPayment(ch, p, NOW_MS);
  assert.equal(ch.lastCumulative, 10_000n);
  assert.equal(ch.lastRequestHash, p.payload.receipt.requestHash);
  assert.equal(ch.latest?.signature, p.payload.signature);
  assert.equal(ch.firstUnredeemedAt, NOW_MS);
  ch.lastResponseDigest = responseDigest("served body");
  c.onResponse(VENDOR, "served body");
  const p2 = await c.pay(pr, "POST", url);
  assert.equal((await verifyPayment(p2, pr.accepts[0], ch, okDeps, "POST", url)).isValid, true);
});

async function reason(p: PaymentPayload, ch = newChannel(), deps = okDeps, pr = requirements(), method = "POST", url = "https://vendor.example/v1/chat") {
  const v = await verifyPayment(p, pr.accepts[0], ch, deps, method, url);
  assert.equal(v.isValid, false);
  return v.invalidReason;
}

test("verify: every rejection has its reason", async () => {
  const url = "https://vendor.example/v1/chat";
  const mk = async (pk = AGENT_PK) => new Float402Client({ privateKey: pk, maxAmountPerRequest: 50_000n, now }).pay(requirements(), "POST", url);

  const wrongScheme = await mk();
  wrongScheme.accepted = { ...wrongScheme.accepted, scheme: "exact" };
  assert.equal(await reason(wrongScheme), "invalid_scheme");

  const wrongNet = await mk();
  wrongNet.accepted = { ...wrongNet.accepted, network: "eip155:1" };
  assert.equal(await reason(wrongNet), "invalid_network");

  const wrongPayTo = await mk();
  wrongPayTo.payload.receipt = { ...wrongPayTo.payload.receipt, vendor: "0x000000000000000000000000000000000000dEaD" };
  assert.equal(await reason(wrongPayTo), "invalid_pay_to");

  const forged = await mk();
  forged.payload.receipt = { ...forged.payload.receipt, agent: privateKeyToAccount(OTHER_PK).address };
  assert.equal(await reason(forged), "invalid_signature");

  const skip = await mk(); // signs 10_000 but the channel already holds 10_000: must be exactly last + price
  const ch = newChannel();
  ch.lastCumulative = 10_000n;
  assert.equal(await reason(skip, ch), "invalid_cumulative");

  const replayedPath = await mk(); // receipt chained for /v1/chat but presented on another path
  assert.equal(await reason(replayedPath, newChannel(), okDeps, requirements(), "POST", "https://vendor.example/v1/other"), "invalid_request_hash");

  const lateNow = () => NOW_MS + 86_400_000 - 60_000; // < 5 min left of its 24 h life
  assert.equal(await reason(await mk(), newChannel(), { ...okDeps, now: lateNow }), "receipt_expiring");

  const tight = { ...okDeps, readAvailable: async () => 5_000n }; // on-chain room smaller than unredeemed + price
  assert.equal(await reason(await mk(), newChannel(), tight), "insufficient_available");

  const paidOnchain = { ...okDeps, readAvailable: async () => 10_000n, readPaid: async () => 0n };
  const v = await verifyPayment(await mk(), requirements().accepts[0], newChannel(), paidOnchain, "POST", url);
  assert.equal(v.isValid, true, "unredeemed 10_000 fits exactly");
});

test("shouldRedeem: by unredeemed amount or by age", () => {
  const ch = newChannel();
  assert.equal(shouldRedeem(ch, { paidOnchain: 0n, maxUnredeemed: 50_000n, maxAgeSeconds: 600, now: NOW_MS }), false, "empty");
  ch.lastCumulative = 40_000n;
  ch.firstUnredeemedAt = NOW_MS;
  assert.equal(shouldRedeem(ch, { paidOnchain: 0n, maxUnredeemed: 50_000n, maxAgeSeconds: 600, now: NOW_MS }), false);
  assert.equal(shouldRedeem(ch, { paidOnchain: 0n, maxUnredeemed: 40_000n, maxAgeSeconds: 600, now: NOW_MS }), true, "amount");
  assert.equal(shouldRedeem(ch, { paidOnchain: 0n, maxUnredeemed: 50_000n, maxAgeSeconds: 600, now: NOW_MS + 600_000 }), true, "age");
  assert.equal(shouldRedeem(ch, { paidOnchain: 40_000n, maxUnredeemed: 1n, maxAgeSeconds: 0, now: NOW_MS + 600_000 }), false, "already paid");
});

test("redeemCalldata: Float402Treasury.redeem(Receipt,bytes)", async () => {
  const sig = await signReceipt(AGENT_PK, VECTOR_RECEIPT, CHAIN_ID, VECTOR_TREASURY);
  const data = redeemCalldata(VECTOR_RECEIPT, sig);
  assert.equal(data.slice(0, 10), toFunctionSelector("redeem((address,address,uint256,bytes32,uint64),bytes)"));
  assert.ok(data.length > 10 + 64 * 7);
});

// ---- end to end over real HTTP: vendor handler + agent fetch wrapper

async function startVendor(deps = okDeps) {
  const channels = new Map<string, ChannelState>();
  let served = 0;
  const handler = createFloat402Handler({
    paymentRequired: (url: string) => ({ ...requirements(), resource: { ...requirements().resource, url } }),
    deps,
    channels,
    serve: async () => {
      served++;
      return { status: 200, body: JSON.stringify({ answer: 42, served }) };
    },
  });
  const server = http.createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, base, channels, servedCount: () => served };
}

test("http: 402 without payment, 200 with it, cumulative state on both sides", async () => {
  const v = await startVendor();
  try {
    const bare = await fetch(`${v.base}/v1/chat?q=1`, { method: "POST", body: "{}" });
    assert.equal(bare.status, 402);
    const pr = decodeHeader<PaymentRequired>(bare.headers.get("payment-required") ?? "");
    assert.equal(pr.x402Version, 2);
    assert.equal(pr.accepts[0].scheme, "float402");
    assert.equal(v.servedCount(), 0, "nothing served unpaid");

    const client = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: 50_000n, now });
    const pay = float402Fetch(client);
    const r1 = await pay(`${v.base}/v1/chat?q=1`, { method: "POST", body: "{}" });
    assert.equal(r1.status, 200);
    const body1 = await r1.text();
    assert.deepEqual(JSON.parse(body1), { answer: 42, served: 1 });
    const pres = decodeHeader<{ success: boolean; transaction: string; network: string; payer: string; extra: { chargedAmount: string; cumulative: string } }>(
      r1.headers.get("payment-response") ?? "",
    );
    assert.deepEqual(pres, { success: true, transaction: "", network: "eip155:43113", payer: AGENT, extra: { chargedAmount: "10000", cumulative: "10000" } });

    const r2 = await pay(`${v.base}/v1/chat?q=1`, { method: "POST", body: "{}" });
    assert.equal(r2.status, 200);
    await r2.text();
    const ch = v.channels.get(AGENT.toLowerCase());
    assert.ok(ch, "channel keyed by lowercase agent address");
    assert.equal(ch.lastCumulative, 20_000n);
    assert.equal(ch.latest?.receipt.cumulative, 20_000n);
    assert.equal(ch.lastResponseDigest, responseDigest(JSON.stringify({ answer: 42, served: 2 })));
  } finally {
    v.server.close();
  }
});

test("http: a rejected payment returns 402 with the reason and serves nothing", async () => {
  const v = await startVendor({ ...okDeps, readAvailable: async () => 0n }); // agent braked / out of budget on-chain
  try {
    const client = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: 50_000n, now });
    const r = await float402Fetch(client)(`${v.base}/v1/chat`, { method: "POST", body: "{}" });
    assert.equal(r.status, 402);
    const pr = decodeHeader<PaymentRequired & { error?: string }>(r.headers.get("payment-required") ?? "");
    assert.equal(pr.error, "insufficient_available");
    assert.equal(v.servedCount(), 0);
    assert.equal(client.cumulative(VENDOR), 0n, "a refused receipt is rolled back on the agent side");
  } finally {
    v.server.close();
  }
});
