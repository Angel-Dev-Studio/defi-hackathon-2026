// Card F-27: the panel classifies the treasury v3 reservation events (card F-23: Reserved / ReservationUsed /
// ReservationReleased) from real logs, encoded and decoded with the exported Float402Treasury ABI; and every scanned
// treasury event name exists in that ABI. Pure: no network, no browser.
import assert from "node:assert/strict";
import test from "node:test";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, getAddress, type Abi, type AbiEvent, type Hash, type Hex } from "viem";
import treasuryAbi from "../../abi/float402/Float402Treasury.json" with { type: "json" };
import { en } from "../i18n/en.ts";
import { tr } from "../i18n/tr.ts";
import { toActivity, TREASURY_EVENT_NAMES, type RawLog } from "./activity.ts";

const abi = treasuryAbi as Abi;
const AGENT = getAddress("0x00000000000000000000000000000000000a6e47"); // decoded logs carry checksummed addresses
const VENDOR = getAddress("0x000000000000000000000000000000000000beef");
const TX = `0x${"ab".repeat(32)}` as Hash;

/** A log as the node returns it, then decoded like useActivity does (viem getLogs with the event ABI). */
function roundTrip(eventName: string, args: Record<string, unknown>): RawLog {
  const ev = abi.find((x) => x.type === "event" && x.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as [Hex, ...Hex[]];
  const plain = ev.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain, plain.map((i) => args[i.name!]));
  const d = decodeEventLog({ abi: [ev], data, topics });
  return { eventName: d.eventName as string, args: d.args as Record<string, unknown>, blockNumber: 7n, logIndex: 3, transactionHash: TX };
}

test("every scanned treasury event exists in the exported treasury ABI (v3 reservation events included)", () => {
  const names = new Set(abi.filter((x) => x.type === "event").map((x) => (x as AbiEvent).name));
  for (const n of TREASURY_EVENT_NAMES) assert.ok(names.has(n), `${n} missing from Float402Treasury.json`);
  for (const n of ["Reserved", "ReservationUsed", "ReservationReleased"]) assert.ok(TREASURY_EVENT_NAMES.includes(n), n);
});

test("Reserved -> reserved: agent, vendor, amount, expiry, nonce, payNow", () => {
  const x = toActivity(roundTrip("Reserved", { agent: AGENT, vendor: VENDOR, amount: 20_000n, expiry: 1_800_000_600n, nonce: 42n, payNow: false }));
  assert.deepEqual(x, {
    id: `${TX}-3`, block: 7n, logIndex: 3, tx: TX, time: null,
    kind: "reserved", agent: AGENT, vendor: VENDOR, amount: 20_000n, expiry: 1_800_000_600n, nonce: 42n, payNow: false,
  });
  const payNow = toActivity(roundTrip("Reserved", { agent: AGENT, vendor: VENDOR, amount: 1n, expiry: 2n, nonce: 3n, payNow: true }));
  assert.equal(payNow?.kind === "reserved" && payNow.payNow, true);
});

test("ReservationUsed -> reservationUsed: used and remaining", () => {
  const x = toActivity(roundTrip("ReservationUsed", { agent: AGENT, vendor: VENDOR, used: 15_000n, remaining: 5_000n }));
  assert.equal(x?.kind, "reservationUsed");
  assert.deepEqual(x?.kind === "reservationUsed" ? [x.agent, x.vendor, x.used, x.remaining] : null, [AGENT, VENDOR, 15_000n, 5_000n]);
});

test("ReservationReleased -> reservationReleased: amount and who released", () => {
  const by = getAddress("0x000000000000000000000000000000000000c0de");
  const x = toActivity(roundTrip("ReservationReleased", { agent: AGENT, vendor: VENDOR, amount: 5_000n, by }));
  assert.equal(x?.kind, "reservationReleased");
  assert.deepEqual(x?.kind === "reservationReleased" ? [x.agent, x.vendor, x.amount, x.by] : null, [AGENT, VENDOR, 5_000n, by]);
});

test("the three audit lines exist in EN and TR with the same placeholders", () => {
  const keys = ["audit.reserved", "audit.reservationUsed", "audit.reservationReleased"] as const;
  const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const k of keys) {
    assert.ok(en[k] && tr[k], k);
    assert.deepEqual(ph(tr[k]), ph(en[k]), k);
  }
  assert.deepEqual(ph(en["audit.reserved"]), ["agent", "amount", "until", "vendor"]);
  assert.deepEqual(ph(en["audit.reservationUsed"]), ["amount", "remaining", "vendor"]);
  assert.deepEqual(ph(en["audit.reservationReleased"]), ["amount", "vendor"]);
});

test("L1 freeze order: an agent deployment.json labels \"L1 demo agent\" stays eligible (6a5db52 regression)", async () => {
  const { l1FreezeAgents } = await import("./activity.ts");
  const drobe = getAddress("0xEa0Ce5397744B26f3c773496eBb087D8674437e6");
  const l1 = getAddress("0xA3776c6627d141e5E65E346130B2681e85dD820c");
  const set = (agent: typeof drobe, dailyLimit: bigint, block: bigint) =>
    ({ ...roundTrip("AgentSet", { agent, dailyLimit, hourlyLimit: 1n, perReceiptMax: 1n, agentId: 0n }), blockNumber: block });
  const items = [set(l1, 50_000n, 9n), set(drobe, 2_000_000n, 8n)].map((l) => toActivity(l)!);
  // the live v3 deployment.json lists both: the Drobe agent is a main agent, the L1 demo agent is the one to freeze
  const config = [{ address: drobe, label: "Drobe try-on agent" }, { address: l1, label: "L1 demo agent" }];
  assert.deepEqual(l1FreezeAgents(items, config), [{ address: l1, dailyLimit: 50_000n }]);
  // older deployments: the L1 agent is not in deployment.json at all
  assert.deepEqual(l1FreezeAgents(items, [config[0]]), [{ address: l1, dailyLimit: 50_000n }]);
  // a removed agent (daily limit 0) and a main agent are never offered
  const removed = [set(l1, 0n, 10n), ...[set(l1, 50_000n, 9n), set(drobe, 2_000_000n, 8n)]].map((l) => toActivity(l)!);
  assert.deepEqual(l1FreezeAgents(removed, config), []);
});
