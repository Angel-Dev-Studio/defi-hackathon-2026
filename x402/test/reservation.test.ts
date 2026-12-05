// Card F-27: the treasury v3 session reservation (IFloat402Reservation, card F-23) in the x402 flow.
// - The vendor's 402 may ask for a reservation (accepts[0].extra.reservation = { amount, ttlSeconds }).
// - The agent signs an EIP-712 Reservation (same domain as receipts; digest = Float402Treasury.hashReservation, asserted by
//   the shared vector in contracts/test/float402/K11_ReservationVector.t.sol) and sends it with its receipt. It signs a NEW
//   one only when it has none for the vendor, the last one is about to expire, or the receipts since it exceed its amount.
// - The proxy, for an agent without a live hold, checks the reservation off chain, sends reserve() and serves only after
//   it is mined; later calls use the hold; redeems draw from it; ending the session redeems and releases the rest.
// - Without a reservation policy nothing changes (the 26 tests in float402.test.ts / proxy.test.ts stay as they are).
// No network: upstream and chain are fakes; the proxy listens on 127.0.0.1.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { privateKeyToAccount, toFunctionSelector } from "./deps.ts";
import {
  Float402Client,
  float402Fetch,
  buildPaymentRequired,
  checkReservation,
  createVendorProxy,
  decodeHeader,
  encodeHeader,
  hashReservation,
  parseReservation,
  readProxyConfig,
  recoverReservationSigner,
  releaseCalldata,
  reserveCalldata,
  signReservation,
  RESERVATION_TYPEHASH,
  MAX_RESERVATION_TTL_SECONDS,
} from "../src/index.ts";
import type { PaymentPayload, PaymentRequired, Receipt, Reservation, ReservationPolicy } from "../src/index.ts";

type Hex = `0x${string}`;

const AGENT_PK = "0x00000000000000000000000000000000000000000000000000000000000a6e47" as const;
const OTHER_PK = "0x0000000000000000000000000000000000000000000000000000000000000b0b" as const;
const VENDOR_PK = "0x000000000000000000000000000000000000000000000000000000000000bee5" as const;
const AGENT = "0x007563bC6eb5F66d47EF9A9a7ac220c64F8Fa8Df" as const;
const TREASURY = "0x00000000000000000000000000000000f4020001" as const;
const VENDOR = "0x000000000000000000000000000000000000bEEF" as const;
const USDC = "0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a" as const;
const CHAIN_ID = 43113;
const PRICE = 5_000n;
const HOLD = 20_000n; // 4 calls
const TTL = 600;
const T0 = 1_800_000_000_000;
const T0S = BigInt(T0 / 1000);
const KEY = AGENT.toLowerCase();
const CHAT_BODY = '{"model":"m","messages":[{"role":"user","content":"hi"}]}';
const TX = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

// ---- shared vector with contracts/test/float402/K11_ReservationVector.t.sol

test("vector: Reservation typehash, digest and signature equal the Solidity treasury's", async () => {
  assert.equal(RESERVATION_TYPEHASH, "0x6fdc18e624e464e480181362c8d67f0eb1fbba68b0c1040c42d1ec6a6e2a85cb");
  const r: Reservation = { agent: AGENT, vendor: VENDOR, amount: 20_000n, expiry: 1_900_000_600n, nonce: 42n };
  assert.equal(hashReservation(r, CHAIN_ID, TREASURY), "0x7ca4b3a166beb39d71a0c92dc4a37f6986a50d36a3c47dfd6ad1d147b611f649");
  const sig = await signReservation(AGENT_PK, r, CHAIN_ID, TREASURY);
  assert.equal(
    sig,
    "0x62c07b921b8d7b635aa95873de30c073a73bf4ce1675989f9638407ce47c928114ec303ba4f06ab925201fb78553422b2d559d44b15e0c4357491e385081fac61c",
  );
  assert.equal(await recoverReservationSigner(r, CHAIN_ID, TREASURY, sig), AGENT);
  assert.notEqual(hashReservation(r, 43114, TREASURY), hashReservation(r, CHAIN_ID, TREASURY), "bound to the chain");
  // calldata selectors: reserve((address,address,uint256,uint64,uint256),bytes) and release(address,address)
  assert.equal(reserveCalldata(r, sig).slice(0, 10), toFunctionSelector("reserve((address,address,uint256,uint64,uint256),bytes)"));
  assert.equal(releaseCalldata(AGENT, VENDOR).slice(0, 10), toFunctionSelector("release(address,address)"));
  assert.equal(releaseCalldata(AGENT, VENDOR).length, 2 + 8 + 128);
});

// ---- 402 shape and the client

function requirements(reservation?: ReservationPolicy): PaymentRequired {
  return buildPaymentRequired({
    url: "https://vendor.example/v1/chat",
    description: "chat",
    chainId: CHAIN_ID,
    treasury: TREASURY,
    asset: USDC,
    payTo: VENDOR,
    amount: PRICE,
    ...(reservation ? { reservation } : {}),
  });
}

test("402: a vendor with a policy asks for a reservation in accepts[0].extra; without one the extra is unchanged", () => {
  assert.deepEqual(requirements({ amount: HOLD, ttlSeconds: TTL }).accepts[0].extra, {
    treasury: TREASURY,
    name: "Float402",
    version: "1",
    receiptTtlSeconds: 86400,
    reservation: { amount: "20000", ttlSeconds: 600 },
  });
  assert.equal("reservation" in requirements().accepts[0].extra, false);
});

test("client: signs a reservation with its receipt only when asked; refuses above its reservation cap", async () => {
  const url = "https://vendor.example/v1/chat";
  const plain = await new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, maxReservation: HOLD, now: () => T0 })
    .pay(requirements(), "POST", url);
  assert.equal(plain.payload.reservation, undefined, "no reservation when the vendor does not ask");

  const noCap = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, now: () => T0 });
  await assert.rejects(() => noCap.pay(requirements({ amount: HOLD, ttlSeconds: TTL }), "POST", url), /reservation cap/);
  assert.equal(noCap.cumulative(VENDOR), 0n, "a refused payment leaves the channel as it was");
  const small = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, maxReservation: HOLD - 1n, now: () => T0 });
  await assert.rejects(() => small.pay(requirements({ amount: HOLD, ttlSeconds: TTL }), "POST", url), /reservation cap/);
  const badTtl = requirements({ amount: HOLD, ttlSeconds: TTL });
  badTtl.accepts[0].extra.reservation!.ttlSeconds = MAX_RESERVATION_TTL_SECONDS + 1;
  await assert.rejects(
    () => new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, maxReservation: HOLD, now: () => T0 }).pay(badTtl, "POST", url),
    /ttl/,
  );

  const c = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, maxReservation: HOLD, now: () => T0 });
  const p = await c.pay(requirements({ amount: HOLD, ttlSeconds: TTL }), "POST", url);
  const wire = p.payload.reservation!;
  const r = parseReservation(wire.reservation);
  assert.equal(r.agent, AGENT);
  assert.equal(r.vendor, VENDOR);
  assert.equal(r.amount, HOLD);
  assert.equal(r.expiry, T0S + BigInt(TTL));
  assert.equal(await recoverReservationSigner(r, CHAIN_ID, TREASURY, wire.signature), AGENT);
  assert.deepEqual(c.reservation(VENDOR), r);
});

test("client: re-sends the same reservation while it covers; a new one after its amount is spent or near expiry", async () => {
  const clock = { t: T0 };
  const url = "https://vendor.example/v1/chat";
  const pr = requirements({ amount: HOLD, ttlSeconds: TTL });
  const c = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, maxReservation: HOLD, now: () => clock.t });
  const nonces: string[] = [];
  for (let i = 0; i < 6; i++) nonces.push((await c.pay(pr, "POST", url)).payload.reservation!.reservation.nonce);
  // calls 1-4 (cumulative 5_000..20_000) fit the 20_000 hold signed at cumulative 0; call 5 does not: a new one at 20_000
  assert.equal(new Set(nonces.slice(0, 4)).size, 1, "one signed reservation for the first 4 calls");
  assert.notEqual(nonces[4], nonces[0], "the 5th call exceeds the first hold");
  assert.equal(nonces[5], nonces[4]);
  clock.t += (TTL - 59) * 1000; // less than RESERVATION_MIN_LIFE_SECONDS (60) left
  assert.notEqual((await c.pay(pr, "POST", url)).payload.reservation!.reservation.nonce, nonces[5], "renewed near expiry");
});

test("client: resume continues a channel at the on-chain paid amount", async () => {
  const c = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, now: () => T0 });
  c.resume(VENDOR, 30_000n);
  const p = await c.pay(requirements(), "POST", "https://vendor.example/v1/chat");
  assert.equal(p.payload.receipt.cumulative, "35000");
});

// ---- vendor: off-chain check before spending gas on reserve()

test("checkReservation: valid; missing -> reservation_required; every wrong field -> invalid_reservation", async () => {
  const pr = requirements({ amount: HOLD, ttlSeconds: TTL });
  const policy = { amount: HOLD, ttlSeconds: TTL };
  const mk = () => new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, maxReservation: HOLD, now: () => T0 })
    .pay(pr, "POST", "https://vendor.example/v1/chat");
  const ok = await checkReservation(await mk(), pr.accepts[0], policy, T0);
  assert.equal(ok.ok, true);

  const none = await mk();
  delete none.payload.reservation;
  assert.deepEqual(await checkReservation(none, pr.accepts[0], policy, T0), { ok: false, reason: "reservation_required" });

  const resign = async (p: PaymentPayload, change: Partial<Reservation>, pk: Hex = AGENT_PK) => {
    const r = { ...parseReservation(p.payload.reservation!.reservation), ...change };
    p.payload.reservation = {
      reservation: { ...r, amount: r.amount.toString(), expiry: r.expiry.toString(), nonce: r.nonce.toString() },
      signature: await signReservation(pk, r, CHAIN_ID, TREASURY),
    };
    return p;
  };
  const bad = async (p: PaymentPayload) => (await checkReservation(p, pr.accepts[0], policy, T0)) as { ok: false; reason: string };
  assert.equal((await bad(await resign(await mk(), { agent: privateKeyToAccount(OTHER_PK).address }, OTHER_PK))).reason, "invalid_reservation", "not the receipt's agent");
  assert.equal((await bad(await resign(await mk(), { vendor: "0x000000000000000000000000000000000000dEaD" }))).reason, "invalid_reservation", "another vendor");
  assert.equal((await bad(await resign(await mk(), { amount: HOLD - 1n }))).reason, "invalid_reservation", "less than asked");
  assert.equal((await bad(await resign(await mk(), { expiry: T0S + 59n }))).reason, "invalid_reservation", "too little life left");
  assert.equal((await bad(await resign(await mk(), { expiry: T0S + 3601n }))).reason, "invalid_reservation", "beyond MAX_RESERVATION_TTL");
  assert.equal((await bad(await resign(await mk(), {}, OTHER_PK))).reason, "invalid_reservation", "signed by someone else");
  const tampered = await mk();
  tampered.payload.reservation!.reservation.amount = "999999";
  assert.equal((await bad(tampered)).reason, "invalid_reservation", "amount changed after signing");
});

// ---- the proxy: reserve before serving, redeem from the hold, release the rest

type Hold = { amount: bigint; expiry: bigint };

function fakeChain(clock: { t: number }) {
  const state = { reserveThrows: false, available: 1_000_000n };
  const paid = new Map<string, bigint>();
  const holds = new Map<string, Hold>();
  const log: string[] = [];
  const reserves: Reservation[] = [];
  let n = 0;
  const k = (a: string, v: string) => `${a.toLowerCase()}:${v.toLowerCase()}`;
  const deps = {
    now: () => clock.t,
    readAvailable: async (a: Hex, v: Hex) => state.available + (holds.get(k(a, v))?.amount ?? 0n),
    readPaid: async (a: Hex, v: Hex) => paid.get(k(a, v)) ?? 0n,
    readBrakeCause: async () => 0,
    readReservation: async (a: Hex, v: Hex) => {
      log.push("readReservation");
      return holds.get(k(a, v)) ?? { amount: 0n, expiry: 0n };
    },
    reserve: async (r: Reservation, signature: Hex) => {
      log.push("reserve");
      if (state.reserveThrows) throw new Error("execution reverted: OverHourlyLimit()");
      assert.equal(await recoverReservationSigner(r, CHAIN_ID, TREASURY, signature), r.agent, "the proxy submits the agent's signature");
      reserves.push(r);
      holds.set(k(r.agent, r.vendor), { amount: r.amount, expiry: r.expiry });
      return TX(++n);
    },
    redeem: async (receipt: Receipt) => {
      log.push(`redeem ${receipt.cumulative}`);
      const key = k(receipt.agent, receipt.vendor);
      const inc = receipt.cumulative - (paid.get(key) ?? 0n);
      const h = holds.get(key);
      if (h && h.amount > 0n && BigInt(Math.floor(clock.t / 1000)) <= h.expiry) h.amount -= inc < h.amount ? inc : h.amount;
      paid.set(key, receipt.cumulative);
      return TX(++n);
    },
    release: async (a: Hex, v: Hex) => {
      const h = holds.get(k(a, v));
      log.push(`release ${h?.amount ?? 0n}`);
      if (h) h.amount = 0n;
      return TX(++n);
    },
  };
  return { deps, state, paid, holds, log, reserves };
}

async function startSession(opts: { maxReservation?: bigint; thresholds?: { maxUnredeemed: bigint; maxAgeSeconds: number } } = {}) {
  const clock = { t: T0 };
  const chain = fakeChain(clock);
  const upstream: string[] = [];
  const upstreamFetch = (async () => {
    upstream.push("call");
    chain.log.push("upstream");
    return new Response(JSON.stringify({ ok: upstream.length }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const proxy = createVendorProxy({
    upstreamBaseUrl: "https://upstream.test/v1",
    upstreamApiKey: "k",
    price: PRICE,
    chainId: CHAIN_ID,
    treasury: TREASURY,
    asset: USDC,
    payTo: VENDOR,
    thresholds: opts.thresholds ?? { maxUnredeemed: 1_000_000n, maxAgeSeconds: 3600 },
    reservation: { amount: HOLD, ttlSeconds: TTL },
    deps: chain.deps,
    fetch: upstreamFetch,
  });
  const server = http.createServer((req, res) => void proxy.handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
  const client = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, maxReservation: opts.maxReservation ?? HOLD, now: () => clock.t });
  const pay = float402Fetch(client);
  const chat = () => pay(url, { method: "POST", headers: { "content-type": "application/json" }, body: CHAT_BODY });
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  return { proxy, url, clock, chain, upstream, client, chat, close };
}

const requiredError = (r: Response) => decodeHeader<{ error?: string }>(r.headers.get("payment-required") ?? "").error;

test("proxy: the first call reserves on chain BEFORE the upstream runs; later calls use the live hold", async () => {
  const s = await startSession();
  try {
    const first = await s.chat();
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    assert.deepEqual(s.chain.log, ["readReservation", "reserve", "upstream"], "reserve mined before the service");
    const pres = decodeHeader<{ extra: { reservationTransaction?: string } }>(first.headers.get("payment-response") ?? "");
    assert.equal(pres.extra.reservationTransaction, TX(1));
    assert.equal(s.chain.reserves[0].amount, HOLD);
    assert.equal(s.chain.reserves[0].expiry, T0S + BigInt(TTL));

    for (let i = 0; i < 2; i++) {
      const r = await s.chat();
      assert.equal(r.status, 200);
      await r.arrayBuffer();
    }
    assert.equal(s.chain.reserves.length, 1, "one reservation for the session");
    assert.equal(s.upstream.length, 3);
    assert.equal(s.chain.log.filter((x) => x.startsWith("redeem")).length, 0, "requests never redeem");
  } finally {
    s.close();
  }
});

test("proxy: no reservation, a refused reserve() or a bad reservation -> 402 with a reason; nothing is served", async () => {
  const s = await startSession();
  try {
    // an agent that ignores the request for a reservation
    const bare = await fetch(s.url, { method: "POST", body: CHAT_BODY });
    await bare.arrayBuffer();
    const pr = decodeHeader<PaymentRequired>(bare.headers.get("payment-required") ?? "");
    assert.deepEqual(pr.accepts[0].extra.reservation, { amount: "20000", ttlSeconds: 600 });
    const stripped = structuredClone(pr);
    delete stripped.accepts[0].extra.reservation;
    const payment = await new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, now: () => s.clock.t }).pay(stripped, "POST", s.url);
    payment.accepted = pr.accepts[0];
    const r1 = await fetch(s.url, { method: "POST", headers: { "payment-signature": encodeHeader(payment) }, body: CHAT_BODY });
    assert.equal(r1.status, 402);
    assert.equal(requiredError(r1), "reservation_required");

    // the treasury refuses the hold (e.g. the agent's hourly bucket): nothing served, nothing charged
    s.chain.state.reserveThrows = true;
    const r2 = await s.chat();
    assert.equal(r2.status, 402);
    assert.equal(requiredError(r2), "reservation_failed");
    assert.equal(s.client.cumulative(VENDOR), 0n, "the agent rolled its receipt back");

    // a reservation for less than asked
    s.chain.state.reserveThrows = false;
    const low = new Float402Client({ privateKey: AGENT_PK, maxAmountPerRequest: PRICE, maxReservation: HOLD, now: () => s.clock.t });
    const lowPr = structuredClone(pr);
    lowPr.accepts[0].extra.reservation!.amount = "10000";
    const lowPay = await low.pay(lowPr, "POST", s.url);
    lowPay.accepted = pr.accepts[0];
    const r3 = await fetch(s.url, { method: "POST", headers: { "payment-signature": encodeHeader(lowPay) }, body: CHAT_BODY });
    assert.equal(requiredError(r3), "invalid_reservation");

    assert.equal(s.upstream.length, 0, "the upstream never ran");
    assert.equal(s.chain.reserves.length, 0);
  } finally {
    s.close();
  }
});

test("proxy: endSession redeems ONE batch drawn from the hold, then releases the unused rest", async () => {
  const s = await startSession();
  try {
    for (let i = 0; i < 3; i++) await (await s.chat()).arrayBuffer();
    const end = await s.proxy.endSession(AGENT);
    assert.equal(end.error, undefined);
    assert.equal(end.redeem?.paid, 15_000n);
    assert.equal(end.released, 5_000n);
    assert.ok(end.releaseTx);
    assert.deepEqual(s.chain.log.filter((x) => /^(redeem|release)/.test(x)), ["redeem 15000", "release 5000"], "redeem first, then release");
    assert.equal(s.chain.holds.get(`${KEY}:${VENDOR.toLowerCase()}`)?.amount, 0n);
    // a second end has nothing to do
    const again = await s.proxy.endSession(AGENT);
    assert.equal(again.redeem, undefined);
    assert.equal(again.released, 0n);
  } finally {
    s.close();
  }
});

test("proxy: a hold is redeemed before it expires even below the thresholds; expired sessions are closed", async () => {
  const s = await startSession();
  try {
    for (let i = 0; i < 2; i++) await (await s.chat()).arrayBuffer();
    assert.deepEqual(await s.proxy.redeemDue(), [], "far from expiry, below the thresholds: nothing due");
    s.clock.t = T0 + (TTL - 60) * 1000; // RESERVATION_MIN_LIFE_SECONDS before the expiry
    const out = await s.proxy.redeemDue();
    assert.equal(out.length, 1);
    assert.equal(out[0].paid, 10_000n);
    assert.equal(s.chain.holds.get(`${KEY}:${VENDOR.toLowerCase()}`)?.amount, 10_000n, "drawn from the hold");
    assert.deepEqual(await s.proxy.endExpiredSessions(), [], "not expired yet");
    s.clock.t = T0 + (TTL + 1) * 1000;
    const ended = await s.proxy.endExpiredSessions();
    assert.equal(ended.length, 1);
    assert.equal(ended[0].released, 10_000n);
    assert.deepEqual(await s.proxy.endExpiredSessions(), [], "closed once");
  } finally {
    s.close();
  }
});

test("proxy: a reservation policy needs the reservation deps and a ttl the treasury accepts", () => {
  const base = {
    upstreamBaseUrl: "https://upstream.test/v1",
    upstreamApiKey: "k",
    price: PRICE,
    chainId: CHAIN_ID,
    treasury: TREASURY,
    asset: USDC,
    payTo: VENDOR,
    thresholds: { maxUnredeemed: 1n, maxAgeSeconds: 1 },
    deps: { readAvailable: () => 0n, readPaid: () => 0n, redeem: async () => TX(1) },
  };
  assert.throws(() => createVendorProxy({ ...base, reservation: { amount: HOLD, ttlSeconds: TTL } }), /readReservation/);
  const deps = { ...base.deps, readReservation: () => ({ amount: 0n, expiry: 0n }), reserve: async () => TX(1), release: async () => TX(2) };
  assert.throws(() => createVendorProxy({ ...base, deps, reservation: { amount: HOLD, ttlSeconds: 3601 } }), /ttlSeconds/);
  assert.throws(() => createVendorProxy({ ...base, deps, reservation: { amount: 0n, ttlSeconds: TTL } }), /amount/);
  assert.ok(createVendorProxy({ ...base, deps, reservation: { amount: HOLD, ttlSeconds: TTL } }));
});

test("readProxyConfig: PROXY_RESERVATION_AMOUNT / _TTL_SECONDS -> reservation; unset -> none", () => {
  const env = {
    PROXY_UPSTREAM_BASE_URL: "https://upstream.test/v1",
    PROXY_UPSTREAM_API_KEY: "k",
    PROXY_PRICE: "5000",
    PROXY_VENDOR_PRIVATE_KEY: VENDOR_PK,
    FLOAT402_TREASURY: TREASURY,
    FLOAT402_ASSET: USDC,
    RPC_URL: "http://127.0.0.1:9650/ext/bc/C/rpc",
  };
  assert.equal(readProxyConfig(env).reservation, undefined);
  assert.deepEqual(readProxyConfig({ ...env, PROXY_RESERVATION_AMOUNT: "20000" }).reservation, { amount: 20_000n, ttlSeconds: 600 });
  assert.deepEqual(
    readProxyConfig({ ...env, PROXY_RESERVATION_AMOUNT: "20000", PROXY_RESERVATION_TTL_SECONDS: "900" }).reservation,
    { amount: 20_000n, ttlSeconds: 900 },
  );
  assert.throws(() => readProxyConfig({ ...env, PROXY_RESERVATION_AMOUNT: "0.02" }), /PROXY_RESERVATION_AMOUNT/);
  assert.throws(() => readProxyConfig({ ...env, PROXY_RESERVATION_AMOUNT: "20000", PROXY_RESERVATION_TTL_SECONDS: "7200" }), /PROXY_RESERVATION_TTL_SECONDS/);
});
