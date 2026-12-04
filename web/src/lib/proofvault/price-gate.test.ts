// Card G2-07 (shef test, test-first). Pure helpers for the Price Gate panel; no network.
// Mirrors contracts card G2-06: CircuitBreaker.oracleDeviationBps / referenceOracle and the new enum values
// TripCause.OracleDeviation (4) and Violation.TripConditionActive (15).
import assert from "node:assert/strict";
import test from "node:test";
import { deviationBps, gateState, gateText } from "./price-gate.ts";
import { TRIP_CAUSES, VIOLATIONS, label } from "./labels.ts";

const E24 = 10n ** 24n;
const ZERO = "0x0000000000000000000000000000000000000000";
const REF = "0x1111111111111111111111111111111111111111";

test("deviation = |market - reference| * 10_000 / reference, rounded down (same as the contract)", () => {
  assert.equal(deviationBps(10n * E24, 1n * E24), 90_000n); // Resolv: market says 10, real 1 -> 900%
  assert.equal(deviationBps(10n * E24, 99n * E24 / 10n), 101n);
  assert.equal(deviationBps(10n * E24, 102n * E24 / 10n), 196n);
  assert.equal(deviationBps(10n * E24, 98n * E24 / 10n), 204n);
  assert.equal(deviationBps(10n * E24, 10n * E24), 0n);
});

test("reference down or zero -> null deviation (contract returns uint256 max)", () => {
  assert.equal(deviationBps(10n * E24, 0n), null);
  assert.equal(deviationBps(10n * E24, null), null);
});

test("gate state: off / ok / blocked / reference-down; strict > limit", () => {
  assert.equal(gateState({ oracle: ZERO, maxDeviationBps: 0, marketPrice: 10n * E24, referencePrice: null }), "off");
  assert.equal(gateState({ oracle: REF, maxDeviationBps: 200, marketPrice: 10n * E24, referencePrice: 99n * E24 / 10n }), "ok");
  assert.equal(gateState({ oracle: REF, maxDeviationBps: 200, marketPrice: 10n * E24, referencePrice: 102n * E24 / 10n }), "ok");
  assert.equal(gateState({ oracle: REF, maxDeviationBps: 200, marketPrice: 10n * E24, referencePrice: 98n * E24 / 10n }), "blocked");
  assert.equal(gateState({ oracle: REF, maxDeviationBps: 200, marketPrice: 10n * E24, referencePrice: 1n * E24 }), "blocked");
  assert.equal(gateState({ oracle: REF, maxDeviationBps: 200, marketPrice: 10n * E24, referencePrice: null }), "reference-down");
  assert.equal(gateState({ oracle: REF, maxDeviationBps: 200, marketPrice: 10n * E24, referencePrice: 0n }), "reference-down");
});

test("plain text for the panel", () => {
  assert.equal(gateText("off"), "Price gate off: no independent price bound to this market");
  assert.equal(gateText("ok"), "Prices agree: new money allowed");
  assert.equal(gateText("blocked"), "Prices disagree: new money blocked, anyone can pull the funds");
  assert.equal(gateText("reference-down"), "Independent price unavailable: new money blocked (fail-closed)");
});

test("new enum labels appended in contract order", () => {
  assert.equal(TRIP_CAUSES.length, 5);
  assert.equal(label(TRIP_CAUSES, 4).en, "Oracle deviation");
  assert.equal(label(TRIP_CAUSES, 4).tr, "Fiyat kaynakları uyuşmuyor");
  assert.equal(VIOLATIONS.length, 16);
  assert.equal(label(VIOLATIONS, 15).en, "Trip condition active");
  assert.equal(label(VIOLATIONS, 15).tr, "Fren koşulu var");
});
