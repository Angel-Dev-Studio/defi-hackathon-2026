// Card F-12: gasless relay validation, the L1 order builder against the CLI, and the <=100-block log windows. Pure: no network.
// - relay.ts: allow-list (target, selector, canonical calldata, value 0, BRAKE only, receiver only), the relay procedure with
//   fake chain access (relay off without a key, rate limit, refusal before any send when the call would revert, gas caps).
// - The web's L1 order builder vs contracts/script/Float402L1.s.sol: same order data, same actionHash, byte-identical submit
//   calldata for the same assertion (fixture = the CLI's freeze JSON, which is also the input of the real L1 order tx).
// - logs.ts: eth_getLogs windows never exceed 100 blocks (the public Fuji RPC refuses 101), bounded concurrency, bigint cache.
import assert from "node:assert/strict";
import test from "node:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, toFunctionSelector, type Abi, type AbiFunction, type Address, type Hex } from "viem";
import approverJson from "../../abi/float402/PasskeyApprover.json" with { type: "json" };
import fixture from "./relay.fixture.json" with { type: "json" };
import { fromCacheJson, logWindows, mapLimited, MAX_LOG_RANGE, toCacheJson } from "./logs.ts";
import { toWebAuthnAuth } from "./passkey.ts";
import {
  BRAKE, checkApproverCall, checkGovernorCall, clientIp, decodeFreezeOrder, EXECUTE_SELECTOR, executeCalldata, freezeOrderData, governorAbi,
  governorActionHash, rateLimiter, relayCall, submitCalldata, SUBMIT_SELECTOR, validKey, type RelayDeps, type WebAuthnAuthArg,
} from "./relay.ts";

const GOV = fixture.governor as Address;
const RCV = fixture.target as Address;
const AGENT = fixture.agent as Address;
const APPROVER = "0x739C6Ca3a4cc355BEa72EDF2DE5e70e53dec7056" as Address;
const TREASURY = "0x4ED6F42198017Efe13ba0834E09F74B09ad16C31" as Address;
const cliAuth = () => decodeFunctionData({ abi: governorAbi, data: fixture.calldata as Hex }).args[2] as WebAuthnAuthArg;
const sampleAuth: WebAuthnAuthArg = {
  authenticatorData: `0x${"11".repeat(32)}0500000001`, clientDataJSON: '{"type":"webauthn.get","challenge":"x"}', challengeIndex: 23n, typeIndex: 1n,
  r: `0x${"22".repeat(32)}`, s: `0x${"33".repeat(32)}`,
};

// ---------------------------------------------------------------- selectors and the CLI comparison

test("selectors: execute matches the compiled PasskeyApprover ABI, submit matches the CLI calldata", () => {
  const ex = (approverJson as Abi).find((x): x is AbiFunction => x.type === "function" && x.name === "execute")!;
  assert.equal(EXECUTE_SELECTOR, toFunctionSelector(ex));
  assert.equal(SUBMIT_SELECTOR, fixture.calldata.slice(0, 10));
});

test("L1 order: the web builds the CLI's order data, actionHash and submit calldata byte for byte", () => {
  const data = freezeOrderData(AGENT);
  const cli = decodeFunctionData({ abi: governorAbi, data: fixture.calldata as Hex }).args as readonly [Address, Hex, WebAuthnAuthArg];
  assert.equal(cli[0].toLowerCase(), RCV.toLowerCase());
  assert.equal(data, cli[1], "abi.encode(uint8(1), abi.encode(agent))");
  assert.equal(governorActionHash(BigInt(fixture.chainId), GOV, BigInt(fixture.nonce), RCV, data), fixture.actionHash);
  assert.equal(submitCalldata(RCV, data, cliAuth()), fixture.calldata.toLowerCase());
  // the chain id, governor and nonce are all bound: any other value gives another challenge
  assert.notEqual(governorActionHash(43113n, GOV, 0n, RCV, data), fixture.actionHash);
  assert.notEqual(governorActionHash(161901n, GOV, 1n, RCV, data), fixture.actionHash);
});

test("L1 order: the browser's assertion parser yields the CLI's WebAuthnAuth for the same assertion (DER signature in)", () => {
  const a = cliAuth();
  const der = (v: Hex) => {
    let b = Buffer.from(v.slice(2), "hex");
    while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
    if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
    return Buffer.concat([Buffer.from([0x02, b.length]), b]);
  };
  const body = Buffer.concat([der(a.r), der(a.s)]);
  const sig = Buffer.concat([Buffer.from([0x30, body.length]), body]);
  const parsed = toWebAuthnAuth({
    authenticatorData: Buffer.from(a.authenticatorData.slice(2), "hex"),
    clientDataJSON: new TextEncoder().encode(a.clientDataJSON),
    signature: sig,
  }, fixture.actionHash);
  assert.deepEqual(parsed, a);
  assert.equal(submitCalldata(RCV, freezeOrderData(AGENT), parsed), fixture.calldata.toLowerCase());
});

test("decodeFreezeOrder: BRAKE for a non-zero agent only, canonical only", () => {
  assert.deepEqual(decodeFreezeOrder(freezeOrderData(AGENT)), { agent: AGENT });
  const lower = encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [2, encodeAbiParameters([{ type: "address" }], [AGENT])]);
  assert.equal(decodeFreezeOrder(lower), null, "LOWER_LIMITS (2) is not relayed");
  assert.equal(decodeFreezeOrder(freezeOrderData("0x0000000000000000000000000000000000000000")), null);
  assert.equal(decodeFreezeOrder(`${freezeOrderData(AGENT)}00`), null, "trailing byte");
  assert.equal(decodeFreezeOrder("0x1234"), null);
  assert.equal(BRAKE, 1);
});

// ---------------------------------------------------------------- the L1 allow-list

test("checkGovernorCall: accepts the real CLI order; refuses another target, selector, receiver, action, value or shape", () => {
  const o = { governor: GOV, receiver: RCV };
  const ok = checkGovernorCall({ to: fixture.governor, data: fixture.calldata }, o);
  assert.equal(ok.ok, true);
  const code = (body: unknown, opts = o) => { const r = checkGovernorCall(body, opts); return r.ok ? 200 : r.status; };
  assert.equal(code({ to: RCV, data: fixture.calldata }), 403, "to must be the governor");
  assert.equal(code({ to: GOV, data: executeCalldata(RCV, "0x", 1n, sampleAuth) }), 403, "selector must be submit");
  assert.equal(code({ to: GOV, data: encodeFunctionData({ abi: governorAbi, functionName: "nonce" }) }), 403);
  assert.equal(code({ to: GOV, data: submitCalldata(TREASURY, freezeOrderData(AGENT), cliAuth()) }), 403, "order must go to the receiver");
  const lower = encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [2, encodeAbiParameters([{ type: "address" }, { type: "uint128" }, { type: "uint128" }, { type: "uint128" }], [AGENT, 1n, 1n, 1n])]);
  assert.equal(code({ to: GOV, data: submitCalldata(RCV, lower, cliAuth()) }), 403, "BRAKE only");
  assert.equal(code({ to: GOV, data: fixture.calldata, value: "1" }), 400, "value must be 0");
  assert.equal(code({ to: GOV, data: fixture.calldata, value: 0 }), 200);
  assert.equal(code({ to: GOV, data: fixture.calldata, gas: "1" }), 400, "no extra fields");
  assert.equal(code({ to: GOV, data: `${fixture.calldata}00` }), 400, "non-canonical (trailing byte)");
  assert.equal(code({ to: GOV, data: `${fixture.calldata.slice(0, 200)}` }), 400, "truncated");
  assert.equal(code({ to: GOV, data: "0x39367ae4zz" }), 400);
  assert.equal(code({ to: GOV, data: `0x39367ae4${"00".repeat(9000)}` }), 413);
  assert.equal(code(null), 400);
  assert.equal(code([]), 400);
  assert.equal(code({ to: GOV, data: fixture.calldata }, { governor: null as unknown as Address, receiver: RCV }), 503, "no governor in deployment.json");
});

// ---------------------------------------------------------------- the Fuji allow-list

test("checkApproverCall: only execute on the deployed approver, canonical calldata", () => {
  const unbrake = `0x61f658b5${"00".repeat(12)}${AGENT.slice(2).toLowerCase()}` as Hex;
  const good = executeCalldata(TREASURY, unbrake, 1_800_000_000n, sampleAuth);
  const r = checkApproverCall({ to: APPROVER.toLowerCase(), data: good }, APPROVER);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.to, APPROVER);
  const code = (body: unknown, ap: Address | null = APPROVER) => { const x = checkApproverCall(body, ap); return x.ok ? 200 : x.status; };
  assert.equal(code({ to: TREASURY, data: good }), 403, "target must be the approver");
  assert.equal(code({ to: APPROVER, data: unbrake }), 403, "a bare treasury call is not relayed");
  const addKey = encodeFunctionData({ abi: approverJson as Abi, functionName: "addKey", args: [`0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`] });
  assert.equal(code({ to: APPROVER, data: addKey }), 403, "self-administration only through execute (passkey-signed)");
  assert.equal(code({ to: APPROVER, data: fixture.calldata }), 403, "submit is not an approver call");
  assert.equal(code({ to: APPROVER, data: `${good}00` }), 400);
  assert.equal(code({ to: APPROVER, data: good, value: "0x1" }), 400);
  assert.equal(code({ to: "0x1234", data: good }), 400);
  assert.equal(code({ to: APPROVER, data: good }, null), 503);
});

// ---------------------------------------------------------------- the relay procedure

function fakeDeps(over: Partial<RelayDeps> = {}) {
  const calls: string[] = [];
  const deps: RelayDeps = {
    configured: true,
    allow: () => true,
    simulate: async () => { calls.push("simulate"); },
    estimateGas: async () => { calls.push("estimate"); return 200_000n; },
    gasPrice: async () => 1_000_000_001n,
    send: async (_to, _data, gas) => { calls.push(`send ${gas}`); return `0x${"ab".repeat(32)}`; },
    reason: (e) => (e instanceof Error ? e.message : "?"),
    maxGas: 800_000n,
    maxGasPrice: 50_000_000_000n,
    ...over,
  };
  return { deps, calls };
}
const l1Check = (b: unknown) => checkGovernorCall(b, { governor: GOV, receiver: RCV });
const body = { to: fixture.governor, data: fixture.calldata };

test("relayCall: no relayer key -> 503 with the wallet fallback, nothing simulated or sent", async () => {
  const { deps, calls } = fakeDeps({ configured: false });
  const r = await relayCall(body, "1.2.3.4", deps, l1Check);
  assert.equal(r.status, 503);
  assert.equal(r.body.fallback, "wallet");
  assert.deepEqual(calls, []);
});

test("relayCall: a call that would revert is refused before any gas is spent", async () => {
  const { deps, calls } = fakeDeps({ simulate: async () => { calls.push("simulate"); throw new Error("InvalidPasskeySignature"); } });
  const r = await relayCall(body, "1.2.3.4", deps, l1Check);
  assert.equal(r.status, 422);
  assert.equal(r.body.refused, true);
  assert.match(String(r.body.error), /InvalidPasskeySignature/);
  assert.deepEqual(calls, ["simulate"]);
  const est = fakeDeps({ estimateGas: async () => { throw new Error("execution reverted"); } });
  assert.equal((await relayCall(body, "x", est.deps, l1Check)).status, 422);
  assert.ok(!est.calls.some((c) => c.startsWith("send")));
});

test("relayCall: allow-list refusals never reach the chain", async () => {
  const { deps, calls } = fakeDeps();
  const r = await relayCall({ to: RCV, data: fixture.calldata }, "1.2.3.4", deps, l1Check);
  assert.equal(r.status, 403);
  assert.deepEqual(calls, []);
});

test("relayCall: gas cap, gas price cap, unusable relayer, rate limit", async () => {
  const big = fakeDeps({ estimateGas: async () => 900_000n });
  assert.equal((await relayCall(body, "x", big.deps, l1Check)).status, 422);
  assert.ok(!big.calls.some((c) => c.startsWith("send")));
  const spike = fakeDeps({ gasPrice: async () => 60_000_000_000n });
  assert.equal((await relayCall(body, "x", spike.deps, l1Check)).status, 503);
  assert.ok(!spike.calls.some((c) => c.startsWith("send")));
  const off = fakeDeps({ unusable: async () => "the L1 relayer is not enabled on our L1's transaction allow-list" });
  const offR = await relayCall(body, "x", off.deps, l1Check);
  assert.equal(offR.status, 503);
  assert.deepEqual(off.calls, []);
  const limited = fakeDeps({ allow: () => false });
  assert.equal((await relayCall(body, "x", limited.deps, l1Check)).status, 429);
  assert.deepEqual(limited.calls, []);
});

test("relayCall: success sends once with value 0 semantics, estimate + 30% (capped), returns the hash", async () => {
  const { deps, calls } = fakeDeps();
  const r = await relayCall(body, "1.2.3.4", deps, l1Check);
  assert.equal(r.status, 200);
  assert.equal(r.body.hash, `0x${"ab".repeat(32)}`);
  assert.equal(r.body.gasLimit, "260000");
  assert.deepEqual(calls, ["simulate", "estimate", "send 260000"]);
  const near = fakeDeps({ estimateGas: async () => 700_000n });
  await relayCall(body, "x", near.deps, l1Check);
  assert.deepEqual(near.calls.at(-1), "send 800000", "1.3x is capped at maxGas");
});

test("rateLimiter: per IP and global, sliding window", () => {
  let t = 0;
  const allow = rateLimiter({ perIp: 2, global: 3, windowMs: 1_000, now: () => t });
  assert.equal(allow("a"), true);
  assert.equal(allow("a"), true);
  assert.equal(allow("a"), false, "per-IP limit");
  assert.equal(allow("b"), true);
  assert.equal(allow("c"), false, "global limit");
  t = 1_001;
  assert.equal(allow("a"), true, "window slid");
});

test("clientIp and validKey", () => {
  const h = (m: Record<string, string>) => (n: string) => m[n] ?? null;
  assert.equal(clientIp(h({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" })), "9.9.9.9");
  assert.equal(clientIp(h({ "x-real-ip": "8.8.8.8" })), "8.8.8.8");
  assert.equal(clientIp(h({})), "unknown");
  assert.equal(validKey(undefined), false);
  assert.equal(validKey(""), false);
  assert.equal(validKey(`0x${"0".repeat(64)}`), false);
  assert.equal(validKey("0x1234"), false);
  assert.equal(validKey(`0x${"a1".repeat(32)}`), true);
});

// ---------------------------------------------------------------- log windows

test("logWindows: inclusive windows of at most 100 blocks, nothing skipped or repeated", () => {
  assert.equal(MAX_LOG_RANGE, 100n);
  const w = logWindows(62_121_996n, 62_122_471n);
  assert.equal(w.length, 5);
  assert.deepEqual(w[0], [62_121_996n, 62_122_095n]);
  assert.deepEqual(w.at(-1), [62_122_396n, 62_122_471n]);
  for (let i = 0; i < w.length; i++) {
    assert.ok(w[i][1] - w[i][0] + 1n <= 100n);
    if (i) assert.equal(w[i][0], w[i - 1][1] + 1n);
  }
  assert.deepEqual(logWindows(5n, 5n), [[5n, 5n]]);
  assert.deepEqual(logWindows(6n, 5n), []);
  assert.equal(logWindows(0n, 99_999n, 100n, 60).length, 60);
  assert.throws(() => logWindows(0n, 1n, 0n));
});

test("mapLimited: keeps order, never more than `limit` in flight, rejects on the first error", async () => {
  let inFlight = 0;
  let peak = 0;
  const out = await mapLimited([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5 * (8 - x)));
    inFlight--;
    return x * 10;
  });
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70]);
  assert.equal(peak, 3);
  await assert.rejects(mapLimited([1, 2, 3], 2, async (x) => { if (x === 2) throw new Error("rpc"); return x; }), /rpc/);
});

test("scan cache JSON keeps bigints", () => {
  const v = { cursor: 62_122_472n, items: [{ id: "a", block: 1n, time: null, amount: 5_000n }] };
  assert.deepEqual(fromCacheJson(toCacheJson(v)), v);
});
