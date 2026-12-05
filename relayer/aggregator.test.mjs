// node --test: aggregator URL choice and request/response shapes (no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { AGGREGATOR, aggregatorEndpoint, aggregatorBody, signedFromResponse } from "./lib.mjs";

test("default is the public Glacier aggregator, unchanged", () => {
  assert.deepEqual(aggregatorEndpoint({}), { url: AGGREGATOR, kind: "glacier" });
  assert.deepEqual(aggregatorEndpoint({ AGGREGATOR_URL: "  " }), { url: AGGREGATOR, kind: "glacier" });
  assert.deepEqual(aggregatorBody("glacier", "0xabcd", undefined), { message: "0xabcd" });
  assert.deepEqual(aggregatorBody("glacier", "0xabcd", "sub"), { message: "0xabcd", signingSubnetId: "sub" });
});

test("a Glacier AGGREGATOR_URL keeps the Glacier shape", () => {
  const url = "https://glacier-api.avax.network/v1/signatureAggregator/fuji/aggregateSignatures";
  assert.deepEqual(aggregatorEndpoint({ AGGREGATOR_URL: url }), { url, kind: "glacier" });
});

test("a local icm-services aggregator gets /aggregate-signatures and kebab-case", () => {
  assert.deepEqual(aggregatorEndpoint({ AGGREGATOR_URL: "http://localhost:18080" }), {
    url: "http://localhost:18080/aggregate-signatures",
    kind: "icm",
  });
  assert.deepEqual(aggregatorEndpoint({ AGGREGATOR_URL: "http://127.0.0.1:8080/aggregate-signatures" }), {
    url: "http://127.0.0.1:8080/aggregate-signatures",
    kind: "icm",
  });
  assert.deepEqual(aggregatorBody("icm", "0xabcd", "sub"), { message: "abcd", "signing-subnet-id": "sub" });
  assert.deepEqual(aggregatorBody("icm", "0xabcd"), { message: "abcd" });
});

test("both response shapes give a 0x signed message", () => {
  assert.equal(signedFromResponse({ signedMessage: "0x12" }), "0x12");
  assert.equal(signedFromResponse({ signedMessage: "12" }), "0x12");
  assert.equal(signedFromResponse({ "signed-message": "34" }), "0x34");
  assert.throws(() => signedFromResponse({ error: "x" }));
});
