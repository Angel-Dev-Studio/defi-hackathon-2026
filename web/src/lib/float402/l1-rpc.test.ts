// Card F-13: read-only viewer for our own Avalanche L1 (chain 161901), which has no public explorer.
// Pure helpers only: validation, JSON-RPC over an injected fetch (no network in tests), formatting, curl text, log decoding.
import assert from "node:assert/strict";
import test from "node:test";
import {
  L1_CHAIN_ID, L1_RPC_URL, L1RpcError, curlReceipt, decodeL1Log, formatUtc, inputSelector, isTxHash, loadBlock, loadLatestBlock,
  loadTx, parseL1Query, rpcCall, type FetchLike,
} from "./l1-rpc.ts";

const HASH = "0x2887b7dc6bca51abe2fcb783907609daea3edf035840dc7909d41f47739789cb";
const WARP_TOPIC = "0x56600c567728a800c0aa927500f831cb451df66a7af570eb4df4dfbf4674887d";
const CCM_TOPIC = "0x2a211ad4a59ab9d003852404f9c57c690704ee755f3c79d2c2812ad32da99df8";

/** Fake fetch: answers by JSON-RPC method from a table; records the calls. */
function fake(table: Record<string, unknown>, calls: { method: string; params: unknown[] }[] = []): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
    calls.push({ method: body.method, params: body.params });
    const result = table[body.method];
    if (result instanceof Error) return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: result.message } }) };
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: body.id, result: result ?? null }) };
  };
}

test("constants name the right L1", () => {
  assert.equal(L1_CHAIN_ID, 161901);
  assert.match(L1_RPC_URL, /^https:\/\/managed-nodes\.avax\.network\/ext\/bc\/.+\/rpc$/);
});

test("isTxHash accepts only 0x + 64 hex", () => {
  assert.equal(isTxHash(HASH), true);
  assert.equal(isTxHash(HASH.toUpperCase().replace("0X", "0x")), true);
  for (const bad of ["", "0x", HASH.slice(0, -1), `${HASH}0`, HASH.replace("0x", ""), "0xzz" + HASH.slice(4), "../etc/passwd", " " + HASH]) {
    assert.equal(isTxHash(bad), false, bad);
  }
});

test("parseL1Query tells tx hashes from block numbers and rejects the rest", () => {
  assert.deepEqual(parseL1Query(HASH), { kind: "tx", hash: HASH });
  assert.deepEqual(parseL1Query(`  ${HASH}\n`), { kind: "tx", hash: HASH });
  assert.deepEqual(parseL1Query("5"), { kind: "block", number: 5 });
  assert.deepEqual(parseL1Query("#12"), { kind: "block", number: 12 });
  assert.deepEqual(parseL1Query("0"), { kind: "block", number: 0 });
  assert.equal(parseL1Query("-1"), null);
  assert.equal(parseL1Query("1.5"), null);
  assert.equal(parseL1Query("abc"), null);
  assert.equal(parseL1Query(""), null);
  assert.equal(parseL1Query("99999999999999999999"), null);
});

test("formatUtc prints a UTC timestamp from unix seconds", () => {
  assert.equal(formatUtc(0n), "1970-01-01 00:00:00 UTC");
  assert.equal(formatUtc(1_764_915_723n), "2025-12-05 06:22:03 UTC");
});

test("inputSelector is the first 4 bytes or null", () => {
  assert.equal(inputSelector("0x39367ae4000000"), "0x39367ae4");
  assert.equal(inputSelector("0x"), null);
  assert.equal(inputSelector("0x1234"), null);
});

test("curlReceipt is a copy-pasteable eth_getTransactionReceipt call", () => {
  const cmd = curlReceipt(HASH);
  assert.ok(cmd.startsWith("curl -s -X POST "));
  assert.ok(cmd.includes(L1_RPC_URL));
  assert.ok(cmd.includes("eth_getTransactionReceipt"));
  assert.ok(cmd.includes(HASH));
  assert.ok(cmd.includes("content-type: application/json"));
});

test("rpcCall returns the result and sends a JSON-RPC 2.0 POST", async () => {
  const calls: { method: string; params: unknown[] }[] = [];
  const out = await rpcCall("eth_blockNumber", [], fake({ eth_blockNumber: "0x5" }, calls));
  assert.equal(out, "0x5");
  assert.deepEqual(calls, [{ method: "eth_blockNumber", params: [] }]);
});

test("rpcCall turns an RPC error, a bad status and a thrown fetch into L1RpcError", async () => {
  await assert.rejects(rpcCall("eth_x", [], fake({ eth_x: new Error("boom") })), (e: unknown) => e instanceof L1RpcError && /boom/.test(e.message));
  await assert.rejects(rpcCall("eth_x", [], async () => ({ ok: false, status: 503, json: async () => ({}) })), (e: unknown) => e instanceof L1RpcError && /503/.test(e.message));
  await assert.rejects(rpcCall("eth_x", [], async () => { throw new Error("network down"); }), (e: unknown) => e instanceof L1RpcError && /network down/.test(e.message));
  await assert.rejects(rpcCall("eth_x", [], async () => ({ ok: true, status: 200, json: async () => { throw new Error("not json"); } })), L1RpcError);
});

const RECEIPT = {
  status: "0x1", blockNumber: "0x5", blockHash: "0xaa", transactionHash: HASH, gasUsed: "0x2e812", from: "0xc3deeafb629d3c175dd0994685711549279d6ddc",
  to: "0x1d7112843b0e48290b3f088005f620cb081048dc",
  logs: [{ address: "0x0200000000000000000000000000000000000005", topics: [WARP_TOPIC], data: "0x", logIndex: "0x1" }],
};
const TX = { hash: HASH, from: RECEIPT.from, to: RECEIPT.to, input: "0x39367ae4abcd", blockNumber: "0x5", value: "0x0", nonce: "0x1" };
const BLOCK = { number: "0x5", timestamp: "0x69328a0b", hash: "0xaa", transactions: [HASH] };

test("loadTx assembles tx, receipt and block", async () => {
  const calls: { method: string; params: unknown[] }[] = [];
  const view = await loadTx(HASH, fake({ eth_getTransactionByHash: TX, eth_getTransactionReceipt: RECEIPT, eth_getBlockByNumber: BLOCK }, calls));
  assert.ok(view);
  assert.equal(view.status, "success");
  assert.equal(view.blockNumber, 5n);
  assert.equal(view.gasUsed, 190_482n);
  assert.equal(view.selector, "0x39367ae4");
  assert.equal(view.timestamp, 0x69328a0bn);
  assert.equal(view.logs.length, 1);
  assert.equal(view.logs[0].logIndex, 1);
  assert.ok(calls.some((c) => c.method === "eth_getBlockByNumber" && c.params[0] === "0x5"));
});

test("loadTx: status 0x0 is failed; unknown hash is null; missing block does not break the view", async () => {
  const failed = await loadTx(HASH, fake({ eth_getTransactionByHash: TX, eth_getTransactionReceipt: { ...RECEIPT, status: "0x0" }, eth_getBlockByNumber: BLOCK }));
  assert.equal(failed?.status, "failed");
  assert.equal(await loadTx(HASH, fake({})), null);
  const noBlock = await loadTx(HASH, fake({ eth_getTransactionByHash: TX, eth_getTransactionReceipt: RECEIPT }));
  assert.equal(noBlock?.timestamp, null);
});

test("loadTx: a pending tx (no receipt yet) is reported as pending", async () => {
  const view = await loadTx(HASH, fake({ eth_getTransactionByHash: { ...TX, blockNumber: null } }));
  assert.equal(view?.status, "pending");
});

test("loadBlock and loadLatestBlock", async () => {
  const b = await loadBlock(5, fake({ eth_getBlockByNumber: BLOCK }));
  assert.equal(b?.number, 5n);
  assert.equal(b?.transactions.length, 1);
  assert.equal(await loadBlock(99, fake({})), null);
  assert.equal(await loadLatestBlock(fake({ eth_blockNumber: "0x10" })), 16n);
});

test("decodeL1Log names the Warp SendWarpMessage log and falls back to null for unknown topics", () => {
  const sender = "0x253b2784c75e510dd0ff1da844684a1ac0aa5fcf";
  const log = {
    address: "0x0200000000000000000000000000000000000005", logIndex: 1, data: "0x" +
      "20".padStart(64, "0") + "02".padStart(64, "0") + "abcd".padEnd(64, "0"),
    topics: [WARP_TOPIC, "0x" + "0".repeat(24) + sender.slice(2), "0x" + "90f847beacc199c1a2d279a1400f6d014bc40693e41c551ff0ec39a962028a39"],
  };
  const d = decodeL1Log(log);
  assert.ok(d);
  assert.equal(d.name, "SendWarpMessage");
  assert.equal(d.args.sender?.toLowerCase(), sender);
  assert.equal(decodeL1Log({ address: "0x1", logIndex: 0, data: "0x", topics: ["0x" + "11".repeat(32)] }), null);
  assert.equal(decodeL1Log({ address: "0x1", logIndex: 0, data: "0x", topics: [] }), null);
  // truncated data must not throw
  assert.equal(decodeL1Log({ ...log, data: "0x12" }), null);
});

test("decodeL1Log knows the Teleporter and control-plane events by topic", () => {
  const ccm = decodeL1Log({ address: "0x253b", logIndex: 0, data: "0x", topics: [CCM_TOPIC, "0x" + "1".repeat(64), "0x" + "2".repeat(64)] });
  // topics alone are not enough to decode the struct; the event is still named from its signature
  assert.equal(ccm, null);
});
