// Builds hackathon.json `deployments` and `demoTransactions` from Foundry broadcast files and
// relayer/demo-log.json, so every address and hash comes from what actually happened on chain.
// Usage: node scripts/build-manifest.mjs [--demo-select relayer/demo-select.json] [--out <path>]
// --out writes the result somewhere else (the local rehearsal never rewrites hackathon.json). F402_MANIFEST_CHAINS
// (rehearsal only, e.g. "31338" and F402_MANIFEST_L1_CHAIN "31339") replaces the real chains 43113/43114/161901.
// L1 (F-08b): the second PasskeyPolicyGovernor (contracts/deployments/161901-float402.json) and its demo order are added
// only when hackathon.json already has an `l1` block for that chain (setting l1Bonus / l1 is the owner's decision, K-06 step 8).
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = join(root, "hackathon.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const outIdx = process.argv.indexOf("--out");
const outPath = outIdx >= 0 ? resolve(process.argv[outIdx + 1]) : manifestPath;
const f402Chains = (process.env.F402_MANIFEST_CHAINS || "43113,43114").split(",").map(Number);
const l1ChainId = Number(process.env.F402_MANIFEST_L1_CHAIN || 161901);

// ProofVault stack (DeployProofVault.s.sol, catalog K10). LienLink was the earlier idea; its scripts are no longer deployed.
const ROLES = {
  ProofVault: "ERC-4626 USDC vault: deposits stay in the reserve; the allocator can move funds only into approved markets within the on-chain policy; every money movement emits AuditMove",
  PolicyRegistry: "The institution's on-chain investment policy: reserve floor, per-market cap, stress budget, approved assets and markets, roles (policy admin / allocator / breaker)",
  RiskEngine: "Dynamic limits: per-market stressed loss and stress cap that shrink with live utilization; portfolio stress budget check (view only)",
  CircuitBreaker: "Permissionless poke(): pauses a market and pulls what it can back to the reserve when the collateral price drops >= 20% or utilization >= 90%",
  ProofVaultLens: "One-call read layer for the dashboard and the audit screen (view only)",
  MorphoMarketAdapter: "Vault-only bridge that supplies to and withdraws from the Morpho Blue markets",
  Morpho: "Morpho Blue core (unmodified): hosts the three isolated USDC lending markets (LLTV 86%)",
  MockCollateralLow: "MOCK collateral token of the low-risk demo market",
  MockCollateralMid: "MOCK collateral token of the mid-risk demo market",
  MockCollateralHigh: "MOCK collateral token of the high-risk demo market",
  MockOracleLow: "MOCK price feed of the low-risk demo market (demo script moves it to trigger the breaker)",
  MockOracleMid: "MOCK price feed of the mid-risk demo market",
  MockOracleHigh: "MOCK price feed of the high-risk demo market",
  TestUSDC: "MOCK test stablecoin (only if the hackathon USDC is not used)",
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function broadcasts(script) {
  const dir = join(root, "contracts", "broadcast", script);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => /^\d+$/.test(d))
    .map((chainId) => {
      const f = join(dir, chainId, "run-latest.json");
      return existsSync(f) ? { chainId: Number(chainId), run: JSON.parse(readFileSync(f, "utf8")) } : null;
    })
    .filter(Boolean);
}

async function verifiedOnRoutescan(chainId, address) {
  if (chainId !== 43113 && chainId !== 43114) return false;
  const net = chainId === 43113 ? "testnet" : "mainnet";
  const url = `https://api.routescan.io/v2/network/${net}/evm/${chainId}/etherscan/api?module=contract&action=getsourcecode&address=${address}`;
  try {
    const j = await (await fetch(url)).json();
    return Boolean(j.result?.[0]?.SourceCode);
  } catch {
    return false;
  }
}

const deployments = [];
for (const script of ["DeployProofVault.s.sol"]) {
  for (const { chainId, run } of broadcasts(script)) {
    const depFile = join(root, "contracts", "deployments", `${chainId}.json`);
    const dep = existsSync(depFile) ? JSON.parse(readFileSync(depFile, "utf8")) : {};
    const byAddr = Object.fromEntries(
      Object.entries(dep)
        .filter(([, v]) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v))
        .map(([k, v]) => [v.toLowerCase(), k]),
    );
    for (const [tier, m] of Object.entries(dep.markets || {})) {
      if (m.collateral) byAddr[m.collateral.toLowerCase()] = `MockCollateral${cap(tier)}`;
      if (m.oracle) byAddr[m.oracle.toLowerCase()] = `MockOracle${cap(tier)}`;
    }
    for (const tx of run.transactions) {
      if (tx.transactionType !== "CREATE" && tx.transactionType !== "CREATE2") continue;
      const address = tx.contractAddress;
      const name = byAddr[address.toLowerCase()] || tx.contractName;
      if (!name || name === "Teleporter") continue;
      deployments.push({
        name,
        role: ROLES[name] || name,
        chainId,
        address,
        deployTx: tx.hash,
        verified: await verifiedOnRoutescan(chainId, address),
      });
    }
  }
}

// Float402 stack (DeployFloat402.s.sol + scripts/float402-deployments.mjs): real chains only, never the local anvil rehearsal.
for (const chainId of f402Chains) {
  const f = join(root, "contracts", "deployments", `${chainId}-float402.json`);
  if (!existsSync(f)) continue;
  for (const d of JSON.parse(readFileSync(f, "utf8")).deployments ?? []) {
    deployments.push({
      name: d.name,
      role: d.role,
      chainId,
      address: d.address,
      deployTx: d.deployTx,
      verified: await verifiedOnRoutescan(chainId, d.address),
    });
  }
}

let demoTransactions = manifest.demoTransactions;
const logPath = join(root, "relayer", "demo-log.json");
if (existsSync(logPath)) {
  const steps = JSON.parse(readFileSync(logPath, "utf8")).steps.filter((s) => s.txHash);
  const select = process.argv.includes("--all") ? null : (s) => !/approve|claims|gets USDC|Lender mints/i.test(s.what);
  demoTransactions = steps.filter((s) => !select || select(s)).map((s) => ({ what: s.what, chainId: s.chainId, txHash: s.txHash }));
}

// Float402 demo driver log (x402/demo/driver.ts --log contracts/deployments/43113-float402-demo.json): real Fuji transactions only.
// Approver approvals that only RECORD a vote are kept (they are the k-of-M story); token approvals and mock mints are not.
for (const chainId of f402Chains) {
  const f402Log = join(root, "contracts", "deployments", `${chainId}-float402-demo.json`);
  if (!existsSync(f402Log)) continue;
  const extra = JSON.parse(readFileSync(f402Log, "utf8")).steps.filter((s) => s.txHash && s.chainId === chainId && !/approves|mint/i.test(s.what));
  const known = new Set((demoTransactions ?? []).map((d) => d.txHash.toLowerCase()));
  demoTransactions = [...(demoTransactions ?? []), ...extra.filter((s) => !known.has(s.txHash.toLowerCase())).map((s) => ({ what: s.what, chainId: s.chainId, txHash: s.txHash }))];
}

// F-08b: our L1 (second PasskeyPolicyGovernor + the passkey-signed freeze order) and the ICM delivery on C-Chain, if any.
// F-12: governor #3 (keyed to the CFO's real browser passkey, <l1>-float402-cfo.json) and the order the panel relayed, if any.
const l1Files = [
  {
    file: join(root, "contracts", "deployments", `${l1ChainId}-float402.json`),
    name: "PasskeyPolicyGovernor (Float402 control plane)",
    role: "Our L1: passkey-signed tighten-only orders (freeze an agent, lower limits, revoke a vendor, audit marker) sent over ICM to the Float402ControlReceiver on C-Chain",
    order: "L1: passkey-signed order 'freeze the L1-demo agent' (PasskeyPolicyGovernor.submit, PolicyOrderSent, sent over ICM)",
  },
  {
    file: join(root, "contracts", "deployments", `${l1ChainId}-float402-cfo.json`),
    name: "PasskeyPolicyGovernor #3 (Float402 control plane, CFO passkey)",
    role: "Our L1: the same governor keyed to the CFO's real browser passkey; the panel signs the freeze order with the passkey and a gasless relayer sends it (the governor verifies the WebAuthn signature on chain)",
    order: "L1: 'freeze the L1-demo agent' signed by the CFO's passkey in the browser, relayed gaslessly (PasskeyPolicyGovernor.submit, PolicyOrderSent)",
  },
];
for (const g of l1Files) {
  if (!existsSync(g.file)) continue;
  const l1 = JSON.parse(readFileSync(g.file, "utf8"));
  if (Number(manifest.l1?.chainId) !== l1ChainId && process.env.F402_MANIFEST_L1_FORCE !== "1") {
    console.log(`note: ${g.file} exists but hackathon.json has no l1 block for chain ${l1ChainId}: L1 entries skipped (set l1Bonus/l1 first, owner decision)`);
    continue;
  }
  if (l1.PasskeyPolicyGovernor && l1.deployTx && !deployments.some((d) => d.address.toLowerCase() === l1.PasskeyPolicyGovernor.toLowerCase())) {
    deployments.push({ name: g.name, role: g.role, chainId: l1ChainId, address: l1.PasskeyPolicyGovernor, deployTx: l1.deployTx, verified: false });
  }
  const known = new Set((demoTransactions ?? []).map((d) => d.txHash.toLowerCase()));
  const add = (what, chainId, txHash) => txHash && !known.has(txHash.toLowerCase()) && (demoTransactions = [...(demoTransactions ?? []), { what, chainId, txHash }]);
  add(g.order, l1ChainId, l1.orderTx);
  add("C-Chain: ICM delivery of the L1 freeze order (Float402ControlReceiver -> treasury.brake, cause ControlPlane)", l1.deliveryChainId ?? f402Chains[0], l1.deliveryTx);
}

manifest.deployments = deployments.length ? deployments : manifest.deployments;
manifest.demoTransactions = demoTransactions;
writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`written: ${outPath}`);
console.log(`deployments: ${deployments.length} · demoTransactions: ${demoTransactions?.length ?? 0}`);
for (const d of deployments) console.log(`  ${d.chainId} ${d.name} ${d.address} verified=${d.verified}`);
