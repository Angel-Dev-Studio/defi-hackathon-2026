// Builds hackathon.json `deployments` and `demoTransactions` from Foundry broadcast files and
// relayer/demo-log.json, so every address and hash comes from what actually happened on chain.
// Usage: node scripts/build-manifest.mjs [--demo-select relayer/demo-select.json]
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = join(root, "hackathon.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

const ROLES = {
  NavGuardOracle: "Morpho oracle for llBOND: issuer NAV delivered over ICM, refuses to quote when STALE (>6h) or FUSED (one update moved >10%)",
  LienReceiver: "ICM receiver on C-Chain: mints the non-transferable llBOND receipt for each L1 lien, mirrors L1 KYC, sends REDEEM back to the L1",
  Morpho: "Morpho Blue core (unmodified): isolated llBOND/USDC lending market, LLTV 77%",
  AdaptiveCurveIrm: "Morpho AdaptiveCurveIrm (unmodified): interest rate model of the market",
  PermissionedRWA: "Test tokenized bond tBOND on the issuer L1; only allowlisted (KYC'd) addresses can hold it",
  LienEscrow: "Issuer-L1 escrow: locks tBOND and sends LIEN_OPENED / NAV / KYC over ICM; releases tBOND on REDEEM only to allowlisted recipients",
  TestUSDC: "MOCK test stablecoin (only if the hackathon USDC is not used)",
};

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
for (const script of ["DeployCChain.s.sol", "DeployL1.s.sol"]) {
  for (const { chainId, run } of broadcasts(script)) {
    const depFile = join(root, "contracts", "deployments", `${chainId}.json`);
    const dep = existsSync(depFile) ? JSON.parse(readFileSync(depFile, "utf8")) : {};
    const byAddr = Object.fromEntries(
      Object.entries(dep)
        .filter(([, v]) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v))
        .map(([k, v]) => [v.toLowerCase(), k]),
    );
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

let demoTransactions = manifest.demoTransactions;
const logPath = join(root, "relayer", "demo-log.json");
if (existsSync(logPath)) {
  const steps = JSON.parse(readFileSync(logPath, "utf8")).steps.filter((s) => s.txHash);
  const select = process.argv.includes("--all") ? null : (s) => !/approve|claims|gets USDC|Lender mints/i.test(s.what);
  demoTransactions = steps.filter((s) => !select || select(s)).map((s) => ({ what: s.what, chainId: s.chainId, txHash: s.txHash }));
}

manifest.deployments = deployments.length ? deployments : manifest.deployments;
manifest.demoTransactions = demoTransactions;
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`deployments: ${deployments.length} · demoTransactions: ${demoTransactions.length}`);
for (const d of deployments) console.log(`  ${d.chainId} ${d.name} ${d.address} verified=${d.verified}`);
