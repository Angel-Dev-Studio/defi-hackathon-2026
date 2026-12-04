// Float402 vendor proxy · card F-06 (part a) · test-first (written by the chief before the code).
// The proxy resells an OpenAI-compatible upstream (Boundless, which does not accept x402 itself) per request for Float402
// receipts: no receipt -> 402; valid receipt -> forward the exact body with OUR upstream key, pass the JSON back; later
// redeem only the latest receipt on-chain (one transaction), never from the request path.
// Charging rule (one signal for both sides): a call is charged only when the upstream answered 2xx, and then the response
// carries PAYMENT-RESPONSE with success === true. Anything else (402, 404/405/413, 502, 500) is NOT charged and the agent
// client rolls its receipt back. This also fixes F-04's client, which stayed ahead of the vendor after a non-402 error.
// No network: the upstream is an injected fetch, the chain is an injected fake; the proxy itself listens on 127.0.0.1.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { zeroHash, privateKeyToAccount } from "./deps.ts";
import {
  Float402Client,
  float402Fetch,
  createFloat402Handler,
  buildPaymentRequired,
  decodeHeader,
  encodeHeader,
  nextRequestHash,
  requestDigest,
  responseDigest,
  recoverReceiptSigner,
  createVendorProxy,
  readProxyConfig,
} from "../src/index.ts";
import type { ChannelState, PaymentRequired, Receipt } from "../src/index.ts";

type Hex = `0x${string}`;

const AGENT_PK = "0x00000000000000000000000000000000000000000000000000000000000a6e47" as const;
const OTHER_PK = "0x0000000000000000000000000000000000000000000000000000000000000b0b" as const;
const VENDOR_PK = "0x000000000000000000000000000000000000000000000000000000000000bee5" as const;
const AGENT = "0x007563bC6eb5F66d47EF9A9a7ac220c64F8Fa8Df" as const;
const TREASURY = "0x00000000000000000000000000000000f4020001" as const;
const VENDOR = "0x000000000000000000000000000000000000bEEF" as const;
const USDC = "0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a" as const;
const CHAIN_ID = 43113;
const PRICE = 10_000n;
const UP_KEY = "up-SECRET-key-123";
const UP_BASE = "https://upstream.test/v1";
const TX = `0x${"ab".repeat(32)}` as Hex;
const T0 = 1_800_000_000_000;
const KEY = AGENT.toLowerCase();

// Deliberately odd spacing and non-ASCII: the upstream must receive these exact bytes.
const CHAT_BODY = '{ "model": "test-model",  "messages": [ {"role": "user", "content": "merhaba ✓"} ] }';
const answer = (n: number) =>
  JSON.stringify({
    id: `cmpl-${n}`,
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content: `cevap ${n} ✓` }, finish_reason: "stop" }],
  });

// ---- fakes

type Reply = { status: number; body: string } | "network-error";

function fakeUpstream(replies: Reply[]) {
  const calls: { url: string; method: string; headers: Headers; body: string }[] = [];
  let n = 0;
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    calls.push({ url: req.url, method: req.method, headers: req.headers, body: await req.text() });
    const reply = replies[Math.min(n++, replies.length - 1)];
    if (reply === "network-error") throw new TypeError("fetch failed");
    return new Response(reply.body, { status: reply.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

type ChainInit = { available?: bigint; brakeCause?: number };

function fakeChain(clock: { t: number }, init: ChainInit = {}) {
  const state = { available: init.available ?? 1_000_000n, brakeCause: init.brakeCause ?? 0, pays: true, throws: false };
  const paid = new Map<string, bigint>();
  const redeems: { receipt: Receipt; signature: Hex }[] = [];
  const k = (agent: string, vendor: string) => `${agent.toLowerCase()}:${vendor.toLowerCase()}`;
  const deps = {
    now: () => clock.t,
    readAvailable: async (_agent: Hex, _vendor: Hex) => state.available,
    readPaid: async (agent: Hex, vendor: Hex) => paid.get(k(agent, vendor)) ?? 0n,
    readBrakeCause: async (_agent: Hex) => state.brakeCause,
    redeem: async (receipt: Receipt, signature: Hex) => {
      redeems.push({ receipt, signature });
      if (state.throws) throw new Error("execution reverted: AgentIsBraked(1)");
      // pays === false models the spend gate: redeem() returns 0 without reverting, paidCumulative stays put.
      if (state.pays) paid.set(k(receipt.agent, receipt.vendor), receipt.cumulative);
      return TX;
    },
  };
  return { deps, state, redeems, paid };
}

type ProxyOpts = {
  replies?: Reply[];
  chain?: ChainInit;
  thresholds?: { maxUnredeemed: bigint; maxAgeSeconds: number };
  upstreamBaseUrl?: string;
  maxBodyBytes?: number;
};

async function startProxy(opts: ProxyOpts = {}) {
  const clock = { t: T0 };
  const upstream = fakeUpstream(
    opts.replies ?? [1, 2, 3, 4].map((n) => ({ status: 200, body: answer(n) })),
  );
  const chain = fakeChain(clock, opts.chain);
  const proxy = createVendorProxy({
    upstreamBaseUrl: opts.upstreamBaseUrl ?? UP_BASE,
    upstreamApiKey: UP_KEY,
    price: PRICE,
    chainId: CHAIN_ID,
    treasury: TREASURY,
    asset: USDC,
    payTo: VENDOR,
    thresholds: opts.thresholds ?? { maxUnredeemed: 30_000n, maxAgeSeconds: 600 },
    deps: chain.deps,
    fetch: upstream.fetch,
    ...(opts.maxBodyBytes === undefined ? {} : { maxBodyBytes: opts.maxBodyBytes }),
  });
  const server = http.createServer((req, res) => void proxy.handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `${base}/v1/chat/completions`;
  const client = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: 50_000n, now: () => clock.t });
  const pay = float402Fetch(client);
  const chat = (headers: Record<string, string> = {}) =>
    pay(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: CHAT_BODY });
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  return { proxy, base, url, clock, upstream, chain, client, chat, close };
}

/** The agent side done by hand (no fetch wrapper): ask for the 402, sign one receipt for `url`. */
async function signedHeader(url: string, now: () => number, pk: Hex = AGENT_PK) {
  const bare = await fetch(url, { method: "POST", body: CHAT_BODY });
  await bare.arrayBuffer();
  const pr = decodeHeader<PaymentRequired>(bare.headers.get("payment-required") ?? "");
  const payment = await new Float402Client({ privateKey: pk, maxAmountPerRequest: 50_000n, now }).pay(pr, "POST", url);
  return { pr, payment };
}

const postWith = (url: string, header: string) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", "payment-signature": header }, body: CHAT_BODY });

const requiredError = (r: Response) => decodeHeader<{ error?: string }>(r.headers.get("payment-required") ?? "").error;
const accepted = (p: Awaited<ReturnType<typeof startProxy>>) => p.proxy.channels.get(KEY)?.lastCumulative ?? 0n;

// ---- 402 and the paid path

test("proxy: no payment -> 402 with float402 requirements; the upstream is not called", async () => {
  const p = await startProxy();
  try {
    const r = await fetch(p.url, { method: "POST", headers: { "content-type": "application/json" }, body: CHAT_BODY });
    assert.equal(r.status, 402);
    const pr = decodeHeader<PaymentRequired & { error?: string }>(r.headers.get("payment-required") ?? "");
    assert.equal(pr.x402Version, 2);
    assert.ok(pr.resource.url.endsWith("/v1/chat/completions"), pr.resource.url);
    assert.equal(pr.accepts.length, 1);
    const a = pr.accepts[0];
    assert.equal(a.scheme, "float402");
    assert.equal(a.network, "eip155:43113");
    assert.equal(a.amount, "10000");
    assert.equal(a.payTo, VENDOR);
    assert.equal(a.asset, USDC);
    assert.equal(a.extra.treasury, TREASURY);
    assert.equal(a.extra.receiptTtlSeconds, 86400);
    assert.equal(pr.error, "PAYMENT-SIGNATURE header is required");
    assert.deepEqual(await r.json(), pr, "the body carries the same JSON as the header");
    assert.equal(p.upstream.calls.length, 0);
  } finally {
    p.close();
  }
});

test("proxy: a valid receipt forwards the exact body with OUR key and passes the JSON back", async () => {
  const p = await startProxy();
  try {
    const r = await p.chat({ authorization: "Bearer agent-own-token" });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(await r.text(), answer(1));
    const pres = decodeHeader(r.headers.get("payment-response") ?? "");
    assert.deepEqual(pres, {
      success: true,
      transaction: "",
      network: "eip155:43113",
      payer: AGENT,
      extra: { chargedAmount: "10000", cumulative: "10000" },
    });

    assert.equal(p.upstream.calls.length, 1);
    const up = p.upstream.calls[0];
    assert.equal(up.url, "https://upstream.test/v1/chat/completions");
    assert.equal(up.method, "POST");
    assert.equal(up.headers.get("authorization"), `Bearer ${UP_KEY}`, "our key replaces the agent's own header");
    assert.match(up.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(up.headers.get("payment-signature"), null, "the agent's receipt never leaves the proxy");
    assert.equal(up.body, CHAT_BODY, "byte-exact body");

    assert.equal(accepted(p), 10_000n);
    assert.equal(p.client.cumulative(VENDOR), 10_000n);
  } finally {
    p.close();
  }
});

test("proxy: bad signature, over available and braked agents get 402 with a reason; nothing is forwarded", async () => {
  const p = await startProxy();
  try {
    const { payment } = await signedHeader(p.url, () => p.clock.t);
    payment.payload.receipt = { ...payment.payload.receipt, agent: privateKeyToAccount(OTHER_PK).address };
    const r = await postWith(p.url, encodeHeader(payment));
    await r.arrayBuffer();
    assert.equal(r.status, 402);
    assert.equal(requiredError(r), "invalid_signature");
    assert.equal(p.upstream.calls.length, 0);
  } finally {
    p.close();
  }

  const cases: [ChainInit, string][] = [
    [{ available: 5_000n }, "insufficient_available"], // on-chain room below the price
    [{ available: 0n, brakeCause: 2 }, "agent_braked"], // Sentinel (Jev) pulled the brake: available() is 0
  ];
  for (const [chain, reason] of cases) {
    const q = await startProxy({ chain });
    try {
      const r = await q.chat();
      await r.arrayBuffer();
      assert.equal(r.status, 402, reason);
      assert.equal(requiredError(r), reason);
      assert.equal(q.upstream.calls.length, 0, reason);
      assert.equal(accepted(q), 0n, reason);
      assert.equal(q.client.cumulative(VENDOR), 0n, "the agent rolls the refused receipt back");
    } finally {
      q.close();
    }
  }
});

// ---- upstream failures are never charged

test("proxy: upstream 5xx -> 502, not charged; the agent rolls back and its next call is paid normally", async () => {
  const p = await startProxy({ replies: [{ status: 503, body: '{"error":"overloaded"}' }, { status: 200, body: answer(2) }] });
  try {
    const r1 = await p.chat();
    assert.equal(r1.status, 502);
    const e = (await r1.json()) as { error: { type: string; upstreamStatus?: number } };
    assert.equal(e.error.type, "upstream_error");
    assert.equal(e.error.upstreamStatus, 503);
    const pres = decodeHeader<{ success: boolean; errorReason?: string }>(r1.headers.get("payment-response") ?? "");
    assert.equal(pres.success, false);
    assert.equal(pres.errorReason, "upstream_error");
    assert.equal(accepted(p), 0n, "the vendor does not count it, so it is never redeemed");
    assert.equal(p.client.cumulative(VENDOR), 0n, "the agent rolled back (no PAYMENT-RESPONSE success)");

    const r2 = await p.chat();
    assert.equal(r2.status, 200, "the agent is not stuck");
    assert.equal(await r2.text(), answer(2));
    const pres2 = decodeHeader<{ extra: { cumulative: string } }>(r2.headers.get("payment-response") ?? "");
    assert.equal(pres2.extra.cumulative, "10000", "only the served call is owed");
    assert.equal(p.upstream.calls.length, 2);
  } finally {
    p.close();
  }
});

test("proxy: upstream network error -> 502; the same receipt stays valid, is accepted once, then is a replay", async () => {
  const p = await startProxy({ replies: ["network-error", { status: 200, body: answer(1) }] });
  try {
    const { payment } = await signedHeader(p.url, () => p.clock.t);
    const header = encodeHeader(payment);

    const r1 = await postWith(p.url, header);
    assert.equal(r1.status, 502);
    assert.equal(((await r1.json()) as { error: { type: string } }).error.type, "upstream_error");
    assert.equal(accepted(p), 0n);

    const r2 = await postWith(p.url, header);
    assert.equal(r2.status, 200);
    assert.equal(await r2.text(), answer(1));
    assert.equal(accepted(p), 10_000n);

    const r3 = await postWith(p.url, header);
    await r3.arrayBuffer();
    assert.equal(r3.status, 402);
    assert.equal(requiredError(r3), "invalid_cumulative", "an accepted receipt cannot be used twice");
    assert.equal(p.upstream.calls.length, 2);
  } finally {
    p.close();
  }
});

// ---- delivery evidence

test("proxy: receipts chain requestHash over the delivered bodies (nextRequestHash)", async () => {
  const p = await startProxy({ upstreamBaseUrl: "https://upstream.test/v1/" });
  try {
    const d = requestDigest("POST", p.url);
    const b1 = await (await p.chat()).text();
    const h1 = p.proxy.channels.get(KEY)?.latest?.receipt.requestHash;
    assert.equal(h1, nextRequestHash(zeroHash, d, zeroHash));
    assert.equal(p.proxy.channels.get(KEY)?.lastResponseDigest, responseDigest(b1));

    const b2 = await (await p.chat()).text();
    assert.notEqual(b1, b2);
    const ch = p.proxy.channels.get(KEY);
    assert.equal(ch?.latest?.receipt.requestHash, nextRequestHash(h1 as Hex, d, responseDigest(b1)));
    assert.equal(ch?.lastResponseDigest, responseDigest(b2));
    assert.equal(p.upstream.calls[1].url, "https://upstream.test/v1/chat/completions", "no double slash");
  } finally {
    p.close();
  }
});

// ---- batched redemption

test("proxy: past the amount threshold it redeems only the latest receipt, once; requests never send transactions", async () => {
  const p = await startProxy(); // maxUnredeemed 30_000 = 3 receipts at the price
  try {
    for (let i = 0; i < 2; i++) await (await p.chat()).text();
    assert.deepEqual(await p.proxy.redeemDue(), []);
    await (await p.chat()).text();
    assert.equal(p.chain.redeems.length, 0, "the request path never sends a transaction");

    const latest = p.proxy.channels.get(KEY)?.latest;
    const out = await p.proxy.redeemDue();
    assert.equal(p.chain.redeems.length, 1);
    const sent = p.chain.redeems[0];
    assert.equal(sent.receipt.cumulative, 30_000n);
    assert.equal(sent.signature, latest?.signature);
    assert.equal(await recoverReceiptSigner(sent.receipt, CHAIN_ID, TREASURY, sent.signature), AGENT);

    assert.equal(out.length, 1);
    assert.equal(out[0].agent.toLowerCase(), KEY);
    assert.equal(out[0].cumulative, 30_000n);
    assert.equal(out[0].paid, 30_000n);
    assert.equal(out[0].txHash, TX);
    assert.equal(out[0].error, undefined);
    assert.equal(p.proxy.channels.get(KEY)?.firstUnredeemedAt, undefined, "a fully paid channel resets its age");

    assert.deepEqual(await p.proxy.redeemDue(), []);
    assert.equal(p.chain.redeems.length, 1);
  } finally {
    p.close();
  }
});

test("proxy: redeems by age; two concurrent redeemDue calls send one transaction", async () => {
  const p = await startProxy({ thresholds: { maxUnredeemed: 1_000_000n, maxAgeSeconds: 600 } });
  try {
    await (await p.chat()).text();
    p.clock.t = T0 + 599_000;
    assert.deepEqual(await p.proxy.redeemDue(), []);
    p.clock.t = T0 + 600_000;
    await Promise.all([p.proxy.redeemDue(), p.proxy.redeemDue()]);
    assert.equal(p.chain.redeems.length, 1);
    assert.equal(p.chain.redeems[0].receipt.cumulative, 10_000n);
  } finally {
    p.close();
  }
});

test("proxy: a redeem that pays nothing or fails is reported, never throws, and waits maxAgeSeconds before a retry", async () => {
  const p = await startProxy({ thresholds: { maxUnredeemed: 10_000n, maxAgeSeconds: 600 } });
  try {
    p.chain.state.pays = false; // spend gate tripped on-chain: returns 0, receipt stays valid
    await (await p.chat()).text();
    const o1 = await p.proxy.redeemDue();
    assert.equal(p.chain.redeems.length, 1);
    assert.equal(o1.length, 1);
    assert.equal(o1[0].paid, 0n);
    assert.equal(o1[0].txHash, TX);
    assert.deepEqual(await p.proxy.redeemDue(), [], "no retry inside the back-off window");
    assert.equal(p.chain.redeems.length, 1);

    p.chain.state.throws = true;
    p.clock.t = T0 + 600_000;
    const o2 = await p.proxy.redeemDue();
    assert.equal(p.chain.redeems.length, 2);
    assert.equal(o2.length, 1);
    assert.equal(o2[0].paid, 0n);
    assert.equal(o2[0].txHash, undefined);
    assert.match(o2[0].error ?? "", /AgentIsBraked/);
    assert.deepEqual(await p.proxy.redeemDue(), []);
    assert.equal(p.chain.redeems.length, 2);
  } finally {
    p.close();
  }
});

// ---- routing and limits

test("proxy: unknown path 404, wrong method 405, oversized body 413; none reaches the upstream", async () => {
  const p = await startProxy({ maxBodyBytes: 64 });
  try {
    const notFound = await fetch(`${p.base}/v1/models`);
    await notFound.arrayBuffer();
    assert.equal(notFound.status, 404);
    const wrongMethod = await fetch(p.url);
    await wrongMethod.arrayBuffer();
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    const big = await fetch(p.url, { method: "POST", body: "x".repeat(65) });
    await big.arrayBuffer();
    assert.equal(big.status, 413);
    const atLimit = await fetch(p.url, { method: "POST", body: "x".repeat(64) });
    await atLimit.arrayBuffer();
    assert.equal(atLimit.status, 402, "a body at the limit reaches the payment check");
    assert.equal(p.upstream.calls.length, 0);
  } finally {
    p.close();
  }
});

// ---- one charging signal for every Float402 vendor (fixes the F-04 client)

test("agent sync: a charged non-2xx response still feeds the hash chain, so the next call is accepted", async () => {
  const channels = new Map<string, ChannelState>();
  let n = 0;
  const handler = createFloat402Handler({
    paymentRequired: (url: string) =>
      buildPaymentRequired({ url, description: "test", chainId: CHAIN_ID, treasury: TREASURY, asset: USDC, payTo: VENDOR, amount: PRICE }),
    deps: { readAvailable: async () => 1_000_000n, readPaid: async () => 0n, now: () => T0 },
    channels,
    serve: async () => (++n === 1 ? { status: 404, body: '{"error":"no such item"}' } : { status: 200, body: '{"ok":true}' }),
  });
  const server = http.createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const client = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: 50_000n, now: () => T0 });
    const pay = float402Fetch(client);
    const r1 = await pay(`${base}/item`, { method: "POST", body: "{}" });
    assert.equal(r1.status, 404);
    assert.equal(await r1.text(), '{"error":"no such item"}');
    assert.equal(client.cumulative(VENDOR), 10_000n, "charged: PAYMENT-RESPONSE success true");
    const r2 = await pay(`${base}/item`, { method: "POST", body: "{}" });
    assert.equal(r2.status, 200, "not stuck on invalid_request_hash");
    assert.equal(await r2.text(), '{"ok":true}');
    assert.equal(channels.get(KEY)?.lastCumulative, 20_000n);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

// ---- configuration and the entry point

const REQUIRED = [
  "PROXY_UPSTREAM_BASE_URL",
  "PROXY_UPSTREAM_API_KEY",
  "PROXY_PRICE",
  "PROXY_VENDOR_PRIVATE_KEY",
  "FLOAT402_TREASURY",
  "FLOAT402_ASSET",
  "RPC_URL",
];

test("readProxyConfig: env -> config; every missing name is reported; secret values are never echoed", () => {
  const env = {
    PROXY_UPSTREAM_BASE_URL: UP_BASE,
    PROXY_UPSTREAM_API_KEY: UP_KEY,
    PROXY_PRICE: "10000",
    PROXY_VENDOR_PRIVATE_KEY: VENDOR_PK,
    FLOAT402_TREASURY: TREASURY,
    FLOAT402_ASSET: USDC,
    RPC_URL: "http://127.0.0.1:9650/ext/bc/C/rpc",
    PROXY_REDEEM_EVERY: "5",
  };
  const c = readProxyConfig(env);
  assert.equal(c.upstreamBaseUrl, UP_BASE);
  assert.equal(c.upstreamApiKey, UP_KEY);
  assert.equal(c.price, 10_000n);
  assert.equal(c.chainId, 43113, "default Fuji");
  assert.equal(c.treasury, TREASURY);
  assert.equal(c.asset, USDC);
  assert.equal(c.vendorPrivateKey, VENDOR_PK);
  assert.equal(c.payTo, privateKeyToAccount(VENDOR_PK).address, "payTo is the vendor key's address");
  assert.equal(c.rpcUrl, env.RPC_URL);
  assert.equal(c.host, "127.0.0.1");
  assert.equal(c.port, 8402);
  assert.deepEqual(c.thresholds, { maxUnredeemed: 50_000n, maxAgeSeconds: 600 }, "every 5 receipts = 5 x price");
  assert.equal(c.pollSeconds, 5);

  assert.throws(
    () => readProxyConfig({}),
    (e: Error) => REQUIRED.every((name) => e.message.includes(name)),
  );
  const bad = { ...env, PROXY_PRICE: "1.5", PROXY_VENDOR_PRIVATE_KEY: "0xSECRET-not-a-key", FLOAT402_CHAIN_ID: "abc" };
  assert.throws(
    () => readProxyConfig(bad),
    (e: Error) =>
      ["PROXY_PRICE", "PROXY_VENDOR_PRIVATE_KEY", "FLOAT402_CHAIN_ID"].every((name) => e.message.includes(name)) &&
      !e.message.includes("SECRET") &&
      !e.message.includes(UP_KEY),
  );
  assert.throws(() => readProxyConfig({ ...env, PROXY_PRICE: "0" }), /PROXY_PRICE/);
});

test("bin/vendor-proxy.ts: without configuration it exits 1 and names the missing variables", () => {
  const bin = fileURLToPath(new URL("../bin/vendor-proxy.ts", import.meta.url));
  const env: Record<string, string> = {};
  for (const name of ["PATH", "SystemRoot", "TEMP", "TMP"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  const r = spawnSync(process.execPath, ["--experimental-strip-types", bin], { env, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 1, r.stderr);
  for (const name of REQUIRED) assert.match(r.stderr, new RegExp(name));
});
