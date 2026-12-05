import test from "node:test";
import assert from "node:assert/strict";
import { rpcUrlList } from "./rpc-urls.ts";

const A = "https://a.example/rpc";
const B = "https://b.example/rpc";
const C = "http://c.example:8545";

test("config urls keep their order", () => {
  assert.deepEqual(rpcUrlList({ urls: [A, B] }), [A, B]);
});

test("env override comes first, config follows", () => {
  assert.deepEqual(rpcUrlList({ env: `${C}, ${B}`, urls: [A, B] }), [C, B, A]);
});

test("single rpcUrl is used when urls is missing, and after urls otherwise", () => {
  assert.deepEqual(rpcUrlList({ primary: A }), [A]);
  assert.deepEqual(rpcUrlList({ urls: [A], primary: B }), [A, B]);
});

test("duplicates are removed (trailing slash and case of host ignored)", () => {
  assert.deepEqual(rpcUrlList({ env: A, urls: [`${A}/`, "HTTPS://A.example/rpc", B] }), [A, B]);
});

test("non http(s) and garbage entries are dropped", () => {
  assert.deepEqual(
    rpcUrlList({ env: "ftp://x.example, javascript:alert(1), , not a url", urls: [A, "", "ws://w.example", 42 as never, null as never] }),
    [A],
  );
});

test("viem default is the last resort and is not duplicated", () => {
  assert.deepEqual(rpcUrlList({ urls: [A], fallback: [B] }), [A, B]);
  assert.deepEqual(rpcUrlList({ urls: [A, B], fallback: [B] }), [A, B]);
  assert.deepEqual(rpcUrlList({ fallback: [B] }), [B]);
});

test("empty and blank env are ignored", () => {
  assert.deepEqual(rpcUrlList({ env: "  ", urls: [A] }), [A]);
  assert.deepEqual(rpcUrlList({ env: undefined, urls: [A] }), [A]);
});
