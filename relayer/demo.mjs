// LienLink on-chain demo runner (Fuji C-Chain + issuer L1). Every step sends real transactions.
// ICM messages are delivered by the managed relayer when it is up; otherwise (or with RELAY=self) this
// script delivers them itself through the Glacier signature aggregator (see lib.mjs).
//
// Usage: node demo.mjs <step> [...]
//   steps: fund, setup, lock, borrow, navdrop, outsider, confirm, liquidate, redeem, status, all
// Env (../.env): PRIVATE_KEY (deployer = issuer = lender), BORROWER_KEY, LIQUIDATOR_KEY, OUTSIDER_KEY, L1_RPC_URL.
// RELAY=auto (default: wait for managed relayer up to RELAY_WAIT s, then self) | self | managed.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAbi, parseEventLogs, parseUnits, formatUnits, encodeFunctionData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadEnv, makeChain, walletFor, warpLogsFor, deliverLog, waitDelivered } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
loadEnv(join(here, "..", ".env"));
const depDir = join(here, "..", "contracts", "deployments");
const logPath = join(here, "demo-log.json");

const erc20 = parseAbi([
  "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function faucet(address,uint256)",
]);
const rwaAbi = parseAbi([
  "function setAllowed(address,bool)",
  "function mint(address,uint256)",
  "function isAllowed(address) view returns (bool)",
]);
const escrowAbi = parseAbi([
  "function lock(uint256) returns (uint256,bytes32)",
  "function publishNav(uint256) returns (bytes32)",
  "function syncKyc(address) returns (bytes32)",
  "function totalLocked() view returns (uint256)",
  "event IcmSent(bytes32 indexed messageId, uint8 indexed kind)",
]);
const receiverAbi = parseAbi([
  "function redeem(uint256,address) returns (uint256,bytes32)",
  "function l1Allowed(address) view returns (bool)",
  "event IcmSent(bytes32 indexed messageId, uint8 indexed kind)",
]);
const oracleAbi = parseAbi([
  "function snapshot() view returns (uint8,uint256,uint64,uint256,uint64,uint64,uint16,uint64)",
]);
const mp = "(address loanToken,address collateralToken,address oracle,address irm,uint256 lltv)";
const morphoAbi = parseAbi([
  `function supply(${mp} marketParams,uint256 assets,uint256 shares,address onBehalf,bytes data) returns (uint256,uint256)`,
  `function supplyCollateral(${mp} marketParams,uint256 assets,address onBehalf,bytes data)`,
  `function borrow(${mp} marketParams,uint256 assets,uint256 shares,address onBehalf,address receiver) returns (uint256,uint256)`,
  `function liquidate(${mp} marketParams,address borrower,uint256 seizedAssets,uint256 repaidShares,bytes data) returns (uint256,uint256)`,
  "function position(bytes32 id,address user) view returns (uint256 supplyShares,uint128 borrowShares,uint128 collateral)",
  "function market(bytes32 id) view returns (uint128,uint128,uint128,uint128,uint128,uint128)",
]);

const STATUS = ["NORMAL", "STALE", "FUSED"];
const LOCK = 1_000n * 10n ** 18n; // tBOND locked on the L1 (NAV $1 -> $1,000)
const SUPPLY = 1_000n * 10n ** 6n; // lender USDC (hackathon faucet gives 1,000 per wallet per day)
const BORROW = 600n * 10n ** 6n; // 60% LTV
const SEIZE = 200n * 10n ** 18n; // receipts seized in the liquidation
const FAUCET = "0x68Eb26CF201262cAd4cdE1749783027CD0b8b539"; // hackathon Fuji faucet (USDC + 0.1 AVAX)
const faucetAbi = parseAbi(["function claim() returns (uint256)", "function nextClaimAt(address) view returns (uint256)"]);
const log = existsSync(logPath) ? JSON.parse(readFileSync(logPath, "utf8")) : { steps: [] };
const save = () => writeFileSync(logPath, JSON.stringify(log, null, 2) + "\n");

function record(what, chain, hash, extra = {}) {
  const row = { what, chainId: chain.chain.id, txHash: hash, at: new Date().toISOString(), ...extra };
  log.steps.push(row);
  save();
  console.log(`  ✓ ${what}\n    ${chain.key} tx ${hash}`);
}

let C, L, D;
const keys = {};
async function init() {
  C = await makeChain("fuji");
  L = await makeChain("l1");
  const cDep = JSON.parse(readFileSync(join(depDir, `${C.chain.id}.json`), "utf8"));
  const lDep = JSON.parse(readFileSync(join(depDir, `${L.chain.id}.json`), "utf8"));
  D = { ...cDep, ...lDep };
  D.mp = {
    loanToken: cDep.LoanToken,
    collateralToken: cDep.LienReceiver,
    oracle: cDep.NavGuardOracle,
    irm: cDep.AdaptiveCurveIrm,
    lltv: BigInt(cDep.lltv),
  };
  for (const [n, env] of [
    ["issuer", "PRIVATE_KEY"],
    ["borrower", "BORROWER_KEY"],
    ["liquidator", "LIQUIDATOR_KEY"],
    ["outsider", "OUTSIDER_KEY"],
  ]) {
    keys[n] = { pk: process.env[env], addr: privateKeyToAccount(process.env[env]).address };
  }
}

const w = (chain, who) => walletFor(chain, keys[who].pk);

/** Claim the hackathon faucet (1,000 USDC + 0.1 AVAX) unless this wallet already claimed in the last 24 h. */
async function claimUsdc(who) {
  const next = await C.client.readContract({ address: FAUCET, abi: faucetAbi, functionName: "nextClaimAt", args: [keys[who].addr] });
  if (next > BigInt(Math.floor(Date.now() / 1000))) {
    console.log(`  ${who} already claimed the hackathon faucet today`);
    return;
  }
  await send(C, who, FAUCET, faucetAbi, "claim", [], `${who} claims 1,000 test USDC from the hackathon faucet`);
}

async function send(chain, who, address, abi, functionName, args, what, value) {
  const wallet = w(chain, who);
  const hash = await wallet.writeContract({ address, abi, functionName, args, value });
  const receipt = await chain.client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${what} reverted: ${hash}`);
  record(what, chain, hash);
  return receipt;
}

/** Make sure the ICM message(s) sent in `receipt` reach `dst`. */
async function relay(src, dst, receipt, label) {
  const sent = parseEventLogs({ abi: escrowAbi, logs: receipt.logs, eventName: "IcmSent" });
  const mode = process.env.RELAY || "auto";
  const waitS = Number(process.env.RELAY_WAIT || 20);
  for (const ev of sent) {
    const id = ev.args.messageId;
    const t0 = Date.now();
    if (mode !== "self" && (await waitDelivered(dst, id, waitS * 1000))) {
      console.log(`  ↪ ICM ${label}: delivered by managed relayer in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      log.steps.push({ what: `ICM delivered (managed relayer): ${label}`, messageId: id, seconds: (Date.now() - t0) / 1000 });
      save();
      continue;
    }
    if (mode === "managed") throw new Error(`ICM ${label} not delivered by managed relayer in ${waitS}s`);
    const logs = warpLogsFor(receipt, dst);
    for (const l of logs) {
      const r = await deliverLog(dst, w(dst, "issuer"), l, { log: console.log });
      if (await waitDelivered(dst, id, 1000)) {
        console.log(`  ↪ ICM ${label}: delivered by relayer-lite (${r.outcome}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        record(`ICM delivery (relayer-lite): ${label}`, dst, r.hash, { messageId: id, outcome: r.outcome });
        break;
      }
    }
  }
}

const steps = {
  async fund() {
    // Gas for the demo actors on both chains (tiny; Fuji gas is cheap).
    for (const who of ["borrower", "liquidator", "outsider"]) {
      for (const [chain, amt] of [
        [C, "0.03"],
        [L, "1"],
      ]) {
        const bal = await chain.client.getBalance({ address: keys[who].addr });
        if (bal >= parseUnits(amt, 18) / 2n) continue;
        const hash = await w(chain, "issuer").sendTransaction({ to: keys[who].addr, value: parseUnits(amt, 18) });
        await chain.client.waitForTransactionReceipt({ hash });
        console.log(`  funded ${who} on ${chain.key}: ${amt}`);
      }
    }
  },

  async setup() {
    // Lender liquidity on C-Chain
    await claimUsdc("issuer");
    await send(C, "issuer", D.LoanToken, erc20, "approve", [D.Morpho, 2n ** 255n], "Lender approves Morpho");
    await send(C, "issuer", D.Morpho, morphoAbi, "supply", [D.mp, SUPPLY, 0n, keys.issuer.addr, "0x"], "Lender supplies 1,000 USDC (hackathon test USDC) to the LienLink market");
    // L1: KYC + issuance
    await send(L, "issuer", D.PermissionedRWA, rwaAbi, "setAllowed", [keys.borrower.addr, true], "Issuer allowlists the borrowing institution on the L1");
    await send(L, "issuer", D.PermissionedRWA, rwaAbi, "setAllowed", [keys.liquidator.addr, true], "Issuer allowlists a KYC'd liquidator on the L1");
    await send(L, "issuer", D.PermissionedRWA, rwaAbi, "mint", [keys.borrower.addr, LOCK], "Issuer issues 1,000 tBOND to the institution on the L1");
    for (const who of ["borrower", "liquidator", "outsider"]) {
      const r = await send(L, "issuer", D.LienEscrow, escrowAbi, "syncKyc", [keys[who].addr], `L1 -> C-Chain: KYC status of ${who} (ICM)`);
      await relay(L, C, r, `KYC ${who}`);
    }
    const r = await send(L, "issuer", D.LienEscrow, escrowAbi, "publishNav", [100_000_000n], "Issuer publishes NAV $1.0000 on the L1 (ICM to oracle)");
    await relay(L, C, r, "NAV 1.00");
  },

  async lock() {
    await send(L, "borrower", D.PermissionedRWA, erc20, "approve", [D.LienEscrow, LOCK], "Institution approves the escrow on the L1");
    const r = await send(L, "borrower", D.LienEscrow, escrowAbi, "lock", [LOCK], "Institution locks 1,000 tBOND on its L1 (LIEN_OPENED over ICM)");
    await relay(L, C, r, "LIEN_OPENED");
  },

  async borrow() {
    await send(C, "borrower", D.LienReceiver, erc20, "approve", [D.Morpho, LOCK], "Institution approves Morpho for its llBOND receipt");
    await send(C, "borrower", D.Morpho, morphoAbi, "supplyCollateral", [D.mp, LOCK, keys.borrower.addr, "0x"], "Institution posts 1,000 llBOND as collateral on C-Chain");
    await send(C, "borrower", D.Morpho, morphoAbi, "borrow", [D.mp, BORROW, 0n, keys.borrower.addr, keys.borrower.addr], "Institution borrows 600 USDC on C-Chain");
  },

  async navdrop() {
    const r = await send(L, "issuer", D.LienEscrow, escrowAbi, "publishNav", [75_000_000n], "Issuer marks NAV down 25% to $0.7500 (ICM)");
    await relay(L, C, r, "NAV 0.75");
    await steps.status();
  },

  async outsider() {
    // Simulated only (a reverted tx cannot be a demo transaction); shows the KYC gate.
    await claimUsdc("outsider");
    await send(C, "outsider", D.LoanToken, erc20, "approve", [D.Morpho, 2n ** 255n], "Outsider approves Morpho");
    try {
      await C.client.simulateContract({
        account: keys.outsider.addr,
        address: D.Morpho,
        abi: morphoAbi,
        functionName: "liquidate",
        args: [D.mp, keys.borrower.addr, SEIZE, 0n, "0x"],
      });
      console.log("  !! outsider liquidation would succeed (unexpected)");
    } catch (e) {
      const reason = (e.shortMessage || e.message).split("\n")[0];
      console.log(`  ✓ outsider liquidation blocked: ${reason}`);
      log.steps.push({ what: "Outsider (not on the L1 allowlist) liquidation simulated: reverts", reason });
      save();
    }
  },

  async confirm() {
    const [, , , , pendingSince, , , confirmDelay] = await C.client.readContract({ address: D.NavGuardOracle, abi: oracleAbi, functionName: "snapshot" });
    const now = BigInt(Math.floor(Date.now() / 1000));
    const ready = pendingSince + confirmDelay;
    if (pendingSince > 0n && now < ready) {
      console.log(`  waiting ${ready - now + 3n}s for the confirmation window`);
      await new Promise((r) => setTimeout(r, Number(ready - now + 3n) * 1000));
    }
    const r = await send(L, "issuer", D.LienEscrow, escrowAbi, "publishNav", [75_000_000n], "Issuer confirms NAV $0.7500 after the window (ICM)");
    await relay(L, C, r, "NAV 0.75 confirm");
    await steps.status();
  },

  async liquidate() {
    await claimUsdc("liquidator");
    await send(C, "liquidator", D.LoanToken, erc20, "approve", [D.Morpho, 2n ** 255n], "KYC'd liquidator approves Morpho");
    await send(C, "liquidator", D.Morpho, morphoAbi, "liquidate", [D.mp, keys.borrower.addr, SEIZE, 0n, "0x"], "KYC'd liquidator liquidates: seizes 200 llBOND on C-Chain");
  },

  async redeem() {
    const r = await send(C, "liquidator", D.LienReceiver, receiverAbi, "redeem", [SEIZE, keys.liquidator.addr], "Liquidator redeems 200 llBOND (REDEEM over ICM to the L1)");
    await relay(C, L, r, "REDEEM");
    const bal = await L.client.readContract({ address: D.PermissionedRWA, abi: erc20, functionName: "balanceOf", args: [keys.liquidator.addr] });
    console.log(`  liquidator tBOND on the L1: ${formatUnits(bal, 18)}`);
  },

  async status() {
    const s = await C.client.readContract({ address: D.NavGuardOracle, abi: oracleAbi, functionName: "snapshot" });
    console.log(`  oracle ${STATUS[s[0]]} nav ${formatUnits(s[1], 8)} pending ${formatUnits(s[3], 8)}`);
    const locked = await L.client.readContract({ address: D.LienEscrow, abi: escrowAbi, functionName: "totalLocked" });
    const receipts = await C.client.readContract({ address: D.LienReceiver, abi: erc20, functionName: "totalSupply" });
    console.log(`  locked on L1 ${formatUnits(locked, 18)} tBOND · receipts on C-Chain ${formatUnits(receipts, 18)} llBOND`);
  },
};

async function main() {
  const wanted = process.argv.slice(2);
  if (!wanted.length) throw new Error("give a step: " + Object.keys(steps).join(", "));
  await init();
  const order = wanted[0] === "all"
    ? ["fund", "setup", "lock", "borrow", "navdrop", "outsider", "confirm", "liquidate", "redeem", "status"]
    : wanted;
  for (const s of order) {
    console.log(`\n== ${s}`);
    await steps[s]();
  }
}

main().catch((e) => {
  console.error(e.shortMessage || e.message);
  process.exit(1);
});
