#!/usr/bin/env node
// F-36: what the approver accepts before / after `harden`, measured on a LOCAL anvil fork of Fuji (never on Fuji itself).
//
//   anvil --fork-url https://avalanche-fuji-c-chain-rpc.publicnode.com --port 8547
//   node scripts/f402-fuji-run.mjs harden --go --rpc http://127.0.0.1:8547 --no-web     (the real runner, against the FORK)
//   node scripts/f402-harden-fork-check.mjs --rpc http://127.0.0.1:8547 [--env-dir <dir with .env.float402>] [--mutate]
//        [--readd-setup] [--drop-backup]
// The fork run of the runner appends to contracts/deployments/43113-float402{,-demo}.json: `git checkout` them afterwards.
//
// Read-only part (always): the registered keys with their role (SETUP / CEO / BACKUP / CFO from the public X in .env.float402),
// thresholds, nonce, unbrake class, agent brake cause; then eth_call probes of approver.execute with each software key:
//   - critical probe   treasury.brake(agent) (owner brake, not flagged operational -> critical): 1st approval simulates as
//                      "recorded, not executed" (empty return) or BadSignature for an unregistered key
//   - operational probe treasury.unbrake(agent): the agent is braked first on the fork when --mutate is given
// --mutate (fork only): sends real fork transactions: critical brake with two software keys, then unbrake with one software key,
//   then a CEO-only approval of a critical action left pending (what the CFO phone would complete).
// --readd-setup (fork only, with --mutate): undoes harden, approver.addKey(SETUP) approved by CEO + BACKUP.
// --drop-backup (fork only, with --mutate): also removes the BACKUP software key (variant "harden+": critical then needs the CFO).
// Software P-256 scalars come from <env-dir>/.env.float402 (SETUP_P256_KEY, CEO_P256_KEY, BACKUP_P256_KEY) and are never printed.
// F-52: after replace-ceo and harden, pass the throwaway CEO scalar only via F402_FORK_CEO_P256_KEY to verify the new quorum.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(join(root, "x402", "package.json"));
const { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, decodeErrorResult, defineChain } = req("viem");
const { privateKeyToAccount } = req("viem/accounts");
const { softPasskey, assertion } = await import(pathToFileURL(join(root, "x402", "demo", "passkey.ts")).href);

const argv = process.argv.slice(2);
const opt = (n, d) => (argv.indexOf(n) >= 0 ? argv[argv.indexOf(n) + 1] : d);
const flag = (n) => argv.includes(n);
const RPC = opt("--rpc", "http://127.0.0.1:8547");
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(RPC)) {
  console.error("STOP: this check runs only against a local anvil fork (127.0.0.1)");
  process.exit(1);
}
const envDir = resolve(opt("--env-dir", process.env.F402_ENV_DIR || root));
const readEnv = (p) => {
  const o = {};
  if (existsSync(p)) for (const l of readFileSync(p, "utf8").split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/); if (m) o[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
  return o;
};
const base = readEnv(join(envDir, ".env"));
const f402 = readEnv(join(envDir, ".env.float402"));
const dep = JSON.parse(readFileSync(join(root, "contracts", "deployments", "43113-float402.json"), "utf8"));
const AP = dep.PasskeyApprover, T = dep.Float402Treasury, AGENT = dep.agent;

const chain = defineChain({ id: 43113, name: "Fuji fork", nativeCurrency: { name: "AVAX", symbol: "AVAX", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain, transport: http(RPC) });
if ((await pub.getChainId()) !== 43113) throw new Error("not a Fuji fork (chain id != 43113)");
const ap = parseAbi([
  "function execute(address target, bytes data, uint256 deadline, (bytes authenticatorData, string clientDataJSON, uint256 challengeIndex, uint256 typeIndex, bytes32 r, bytes32 s) auth) returns (bytes)",
  "function actionHash(address target, bytes data, uint256 deadline, uint256 n) view returns (bytes32)",
  "function nonce() view returns (uint256)", "function opThreshold() view returns (uint256)", "function critThreshold() view returns (uint256)",
  "function keyCount() view returns (uint256)", "function keyAt(uint256) view returns (bytes32, bytes32)", "function isKey(bytes32, bytes32) view returns (bool)",
  "function isOperational(address, bytes4) view returns (bool)", "function approvalCount(bytes32) view returns (uint256)",
  "function classOf(address target, bytes data) view returns (uint8)",
  "function hasApproved(bytes32, bytes32, bytes32) view returns (bool)", "function removeKey(bytes32 qx, bytes32 qy)", "function addKey(bytes32 qx, bytes32 qy)",
  "error BadSignature()", "error Expired()", "error TargetNotAllowed()", "error AlreadyApproved()", "error AlreadyExecuted()", "error InvalidThreshold()", "error UnknownKey()",
]);
const tr = parseAbi(["function brake(address agent)", "function unbrake(address agent)", "function brakeCause(address) view returns (uint8)", "error NotSentinelOrOwner()", "error NotOwner()"]);
const rd = (fn, args = [], abi = ap, address = AP) => pub.readContract({ address, abi, functionName: fn, args });

const soft = {};
for (const r of ["SETUP", "CEO", "BACKUP"]) if (f402[`${r}_P256_KEY`]) soft[r] = softPasskey(BigInt(f402[`${r}_P256_KEY`]));
const forkCeoScalar = process.env.F402_FORK_CEO_P256_KEY;
if (forkCeoScalar) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(forkCeoScalar)) throw new Error("invalid F402_FORK_CEO_P256_KEY");
  if (flag("--readd-setup") || flag("--drop-backup")) throw new Error("the F-52 rehearsal checks the hardened state without changing the key set");
  soft.CEO_DEVICE = softPasskey(BigInt(forkCeoScalar));
}
const role = (qx) => {
  if (soft.CEO_DEVICE?.qx === qx.toLowerCase()) return "CEO (device passkey stand-in)";
  for (const r of ["SETUP", "CEO", "BACKUP", "CFO"]) if ((f402[`${r}_PASSKEY_X`] || "").toLowerCase() === qx.toLowerCase()) return r === "CFO" ? "CFO (phone passkey)" : `${r} (software)`;
  return "unknown";
};
const relayer = privateKeyToAccount(base.PRIVATE_KEY);
const wallet = createWalletClient({ account: relayer, chain, transport: http(RPC) });
const say = (s = "") => console.log(s);
const sel = { unbrake: "0x61f658b5" };

async function state(title) {
  const n = Number(await rd("keyCount"));
  say(`\n== ${title}`);
  say(`  keys ${n} · opThreshold ${await rd("opThreshold")} · critThreshold ${await rd("critThreshold")} · nonce ${await rd("nonce")} · unbrake operational ${await rd("isOperational", [T, sel.unbrake])} · agent brakeCause ${await rd("brakeCause", [AGENT], tr, T)}`);
  for (let i = 0; i < n; i++) { const [qx] = await rd("keyAt", [BigInt(i)]); say(`    key${i} ${qx.slice(0, 12)}… ${role(qx)}`); }
}

const deadlineOf = async () => (await pub.getBlock()).timestamp + 3600n;
async function signed(target, data, key, deadline, n) {
  const challenge = await rd("actionHash", [target, data, deadline, n ?? (await rd("nonce"))]);
  return { challenge, args: [target, data, deadline, assertion(key, challenge)] };
}
function why(e) {
  for (let x = e; x; x = x.cause) if (x.data?.errorName) return x.data.errorName; // viem ContractFunctionRevertedError
  const d = e?.cause?.raw ?? e?.cause?.data ?? e?.data;
  if (typeof d === "string" && d.length >= 10) {
    for (const abi of [ap, tr]) { try { return decodeErrorResult({ abi, data: d }).errorName; } catch {} }
    return d.slice(0, 10);
  }
  return e?.shortMessage?.split("\n")[0] ?? String(e);
}
/** eth_call of approver.execute signed by `who`: returns "recorded (k/m, not executed)", "EXECUTES" or the revert name */
async function probe(label, target, data, who, deadline) {
  const key = soft[who];
  const { challenge, args } = await signed(target, data, key, deadline ?? (await deadlineOf()));
  try {
    await pub.simulateContract({ address: AP, abi: ap, functionName: "execute", args, account: relayer });
    const required = (await rd("classOf", [target, data])) === 1 ? await rd("critThreshold") : await rd("opThreshold");
    const executed = (await rd("approvalCount", [challenge])) + 1n >= required;
    say(`  [probe] ${label} signed by ${who}: ${executed ? "EXECUTES" : "approval recorded, not executed (needs one more key)"}`);
    return executed ? "exec" : "recorded";
  } catch (e) {
    say(`  [probe] ${label} signed by ${who}: REVERTS ${why(e)}`);
    return why(e);
  }
}
async function send(label, target, data, who, deadline) {
  const { challenge, args } = await signed(target, data, soft[who], deadline);
  const hash = await wallet.writeContract({ address: AP, abi: ap, functionName: "execute", args, gas: 1_500_000n });
  const rc = await pub.waitForTransactionReceipt({ hash });
  say(`  [fork tx] ${label} approval by ${who}: ${rc.status} gas ${rc.gasUsed} · approvals now ${await rd("approvalCount", [challenge])}`);
  if (rc.status !== "success") throw new Error(`${label} reverted`);
  return challenge;
}
async function twoKeys(label, target, data, a, b) {
  const deadline = await deadlineOf();
  await send(label, target, data, a, deadline);
  await send(label, target, data, b, deadline);
}

const brakeData = encodeFunctionData({ abi: tr, functionName: "brake", args: [AGENT] });
const unbrakeData = encodeFunctionData({ abi: tr, functionName: "unbrake", args: [AGENT] });

async function rehearseDeviceCeo() {
  const isKey = ({ qx, qy }) => rd("isKey", [qx, qy]);
  const cause = () => rd("brakeCause", [AGENT], tr, T);
  const cfo = { qx: f402.CFO_PASSKEY_X, qy: f402.CFO_PASSKEY_Y };
  assert.ok(soft.SETUP && soft.CEO && soft.BACKUP && cfo.qx && cfo.qy, "the original four role keys are required for the F-52 check");
  assert.equal(await rd("keyCount"), 3n, "expected three approver keys");
  assert.equal(await rd("critThreshold"), 2n, "expected two critical approvals");
  assert.equal(await rd("opThreshold"), 1n, "expected one operational approval");
  assert.equal(await isKey(soft.SETUP), false, "SETUP is still registered");
  assert.equal(await isKey(soft.CEO), false, "software CEO is still registered");
  assert.ok(await isKey(soft.BACKUP) && await isKey(cfo) && await isKey(soft.CEO_DEVICE), "BACKUP, CFO and the stand-in CEO must be registered");
  say("\n-- F-52 fork assertions: 3 keys, critical threshold 2, SETUP and software CEO absent");

  if (await cause() !== 0) await send("clear existing brake", T, unbrakeData, "BACKUP", await deadlineOf());
  assert.equal(await cause(), 0, "agent must start unbraked");
  const deadline = await deadlineOf();
  const nonce = await rd("nonce");
  const action = await send("CRITICAL treasury.brake(agent)", T, brakeData, "BACKUP", deadline);
  assert.equal(await rd("approvalCount", [action]), 1n);
  assert.equal(await rd("nonce"), nonce);
  assert.equal(await cause(), 0);
  say("  PASS: BACKUP alone records 1/2 approvals and the agent remains unbraked");

  assert.equal(await send("CRITICAL treasury.brake(agent)", T, brakeData, "CEO_DEVICE", deadline), action);
  assert.equal(await rd("approvalCount", [action]), 2n);
  assert.equal(await rd("nonce"), nonce + 1n);
  assert.equal(await cause(), 3);
  say("  PASS: CEO device stand-in + BACKUP reaches 2/2 and applies the owner brake");

  const unbrake = await send("OPERATIONAL treasury.unbrake(agent)", T, unbrakeData, "BACKUP", await deadlineOf());
  assert.equal(await rd("approvalCount", [unbrake]), 1n);
  assert.equal(await cause(), 0);
  say("  PASS: unbrake succeeds with one BACKUP approval");
}

await state("approver on the fork (now)");
say("\n-- probes (eth_call only)");
for (const who of Object.keys(soft)) await probe("critical treasury.brake(agent)", T, brakeData, who);

if (flag("--mutate") && forkCeoScalar) {
  await rehearseDeviceCeo();
} else if (flag("--mutate")) {
  say("\n-- fork transactions");
  const c = await rd("brakeCause", [AGENT], tr, T);
  const live = [];
  for (const r of Object.keys(soft)) if (await rd("isKey", [soft[r].qx, soft[r].qy])) live.push(r);
  say(`  registered software keys: ${live.join(", ") || "none"}`);
  if (Number(c) === 0) {
    if (live.length >= 2) {
      await twoKeys("CRITICAL treasury.brake(agent)", T, brakeData, live[0], live[1]);
      say(`  -> agent brakeCause ${await rd("brakeCause", [AGENT], tr, T)} (3 = owner): a critical action passed with SOFTWARE keys only (${live[0]} + ${live[1]})`);
    } else say(`  only ${live.length} software key registered: a critical action cannot be completed without the CFO phone`);
  }
  if (Number(await rd("brakeCause", [AGENT], tr, T)) !== 0) {
    for (const who of live) await probe("operational treasury.unbrake(agent)", T, unbrakeData, who);
    await send("OPERATIONAL treasury.unbrake(agent)", T, unbrakeData, live[live.length - 1], await deadlineOf());
    say(`  -> agent brakeCause ${await rd("brakeCause", [AGENT], tr, T)}: unbrake needs ONE key (opThreshold); a software key alone did it`);
  }
  if (flag("--readd-setup") && soft.SETUP && !(await rd("isKey", [soft.SETUP.qx, soft.SETUP.qy]))) {
    say("\n-- undo harden: approver.addKey(SETUP) (critical: two of the remaining keys)");
    await twoKeys("CRITICAL approver.addKey(SETUP)", AP, encodeFunctionData({ abi: ap, functionName: "addKey", args: [soft.SETUP.qx, soft.SETUP.qy] }), "CEO", "BACKUP");
    say(`  -> SETUP isKey ${await rd("isKey", [soft.SETUP.qx, soft.SETUP.qy])}`);
  }
  if (flag("--drop-backup") && soft.BACKUP && (await rd("isKey", [soft.BACKUP.qx, soft.BACKUP.qy]))) {
    say("\n-- variant harden+: removeKey(BACKUP) with CEO + BACKUP");
    await twoKeys("CRITICAL approver.removeKey(BACKUP)", AP, encodeFunctionData({ abi: ap, functionName: "removeKey", args: [soft.BACKUP.qx, soft.BACKUP.qy] }), "CEO", "BACKUP");
    await state("after harden+ (BACKUP removed)");
    for (const who of Object.keys(soft)) await probe("critical treasury.brake(agent)", T, brakeData, who);
  }
  if (soft.CEO && (await rd("isKey", [soft.CEO.qx, soft.CEO.qy]))) {
    say("\n-- CEO approves a critical action and it stays pending (the second approval is open to any other registered key)");
    const deadline = await deadlineOf();
    const ch = await send("CRITICAL treasury.brake(agent)", T, brakeData, "CEO", deadline);
    say(`  pending: approvalCount ${await rd("approvalCount", [ch])} / critThreshold ${await rd("critThreshold")}; CEO hasApproved ${await rd("hasApproved", [ch, soft.CEO.qx, soft.CEO.qy])}; brakeCause still ${await rd("brakeCause", [AGENT], tr, T)}`);
    say("  who can give the second approval of THIS pending action (same payload, deadline, nonce):");
    for (const who of Object.keys(soft).filter((r) => r !== "CEO")) await probe("  2nd approval", T, brakeData, who, deadline);
    const cfoX = f402.CFO_PASSKEY_X, cfoY = f402.CFO_PASSKEY_Y;
    if (cfoX) say(`    CFO (phone passkey) isKey ${await rd("isKey", [cfoX, cfoY])}: its assertion is checked by the same loop over registered keys; it cannot be signed here (the private key never leaves the phone)`);
  }
}
await state("final state on the fork");
