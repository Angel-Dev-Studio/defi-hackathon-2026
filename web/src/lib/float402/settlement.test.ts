import assert from "node:assert/strict";
import test from "node:test";
import { REDEEM_COST_USD, advise, roundUp2 } from "./settlement.ts";

const run = (callsPerDay: number) => {
  const a = advise({ callsPerDay, price: 0.005, hours: 24 });
  assert.ok(a.ok);
  return a;
};

test("redeem cost is derived from the measured estimate (about $0.0044)", () => {
  assert.ok(REDEEM_COST_USD > 0.0043 && REDEEM_COST_USD < 0.0045, String(REDEEM_COST_USD));
});

test("low usage: daily redemption, cost target not met", () => {
  const a = run(10);
  assert.equal(a.intervalMin, 24 * 60);
  assert.equal(a.batch, 10);
  assert.equal(a.costTargetMet, false);
});

test("medium usage: about every 2 hours", () => {
  const a = run(1000);
  assert.ok(a.intervalMin > 115 && a.intervalMin < 140, String(a.intervalMin));
  assert.equal(a.batch, 89);
  assert.equal(a.costTargetMet, true);
  assert.ok(a.costPerCall < 0.005 * 0.01 + 1e-9);
});

test("heavy usage: 5 minute floor, a few hundred calls, hourly limit about 25 USDC", () => {
  const a = run(100_000);
  assert.equal(a.intervalMin, 5);
  assert.ok(a.batch > 300 && a.batch < 400, String(a.batch));
  assert.equal(a.hourlyLimit, 25);
  assert.equal(a.costTargetMet, true);
});

test("receipt cap never exceeds the hourly limit and covers the batch", () => {
  for (const calls of [1, 10, 100, 1000, 10_000, 100_000, 1_000_000]) {
    const a = run(calls);
    assert.ok(a.receiptCap <= a.hourlyLimit, `${calls}`);
    assert.ok(a.receiptCap >= a.batch * 0.005 - 1e-12, `${calls}`);
  }
});

test("invalid input gives a validation error, no crash", () => {
  assert.deepEqual(advise({ callsPerDay: 100, price: 0, hours: 0 }), { ok: false, error: "price" });
  assert.deepEqual(advise({ callsPerDay: 100, price: 0.005, hours: 0 }), { ok: false, error: "hours" });
  assert.deepEqual(advise({ callsPerDay: 100, price: 0.005, hours: 25 }), { ok: false, error: "hours" });
  assert.deepEqual(advise({ callsPerDay: 0, price: 0.005, hours: 24 }), { ok: false, error: "calls" });
  assert.deepEqual(advise({ callsPerDay: Number.NaN, price: 0.005, hours: 24 }), { ok: false, error: "calls" });
});

test("roundUp2", () => {
  assert.equal(roundUp2(25.0000000001), 25);
  assert.equal(roundUp2(0.445), 0.45);
  assert.equal(roundUp2(1.735), 1.8);
});
