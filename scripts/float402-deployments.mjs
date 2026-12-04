#!/usr/bin/env node
// float402-deployments.mjs — second half of contracts/script/DeployFloat402.s.sol.
//
// Reads contracts/deployments/<chainId>-float402.json (addresses the script wrote) and the Foundry broadcast
// contracts/broadcast/DeployFloat402.s.sol/<chainId>/run-latest.json (what really happened), then:
//   1. adds deployTx + blockNumber per contract and a per-step gas table to the deployments JSON;
//   2. verifies the end state ON CHAIN with `cast call` (pool owner == timelock, thresholds, roles, ...);
//   3. optionally writes the web config (web/src/lib/float402/deployment.json, the F-07 shape).
//
//   node scripts/float402-deployments.mjs <chainId> [--rpc <url>|RPC_URL env] [--web <path>] [--feed-url <url>] [--price-per-call <units>]
//
// Needs Foundry's `cast` on PATH. Never reads a key. Exit code 1 when an on-chain check fails.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const chainId = Number(argv[0]);
if (!Number.isInteger(chainId)) {
  console.error("usage: node scripts/float402-deployments.mjs <chainId> [--rpc url] [--web path] [--feed-url url] [--price-per-call units]");
  process.exit(2);
}
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const rpc = opt("--rpc", process.env.RPC_URL);
const webPath = opt("--web", null);
const feedUrl = opt("--feed-url", null);
const pricePerCall = opt("--price-per-call", "5000");

const depPath = join(root, "contracts", "deployments", `${chainId}-float402.json`);
const runPath = join(root, "contracts", "broadcast", "DeployFloat402.s.sol", String(chainId), "run-latest.json");
if (!existsSync(depPath)) throw new Error(`missing ${depPath} (run the deploy script with WRITE_DEPLOYMENT unset)`);
if (!existsSync(runPath)) throw new Error(`missing ${runPath} (run the deploy script with --broadcast)`);
const dep = JSON.parse(readFileSync(depPath, "utf8"));
const run = JSON.parse(readFileSync(runPath, "utf8"));

const ROLES = {
  Float402Treasury: "Company treasury (demo company Drobe): per-agent limits, hourly spend gate and brake, receipts redeemed in batches, receivables, collateral rule; owned by the PasskeyApprover",
  Float402Receivables: "ERC-721 receivables minted by the company treasury (created inside the treasury constructor)",
  VendorTreasury: "The pay-now vendor's own Float402 treasury: its API revenue lands here",
  Float402ReceivablePool: "ERC-4626 receivable pool: LPs fund advances on term-vendor receivables; owner is the TimelockController",
  PasskeyApprover: "M-of-N WebAuthn (passkey) approver: owner of the company treasury, only proposer of the timelock",
  TimelockController: "OpenZeppelin timelock that owns the pool (demo delay, no admin)",
  MockERC20: "MOCK USDC (local rehearsal only)",
  TestVault: "MOCK ProofVault stand-in (local rehearsal only)",
  MockReputation: "MOCK ERC-8004 reputation registry (local rehearsal only)",
};
const nameByAddr = new Map();
for (const [k, v] of Object.entries(dep)) {
  if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && k in ROLES) nameByAddr.set(v.toLowerCase(), k);
}
if (dep.usdcIsMock) nameByAddr.set(dep.USDC.toLowerCase(), "MockERC20");
if (dep.proofVaultIsMock) nameByAddr.set(dep.ProofVault.toLowerCase(), "TestVault");
if (dep.proofVaultIsMock) nameByAddr.set(dep.ReputationRegistry.toLowerCase(), "MockReputation");

// ---- receipts by hash
const receipts = new Map(run.receipts.map((r) => [r.transactionHash.toLowerCase(), r]));
const hex = (x) => Number(BigInt(x));

const cast = (...args) => execFileSync("cast", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const SELECTORS = {};
for (const sig of [
  "addKey(bytes32,bytes32)", "setOperational(address,bytes4,bool)", "setTargetAllowed(address,bool)", "setThresholds(uint256,uint256)",
  "unbrake(address)", "setAgent(address,(uint128,uint128,uint128,uint256))", "transferOwnership(address)", "schedule(address,uint256,bytes,bytes32,bytes32,uint256)",
]) SELECTORS[cast("sig", sig)] = sig.split("(")[0];

function stepLabel(tx) {
  if (tx.transactionType !== "CALL") return `deploy ${nameByAddr.get((tx.contractAddress || "").toLowerCase()) ?? tx.contractName}`;
  const fn = (tx.function || "").split("(")[0];
  if (fn === "execute" && tx.arguments?.[1]) {
    const inner = SELECTORS[tx.arguments[1].slice(0, 10)] || tx.arguments[1].slice(0, 10);
    return `approver.execute(${inner})`;
  }
  const target = nameByAddr.get((tx.transaction.to || "").toLowerCase());
  return `${target ?? tx.transaction.to}.${fn || "call"}`;
}

const deployments = [];
const steps = [];
let firstBlock = null;
let totalGas = 0;
for (const tx of run.transactions) {
  const rc = receipts.get(tx.hash.toLowerCase());
  if (!rc || rc.status !== "0x1") throw new Error(`transaction ${tx.hash} missing or reverted`);
  const gasUsed = hex(rc.gasUsed);
  totalGas += gasUsed;
  const block = hex(rc.blockNumber);
  if (firstBlock === null) firstBlock = block;
  steps.push({ step: stepLabel(tx), txHash: tx.hash, gasUsed, blockNumber: block, gasPriceWei: hex(rc.effectiveGasPrice) });
  const created = [];
  if (tx.transactionType === "CREATE") created.push({ address: tx.contractAddress, hint: tx.contractName });
  for (const extra of tx.additionalContracts ?? []) created.push({ address: extra.address, hint: extra.contractName ?? "Float402Receivables" });
  for (const c of created) {
    const name = nameByAddr.get(c.address.toLowerCase()) ?? c.hint;
    if (name === "Float402Receivables" && c.address.toLowerCase() !== dep.Float402Receivables.toLowerCase()) continue; // the vendor treasury's own receivables token is not listed
    deployments.push({ name, role: ROLES[name] ?? name, chainId, address: c.address, deployTx: tx.hash, blockNumber: block });
  }
}
// the inner contract inherits the treasury's deploy transaction; keep its address as the script wrote it
for (const d of deployments) {
  const key = d.name === "MockERC20" ? "USDC" : d.name === "TestVault" ? "ProofVault" : d.name === "MockReputation" ? "ReputationRegistry" : d.name;
  if (typeof dep[key] === "string") d.address = dep[key]; // checksummed, as the script wrote it
}
dep.deployments = deployments;
dep.steps = steps;
dep.totalGas = totalGas;
dep.deployBlock = firstBlock;
dep.broadcastTimestamp = run.timestamp;

// ---- on-chain checks
const checks = [];
if (rpc) {
  const call = (to, sig, ...args) => cast("call", to, sig, ...args, "--rpc-url", rpc).split(" ")[0];
  const eq = (a, b) => a.toLowerCase() === b.toLowerCase();
  const check = (what, got, want) => checks.push({ what, got, want, ok: eq(String(got), String(want)) });
  const T = dep.Float402Treasury, P = dep.Float402ReceivablePool, A = dep.PasskeyApprover, L = dep.TimelockController;
  check("pool.owner() == timelock", call(P, "owner()(address)"), L);
  check("treasury.owner() == approver", call(T, "owner()(address)"), A);
  check("vendorTreasury.owner() == deployer", call(dep.VendorTreasury, "owner()(address)"), dep.deployer);
  check("timelock.getMinDelay()", call(L, "getMinDelay()(uint256)"), dep.timelockDelay);
  const role = (name) => call(L, `${name}()(bytes32)`);
  check("approver is PROPOSER", call(L, "hasRole(bytes32,address)(bool)", role("PROPOSER_ROLE"), A), "true");
  check("approver is CANCELLER", call(L, "hasRole(bytes32,address)(bool)", role("CANCELLER_ROLE"), A), "true");
  check("executor is open (address(0))", call(L, "hasRole(bytes32,address)(bool)", role("EXECUTOR_ROLE"), "0x0000000000000000000000000000000000000000"), "true");
  check("deployer is NOT timelock admin", call(L, "hasRole(bytes32,address)(bool)", role("DEFAULT_ADMIN_ROLE"), dep.deployer), "false");
  check("approver is NOT timelock admin", call(L, "hasRole(bytes32,address)(bool)", role("DEFAULT_ADMIN_ROLE"), A), "false");
  check("approver.opThreshold()", call(A, "opThreshold()(uint256)"), 1);
  check("approver.critThreshold()", call(A, "critThreshold()(uint256)"), 2);
  check("approver.isTargetAllowed(timelock)", call(A, "isTargetAllowed(address)(bool)", L), "true");
  check("treasury.operator() == keeper", call(T, "operator()(address)"), dep.keeper);
  check("treasury.sentinel() == sentinel", call(T, "sentinel()(address)"), dep.sentinel);
  check("pool.operator() == keeper", call(P, "operator()(address)"), dep.keeper);
  check("pool.treasuryAllowed(treasury)", call(P, "treasuryAllowed(address)(bool)", T), "true");
  check("pool seed: totalAssets() >= seed", BigInt(call(P, "totalAssets()(uint256)")) >= BigInt(dep.poolSeed) ? "true" : "false", "true");
  check("treasury.floatBalance() > 0", BigInt(call(T, "floatBalance()(uint256)")) > 0n ? "true" : "false", "true");
  check("treasury.receivables() == receivables", call(T, "receivables()(address)"), dep.Float402Receivables);
  check("approver.keyCount() >= 3", BigInt(call(A, "keyCount()(uint256)")) >= 3n ? "true" : "false", "true");
}
dep.onchainChecks = checks;
writeFileSync(depPath, JSON.stringify(dep, null, 2) + "\n");

// ---- web config (F-07 shape)
if (webPath) {
  const web = {
    chainId,
    deployBlock: firstBlock,
    Float402Treasury: dep.Float402Treasury,
    Float402ReceivablePool: dep.Float402ReceivablePool,
    VendorTreasury: dep.VendorTreasury,
    agents: [{ address: dep.agent, label: "Drobe try-on agent" }],
    vendors: [
      { address: dep.VendorTreasury, label: "Pay-now vendor", pricePerCall: pricePerCall },
      { address: dep.termVendor, label: "Term vendor", pricePerCall: pricePerCall },
    ],
    receiptFeedUrl: feedUrl,
  };
  writeFileSync(webPath, JSON.stringify(web, null, 2) + "\n");
  console.log(`web config written: ${webPath}`);
}

// ---- report
console.log(`chain ${chainId}: ${deployments.length} contracts, ${steps.length} transactions, ${totalGas} gas, first block ${firstBlock}`);
for (const d of deployments) console.log(`  ${d.name.padEnd(24)} ${d.address}  deployTx ${d.deployTx}`);
console.log("steps (gas):");
for (const s of steps) console.log(`  ${String(s.gasUsed).padStart(9)}  ${s.step}  ${s.txHash}`);
let bad = 0;
for (const c of checks) {
  if (!c.ok) bad++;
  console.log(`${c.ok ? "ok  " : "FAIL"} ${c.what}  (got ${c.got}, want ${c.want})`);
}
if (!rpc) console.log("no --rpc / RPC_URL: on-chain checks skipped");
process.exit(bad ? 1 : 0);
