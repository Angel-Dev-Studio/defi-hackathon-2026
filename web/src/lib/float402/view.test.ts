// Card F-07 (shef test, test-first). Pure view helpers of the Float402 panel; no network, no browser.
// - format.ts: USDC amounts (6 decimals, bigint only), calls per receipt, shares of a limit, brake cause names, and the x402
//   wire receipt (x402/src/receipt.ts WireReceipt: decimal strings for cumulative and deadline) parsed and validated.
// - quote.ts: a mirror of IFloat402ReceivablePool pricing (card F-03 NatSpec), used for labeled mock data and cross-checks.
// - cost.ts: "why Avalanche" numbers computed from their measured inputs (hazirlik/FLOAT402-VIDEO.md beat 4, DURUM 4 Dec).
// - mode.ts: live Fuji reads by default; labeled mock data only in a non-production build with ?mock=1.
import assert from "node:assert/strict";
import test from "node:test";
import { brakeCauseLabel, brakeCauseName, callsIn, parseWireReceipt, pct, shareBps, usdc, usdcExact } from "./format.ts";
import { cleanTx, l1State } from "./l1.ts";
import deployment from "./deployment.json" with { type: "json" };
import { poolQuote, riskPremiumBps } from "./quote.ts";
import { MEASURED, redeemCostE8, usdSig } from "./cost.ts";
import { dataMode } from "./mode.ts";

const DAY = 86_400n;

test("usdc: 6-decimal units, truncated to 2 places by default, thousands separators, never through Number", () => {
  assert.equal(usdc(0n), "0.00");
  assert.equal(usdc(1_234_567n), "1.23");
  assert.equal(usdc(1_234_567_890_123n), "1,234,567.89");
  assert.equal(usdc(123_456_789_012_345_678_901_234n), "123,456,789,012,345,678.90");
  assert.equal(usdc(1_234_567n, 4), "1.2345");
});

test("usdcExact: every non-zero decimal (per-call prices), at least 2 places", () => {
  assert.equal(usdcExact(0n), "0.00");
  assert.equal(usdcExact(1_500_000n), "1.50");
  assert.equal(usdcExact(100_000_000n), "100.00");
  assert.equal(usdcExact(1_000n), "0.001");
  assert.equal(usdcExact(44n), "0.000044");
  assert.equal(usdcExact(1_234_567_890n), "1,234.56789");
  assert.equal(usdcExact(-1_000n), "-0.001");
});

test("callsIn: how many paid calls an amount covers at a per-call price (floor); no price, no count", () => {
  assert.equal(callsIn(100_000n, 1_000n), 100n);
  assert.equal(callsIn(100_999n, 1_000n), 100n);
  assert.equal(callsIn(0n, 1_000n), 0n);
  assert.equal(callsIn(100_000n, 0n), null);
});

test("shareBps / pct: part of a limit in basis points (floor), shown with 2 decimals", () => {
  assert.equal(shareBps(62_500n, 100_000n), 6_250n);
  assert.equal(shareBps(1n, 3n), 3_333n);
  assert.equal(shareBps(150n, 100n), 15_000n, "not capped: the screen must be able to show an overrun");
  assert.equal(shareBps(5n, 0n), 0n, "an inactive agent (limit 0) is 0, not a crash");
  assert.equal(pct(6_250n), "62.50%");
  assert.equal(pct(0n), "0.00%");
  assert.equal(pct(10_000n), "100.00%");
});

test("brakeCauseName follows IFloat402Treasury.BrakeCause {None, Velocity, Sentinel, Owner, ControlPlane}", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(brakeCauseName), ["none", "velocity", "sentinel", "owner", "controlPlane"]);
  assert.equal(brakeCauseName(5), "unknown");
  assert.equal(brakeCauseName(-1), "unknown");
});

test("parseWireReceipt: the x402 float402 receipt as it travels (decimal strings) -> bigints, checksummed addresses", () => {
  const wire = {
    agent: "0x0ffb5e13dab4146fa2ca0acea13ccbd2bdee0a6c",
    vendor: "0x4444444444444444444444444444444444444444",
    cumulative: "100000",
    requestHash: "0x" + "ab".repeat(32),
    deadline: "1796500000",
  };
  assert.deepEqual(parseWireReceipt(wire), {
    agent: "0x0ffb5e13DAb4146fA2ca0acEA13CCBd2BDEe0a6C",
    vendor: "0x4444444444444444444444444444444444444444",
    cumulative: 100_000n,
    requestHash: "0x" + "ab".repeat(32),
    deadline: 1_796_500_000n,
  });
  assert.throws(() => parseWireReceipt({ ...wire, cumulative: "1.5" }), /cumulative/);
  assert.throws(() => parseWireReceipt({ ...wire, cumulative: "-1" }), /cumulative/);
  assert.throws(() => parseWireReceipt({ ...wire, cumulative: 100000 }), /cumulative/, "a JSON number may have lost precision");
  assert.throws(() => parseWireReceipt({ ...wire, agent: "0x123" }), /agent/);
  assert.throws(() => parseWireReceipt({ ...wire, vendor: undefined }), /vendor/);
  assert.throws(() => parseWireReceipt({ ...wire, requestHash: "0xabcd" }), /requestHash/);
  assert.throws(() => parseWireReceipt({ ...wire, deadline: "" }), /deadline/);
  assert.throws(() => parseWireReceipt(null), /receipt/);
  assert.throws(() => parseWireReceipt("receipt"), /receipt/);
});

test("riskPremiumBps: max(0, 500 - 50 s) + (s + d > 0 ? 2000 d / (s + d) : 0), floor", () => {
  assert.equal(riskPremiumBps(0n, 0n), 500n);
  assert.equal(riskPremiumBps(4n, 1n), 700n);
  assert.equal(riskPremiumBps(12n, 0n), 0n);
  assert.equal(riskPremiumBps(0n, 3n), 2_500n);
  assert.equal(riskPremiumBps(10n, 10n), 1_000n);
  assert.equal(riskPremiumBps(2n, 1n), 400n + 666n);
});

test("poolQuote mirrors the pool: entitled = face - holdbackRoom, discount on ceil(days), advance = entitled - discount", () => {
  const now = 1_796_500_000n;
  const r = { amount: 100_000_000n, disputed: 0n, holdbackBps: 1_000n, dueAt: now + 30n * DAY };
  // 90e6 * 1300 * 30 / 3_650_000 = 961_643.8 -> 961_643
  assert.deepEqual(poolQuote(r, now, 1_300n), { advance: 89_038_357n, entitled: 90_000_000n, discount: 961_643n, holdbackRoom: 10_000_000n });
  // one second past 30 days counts as 31 days
  assert.deepEqual(poolQuote({ ...r, dueAt: now + 30n * DAY + 1n }, now, 1_300n), {
    advance: 89_006_302n, entitled: 90_000_000n, discount: 993_698n, holdbackRoom: 10_000_000n,
  });
  // a dispute uses up holdback room; what the pool finances does not change
  assert.deepEqual(poolQuote({ ...r, disputed: 4_000_000n }, now, 1_300n), {
    advance: 89_038_357n, entitled: 90_000_000n, discount: 961_643n, holdbackRoom: 6_000_000n,
  });
  assert.throws(() => poolQuote({ ...r, dueAt: now }, now, 1_300n), /due/i, "AlreadyDue: nothing left to finance");
});

test("why Avalanche: redeem cost from its measured inputs, in 1e-8 USD; per call in a 100-call receipt", () => {
  assert.equal(MEASURED.redeemGasMedian, 99_877n);
  assert.equal(MEASURED.gasPriceWei, 7_500_000_000n);
  assert.equal(MEASURED.avaxUsdE8, 588_160_000n);
  const perRedeem = redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8);
  assert.equal(perRedeem, 440_577n); // 99,877 gas * 7.5 nAVAX * 5.8816 USD = 0.00440577 USD
  assert.equal(usdSig(perRedeem), "0.0044");
  assert.equal(usdSig(perRedeem / 100n), "0.000044");
  assert.equal(usdSig(4_460n), "0.000045", "rounded half up to 2 significant digits");
  assert.equal(usdSig(0n), "0");
});

test("dataMode: live by default; mock only outside production and only with ?mock=1", () => {
  assert.equal(dataMode("development", ""), "live");
  assert.equal(dataMode("development", "?mock=1"), "mock");
  assert.equal(dataMode("development", "?beat=2&mock=1"), "mock");
  assert.equal(dataMode("development", "?mock=0"), "live");
  assert.equal(dataMode("development", "?mock=true"), "live");
  assert.equal(dataMode("production", "?mock=1"), "live", "the deployed build never shows mock data");
  assert.equal(dataMode(undefined, "?mock=1"), "mock");
});

test("brakeCauseLabel: cause 4 is the human 'Frozen by the L1 control plane'; an unknown newer cause still reads as braked", () => {
  assert.equal(brakeCauseLabel(4), "Frozen by the L1 control plane");
  assert.equal(brakeCauseLabel(1), "Braked by the velocity rule");
  assert.equal(brakeCauseLabel(3), "Braked by the owner");
  assert.equal(brakeCauseLabel(99), "Braked on-chain");
  assert.equal(new Set([1, 2, 3, 4].map(brakeCauseLabel)).size, 4, "every cause has its own label");
});

const H1 = "0x" + "a1".repeat(32);
const H2 = "0x" + "b2".repeat(32);
const none = { orderTx: null, orderTxUrl: null, deliveryTx: null, fallbackUrl: null };

test("l1State: no order tx keeps the preview chip (never a claim without evidence)", () => {
  assert.deepEqual(l1State(none), { state: "preview", orderUrl: null, deliveryTx: null });
  assert.equal(l1State({ ...none, orderTx: "not-a-hash" }).state, "preview", "garbage is not evidence");
  assert.equal(l1State({ ...none, orderTxUrl: "javascript:alert(1)" }).state, "preview", "only http(s) links count");
});

test("l1State: an order tx without a delivery tx is 'ordered', never 'delivered'", () => {
  const s = l1State({ ...none, orderTx: H1, orderTxUrl: "https://l1.example/tx/" + H1 });
  assert.deepEqual(s, { state: "ordered", orderUrl: "https://l1.example/tx/" + H1, deliveryTx: null });
  assert.equal(l1State({ ...none, orderTx: H1 }).state, "ordered", "recorded without a link is still ordered, link-less");
  assert.equal(l1State({ ...none, orderTx: H1, deliveryTx: "0x1234" }).state, "ordered", "a malformed delivery hash is no delivery");
});

test("l1State: only a delivery tx makes it 'delivered'", () => {
  assert.deepEqual(l1State({ ...none, orderTx: H1, orderTxUrl: "https://l1.example/tx/1", deliveryTx: H2 }),
    { state: "delivered", orderUrl: "https://l1.example/tx/1", deliveryTx: H2 });
});

test("l1State: deployment.json's order link wins over the site.ts constant, which stays as the fallback", () => {
  assert.equal(l1State({ ...none, orderTx: H1, orderTxUrl: "https://a.example/1", fallbackUrl: "https://b.example/2" }).orderUrl, "https://a.example/1");
  assert.equal(l1State({ ...none, fallbackUrl: "https://b.example/2" }).orderUrl, "https://b.example/2");
  assert.equal(cleanTx(H1), H1);
  assert.equal(cleanTx(null), null);
});

test("deployment.json carries the F-10 keys with null-or-valid values (pre- and post-deploy)", () => {
  const nullOr = (v: unknown, ok: (x: string) => boolean) => v === null || (typeof v === "string" && ok(v));
  const addr = (x: string) => /^0x[0-9a-fA-F]{40}$/.test(x);
  const hash = (x: string) => /^0x[0-9a-fA-F]{64}$/.test(x);
  assert.ok("Float402ControlReceiver" in deployment);
  assert.ok(nullOr(deployment.Float402ControlReceiver, addr));
  const l1 = deployment.l1 as Record<string, unknown>;
  assert.deepEqual(Object.keys(l1).sort(), ["chainId", "deliveryTx", "governor", "name", "orderTx", "orderTxUrl"]);
  assert.equal(l1.chainId, 161901);
  assert.ok(nullOr(l1.governor, addr));
  assert.ok(nullOr(l1.orderTx, hash));
  assert.ok(nullOr(l1.deliveryTx, hash));
  assert.ok(nullOr(l1.orderTxUrl, (x) => /^https?:\/\/\S+$/.test(x)));
  assert.ok(nullOr(l1.name, (x) => x.length > 0));
});

// F-17 B1: amounts below 1 USDC keep their decimals (a 0.005 payment was shown as "0.00", a 0.02991 receivable as "0.02").
test("usdc: below 1 USDC every non-zero decimal shows (up to 6); from 1 USDC on it stays 2 places", () => {
  assert.equal(usdc(5_000n), "0.005");
  assert.equal(usdc(29_910n), "0.02991");
  assert.equal(usdc(20_000n), "0.02");
  assert.equal(usdc(500_000n), "0.50");
  assert.equal(usdc(999_999n), "0.999999", "truncated, never rounded up");
  assert.equal(usdc(1n), "0.000001");
  assert.equal(usdc(0n), "0.00");
  assert.equal(usdc(1_000_000n), "1.00");
  assert.equal(usdc(1_234_567n), "1.23");
  assert.equal(usdc(-5_000n), "-0.005");
  assert.equal(usdc(5_000n, 4), "0.0050", "an explicit places argument is honored");
});
