import assert from "node:assert/strict";
import test from "node:test";
import { fixed, utilization, deviation, secondsLeft } from "./format.ts";

test("formats token and NAV scales without losing large integer precision", () => {
  assert.equal(fixed(1234567890123456789012345678n, 18), "1,234,567,890.12");
  assert.equal(fixed(100012345n, 8, 4), "1.0001");
  assert.equal(fixed(1234567n, 6), "1.23");
  assert.equal(fixed(0n, 18), "0.00");
});
test("handles empty markets and signed NAV changes", () => {
  assert.equal(utilization(0n, 0n), "0.00");
  assert.equal(utilization(0n, 1n), "Unavailable");
  assert.equal(utilization(100n, 77n), "77.00");
  assert.equal(deviation(100n, 112n), "+12.00%");
  assert.equal(deviation(100n, 88n), "-12.00%");
  assert.equal(deviation(0n, 88n), "Unavailable");
});
test("countdowns stop at zero", () => {
  assert.equal(secondsLeft(105n, 100), 5);
  assert.equal(secondsLeft(95n, 100), 0);
});
