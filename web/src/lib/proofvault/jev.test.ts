// Card G2-04 (shef test, test-first). Pure helpers for the Jev panel; no network.
// Enums mirror contracts/src/proofvault/IJevSentinel.sol: JevAction {Hold, Reduce, Exit},
// JevReason {HoldAction, BelowConfidence, ReduceAdvisory, Exited, ExitRetried, NothingToDo}.
import assert from "node:assert/strict";
import test from "node:test";
import { actionLabel, reasonLabel, modelName, confidenceText, describeJevRecord, jevAddress } from "./jev.ts";

const MODEL = "0x6a65762d6c617465737400000000000000000000000000000000000000000000"; // bytes32("jev-latest")
const HASH = "0x" + "ab".repeat(32);

test("enum labels follow IJevSentinel order and reject unknown values", () => {
  assert.deepEqual([0, 1, 2].map(actionLabel), ["Hold", "Reduce", "Exit"]);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(reasonLabel), [
    "Hold: recorded only",
    "Below confidence threshold: advisory only",
    "Reduce: advisory only",
    "Exited: market paused, funds pulled to reserve",
    "Exit retried: funds pulled again",
    "Nothing to do: market already paused and empty",
  ]);
  assert.equal(actionLabel(3), "Unknown");
  assert.equal(reasonLabel(6), "Unknown");
});

test("model id is bytes32 text, trailing zero bytes removed", () => {
  assert.equal(modelName(MODEL), "jev-latest");
  assert.equal(modelName("0x" + "00".repeat(32)), "");
});

test("confidence is shown in percent with one decimal", () => {
  assert.equal(confidenceText(8100), "81.0%");
  assert.equal(confidenceText(10000), "100.0%");
  assert.equal(confidenceText(0), "0.0%");
  assert.equal(confidenceText(7055), "70.5%");
});

test("an empty record (timestamp 0) means no decision yet", () => {
  const empty = { modelId: "0x" + "00".repeat(32), summaryHash: "0x" + "00".repeat(32), confidenceBps: 0, action: 0, executed: false, reason: 0, timestamp: 0n };
  assert.equal(describeJevRecord(empty), null);
});

test("a decision is summarized for the panel", () => {
  const rec = { modelId: MODEL, summaryHash: HASH, confidenceBps: 8100, action: 2, executed: true, reason: 3, timestamp: 1796400000n };
  assert.deepEqual(describeJevRecord(rec), {
    action: "Exit",
    confidence: "81.0%",
    model: "jev-latest",
    executed: true,
    reason: "Exited: market paused, funds pulled to reserve",
    summaryHash: HASH,
    timestamp: 1796400000,
  });
});

test("JevSentinel address: null, empty or zero address means not deployed", () => {
  assert.equal(jevAddress({ JevSentinel: null }), null);
  assert.equal(jevAddress({}), null);
  assert.equal(jevAddress({ JevSentinel: "0x" + "00".repeat(20) }), null);
  assert.equal(jevAddress({ JevSentinel: "not-an-address" }), null);
  const a = "0x0ffb5e13DAb4146fA2ca0acEA13CCBd2BDEe0a6C";
  assert.equal(jevAddress({ JevSentinel: a }), a);
});
