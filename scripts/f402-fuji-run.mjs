#!/usr/bin/env node
// Float402 morning runner (card F-08b): the Fuji + L1 run in a few commands, one sub-command per approval gate.
//
//   node scripts/f402-fuji-run.mjs <command> [--go] [options]
//
//   preflight   read-only: chain ids, gas price, balances, Teleporter blockchainIDs, faucet, ERC-8004, L1 reachability, AVAX need
//   keys        generates the role keys into <env-dir>/.env.float402 (gitignored; never printed); prints public addresses + needs
//   fund        APPROVAL 1: faucet claim for the deployer (USDC) + AVAX gas for the keeper and term-vendor wallets
//   agent-id    APPROVAL 2: registers OUR vendor agent on the ERC-8004 identity registry -> VENDOR_AGENT_ID in .env.float402
//   dryrun      forge simulation of DeployFloat402 against live Fuji state (sends nothing)
//   deploy      APPROVAL 3: DeployFloat402 --broadcast (with or without the CFO passkey), then `checks`
//   checks      read-only: deploy tx hashes, on-chain end-state checks, web config (web/src/lib/float402/deployment.json)
//   add-cfo     APPROVAL 4: approver.addKey(CFO passkey) with two software approvals:  add-cfo --qx 0x… --qy 0x… --go
//   l1          APPROVAL 5: L1 governor #2 (L1) -> receiver.setPeer (Fuji, 2 approvals) -> passkey-signed freeze order (L1),
//               verified by RPC; --deliver also tries the ICM delivery (relayer/relay.mjs; optional, never blocks)
//               --icm-wait verifies automatic delivery on local Avalanche (scripts/f53-local-icm.mjs, chains 1337/161902).
//   demo        APPROVAL 6: the live demo driver (default phases liquidity,calls,reserve,runaway,unbrake,sell,keeper; --phases …;
//               F-27: reserve = the v3 session reservation: Reserved -> 3 calls -> redeem ReservationUsed -> ReservationReleased)
//   rate        APPROVAL 7: ERC-8004 rating of the pay-now vendor (lands on OUR VENDOR_AGENT_ID)
//   harden      APPROVAL 8: approver.removeKey(software setup key) with two registered software approvals, then `checks`
//   replace-ceo APPROVAL 12: replace the software CEO key with a device passkey (--qx/--qy), then `checks`; run before harden
//   manifest    build-manifest.mjs (hackathon.json deployments + demoTransactions; --out <path> writes elsewhere)
//   relayers    F-12: generates RELAYER_PRIVATE_KEY (Fuji) + L1_RELAYER_PRIVATE_KEY into .env.float402 (never printed) and prints
//               the addresses; --go = APPROVAL 9: the deployer sends the Fuji relayer its gas (F402_RELAYER_AVAX, default 0.1)
//   l1-cfo      F-12 APPROVAL 10: L1 governor #3 keyed to the CFO's REAL passkey (--qx/--qy or CFO_PASSKEY_X/Y) -> L1 relayer on the
//               L1 tx allow-list + 1 PVLT gas -> receiver.setPeer(governor #3) on Fuji (2 approvals) -> checks (web l1.governor)
//               l1-cfo --record <L1 tx>: verifies an order the panel sent (read-only) and records it for the web plate
//   price-gate  F-25: opens the treasury price gate on Chainlink USDC/USD (treasury.setPriceGate, critical: 2 approvals). Default = DRY RUN
//               (reads the feed and the treasury, eth_call of the owner call, prints current and target values); --go = APPROVAL 11,
//               then reads priceGate() + priceGateStatus(); --record writes priceGateFeed/… into the deployment JSON.
//               [--feed 0x…] [--max-deviation-bps 200] [--max-staleness 93600]
//
// Without --go a public-transaction command only prints what it would do. Secrets: read from <env-dir>/.env (PRIVATE_KEY =
// deployer, DEPLOYER_ADDRESS, FUJI_RPC_URL, PASSKEY_TEST_KEY, optional L1_RPC_URL) and <env-dir>/.env.float402; handed to
// child processes ONLY through their environment under the runbook names; every child output line is scrubbed of them.
// <env-dir> = --env-dir | F402_ENV_DIR | the repository root. Rehearsal only (local anvil): F402_REHEARSAL=1 with
// F402_FUJI_CHAIN_ID / F402_L1_CHAIN_ID (127.0.0.1 RPCs only).
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, chmodSync } from "node:fs";
import { join, basename, dirname, resolve, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createECDH, createPublicKey } from "node:crypto";
import { tmpdir, homedir } from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(join(root, "x402", "package.json"));
let viem, accounts;
try {
  viem = req("viem");
  accounts = req("viem/accounts");
} catch {
  console.error("viem not found: run `npm install` in x402/ first");
  process.exit(2);
}
const { createPublicClient, createWalletClient, http, parseAbi, formatUnits, formatEther, parseEther, decodeEventLog, defineChain, keccak256, toHex, encodeFunctionData, decodeFunctionData, decodeAbiParameters } = viem;
const { privateKeyToAccount, generatePrivateKey } = accounts;

// ------------------------------------------------------------------ constants (measured / recorded in the repo)

const TELEPORTER = "0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf";
const WARP = "0x0200000000000000000000000000000000000005";
const TX_ALLOWLIST = "0x0200000000000000000000000000000000000002";
const DEFAULT_L1_RPC = "https://managed-nodes.avax.network/ext/bc/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5/rpc";
const FUJI_USDC = "0x4B0a3494DfE605bEDD545c5c16e6282Ad79e562a";
const FUJI_IDENTITY = "0x8004A818BFB912233c491871b3d84c89A494BD9e"; // ERC-8004 identity registry (DURUM, measured 4 Dec)
const FUJI_REPUTATION = "0x8004B663056A597Dffe9eCcC1965A193B7388713";
const FUJI_FAUCET = "0x68Eb26CF201262cAd4cdE1749783027CD0b8b539"; // hackathon faucet: 1,000 USDC + 0.1 AVAX per wallet per 24 h
const GOVERNOR1 = "0x04B4B6A230D83fD914859b00BC3d0DB53D31064b"; // ProofVault governor on the L1: must stay untouched
const GOVERNOR1_PEER = "0x1B9e73edF77CCaE2D7514d6252d8Bf9aE28C20b0";
const ZERO = "0x0000000000000000000000000000000000000000";
const AGENT_URI_JSON = {
  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  name: "Float402 demo vendor (Drobe try-on API)",
  description: "Pay-now API vendor of the Float402 hackathon demo; rated by the Float402 treasury only after an on-chain payment proof.",
};

// Gas per wallet, MEASURED in the local Fuji-path rehearsal (plan/raporlar/F-08b.md); AVAX = gas x live gas price.
// fund / agent-id: eth_estimateGas on Fuji (5 Dec); deploy +0.2 M if the CFO key is added at deploy; rate +0.3 M margin for the
// real ERC-8004 registry (the rehearsal registry is a mock); keeper redeems include the resumed call after the unbrake.
const GAS = {
  deployer: { fund: 340_000, "agent-id": 230_000, deploy: 22_530_000, "add-cfo": 536_000, "wire-l1": 522_000, liquidity: 127_000, unbrake: 141_000, govern: 509_000, rate: 960_000, harden: 478_000 },
  keeper: { redeems: 400_000, keeper: 131_000, govern: 49_000 },
  termVendor: { redeems: 392_000, sell: 381_000 },
  l1Deployer: { governor: 1_713_000, freeze: 380_000, "cfo-governor": 1_713_000, "relayer-allow+gas": 80_000 }, // F-12: governor #3 = same contract
};
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

// ------------------------------------------------------------------ arguments, environment, secrets

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const GO = flag("--go");
// never process.exit() once a network handle exists (Node on Windows asserts in libuv): throw, the top level sets exitCode
class Stop extends Error {}
const die = (m) => {
  throw new Stop(m);
};
const early = (m) => {
  console.error(`\nSTOP: ${m}`);
  process.exit(1); // only before any network call
};

function readEnvFile(p) {
  const out = {};
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}
const envDir = resolve(opt("--env-dir", process.env.F402_ENV_DIR || root));
const base = readEnvFile(join(envDir, ".env"));
const f402Path = join(envDir, ".env.float402");
let f402 = readEnvFile(f402Path);

const secrets = new Set();
const addSecrets = () => {
  for (const [k, v] of [...Object.entries(base), ...Object.entries(f402)]) {
    if (!v || v.length < 8) continue;
    if (/KEY|SECRET|TOKEN|MNEMONIC|PASSWORD|RPC_URL/i.test(k) && !/_X$|_Y$|ADDRESS$|AGENT_ID$/.test(k)) {
      secrets.add(v);
      if (/^0x/i.test(v)) secrets.add(v.slice(2));
      if (/P256_KEY$|^PASSKEY_TEST_KEY$/.test(k) && /^(0x[\da-f]+|\d+)$/i.test(v)) {
        const scalar = BigInt(v);
        const decimal = scalar.toString(10);
        if (decimal.length >= 8) secrets.add(decimal);
        secrets.add(scalar.toString(16).padStart(64, "0"));
      }
    }
  }
};
addSecrets();
const redact = (s) => {
  let out = s;
  for (const v of secrets) if (out.includes(v)) out = out.split(v).join("[redacted]");
  return out;
};
const say = (s = "") => console.log(redact(s));

const REHEARSAL = process.env.F402_REHEARSAL === "1";
const FUJI_CHAIN = Number(process.env.F402_FUJI_CHAIN_ID || 43113);
const L1_CHAIN = Number(process.env.F402_L1_CHAIN_ID || 161901);
const FUJI_RPC = opt("--rpc", base.FUJI_RPC_URL); // --rpc: e.g. https://avalanche-fuji-c-chain-rpc.publicnode.com when the .env RPC rate-limits
const L1_RPC = base.L1_RPC_URL || DEFAULT_L1_RPC;
const isLocal = (u) => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(u || "");
const LOCAL_ICM = REHEARSAL && FUJI_CHAIN === 1337 && L1_CHAIN === 161902;
if ((FUJI_CHAIN !== 43113 || L1_CHAIN !== 161901) && !REHEARSAL) early("F402_FUJI_CHAIN_ID / F402_L1_CHAIN_ID are for the local rehearsal only (F402_REHEARSAL=1)");
if (REHEARSAL && !(isLocal(FUJI_RPC) && isLocal(L1_RPC))) early("rehearsal mode runs only against 127.0.0.1 RPCs");
if (flag("--icm-wait") && (!LOCAL_ICM || cmd !== "l1")) early("--icm-wait is for the local Avalanche l1 command (1337/161902)");
if (LOCAL_ICM) {
  if (!opt("--env-dir", process.env.F402_ENV_DIR)) early("local ICM requires a scratch --env-dir");
  for (const rpc of [FUJI_RPC, L1_RPC]) {
    const url = new URL(rpc);
    if (url.hostname !== "127.0.0.1" || url.username || url.password) early("local ICM requires 127.0.0.1 RPCs");
  }
  if (!["keys", "deploy", "l1"].includes(cmd) || flag("--deliver") || flag("--verify")) {
    early("local ICM supports keys, deploy and l1 --icm-wait; use scripts/f53-local-icm.mjs");
  }
  if (cmd === "l1" && !flag("--icm-wait")) early("local ICM l1 requires --icm-wait");
}

const USDC = base.USDC_ADDRESS || FUJI_USDC;
const IDENTITY = base.IDENTITY_REGISTRY || FUJI_IDENTITY;
const REPUTATION = base.REPUTATION_REGISTRY || FUJI_REPUTATION;
const FAUCET = base.FAUCET_ADDRESS || FUJI_FAUCET;
const host = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return "?";
  }
};

const localDeploymentName = `local-${basename(envDir)}`;
const deploymentDir = join(root, "contracts", "deployments", ...(LOCAL_ICM ? [localDeploymentName] : []));
const broadcastDir = LOCAL_ICM ? join(envDir, "broadcast") : join(root, "contracts", "broadcast");
const paths = {
  cDep: join(deploymentDir, `${FUJI_CHAIN}-float402.json`),
  l1Dep: join(deploymentDir, `${L1_CHAIN}-float402.json`),
  l1Cfo: join(deploymentDir, `${L1_CHAIN}-float402-cfo.json`), // F-12 governor #3 (CFO passkey)
  demoLog: join(deploymentDir, `${FUJI_CHAIN}-float402-demo.json`),
  web: resolve(opt("--web", process.env.F402_WEB_CONFIG || join(root, "web", "src", "lib", "float402", "deployment.json"))),
};
const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);
const writeJson = (p, o) => writeFileSync(p, JSON.stringify(o, null, 2) + "\n");
/** Secret files (.env.float402, the keeper scratch .env): owner-only. `mode` applies at creation, chmod also fixes an existing
 *  file (on Windows both are mostly no-ops; the user-profile ACL protects the file there). */
const writeSecret = (p, content) => {
  writeFileSync(p, content, { mode: 0o600 });
  chmodSync(p, 0o600);
};

// ------------------------------------------------------------------ chains and wallets

const chainDef = (id, url, sym) => defineChain({ id, name: `chain ${id}`, nativeCurrency: { name: sym, symbol: sym, decimals: 18 }, rpcUrls: { default: { http: [url] } } });
let _fuji, _l1;
const fuji = () => {
  if (!FUJI_RPC) die(`FUJI_RPC_URL missing in ${join(envDir, ".env")}`);
  return (_fuji ??= createPublicClient({ chain: chainDef(FUJI_CHAIN, FUJI_RPC, "AVAX"), transport: http(FUJI_RPC, { timeout: 30_000 }) }));
};
const l1 = () => (_l1 ??= createPublicClient({ chain: chainDef(L1_CHAIN, L1_RPC, "PVLT"), transport: http(L1_RPC, { timeout: 30_000 }) }));
function deployerAccount() {
  if (!/^0x[0-9a-fA-F]{64}$/.test(base.PRIVATE_KEY || "")) die(`PRIVATE_KEY (deployer) missing or malformed in ${join(envDir, ".env")}`);
  const a = privateKeyToAccount(base.PRIVATE_KEY);
  if (base.DEPLOYER_ADDRESS && base.DEPLOYER_ADDRESS.toLowerCase() !== a.address.toLowerCase()) die("DEPLOYER_ADDRESS does not match PRIVATE_KEY");
  return a;
}
const fujiWallet = () => createWalletClient({ account: deployerAccount(), chain: fuji().chain, transport: http(FUJI_RPC) });

const abi = {
  erc20: parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address to, uint256 amount) returns (bool)"]),
  id: parseAbi(["function blockchainID() view returns (bytes32)", "function getBlockchainID() view returns (bytes32)"]),
  faucet: parseAbi(["function claim() returns (uint256)", "function nextClaimAt(address) view returns (uint256)"]),
  identity: parseAbi([
    "function register(string agentURI) returns (uint256)",
    "function ownerOf(uint256) view returns (address)",
    "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  ]),
  reputation: parseAbi(["function getIdentityRegistry() view returns (address)"]),
  vault: parseAbi(["function asset() view returns (address)"]),
  allow: parseAbi(["function readAllowList(address) view returns (uint256)", "function setEnabled(address addr)"]),
  governor: parseAbi([
    "function nonce() view returns (uint256)",
    "function qx() view returns (bytes32)",
    "function submit(address target, bytes data, (bytes authenticatorData, string clientDataJSON, uint256 challengeIndex, uint256 typeIndex, bytes32 r, bytes32 s) auth) returns (bytes32)",
    "function peer() view returns (address)",
    "function peerChainId() view returns (bytes32)",
    "event PolicyOrderSent(uint256 indexed nonce, address indexed target, bytes4 selector, bytes32 actionHash, bytes32 messageId)",
  ]),
  treasury: parseAbi([
    "function brakeCause(address) view returns (uint8)",
    "function controlPlane() view returns (address)",
    "event AgentBraked(address indexed agent, uint8 cause, address indexed by, uint256 attemptedAmount)",
  ]),
  receiver: parseAbi([
    "function peer() view returns (address)",
    "function peerChainId() view returns (bytes32)",
    "function orderApplied(uint256 nonce) view returns (bool)",
    "function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes message)",
    "error NotTeleporter()",
    "event ControlOrderApplied(uint256 indexed nonce, uint8 indexed action, address indexed agent)",
  ]),
  mockTeleporter: parseAbi([
    "function outbox(uint256) view returns (bytes32 destinationBlockchainID, address destination, address sender, bytes message, uint256 gasLimit)",
    "function pending() view returns (uint256)",
    "function delivered() view returns (uint256)",
  ]),
};
const teleporterMessage = "(uint256 messageNonce, address originSenderAddress, bytes32 destinationBlockchainID, address destinationAddress, uint256 requiredGasLimit, address[] allowedRelayerAddresses, (uint256 receivedMessageNonce, address relayerRewardAddress)[] receipts, bytes message)";
const teleporterAbi = parseAbi([
  "function initializeBlockchainID() returns (bytes32)",
  `event SendCrossChainMessage(bytes32 indexed messageID, bytes32 indexed destinationBlockchainID, ${teleporterMessage} message, (address feeTokenAddress, uint256 amount) feeInfo)`,
  `event ReceiveCrossChainMessage(bytes32 indexed messageID, bytes32 indexed sourceBlockchainID, address indexed deliverer, address rewardRedeemer, ${teleporterMessage} message)`,
]);
const sameAddress = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const call = (client, address, a, functionName, args = []) => client.readContract({ address, abi: a, functionName, args });
const tryRead = async (p) => {
  try {
    return await p;
  } catch {
    return null;
  }
};
const avax = (wei) => `${Number(formatEther(wei)).toFixed(6)}`;
const usdc = (u) => `${formatUnits(u, 6)} USDC`;

async function sendTx(what, req) {
  const w = fujiWallet();
  const hash = req.abi ? await w.writeContract(req) : await w.sendTransaction(req);
  const rc = await fuji().waitForTransactionReceipt({ hash });
  if (rc.status !== "success") die(`${what} reverted (${hash})`);
  say(`    tx ${hash}  gas ${rc.gasUsed}  ${what}`);
  return rc;
}

// ------------------------------------------------------------------ child processes (secrets only in their environment, output scrubbed)

const foundryBin = join(homedir(), ".foundry", "bin");
function childEnv(extra = {}) {
  const e = { ...process.env };
  const pathKey = Object.keys(e).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  e[pathKey] = `${foundryBin}${delimiter}${e[pathKey] ?? ""}`;
  const put = (k, v) => v !== undefined && v !== "" && (e[k] = String(v));
  put("DEPLOYER_PRIVATE_KEY", base.PRIVATE_KEY);
  put("PRIVATE_KEY", base.PRIVATE_KEY); // relayer/relay.mjs name for the destination gas payer
  put("FUJI_RPC_URL", FUJI_RPC);
  put("L1_RPC_URL", L1_RPC);
  put("PASSKEY_TEST_KEY", base.PASSKEY_TEST_KEY);
  for (const [k, v] of Object.entries(f402)) put(k, v);
  for (const k of ["USDC_ADDRESS", "PROOFVAULT_ADDRESS", "REPUTATION_REGISTRY", "TELEPORTER_ADDRESS", "TIMELOCK_DELAY", "POOL_SEED_USDC", "TREASURY_FUND_USDC", "POOL_MAX_EXPOSURE", "LP_USDC", "L1_EXPLORER_URL", "L1_NAME", "PROTOCOL_FEE_BPS", "FEE_RECIPIENT", "POOL_PROTOCOL_SHARE_BPS", "TERM_UNIT_SECONDS", "TERM_DAYS"]) {
    if (base[k] && !e[k]) e[k] = base[k];
  }
  if (LOCAL_ICM) {
    e.F402_LOCAL_DEPLOYMENT_DIR = `./deployments/${localDeploymentName}`;
    e.FOUNDRY_BROADCAST = broadcastDir;
    e.FOUNDRY_CACHE_PATH = join(envDir, "cache");
    e.FOUNDRY_OUT = join(envDir, "out");
    e.ETH_FROM = ZERO; // read-only cast checks also run without a Foundry keystore
  } else {
    delete e.F402_LOCAL_DEPLOYMENT_DIR;
  }
  return { ...e, ...extra };
}

function run(command, args, { cwd = root, env = childEnv(), timeoutMs } = {}) {
  say(`  $ ${[command === process.execPath ? "node" : command, ...args].join(" ")}${cwd !== root ? `   (in ${cwd.replace(root, ".")})` : ""}`);
  return new Promise((ok) => {
    const p = spawn(command, args, { cwd, env, stdio: ["inherit", "pipe", "pipe"] });
    let out = "";
    const pump = (stream) => {
      let buf = "";
      return {
        data: (chunk) => {
          buf += chunk.toString();
          const lines = buf.split("\n");
          buf = lines.pop();
          for (const l of lines) {
            const s = redact(l);
            out += s + "\n";
            stream.write(s + "\n");
          }
        },
        end: () => {
          if (buf) {
            const s = redact(buf);
            out += s;
            stream.write(s + "\n");
          }
        },
      };
    };
    const o = pump(process.stdout);
    const e = pump(process.stderr);
    p.stdout.on("data", o.data);
    p.stderr.on("data", e.data);
    const timer = timeoutMs ? setTimeout(() => { out += "\n[timeout]"; p.kill(); }, timeoutMs) : null;
    p.on("close", (code) => {
      o.end();
      e.end();
      if (timer) clearTimeout(timer);
      ok({ code, out });
    });
    p.on("error", (err) => ok({ code: -1, out: String(err) }));
  });
}
const forge = (args, opts) => run("forge", LOCAL_ICM ? [...args, "--no-storage-caching", "--skip", "MorphoBuild.sol"] : args, { cwd: join(root, "contracts"), ...opts });
const node = (args, opts) => run(process.execPath, args, opts);
// F402_DRIVER_PORTS="a,b,feed" moves the vendor proxies / receipt feed off 8411,8412,8402 (e.g. while a `demo --keep` holds them)
const driverPorts = (process.env.F402_DRIVER_PORTS || "").split(",").filter(Boolean);
const portArgs = driverPorts.length === 3 ? ["--port-a", driverPorts[0], "--port-b", driverPorts[1], "--feed-port", driverPorts[2]] : [];
const driver = (args, opts) =>
  node(["--experimental-strip-types", "demo/driver.ts", "--deployment", paths.cDep, "--rpc", FUJI_RPC, ...portArgs, ...args], { cwd: join(root, "x402"), ...opts });

function gate(n, what) {
  say(`\nAPPROVAL ${n}: ${what}`);
  if (!GO) {
    say("  (nothing sent) re-run this command with --go after the owner's approval");
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ shared reads

async function blockchainIdOf(client, label) {
  const code = await tryRead(client.getCode({ address: TELEPORTER }));
  const tele = code && code !== "0x" ? await tryRead(call(client, TELEPORTER, abi.id, "blockchainID")) : null;
  const warp = await tryRead(call(client, WARP, abi.id, "getBlockchainID"));
  if (tele && warp && tele.toLowerCase() !== warp.toLowerCase()) die(`${label}: Teleporter.blockchainID() ${tele} != Warp.getBlockchainID() ${warp}`);
  if ((!tele || BigInt(tele) === 0n) && LOCAL_ICM) die(`${label}: Teleporter.blockchainID() is zero or unreadable`);
  if (!tele && !REHEARSAL) die(`${label}: Teleporter.blockchainID() could not be read (no Teleporter at ${TELEPORTER}?)`);
  const id = tele ?? warp;
  if (!id || BigInt(id) === 0n) die(`${label}: blockchainID is zero or unreadable`);
  return { id, source: tele ? `Teleporter.blockchainID()${warp ? " == Warp.getBlockchainID()" : ""}` : "Warp.getBlockchainID() (rehearsal: no Teleporter code on this node)" };
}

async function checkLocalChains() {
  const [c, l] = await Promise.all([fuji().getChainId(), l1().getChainId()]);
  if (c !== FUJI_CHAIN || l !== L1_CHAIN) die(`local RPC chain IDs ${c}/${l}, expected ${FUJI_CHAIN}/${L1_CHAIN}`);
  if (!sameAddress(deployerAccount().address, "0x8db97C7cEcE249c2b98bDC0226Cc4C2A57BF52FC")) die("local ICM requires the public ewoq test account");
  say(`local RPC chain IDs verified: C-Chain ${c}, L1 ${l}`);
}

async function initializeLocalTeleporter(client, rpc, label) {
  const id = await call(client, TELEPORTER, abi.id, "blockchainID");
  if (BigInt(id) !== 0n) return;
  const wallet = createWalletClient({ account: deployerAccount(), chain: client.chain, transport: http(rpc) });
  const hash = await wallet.writeContract({ address: TELEPORTER, abi: teleporterAbi, functionName: "initializeBlockchainID" });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") die(`${label}: initializeBlockchainID reverted (${hash})`);
  say(`  ${label}: Teleporter.initializeBlockchainID tx ${hash}`);
}

function roleAddr(role) {
  const k = f402[`${role}_PRIVATE_KEY`];
  return k ? privateKeyToAccount(k).address : f402[`${role}_ADDRESS`];
}

function needs(gasPrice) {
  const floor = 25_000_000_000n; // 25 gwei: a spike margin, not a measurement
  const rows = [
    ["deployer (Fuji)", sum(GAS.deployer)],
    ["keeper (Fuji)", sum(GAS.keeper)],
    ["term vendor (Fuji)", sum(GAS.termVendor)],
  ];
  return rows.map(([who, gas]) => ({ who, gas, atPrice: BigInt(gas) * gasPrice, atFloor: BigInt(gas) * floor }));
}
const usdcNeed = () =>
  BigInt(base.POOL_SEED_USDC || 10_000_000) + BigInt(base.TREASURY_FUND_USDC || 100_000_000) + BigInt(base.LP_USDC || 300_000_000);

// ------------------------------------------------------------------ commands

async function preflight() {
  say(`Float402 pre-flight (read-only, no transaction) · env dir ${envDir}${REHEARSAL ? " · LOCAL REHEARSAL" : ""}`);
  const me = deployerAccount().address;
  say(`  deployer ${me} (PRIVATE_KEY matches DEPLOYER_ADDRESS: ${base.DEPLOYER_ADDRESS ? "yes" : "DEPLOYER_ADDRESS not set"})`);
  say(`  FUJI_RPC_URL host ${host(FUJI_RPC)} · L1 RPC host ${host(L1_RPC)}${base.L1_RPC_URL ? "" : " (default managed node)"}`);
  say(`  PASSKEY_TEST_KEY (L1 governor key): ${base.PASSKEY_TEST_KEY ? "set" : "MISSING"} · .env.float402: ${existsSync(f402Path) ? `${Object.keys(f402).length} entries` : "not yet (run keys)"}`);

  const c = fuji();
  const [chainId, gasPrice, block, bal, usdcBal] = await Promise.all([c.getChainId(), c.getGasPrice(), c.getBlock(), c.getBalance({ address: me }), call(c, USDC, abi.erc20, "balanceOf", [me])]);
  say(`\n== C-Chain: chainId ${chainId} (want ${FUJI_CHAIN}) · block ${block.number} · gas price ${gasPrice} wei (${formatUnits(gasPrice, 9)} gwei; base fee ${block.baseFeePerGas ?? "?"} wei)`);
  if (chainId !== FUJI_CHAIN) die("wrong C-Chain");
  say(`  deployer: ${avax(bal)} AVAX · ${usdc(usdcBal)} (needs ${usdc(usdcNeed())}: seed + treasury fund + LP)`);
  const cid = await blockchainIdOf(c, "C-Chain");
  say(`  C-Chain blockchainID ${cid.id} (${cid.source})`);
  const recorded = readJson(join(root, "contracts", "deployments", "43113.json"));
  const pv = base.PROOFVAULT_ADDRESS || recorded?.ProofVault;
  if (pv) say(`  ProofVault ${pv}: asset() == USDC ${(await tryRead(call(c, pv, abi.vault, "asset")))?.toLowerCase() === USDC.toLowerCase()}`);
  const next = await tryRead(call(c, FAUCET, abi.faucet, "nextClaimAt", [me]));
  say(`  faucet ${FAUCET}: next claim for the deployer ${next === null ? "n/a" : next <= BigInt(Math.floor(Date.now() / 1000)) ? "available now" : new Date(Number(next) * 1000).toISOString()}`);
  const idReg = await tryRead(call(c, REPUTATION, abi.reputation, "getIdentityRegistry"));
  say(`  ERC-8004: reputation ${REPUTATION} -> identity ${idReg ?? "n/a"} (expected ${IDENTITY})`);
  if (f402.VENDOR_AGENT_ID) {
    const owner = await tryRead(call(c, IDENTITY, abi.identity, "ownerOf", [BigInt(f402.VENDOR_AGENT_ID)]));
    say(`  VENDOR_AGENT_ID ${f402.VENDOR_AGENT_ID}: owner ${owner} (ours: ${owner?.toLowerCase() === me.toLowerCase()})`);
  } else {
    const sim = await tryRead(c.simulateContract({ account: me, address: IDENTITY, abi: abi.identity, functionName: "register", args: ["data:application/json,{}"] }));
    say(`  VENDOR_AGENT_ID not set yet: register() would mint agent id ${sim?.result ?? "?"} (simulation)`);
  }
  for (const role of ["KEEPER", "TERM_VENDOR", "AGENT", "L1_AGENT", "SENTINEL"]) {
    const a = roleAddr(role);
    if (a) say(`  ${role.padEnd(11)} ${a}  ${avax(await c.getBalance({ address: a }))} AVAX`);
  }
  const dep = readJson(paths.cDep);
  say(`  Float402 deployment on this chain: ${dep ? `yes (treasury ${dep.Float402Treasury}, receiver ${dep.Float402ControlReceiver ?? "none"})` : "not yet"}`);

  say("\n  AVAX need (gas measured in the local Fuji-path rehearsal x the live gas price; 25 gwei = spike margin):");
  for (const n of needs(gasPrice)) say(`    ${n.who.padEnd(20)} ${String(n.gas).padStart(11)} gas  ->  ${formatEther(n.atPrice)} AVAX now · ${avax(n.atFloor)} AVAX at 25 gwei`);

  say(`\n== L1: ${host(L1_RPC)}`);
  const L = l1();
  const lid = await tryRead(L.getChainId());
  if (lid === null) {
    say("  L1 NOT REACHABLE (the Fuji part does not depend on it; the l1 step waits)");
  } else {
    const [lgas, lblock, lbal] = await Promise.all([L.getGasPrice(), L.getBlockNumber(), L.getBalance({ address: me })]);
    say(`  chainId ${lid} (hex 0x${lid.toString(16)}, want ${L1_CHAIN}) · block ${lblock} · gas price ${lgas} wei · deployer ${formatEther(lbal)} PVLT`);
    const role = await tryRead(call(L, TX_ALLOWLIST, abi.allow, "readAllowList", [me]));
    say(`  tx allow-list role of the deployer: ${role === null ? "n/a (no precompile)" : role === 2n ? "2 = admin" : role === 1n ? "1 = enabled" : `${role} = NOT allowed`}`);
    const lb = await blockchainIdOf(L, "L1");
    say(`  L1 blockchainID ${lb.id} (${lb.source})`);
    if (!REHEARSAL) {
      const [n1, p1] = await Promise.all([tryRead(call(L, GOVERNOR1, abi.governor, "nonce")), tryRead(call(L, GOVERNOR1, abi.governor, "peer"))]);
      say(`  ProofVault governor #1 ${GOVERNOR1}: nonce ${n1}, peer ${p1} (must stay ${GOVERNOR1_PEER}: ${p1?.toLowerCase() === GOVERNOR1_PEER.toLowerCase()})`);
    }
    const l1j = readJson(paths.l1Dep);
    if (l1j?.PasskeyPolicyGovernor) say(`  Float402 governor #2 ${l1j.PasskeyPolicyGovernor}: nonce ${await tryRead(call(L, l1j.PasskeyPolicyGovernor, abi.governor, "nonce"))}, order tx ${l1j.orderTx ?? "none yet"}`);
    const lneed = BigInt(sum(GAS.l1Deployer)) * lgas;
    say(`  L1 need: ${sum(GAS.l1Deployer)} gas -> ${formatEther(lneed)} PVLT at the live price`);
  }
}

function keys() {
  const ignored = spawnSync("git", ["check-ignore", "-q", f402Path], { cwd: envDir }).status;
  const inRepo = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: envDir }).status === 0;
  if (inRepo && ignored !== 0) die(`${f402Path} is NOT gitignored: refusing to write keys there`);
  const lines = existsSync(f402Path) ? readFileSync(f402Path, "utf8").replace(/\s*$/, "\n") : "# Float402 morning run: role keys (secret). Generated by scripts/f402-fuji-run.mjs keys. Never commit, never paste.\n";
  const add = [];
  const put = (k, v) => {
    if (f402[k] !== undefined) return;
    f402[k] = v;
    add.push(`${k}=${v}`);
  };
  for (const role of ["AGENT", "L1_AGENT", "KEEPER", "SENTINEL", "TERM_VENDOR"]) {
    if (f402[`${role}_PRIVATE_KEY`]) continue;
    const pk = generatePrivateKey();
    put(`${role}_PRIVATE_KEY`, pk);
    put(`${role}_ADDRESS`, privateKeyToAccount(pk).address);
  }
  for (const role of ["SETUP", "CEO", "BACKUP"]) {
    if (f402[`${role}_P256_KEY`]) continue;
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const pub = ecdh.getPublicKey();
    put(`${role}_P256_KEY`, BigInt("0x" + ecdh.getPrivateKey().toString("hex").padStart(64, "0")).toString());
    put(`${role}_PASSKEY_X`, "0x" + pub.subarray(1, 33).toString("hex"));
    put(`${role}_PASSKEY_Y`, "0x" + pub.subarray(33, 65).toString("hex"));
  }
  if (add.length) writeSecret(f402Path, lines + add.join("\n") + "\n");
  addSecrets();
  say(`${f402Path}: ${add.length ? `${add.length} new entries written` : "all keys already present (nothing overwritten)"} (secret values are never printed)`);
  say("\nPublic addresses (what each wallet needs):");
  const g = (o) => sum(o);
  const rows = [
    ["deployer", deployerAccount().address, `AVAX for ~${(g(GAS.deployer) / 1e6).toFixed(1)} M gas + ${usdc(usdcNeed())} (faucet claim in 'fund'); on the L1 ~${(g(GAS.l1Deployer) / 1e6).toFixed(1)} M gas of PVLT`],
    ["KEEPER", roleAddr("KEEPER"), `AVAX for ~${(g(GAS.keeper) / 1e6).toFixed(2)} M gas ('fund' sends it)`],
    ["TERM_VENDOR", roleAddr("TERM_VENDOR"), `AVAX for ~${(g(GAS.termVendor) / 1e6).toFixed(2)} M gas ('fund' sends it)`],
    ["AGENT", roleAddr("AGENT"), "nothing (signs receipts only)"],
    ["L1_AGENT", roleAddr("L1_AGENT"), "nothing (the L1 freeze target)"],
    ["SENTINEL", roleAddr("SENTINEL"), "nothing (a role address)"],
  ];
  for (const [r, a, n] of rows) say(`  ${r.padEnd(11)} ${a}  ${n}`);
  say(`  P-256 software approver keys: SETUP ${f402.SETUP_PASSKEY_X?.slice(0, 12)}…, CEO ${f402.CEO_PASSKEY_X?.slice(0, 12)}…, BACKUP ${f402.BACKUP_PASSKEY_X?.slice(0, 12)}… (public X shown)`);
}

async function fund() {
  const me = deployerAccount().address;
  const c = fuji();
  const target = parseEther(process.env.F402_FUND_AVAX || "0.05");
  const plan = [];
  const usdcBal = await call(c, USDC, abi.erc20, "balanceOf", [me]);
  if (usdcBal < usdcNeed()) {
    const next = await call(c, FAUCET, abi.faucet, "nextClaimAt", [me]);
    if (next > BigInt(Math.floor(Date.now() / 1000))) die(`deployer has ${usdc(usdcBal)} < ${usdc(usdcNeed())} and the faucet is locked until ${new Date(Number(next) * 1000).toISOString()}`);
    plan.push(["faucet claim() by the deployer (1,000 USDC + 0.1 AVAX)", () => sendTx("deployer claims the faucet", { address: FAUCET, abi: abi.faucet, functionName: "claim" })]);
  } else say(`  deployer USDC ${usdc(usdcBal)} >= need ${usdc(usdcNeed())}: no faucet claim`);
  for (const role of ["KEEPER", "TERM_VENDOR"]) {
    const a = roleAddr(role);
    if (!a) die("run `keys` first");
    const b = await c.getBalance({ address: a });
    if (b >= target) say(`  ${role} has ${avax(b)} AVAX >= ${avax(target)}: nothing to send`);
    else plan.push([`send ${avax(target - b)} AVAX gas money to ${role} ${a}`, () => sendTx(`deployer -> ${role} ${avax(target - b)} AVAX`, { to: a, value: target - b })]);
  }
  if (!plan.length) return say("  nothing to fund");
  for (const [w] of plan) say(`  - ${w}`);
  if (!gate(1, "fund the wallets (public Fuji transactions from the deployer)")) return;
  for (const [, f] of plan) await f();
}

async function agentId() {
  const me = deployerAccount().address;
  const c = fuji();
  if (f402.VENDOR_AGENT_ID) {
    const owner = await tryRead(call(c, IDENTITY, abi.identity, "ownerOf", [BigInt(f402.VENDOR_AGENT_ID)]));
    if (owner?.toLowerCase() === me.toLowerCase()) return say(`VENDOR_AGENT_ID ${f402.VENDOR_AGENT_ID} already registered to the deployer: nothing to do`);
    die(`VENDOR_AGENT_ID ${f402.VENDOR_AGENT_ID} in .env.float402 is not owned by the deployer (owner ${owner}); remove the line to register a new one`);
  }
  const uri = `data:application/json;base64,${Buffer.from(JSON.stringify(AGENT_URI_JSON)).toString("base64")}`;
  const sim = await c.simulateContract({ account: me, address: IDENTITY, abi: abi.identity, functionName: "register", args: [uri] });
  say(`  identity registry ${IDENTITY}: register(agentURI) by the deployer would mint agent id ${sim.result} (the receipt decides)`);
  if (!gate(2, "register our vendor agent on the public ERC-8004 identity registry (public Fuji transaction)")) return;
  const rc = await sendTx("deployer registers the Float402 demo vendor on ERC-8004", { address: IDENTITY, abi: abi.identity, functionName: "register", args: [uri] });
  let id = null;
  for (const log of rc.logs) {
    if (log.address.toLowerCase() !== IDENTITY.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: abi.identity, data: log.data, topics: log.topics });
      if (ev.eventName === "Transfer" && ev.args.from === ZERO && ev.args.to.toLowerCase() === me.toLowerCase()) id = ev.args.tokenId;
    } catch {
      /* other event */
    }
  }
  if (id === null) die(`no ERC-721 Transfer(0 -> deployer) in ${rc.transactionHash}`);
  writeSecret(f402Path, readFileSync(f402Path, "utf8").replace(/\s*$/, "\n") + `VENDOR_AGENT_ID=${id}\nVENDOR_AGENT_TX=${rc.transactionHash}\n`);
  f402.VENDOR_AGENT_ID = String(id);
  say(`  VENDOR_AGENT_ID=${id} written to .env.float402 (public value; the deploy passes it to setVendorTerms)`);
}

function requireKeys(list) {
  const miss = list.filter((k) => !f402[k]);
  if (miss.length) die(`missing in .env.float402: ${miss.join(", ")} (run keys)`);
}

function deployEnv(extra = {}) {
  requireKeys(["SETUP_P256_KEY", "CEO_PASSKEY_X", "CEO_PASSKEY_Y", "BACKUP_PASSKEY_X", "BACKUP_PASSKEY_Y", "KEEPER_ADDRESS", "SENTINEL_ADDRESS", "AGENT_ADDRESS", "TERM_VENDOR_ADDRESS", "L1_AGENT_ADDRESS"]);
  const e = childEnv(extra);
  if (!f402.CFO_PASSKEY_X) {
    delete e.CFO_PASSKEY_X;
    delete e.CFO_PASSKEY_Y;
  }
  return e;
}

async function dryrun() {
  say("forge simulation against the live chain state (sends nothing, writes no deployment file)");
  const r = await forge(["script", "script/DeployFloat402.s.sol", "--rpc-url", FUJI_RPC], { env: deployEnv({ WRITE_DEPLOYMENT: "false" }) });
  if (r.code !== 0) die("dry run failed: read the message above");
  if (!/Script ran successfully/.test(r.out)) die("dry run did not report success");
  say(`\ndry run ok${f402.CFO_PASSKEY_X ? " (with the CFO passkey)" : " (without the CFO passkey: add it later with add-cfo)"}${f402.VENDOR_AGENT_ID ? ` · VENDOR_AGENT_ID ${f402.VENDOR_AGENT_ID}` : " · WARNING: VENDOR_AGENT_ID not set (run agent-id)"}`);
}

async function deploy() {
  if (LOCAL_ICM) await checkLocalChains();
  if (!LOCAL_ICM && !f402.VENDOR_AGENT_ID && !flag("--allow-foreign-agent")) die("VENDOR_AGENT_ID not set: run `agent-id --go` first (or --allow-foreign-agent to rate agent 1, which is not ours)");
  if (readJson(paths.cDep)?.deployments && !flag("--force")) die(`${paths.cDep} already holds a deployment: refusing to deploy twice (--force to override)`);
  if (!gate(3, `deploy the Float402 stack to chain ${FUJI_CHAIN} (about ${(GAS.deployer.deploy / 1e6).toFixed(1)} M gas, irreversible)${f402.CFO_PASSKEY_X ? " with the CFO passkey" : " WITHOUT the CFO passkey (add-cfo later)"}`)) return;
  const args = ["script", "script/DeployFloat402.s.sol", "--rpc-url", FUJI_RPC, "--broadcast", "--slow"];
  if (flag("--verify")) args.push("--verify");
  const r = await forge(args, { env: deployEnv() });
  if (r.code !== 0) die("deploy failed: read the message above (if transactions were sent, rerun with `forge script … --resume`)");
  await checks();
}

/** F-12: the L1 JSON the receiver really points at: governor #3 (CFO passkey, l1-cfo) once the receiver's peer is it, else #2. */
async function activeL1Path() {
  const cfo = readJson(paths.l1Cfo);
  if (!cfo?.PasskeyPolicyGovernor) return paths.l1Dep;
  const receiver = readJson(paths.cDep)?.Float402ControlReceiver;
  const peer = receiver ? await tryRead(call(fuji(), receiver, abi.receiver, "peer")) : null;
  return peer && peer.toLowerCase() === cfo.PasskeyPolicyGovernor.toLowerCase() ? paths.l1Cfo : paths.l1Dep;
}

async function checks() {
  const l1Path = await activeL1Path();
  if (l1Path === paths.l1Cfo) say(`  L1 control plane: governor #3 (CFO passkey) ${readJson(paths.l1Cfo).PasskeyPolicyGovernor} (${paths.l1Cfo.replace(root, ".")})`);
  const args = ["scripts/float402-deployments.mjs", String(FUJI_CHAIN), "--rpc", FUJI_RPC, "--l1", l1Path];
  if (LOCAL_ICM) args.push("--deployment", paths.cDep, "--broadcast", join(broadcastDir, "DeployFloat402.s.sol", String(FUJI_CHAIN), "run-latest.json"));
  if (!LOCAL_ICM && !flag("--no-web")) args.push("--web", paths.web);
  if (opt("--feed-url")) args.push("--feed-url", opt("--feed-url"));
  // These cast calls read public state. An explicit sender keeps Foundry from looking for a local wallet.
  const r = await node(args, { env: childEnv({ ETH_FROM: ZERO }) });
  if (r.code !== 0) die("an on-chain check FAILED: do not continue");
  const dep = readJson(paths.cDep);
  const ceoDevice = dep.ceoDeviceKey;
  const roles = [
    ["SETUP", "software", dep.setupKeyX, dep.setupKeyY],
    ["CEO", "software", f402.CEO_PASSKEY_X, f402.CEO_PASSKEY_Y],
    ["CEO", "device passkey", ceoDevice?.qx, ceoDevice?.qy],
    ["BACKUP", "software", f402.BACKUP_PASSKEY_X, f402.BACKUP_PASSKEY_Y],
    ["CFO", "phone passkey", f402.CFO_PASSKEY_X, f402.CFO_PASSKEY_Y],
  ];
  const registered = await Promise.all(roles.map(async ([role, type, qx, qy]) =>
    HEX32.test(qx || "") && HEX32.test(qy || "") && await call(fuji(), dep.PasskeyApprover, approverGateAbi, "isKey", [qx, qy])
      ? `${role} = ${type}` : null));
  if (registered.some(Boolean)) say(`  registered approver roles: ${registered.filter(Boolean).join(", ")}`);
}

async function addCfo() {
  const qx = opt("--qx", f402.CFO_PASSKEY_X);
  const qy = opt("--qy", f402.CFO_PASSKEY_Y);
  if (!/^0x[0-9a-fA-F]{64}$/.test(qx || "") || !/^0x[0-9a-fA-F]{64}$/.test(qy || "")) die("add-cfo --qx 0x<64 hex> --qy 0x<64 hex> (the CFO passkey public key from /panel/passkey)");
  if (f402.CFO_PASSKEY_X !== qx || f402.CFO_PASSKEY_Y !== qy) {
    if (f402.CFO_PASSKEY_X) die("a different CFO_PASSKEY_X/Y is already in .env.float402: remove those lines first");
    writeSecret(f402Path, readFileSync(f402Path, "utf8").replace(/\s*$/, "\n") + `CFO_PASSKEY_X=${qx}\nCFO_PASSKEY_Y=${qy}\n`);
    f402.CFO_PASSKEY_X = qx;
    f402.CFO_PASSKEY_Y = qy;
    say("  CFO passkey public key saved in .env.float402 (public values)");
  }
  if (!readJson(paths.cDep)) die("deploy first");
  if (!gate(4, "register the CFO passkey on the PasskeyApprover (critical: setup + CEO software approvals, 2 public transactions)")) return;
  const r = await driver(["--phases", "add-cfo", "--log", paths.demoLog, "--append-log"]);
  if (r.code !== 0) die("add-cfo failed");
}

async function l1Step() {
  const dep = readJson(paths.cDep) ?? die("deploy first");
  const receiver = dep.Float402ControlReceiver ?? die("this deployment has no Float402ControlReceiver (deployed before F-08b)");
  const l1Agent = dep.l1Agent && dep.l1Agent !== ZERO ? dep.l1Agent : die("this deployment has no L1-demo agent (L1_AGENT_ADDRESS)");
  if (!base.PASSKEY_TEST_KEY) die("PASSKEY_TEST_KEY missing in .env (the governor's software P-256 key)");
  const L = l1();
  if (LOCAL_ICM) await checkLocalChains();
  const lid = await tryRead(L.getChainId());
  if (lid !== L1_CHAIN) die(`L1 not reachable or wrong chain id (${lid}, want ${L1_CHAIN}): the Fuji part is unaffected; retry later`);
  if (LOCAL_ICM && GO) {
    await initializeLocalTeleporter(fuji(), FUJI_RPC, "C-Chain");
    await initializeLocalTeleporter(L, L1_RPC, "L1");
  }
  const cid = await blockchainIdOf(fuji(), "C-Chain");
  const lbid = await blockchainIdOf(L, "L1");
  say(`C-Chain blockchainID ${cid.id} (${cid.source})\nL1 blockchainID      ${lbid.id} (${lbid.source})`);
  let j = readJson(paths.l1Dep);
  const [peer, peerChain] = await Promise.all([call(fuji(), receiver, abi.receiver, "peer"), call(fuji(), receiver, abi.receiver, "peerChainId")]);
  const cfoGov = readJson(paths.l1Cfo)?.PasskeyPolicyGovernor;
  if (cfoGov && peer.toLowerCase() === cfoGov.toLowerCase()) {
    die(`the receiver points at governor #3 ${cfoGov} (CFO passkey, l1-cfo): \`l1\` would re-point it to the software-key governor #2. Orders now come from the panel; record one with \`l1-cfo --record <L1 tx>\``);
  }
  // idempotent: every step is checked ON CHAIN, so a re-run resumes where the last one stopped
  if (j?.PasskeyPolicyGovernor) {
    const code = await L.getCode({ address: j.PasskeyPolicyGovernor });
    if (!code || code === "0x") die(`${paths.l1Dep} names governor ${j.PasskeyPolicyGovernor}, but it has no code on chain ${L1_CHAIN}`);
    const [gPeer, gChain] = await Promise.all([call(L, j.PasskeyPolicyGovernor, abi.governor, "peer"), call(L, j.PasskeyPolicyGovernor, abi.governor, "peerChainId")]);
    if (gPeer.toLowerCase() !== receiver.toLowerCase() || gChain.toLowerCase() !== cid.id.toLowerCase()) {
      die(`governor #2 ${j.PasskeyPolicyGovernor} points at ${gPeer} on ${gChain}, not at this receiver: stop (no silent redeploy)`);
    }
    say(`  governor #2 ${j.PasskeyPolicyGovernor}: on chain, peer = receiver on the C-Chain (deploy step done)`);
  }
  if (j?.pendingOrderTx && !j.orderTx) {
    // a previous run sent the order but stopped before recording it: never send a second one blindly
    const rc = await tryRead(L.getTransactionReceipt({ hash: j.pendingOrderTx }));
    if (rc?.status === "success") {
      const v = await verifyOrder(j.pendingOrderTx, j.PasskeyPolicyGovernor, receiver, BigInt(j.pendingOrderNonce));
      Object.assign(j, { orderTx: j.pendingOrderTx, orderNonce: Number(v.nonce), orderMessageId: v.messageId, orderAgent: l1Agent, orderBlock: v.block, deliveryTx: null });
      delete j.pendingOrderTx;
      delete j.pendingOrderNonce;
      writeJson(paths.l1Dep, j);
    } else if (rc) {
      say(`  the previous order tx ${j.pendingOrderTx} REVERTED on the L1: it will be prepared and sent again`);
      delete j.pendingOrderTx;
      writeJson(paths.l1Dep, j);
    } else die(`order tx ${j.pendingOrderTx} from a previous run has no receipt yet: wait and re-run (it is not sent twice)`);
  }
  const todo = {
    governor: !j?.PasskeyPolicyGovernor,
    wire: !j?.PasskeyPolicyGovernor || peer.toLowerCase() !== j.PasskeyPolicyGovernor.toLowerCase() || peerChain.toLowerCase() !== lbid.id.toLowerCase(),
    order: !j?.orderTx || flag("--again"),
  };
  if (!todo.wire) say(`  receiver ${receiver}: peer = governor #2 on the L1 (wire step done)`);
  say(`\nplan: ${todo.governor ? "[L1] deploy governor #2 (peer = receiver)  " : ""}${todo.wire ? "[C-Chain] receiver.setPeer via 2 approvals  " : ""}${todo.order ? "[L1] passkey-signed freeze order  " : ""}${LOCAL_ICM ? "[relay] wait for automatic delivery" : flag("--deliver") ? "[relay] delivery attempt" : ""}`);
  say(`  freeze target: the L1-demo agent ${l1Agent} (never the main demo agent ${dep.agent})`);
  const env = childEnv({ C_BLOCKCHAIN_ID: cid.id, FLOAT402_DEPLOYMENT: paths.cDep, L1_EXPECTED_CHAIN_ID: String(L1_CHAIN), L1_AGENT_ADDRESS: l1Agent });
  if (!GO && !todo.governor && !todo.wire && todo.order) {
    // read-only preview: prepare the signed order and let the REAL L1 node estimate it (eth_estimateGas, nothing is sent)
    const fz = await prepareFreeze(env, j, l1Agent);
    await estimateFreeze(fz);
  }
  if (!gate(5, `L1 control plane: governor #2, receiver.setPeer, and passkey-signed freeze order (${LOCAL_ICM ? "local transactions" : "public transactions"})`)) return;

  if (todo.governor) {
    const r = await forge(["script", "script/Float402L1.s.sol", "--sig", "deployGovernor()", "--rpc-url", L1_RPC, "--broadcast"], { env });
    if (r.code !== 0) die("L1 governor deploy failed");
    const b = readJson(join(broadcastDir, "Float402L1.s.sol", String(L1_CHAIN), "deployGovernor-latest.json"));
    const create = b.transactions.find((t) => t.transactionType === "CREATE");
    j = readJson(paths.l1Dep);
    const rc = b.receipts.find((x) => x.transactionHash.toLowerCase() === create.hash.toLowerCase());
    Object.assign(j, { deployTx: create.hash, deployBlock: Number(BigInt(rc.blockNumber)), l1BlockchainId: lbid.id, cBlockchainId: cid.id, peerSetTx: b.transactions.find((t) => t.transactionType === "CALL")?.hash ?? null });
    writeJson(paths.l1Dep, j);
    say(`  governor #2 ${j.PasskeyPolicyGovernor} deployTx ${j.deployTx}`);
  } else if (!j.l1BlockchainId) {
    j.l1BlockchainId = lbid.id;
    writeJson(paths.l1Dep, j);
  }
  if (todo.wire) {
    const r = await driver(["--phases", "wire-l1", "--l1-deployment", paths.l1Dep, "--log", paths.demoLog, "--append-log"]);
    if (r.code !== 0) die("receiver.setPeer failed");
  }
  let order;
  if (todo.order) {
    // forge cannot execute submit() (Warp precompile missing in revm): forge only signs and writes the calldata, the runner
    // sends it as a plain transaction from the deployer, and the real L1 node executes and gas-estimates it
    const fz = await prepareFreeze(env, j, l1Agent);
    const gas = await estimateFreeze(fz);
    if (LOCAL_ICM) j.deliveryFromBlock = String(await fuji().getBlockNumber({ cacheTime: 0 }));
    const w = createWalletClient({ account: deployerAccount(), chain: L.chain, transport: http(L1_RPC) });
    const tx = await w.sendTransaction({ to: fz.governor, data: fz.calldata, gas });
    Object.assign(j, { pendingOrderTx: tx, pendingOrderNonce: Number(fz.nonce) });
    writeJson(paths.l1Dep, j); // recorded before waiting: a crash here never leads to a second order
    say(`    sent ${tx} (gas limit ${gas}); waiting for the receipt`);
    await L.waitForTransactionReceipt({ hash: tx, timeout: 180_000 });
    order = await verifyOrder(tx, j.PasskeyPolicyGovernor, receiver, BigInt(fz.nonce));
    Object.assign(j, { orderTx: tx, orderNonce: Number(order.nonce), orderMessageId: order.messageId, orderAgent: l1Agent, orderBlock: order.block, deliveryTx: null });
    delete j.pendingOrderTx;
    delete j.pendingOrderNonce;
    writeJson(paths.l1Dep, j);
  } else {
    say(`  order already sent: ${j.orderTx} (--again sends another one)`);
    order = await verifyOrder(j.orderTx, j.PasskeyPolicyGovernor, receiver, BigInt(j.orderNonce));
  }
  if (!REHEARSAL) {
    const p1 = await tryRead(call(L, GOVERNOR1, abi.governor, "peer"));
    say(`  ProofVault governor #1 untouched: peer ${p1} (${p1?.toLowerCase() === GOVERNOR1_PEER.toLowerCase() ? "unchanged" : "CHANGED?"})`);
  }
  if (LOCAL_ICM) {
    await checkLocalWrongSender(j, receiver, order.payload);
    await waitForLocalIcm(j, dep);
  }
  else if (flag("--deliver")) await deliver(j, receiver, l1Agent);
  else say("\n  ICM delivery not attempted (add --deliver; optional: Glacier aggregation returned 500 for our L1 on 5 Dec)");
  await checks();
}

/** forge (no --broadcast): signs the WebAuthn assertion for the governor's CURRENT nonce and writes the submit() calldata. */
async function prepareFreeze(env, j, l1Agent) {
  const fzPath = join(deploymentDir, `${L1_CHAIN}-float402-freeze.json`);
  rmSync(fzPath, { force: true });
  const r = await forge(["script", "script/Float402L1.s.sol", "--sig", "freezeCalldata()", "--rpc-url", L1_RPC], { env });
  if (r.code !== 0 || !existsSync(fzPath)) die("preparing the L1 freeze order failed (forge freezeCalldata)");
  const fz = readJson(fzPath);
  const nonce = await call(l1(), j.PasskeyPolicyGovernor, abi.governor, "nonce");
  if (fz.governor.toLowerCase() !== j.PasskeyPolicyGovernor.toLowerCase() || BigInt(fz.nonce) !== nonce || fz.agent.toLowerCase() !== l1Agent.toLowerCase()) {
    die(`prepared order does not match (governor ${fz.governor}, nonce ${fz.nonce} vs ${nonce}, agent ${fz.agent})`);
  }
  say(`  prepared: submit(receiver, BRAKE(L1-demo agent), passkey assertion) for nonce ${fz.nonce}, actionHash ${fz.actionHash}, ${(fz.calldata.length - 2) / 2} bytes of calldata (${fzPath.replace(root, ".")})`);
  return fz;
}

/** eth_estimateGas of the prepared order on the REAL L1 (read-only); +30% margin; 1,500,000 if the node cannot estimate. */
async function estimateFreeze(fz) {
  const from = deployerAccount().address;
  try {
    const est = await l1().estimateGas({ account: from, to: fz.governor, data: fz.calldata });
    say(`  eth_estimateGas on chain ${L1_CHAIN} (read-only, from the deployer): ${est} gas -> gas limit ${(est * 13n) / 10n}`);
    return (est * 13n) / 10n;
  } catch (e) {
    say(`  eth_estimateGas failed: ${(e.shortMessage || e.message || String(e)).split("\n")[0]} -> explicit gas limit 1500000`);
    return 1_500_000n;
  }
}

async function verifyOrder(tx, governor, receiver, nonceBefore) {
  const L = l1();
  const [rc, chainHex, nonceNow] = await Promise.all([
    L.getTransactionReceipt({ hash: tx }),
    L.request({ method: "eth_chainId" }),
    call(L, governor, abi.governor, "nonce"),
  ]);
  const topic = keccak256(toHex("PolicyOrderSent(uint256,address,bytes4,bytes32,bytes32)"));
  const log = rc.logs.find((l) => l.address.toLowerCase() === governor.toLowerCase() && l.topics[0] === topic);
  const ev = log ? decodeEventLog({ abi: abi.governor, data: log.data, topics: log.topics }) : null;
  const okAll = rc.status === "success" && Number(chainHex) === L1_CHAIN && !!ev && ev.args.target.toLowerCase() === receiver.toLowerCase() && ev.args.nonce === nonceBefore && nonceNow >= nonceBefore + 1n;
  say(`\n  L1 order ${tx}`);
  say(`    receipt status ${rc.status === "success" ? "0x1" : rc.status} · eth_chainId ${chainHex} (${Number(chainHex)}) · block ${rc.blockNumber}`);
  say(`    PolicyOrderSent from governor ${governor}: ${ev ? `nonce ${ev.args.nonce}, target ${ev.args.target} (receiver), messageId ${ev.args.messageId}` : "MISSING"} · topic0 ${topic}`);
  say(`    governor nonce ${nonceBefore} -> ${nonceNow}`);
  if (!okAll) die("L1 order verification FAILED");
  let payload;
  if (LOCAL_ICM) {
    const sends = viem.parseEventLogs({ abi: teleporterAbi, eventName: "SendCrossChainMessage", logs: rc.logs.filter((l) => sameAddress(l.address, TELEPORTER)) });
    const sent = sends.find(({ args }) => args.messageID === ev.args.messageId && sameAddress(args.message.originSenderAddress, governor) && sameAddress(args.message.destinationAddress, receiver));
    if (!sent) die("Teleporter SendCrossChainMessage did not match PolicyOrderSent");
    payload = sent.args.message.message;
    say(`    Teleporter SendCrossChainMessage: messageID ${sent.args.messageID}, destination ${sent.args.destinationBlockchainID}`);
  }
  say("    verified by RPC: ok");
  return { nonce: ev.args.nonce, messageId: ev.args.messageId, block: Number(rc.blockNumber), payload };
}

async function checkLocalWrongSender(j, receiver, payload) {
  const sender = deployerAccount().address;
  try {
    await fuji().simulateContract({ account: sender, address: receiver, abi: abi.receiver, functionName: "receiveTeleporterMessage", args: [j.l1BlockchainId, j.PasskeyPolicyGovernor, payload] });
  } catch (err) {
    const reverted = err.walk?.((e) => e.name === "ContractFunctionRevertedError");
    if (reverted?.data?.errorName !== "NotTeleporter") throw err;
    say(`    negative check: direct eth_call from ${sender} reverted with NotTeleporter()`);
    return;
  }
  die("receiver accepted a direct call from a non-Teleporter sender");
}

async function waitForLocalIcm(j, dep) {
  const c = fuji();
  const { Float402ControlReceiver: receiver, Float402Treasury: treasury, l1Agent: agent } = dep;
  const nonce = BigInt(j.orderNonce);
  const received = teleporterAbi.find((item) => item.name === "ReceiveCrossChainMessage");
  const deadline = Date.now() + 120_000;
  say(`\n  Waiting up to 120 s for receiver.orderApplied(${nonce}) and the real ICM relayer`);
  while (!(await call(c, receiver, abi.receiver, "orderApplied", [nonce]))) {
    if (Date.now() >= deadline) die(`ICM delivery timed out: orderApplied(${nonce}) is false for message ${j.orderMessageId}`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  say(`    receiver.orderApplied(${nonce}) == true`);
  const deliveries = await c.getLogs({ address: TELEPORTER, event: received, args: { messageID: j.orderMessageId, sourceBlockchainID: j.l1BlockchainId }, fromBlock: BigInt(j.deliveryFromBlock), toBlock: "latest", strict: true });
  if (deliveries.length !== 1) die(`expected one Teleporter delivery for ${j.orderMessageId}, found ${deliveries.length}`);
  const [{ transactionHash, args: { messageID, sourceBlockchainID, deliverer, message } }] = deliveries;
  const [tx, receipt, cause] = await Promise.all([
    c.getTransaction({ hash: transactionHash }),
    c.getTransactionReceipt({ hash: transactionHash }),
    call(c, treasury, abi.treasury, "brakeCause", [agent]),
  ]);
  if (receipt.status !== "success" || !sameAddress(tx.to, TELEPORTER) || !sameAddress(tx.from, deliverer) ||
      !sameAddress(message.originSenderAddress, j.PasskeyPolicyGovernor) || !sameAddress(message.destinationAddress, receiver) ||
      message.destinationBlockchainID !== j.cBlockchainId || !tx.accessList?.some(({ address }) => sameAddress(address, WARP))) {
    die(`delivery ${transactionHash} does not match the expected relayer, route and Warp predicate`);
  }
  say(`    C-Chain delivery tx ${transactionHash} block ${receipt.blockNumber}, relayer ${tx.from}, Warp predicate present`);
  say(`    Teleporter ReceiveCrossChainMessage: messageID ${messageID}, source ${sourceBlockchainID}, deliverer ${deliverer}`);
  const brakes = viem.parseEventLogs({ abi: abi.treasury, eventName: "AgentBraked", logs: receipt.logs.filter((l) => sameAddress(l.address, treasury)) });
  const brake = brakes.find(({ args }) => sameAddress(args.agent, agent) && args.cause === 4 && sameAddress(args.by, receiver));
  if (!brake || cause !== 4) die(`delivery ${transactionHash} did not brake ${agent} through the control plane (brakeCause=${cause})`);
  say(`    treasury ${treasury} AgentBraked: agent ${agent}, cause 4 (ControlPlane), by ${brake.args.by}`);
  say(`    treasury.brakeCause(${agent}) == ${cause} (ControlPlane)`);

  Object.assign(j, { deliveryTx: transactionHash, deliveryChainId: FUJI_CHAIN, deliveryRelayer: deliverer });
  writeJson(paths.l1Dep, j);
}

async function deliver(j, receiver, l1Agent, outPath = paths.l1Dep) {
  say("\n== ICM delivery attempt (optional; nothing depends on it)");
  let deliveryTx = null;
  if (REHEARSAL) {
    // local courier: what an ICM relayer does, on two anvils (the Warp/BLS proof is out of scope locally): take the L1
    // Teleporter's outbox envelope and call receiver.receiveTeleporterMessage AS the C-Chain Teleporter (impersonated).
    const L = l1();
    const n = await call(L, TELEPORTER, abi.mockTeleporter, "pending").catch(() => 0n);
    if (!n) die("rehearsal courier: nothing pending in the L1 mock Teleporter");
    const d = await call(L, TELEPORTER, abi.mockTeleporter, "delivered");
    let env;
    for (let i = d; ; i++) {
      const e = await tryRead(call(L, TELEPORTER, abi.mockTeleporter, "outbox", [i]));
      if (!e) break;
      if (e[2].toLowerCase() === j.PasskeyPolicyGovernor.toLowerCase()) env = e;
    }
    if (!env) die("rehearsal courier: no envelope from governor #2");
    const c = fuji();
    await c.request({ method: "anvil_impersonateAccount", params: [TELEPORTER] });
    await c.request({ method: "anvil_setBalance", params: [TELEPORTER, "0xde0b6b3a7640000"] });
    const w = createWalletClient({ account: TELEPORTER, chain: c.chain, transport: http(FUJI_RPC) });
    deliveryTx = await w.writeContract({ address: env[1], abi: abi.receiver, functionName: "receiveTeleporterMessage", args: [j.l1BlockchainId, env[2], env[3]], gas: env[4] + 100_000n });
    const rc = await c.waitForTransactionReceipt({ hash: deliveryTx });
    await c.request({ method: "anvil_stopImpersonatingAccount", params: [TELEPORTER] });
    say(`  rehearsal courier: tx ${deliveryTx} status ${rc.status} (LOCAL ONLY: impersonated Teleporter, no Warp signature)`);
    if (rc.status !== "success") deliveryTx = null;
  } else {
    const r = await node(["relayer/relay.mjs", "tx", "l1", "fuji", j.orderTx], { timeoutMs: 300_000 });
    const m = r.out.match(/-> fuji tx (0x[0-9a-fA-F]{64}) (\w[\w-]*)/);
    if (r.code === 0 && m && m[2] === "executed") deliveryTx = m[1];
    else say(`  delivery not done (${m ? m[2] : r.out.includes("aggregat") ? "signature aggregation failed" : `exit ${r.code}`}): the order stays signed and recorded on the L1; the same freeze can be done on C-Chain by the owner`);
  }
  const cause = await call(fuji(), readJson(paths.cDep).Float402Treasury, abi.treasury, "brakeCause", [l1Agent]);
  say(`  C-Chain: brakeCause(L1-demo agent) = ${cause}${cause === 4 ? " (ControlPlane: the L1 order froze it)" : cause === 0 ? " (not braked)" : ""}`);
  j.deliveryTx = cause === 4 ? deliveryTx : null;
  j.deliveryChainId = FUJI_CHAIN;
  writeJson(outPath, j);
}

async function demo() {
  const dep = readJson(paths.cDep) ?? die("deploy first");
  requireKeys(["AGENT_PRIVATE_KEY", "KEEPER_PRIVATE_KEY", "TERM_VENDOR_PRIVATE_KEY"]);
  const phases = opt("--phases", "liquidity,calls,reserve,runaway,unbrake,sell,keeper");
  if (!gate(6, `live demo driver, phases ${phases} (public Fuji transactions${phases.includes("govern") ? "; govern changes a live pool parameter after the 120 s timelock" : ""})`)) return;
  const kd = mkdtempSync(join(tmpdir(), "f402-keeper-"));
  try {
    writeSecret(join(kd, ".env"), `RPC_URL=${FUJI_RPC}\nFLOAT402_TREASURY=${dep.Float402Treasury}\nFLOAT402_FROM_BLOCK=${dep.deployBlock}\nPRIVATE_KEY=${f402.KEEPER_PRIVATE_KEY}\n`);
    const args = ["--phases", phases, "--keeper-dir", kd, "--log", paths.demoLog, "--append-log"];
    if (flag("--keep")) args.push("--keep");
    if (flag("--force")) args.push("--force");
    if (flag("--no-refill-wait")) args.push("--no-refill-wait");
    const r = await driver(args);
    if (r.code !== 0) die("the demo driver stopped: read the message above");
  } finally {
    rmSync(kd, { recursive: true, force: true });
  }
}

async function rate() {
  const dep = readJson(paths.cDep) ?? die("deploy first");
  if (!dep.vendorAgentIdSet) say(`  WARNING: this deployment rates ERC-8004 agent ${dep.vendorAgentId}, which was NOT registered by us`);
  if (!gate(7, `public ERC-8004 rating: rateVendor(pay-now vendor, 90, "quality") -> agent ${dep.vendorAgentId} (2 approvals)`)) return;
  const r = await driver(["--phases", "rate", "--log", paths.demoLog, "--append-log"]);
  if (r.code !== 0) die("rate failed");
}

async function harden() {
  readJson(paths.cDep) ?? die("deploy first");
  if (!gate(8, "remove the software setup key from the approver (critical: setup + CEO software approvals, or setup + backup after replace-ceo; 2 transactions)")) return;
  const r = await driver(["--phases", "harden", "--log", paths.demoLog, "--append-log"]);
  if (r.code !== 0) die("harden failed");
  await checks();
}

async function replaceCeo() {
  const qx = opt("--qx");
  const qy = opt("--qy");
  if (!HEX32.test(qx || "") || !HEX32.test(qy || "")) die("replace-ceo --qx 0x<64 hex> --qy 0x<64 hex> (the new CEO passkey public key from /panel/passkey)");
  try {
    createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(qx), y: b64u(qy) }, format: "jwk" });
  } catch {
    die("qx/qy is not a point on P-256");
  }
  readJson(paths.cDep) ?? die("deploy first");
  if (!gate(12, "replace the software CEO key with the new CEO device passkey (critical: setup + CEO software approvals, 2 transactions)")) return;
  const r = await driver(["--phases", "replace-ceo", "--log", paths.demoLog, "--append-log"], {
    env: childEnv({ CEO_DEVICE_PASSKEY_X: qx, CEO_DEVICE_PASSKEY_Y: qy }),
  });
  if (r.code !== 0) die("replace-ceo failed");
  await checks();
}

async function manifest() {
  const args = ["scripts/build-manifest.mjs"];
  if (opt("--out")) args.push("--out", resolve(opt("--out")));
  const r = await node(args);
  if (r.code !== 0) die("build-manifest failed");
  say("next: node scripts/check-submission.mjs (read-only) and add the mocked strings from plan/raporlar/F-08b.md");
}

// ------------------------------------------------------------------ F-12: gasless relay keys and the CFO-passkey L1 governor

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const b64u = (hex) => Buffer.from(hex.slice(2), "hex").toString("base64url");

/** The two gasless-relay keys (the panel's /api/relay/fuji and /api/relay/l1). They live ONLY in .env.float402 (owner-only, never
 *  printed) and in the Vercel env. A relayer key can only spend its own gas: the approver / governor verify the passkey on chain. */
async function relayers() {
  if (!existsSync(f402Path)) die("run `keys` first (.env.float402)");
  const ignored = spawnSync("git", ["check-ignore", "-q", f402Path], { cwd: envDir }).status;
  const inRepo = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: envDir }).status === 0;
  if (inRepo && ignored !== 0) die(`${f402Path} is NOT gitignored: refusing to write keys there`);
  const add = [];
  for (const k of ["RELAYER", "L1_RELAYER"]) {
    if (f402[`${k}_PRIVATE_KEY`]) continue;
    const pk = generatePrivateKey();
    f402[`${k}_PRIVATE_KEY`] = pk;
    f402[`${k}_ADDRESS`] = privateKeyToAccount(pk).address;
    add.push(`${k}_PRIVATE_KEY=${pk}`, `${k}_ADDRESS=${f402[`${k}_ADDRESS`]}`);
  }
  if (add.length) writeSecret(f402Path, readFileSync(f402Path, "utf8").replace(/\s*$/, "\n") + add.join("\n") + "\n");
  addSecrets();
  const fujiRelayer = privateKeyToAccount(f402.RELAYER_PRIVATE_KEY).address;
  const l1Relayer = privateKeyToAccount(f402.L1_RELAYER_PRIVATE_KEY).address;
  say(`${f402Path}: ${add.length ? "2 relayer keys written" : "relayer keys already present (nothing overwritten)"} (secret values are never printed)`);
  say(`  Fuji relayer (RELAYER_PRIVATE_KEY)    ${fujiRelayer}`);
  say(`  L1 relayer   (L1_RELAYER_PRIVATE_KEY) ${l1Relayer}  (l1-cfo puts it on the L1 tx allow-list and sends it gas)`);
  const c = fuji();
  const [bal, price] = await Promise.all([c.getBalance({ address: fujiRelayer }), c.getGasPrice()]);
  const target = parseEther(process.env.F402_RELAYER_AVAX || "0.1");
  say(`  Fuji relayer balance ${avax(bal)} AVAX · one relayed approval <= 0.45 M gas = ${formatEther(450_000n * price)} AVAX at ${price} wei, ${avax(450_000n * 25_000_000_000n)} AVAX at 25 gwei`);
  say("\n  Vercel env (web/ project, Production), PowerShell; the value is piped from the file and never shown:");
  for (const k of ["RELAYER_PRIVATE_KEY", "L1_RELAYER_PRIVATE_KEY"]) say(`    (Select-String -Path '${f402Path}' -Pattern '^${k}=(.*)$').Matches[0].Groups[1].Value | vercel env add ${k} production`);
  say("    optional: FUJI_RPC_URL / L1_RPC_URL (defaults: public Fuji RPC, the managed L1 node); then redeploy");
  if (bal >= target) return say(`  Fuji relayer has >= ${avax(target)} AVAX: nothing to send`);
  if (!gate(9, `send ${avax(target - bal)} AVAX gas money from the deployer to the Fuji relayer ${fujiRelayer} (public Fuji transaction)`)) return;
  await sendTx(`deployer -> Fuji relayer ${avax(target - bal)} AVAX`, { to: fujiRelayer, value: target - bal });
}

/** F-12: governor #3 on the L1, keyed to the CFO's REAL passkey, so the panel signs the freeze order with the passkey itself. */
async function l1Cfo() {
  const dep = readJson(paths.cDep) ?? die("deploy first");
  const receiver = dep.Float402ControlReceiver ?? die("this deployment has no Float402ControlReceiver (deployed before F-08b)");
  if (opt("--record")) return recordCfoOrder(opt("--record"), receiver);
  const qx = opt("--qx", f402.CFO_PASSKEY_X);
  const qy = opt("--qy", f402.CFO_PASSKEY_Y);
  if (!HEX32.test(qx || "") || !HEX32.test(qy || "")) die("l1-cfo --qx 0x<64 hex> --qy 0x<64 hex> (the CFO passkey public key from /panel/passkey on the Vercel site; or CFO_PASSKEY_X/Y from add-cfo)");
  try {
    createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(qx), y: b64u(qy) }, format: "jwk" });
  } catch {
    die("qx/qy is not a point on P-256");
  }
  const gov2 = readJson(paths.l1Dep);
  if (gov2?.qx && gov2.qx.toLowerCase() === qx.toLowerCase()) die("that is governor #2's software key, not the CFO passkey");
  const relayer = f402.L1_RELAYER_PRIVATE_KEY ? privateKeyToAccount(f402.L1_RELAYER_PRIVATE_KEY).address
    : opt("--relayer") ?? die("no L1 relayer: run `relayers` first (or --relayer 0x<address of the L1_RELAYER_PRIVATE_KEY set on Vercel>)");
  if (!/^0x[0-9a-fA-F]{40}$/.test(relayer)) die("--relayer must be a 20-byte address");
  const L = l1();
  const lid = await tryRead(L.getChainId());
  if (lid !== L1_CHAIN) die(`L1 not reachable or wrong chain id (${lid}, want ${L1_CHAIN}); retry later`);
  const cid = await blockchainIdOf(fuji(), "C-Chain");
  const lbid = await blockchainIdOf(L, "L1");
  let j = readJson(paths.l1Cfo);
  if (j?.PasskeyPolicyGovernor) {
    // idempotent: an existing governor #3 must be on chain, peered to this receiver and keyed to THIS passkey (no silent redeploy)
    const code = await L.getCode({ address: j.PasskeyPolicyGovernor });
    if (!code || code === "0x") die(`${paths.l1Cfo} names governor #3 ${j.PasskeyPolicyGovernor}, but it has no code on chain ${L1_CHAIN}`);
    const [gPeer, gChain, gQx] = await Promise.all([call(L, j.PasskeyPolicyGovernor, abi.governor, "peer"), call(L, j.PasskeyPolicyGovernor, abi.governor, "peerChainId"), call(L, j.PasskeyPolicyGovernor, abi.governor, "qx")]);
    if (gPeer.toLowerCase() !== receiver.toLowerCase() || gChain.toLowerCase() !== cid.id.toLowerCase()) die(`governor #3 points at ${gPeer} on ${gChain}, not at this receiver: stop`);
    if (gQx.toLowerCase() !== qx.toLowerCase()) die(`governor #3 is keyed to qx ${gQx}, not to the passkey given here: stop (a different passkey needs a new governor; move ${paths.l1Cfo} away first)`);
    say(`  governor #3 ${j.PasskeyPolicyGovernor}: on chain, CFO passkey, peer = receiver (deploy step done)`);
  }
  const me = deployerAccount().address;
  const approverHasKey = parseAbi(["function isKey(bytes32 qx, bytes32 qy) view returns (bool)"]);
  const [peer, peerChain, role, myRole, rbal, onApprover] = await Promise.all([
    call(fuji(), receiver, abi.receiver, "peer"),
    call(fuji(), receiver, abi.receiver, "peerChainId"),
    tryRead(call(L, TX_ALLOWLIST, abi.allow, "readAllowList", [relayer])),
    tryRead(call(L, TX_ALLOWLIST, abi.allow, "readAllowList", [me])),
    L.getBalance({ address: relayer }),
    dep.PasskeyApprover ? tryRead(call(fuji(), dep.PasskeyApprover, approverHasKey, "isKey", [qx, qy])) : null,
  ]);
  const fundTarget = parseEther(process.env.F402_L1_RELAYER_GAS || "1");
  const todo = {
    governor: !j?.PasskeyPolicyGovernor,
    allow: role === 0n,
    fund: rbal < fundTarget,
    wire: !j?.PasskeyPolicyGovernor || peer.toLowerCase() !== j.PasskeyPolicyGovernor.toLowerCase() || peerChain.toLowerCase() !== lbid.id.toLowerCase(),
  };
  say(`  CFO passkey ${qx.slice(0, 12)}… · also a key of the C-Chain approver: ${onApprover === null ? "n/a" : onApprover ? "yes" : "NO (add-cfo first, so the same passkey approves on both chains)"}`);
  say(`  L1 relayer ${relayer}: allow-list role ${role === null ? "n/a (no precompile)" : role} · ${formatEther(rbal)} PVLT · deployer role ${myRole}`);
  say(`  receiver ${receiver} peer now: ${peer}${gov2?.PasskeyPolicyGovernor && peer.toLowerCase() === gov2.PasskeyPolicyGovernor.toLowerCase() ? " (governor #2, software key)" : ""}`);
  if (todo.allow && myRole !== 2n) die(`the deployer is not an admin of the L1 tx allow-list (role ${myRole}): it cannot enable the relayer`);
  say(`\nplan: ${todo.governor ? "[L1] deploy governor #3 (CFO passkey, peer = receiver)  " : ""}${todo.allow ? "[L1] TxAllowList.setEnabled(L1 relayer)  " : ""}${todo.fund ? `[L1] send the relayer ${formatEther(fundTarget - rbal)} PVLT  ` : ""}${todo.wire ? "[Fuji] receiver.setPeer(L1, governor #3) via 2 approvals  " : ""}${!Object.values(todo).some(Boolean) ? "nothing: all done" : ""}`);
  if (todo.wire) say("  note: after the re-point, orders of governor #2 (software key) are no longer accepted by this receiver (UnknownSource); its recorded L1 order stays valid L1 evidence");
  if (!Object.values(todo).some(Boolean)) return checks();
  if (!gate(10, "L1 control plane with the CFO passkey: governor #3 + relayer allow-list/gas on our L1, receiver.setPeer on Fuji (public transactions)")) return;

  if (todo.governor) {
    const env = childEnv({ C_BLOCKCHAIN_ID: cid.id, FLOAT402_DEPLOYMENT: paths.cDep, L1_EXPECTED_CHAIN_ID: String(L1_CHAIN), L1_PASSKEY_QX: qx, L1_PASSKEY_QY: qy });
    const r = await forge(["script", "script/Float402L1.s.sol", "--sig", "deployCfoGovernor()", "--rpc-url", L1_RPC, "--broadcast"], { env });
    if (r.code !== 0) die("governor #3 deploy failed");
    const b = readJson(join(root, "contracts", "broadcast", "Float402L1.s.sol", String(L1_CHAIN), "deployCfoGovernor-latest.json"));
    const create = b.transactions.find((t) => t.transactionType === "CREATE");
    const rc = b.receipts.find((x) => x.transactionHash.toLowerCase() === create.hash.toLowerCase());
    j = readJson(paths.l1Cfo);
    Object.assign(j, { role: "CFO passkey (browser), F-12", deployTx: create.hash, deployBlock: Number(BigInt(rc.blockNumber)), l1BlockchainId: lbid.id, cBlockchainId: cid.id, peerSetTx: b.transactions.find((t) => t.transactionType === "CALL")?.hash ?? null });
    writeJson(paths.l1Cfo, j);
    say(`  governor #3 ${j.PasskeyPolicyGovernor} deployTx ${j.deployTx}`);
  } else if (!j.l1BlockchainId) {
    j.l1BlockchainId = lbid.id;
    writeJson(paths.l1Cfo, j);
  }
  const w = createWalletClient({ account: deployerAccount(), chain: L.chain, transport: http(L1_RPC) });
  const l1Send = async (what, req) => {
    const hash = req.abi ? await w.writeContract(req) : await w.sendTransaction(req); // gas: the REAL L1 node estimates it
    const rc = await L.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (rc.status !== "success") die(`${what} reverted (${hash})`);
    say(`    L1 tx ${hash}  gas ${rc.gasUsed}  ${what}`);
    return rc;
  };
  if (todo.allow) {
    const rc = await l1Send("TxAllowList.setEnabled(L1 relayer)", { address: TX_ALLOWLIST, abi: abi.allow, functionName: "setEnabled", args: [relayer] });
    const after = await call(L, TX_ALLOWLIST, abi.allow, "readAllowList", [relayer]);
    if (after < 1n) die(`relayer still not enabled on the L1 allow-list (role ${after})`);
    j.relayerAllowTx = rc.transactionHash;
  }
  if (todo.fund) j.relayerFundTx = (await l1Send(`deployer -> L1 relayer ${formatEther(fundTarget - rbal)} PVLT`, { to: relayer, value: fundTarget - rbal })).transactionHash;
  j.relayer = relayer;
  writeJson(paths.l1Cfo, j);
  if (todo.wire) {
    const r = await driver(["--phases", "wire-l1", "--l1-deployment", paths.l1Cfo, "--log", paths.demoLog, "--append-log"]);
    if (r.code !== 0) die("receiver.setPeer(governor #3) failed");
  }
  await checks();
  say("\nnext: Vercel env RELAYER_PRIVATE_KEY + L1_RELAYER_PRIVATE_KEY (see `relayers`), commit web/src/lib/float402/deployment.json, redeploy;");
  say("      the CFO opens /panel/passkey on the phone -> Freeze agent from our L1 -> passkey; then: l1-cfo --record <L1 tx hash>");
}

/** Read-only check of an order the panel relayed (governor #3), then recorded for the web plate (and the manifest's L1 file). */
async function recordCfoOrder(tx, receiver) {
  if (!HEX32.test(tx || "")) die("l1-cfo --record <L1 tx hash (0x + 64 hex)>");
  const j = readJson(paths.l1Cfo) ?? die("no governor #3 yet: run l1-cfo first");
  const L = l1();
  const [t, rc] = await Promise.all([L.getTransaction({ hash: tx }), L.getTransactionReceipt({ hash: tx })]);
  if (t.to?.toLowerCase() !== j.PasskeyPolicyGovernor.toLowerCase()) die(`tx ${tx} is not a call to governor #3 ${j.PasskeyPolicyGovernor}`);
  const d = decodeFunctionData({ abi: abi.governor, data: t.input });
  if (d.functionName !== "submit") die("not a submit() call");
  const [action, payload] = decodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], d.args[1]);
  const [agent] = decodeAbiParameters([{ type: "address" }], payload);
  const topic = keccak256(toHex("PolicyOrderSent(uint256,address,bytes4,bytes32,bytes32)"));
  const log = rc.logs.find((l) => l.address.toLowerCase() === j.PasskeyPolicyGovernor.toLowerCase() && l.topics[0] === topic) ?? die("no PolicyOrderSent in that receipt");
  const ev = decodeEventLog({ abi: abi.governor, data: log.data, topics: log.topics });
  const v = await verifyOrder(tx, j.PasskeyPolicyGovernor, receiver, ev.args.nonce);
  say(`    order: action ${action}${action === 1 ? " (BRAKE)" : ""} agent ${agent} · sent by ${t.from} (the relayer, not a signer: the passkey signature was checked by the governor)`);
  Object.assign(j, { orderTx: tx, orderNonce: Number(v.nonce), orderMessageId: v.messageId, orderAgent: agent, orderBlock: v.block, orderRelayer: t.from, orderSignedBy: "CFO passkey in the browser (WebAuthn), relayed by the L1 relayer", deliveryTx: null });
  writeJson(paths.l1Cfo, j);
  if (flag("--deliver") && gate(11, "try the ICM delivery of the CFO order to C-Chain (relayer/relay.mjs; a public Fuji transaction if it works)")) await deliver(j, receiver, agent, paths.l1Cfo);
  await checks();
}

// ------------------------------------------------------------------ F-25: the price gate (treasury.setPriceGate, a critical approver call)

/** Chainlink USDC/USD on Fuji: verified on chain 5 Dec 2026 (description "USDC / USD", 8 decimals, 24 h heartbeat; plan/raporlar/F-25.md). */
const FUJI_USDC_USD_FEED = "0x97FE42a7E96640D932bbc0e1580c73E705A8EB73";
const GATE_DEFAULT_DEVIATION_BPS = 200; // 2%: the ProofVault reference-feed bound (DeployProofVault MAX_DEVIATION_BPS)
const GATE_DEFAULT_STALENESS = 93_600; // 26 h = the feed's 24 h heartbeat + 2 h margin (the gate is fail-closed)
const gateAbi = parseAbi([
  "function priceGate() view returns (address feed, uint16 maxDeviationBps, uint32 maxStaleness)",
  "function priceGateStatus() view returns (bool ok, uint256 deviationBps)",
  "function owner() view returns (address)",
  "function paymentsPaused() view returns (bool)",
  "function setPriceGate(address feed, uint16 maxDeviationBps, uint32 maxStaleness)",
]);
const feedAbi = parseAbi(["function description() view returns (string)", "function decimals() view returns (uint8)", "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)"]);
const approverGateAbi = parseAbi(["function critThreshold() view returns (uint256)", "function isTargetAllowed(address) view returns (bool)", "function isKey(bytes32 qx, bytes32 qy) view returns (bool)"]);

async function priceGateCmd() {
  const dep = readJson(paths.cDep) ?? die("deploy first");
  const T = dep.Float402Treasury;
  const AP = dep.PasskeyApprover;
  const feed = opt("--feed", FUJI_USDC_USD_FEED);
  const maxDev = Number(opt("--max-deviation-bps", String(GATE_DEFAULT_DEVIATION_BPS)));
  const maxStale = Number(opt("--max-staleness", String(GATE_DEFAULT_STALENESS)));
  if (!/^0x[0-9a-fA-F]{40}$/.test(feed) || !Number.isInteger(maxDev) || maxDev < 1 || maxDev > 10_000 || !Number.isInteger(maxStale) || maxStale < 1) die("price-gate [--feed 0x…] [--max-deviation-bps 1..10000] [--max-staleness <seconds>]");
  const c = fuji();
  const target = { feed, maxDev, maxStale };
  const same = (g) => g[0].toLowerCase() === feed.toLowerCase() && g[1] === maxDev && g[2] === maxStale;

  say(`price gate on the company treasury ${T} (chain ${FUJI_CHAIN})`);
  // 1. the feed itself
  const [desc, dec, round, blk] = await Promise.all([call(c, feed, feedAbi, "description"), call(c, feed, feedAbi, "decimals"), call(c, feed, feedAbi, "latestRoundData"), c.getBlock()]);
  const [, answer, , updatedAt] = round;
  const now = Number(blk.timestamp);
  const age = now - Number(updatedAt);
  const peg = 10n ** BigInt(dec);
  const delta = answer > peg ? answer - peg : peg - answer;
  const devBps = (delta * 10_000n) / peg;
  say(`  feed ${feed}: "${desc}", ${dec} decimals, answer ${formatUnits(answer, dec)} USD, updated ${age} s ago (block time ${now})`);
  say(`  deviation from 1.00: ${devBps} bps (limit ${maxDev}); staleness limit ${maxStale} s = ${(maxStale / 3600).toFixed(1)} h (age now ${age} s = ${((age / maxStale) * 100).toFixed(0)}% of it)`);
  const feedOk = answer > 0n && age >= 0 && age <= maxStale && devBps <= BigInt(maxDev);
  if (!/USDC\s*\/\s*USD/i.test(desc) && feed.toLowerCase() === FUJI_USDC_USD_FEED.toLowerCase()) die(`the feed description is "${desc}", not USDC / USD`);
  if (!feedOk) die("the gate would NOT be ok right now (stale, off peg or broken feed): opening it would stop all payments (fail-closed). Not sending.");

  // 2. the treasury, the approver and what the owner call would do
  const [cur, st, owner, paused, crit, allowed] = await Promise.all([
    call(c, T, gateAbi, "priceGate"),
    call(c, T, gateAbi, "priceGateStatus"),
    call(c, T, gateAbi, "owner"),
    call(c, T, gateAbi, "paymentsPaused"),
    call(c, AP, approverGateAbi, "critThreshold"),
    call(c, AP, approverGateAbi, "isTargetAllowed", [T]),
  ]);
  if (owner.toLowerCase() !== AP.toLowerCase()) die(`treasury.owner() ${owner} is not the approver ${AP}`);
  say(`  current priceGate(): feed ${cur[0]} maxDeviationBps ${cur[1]} maxStaleness ${cur[2]}; priceGateStatus(): ok=${st[0]} deviationBps=${st[1]}; paymentsPaused=${paused}`);
  say(`  target  priceGate(): feed ${feed} maxDeviationBps ${maxDev} maxStaleness ${maxStale}`);
  say(`  owner = approver ${AP}; critThreshold ${crit}; approver may call the treasury: ${allowed}`);
  if (!allowed) die("the approver is not allowed to call the treasury");
  const data = encodeFunctionData({ abi: gateAbi, functionName: "setPriceGate", args: [feed, maxDev, maxStale] });
  const sim = await c.call({ account: AP, to: T, data }).then(() => "success", (e) => `REVERT (${e.shortMessage || e.message})`);
  say(`  eth_call treasury.setPriceGate(...) as the approver (the owner): ${sim}`);
  if (sim !== "success") die("the simulated call reverts: not sending");
  // the software approval keys the driver will use (public key values only)
  const keyPairs = [["setup", dep.setupKeyX, dep.setupKeyY], ["CEO", f402.CEO_PASSKEY_X, f402.CEO_PASSKEY_Y], ["backup", f402.BACKUP_PASSKEY_X, f402.BACKUP_PASSKEY_Y]].filter((k) => HEX32.test(k[1] || "") && HEX32.test(k[2] || ""));
  const reg = [];
  for (const [n, x, y] of keyPairs) if (await call(c, AP, approverGateAbi, "isKey", [x, y])) reg.push(n);
  say(`  software approver keys still registered (need ${crit}): ${reg.join(", ") || "none"}`);
  if (BigInt(reg.length) < crit) die(`fewer than ${crit} software approver keys are registered: approve with the passkeys from the panel instead`);
  say(`  expected after: priceGateStatus() ok=true, deviationBps ${devBps} (feed read now, same arithmetic as the contract)`);

  let done = same(cur) && st[0];
  if (same(cur)) say("\nthe gate already has these values: nothing to send");
  else if (cur[0] !== ZERO) say(`\nnote: the gate is already set to another feed/values (${cur[0]}); this call replaces it`);

  if (!done) {
    if (!gate(11, `open the price gate: treasury.setPriceGate(${feed}, ${maxDev}, ${maxStale}) (critical: setup + CEO software approvals, 2 public transactions; payments pause if the feed is later older than ${(maxStale / 3600).toFixed(0)} h)`)) {
      if (flag("--record")) say("  (--record without --go records only a gate that is already on chain)");
      return;
    }
    const r = await driver(["--phases", "price-gate", "--price-feed", feed, "--max-deviation-bps", String(maxDev), "--max-staleness", String(maxStale), "--log", paths.demoLog, "--append-log"]);
    if (r.code !== 0) die("price-gate failed: read the message above");
    // the setPriceGate approval tx = the last tx line of the driver output
    const txs = [...r.out.matchAll(/tx (0x[0-9a-fA-F]{64})/g)].map((m) => m[1]);
    target.tx = txs[txs.length - 1];
  }
  const [g2, s2] = await Promise.all([call(c, T, gateAbi, "priceGate"), call(c, T, gateAbi, "priceGateStatus")]);
  say(`  priceGate(): feed ${g2[0]} maxDeviationBps ${g2[1]} maxStaleness ${g2[2]}`);
  say(`  priceGateStatus(): ok=${s2[0]} deviationBps=${s2[1]}`);
  if (!same(g2) || !s2[0]) die("the gate is not as expected after the call (see above)");
  if (flag("--record")) {
    const d = readJson(paths.cDep);
    d.priceGateFeed = feed;
    d.priceGateMaxDeviationBps = maxDev;
    d.priceGateMaxStaleness = maxStale;
    if (target.tx) d.priceGateTx = target.tx;
    writeJson(paths.cDep, d);
    say(`  recorded in ${paths.cDep.replace(root, ".")} (priceGateFeed, priceGateMaxDeviationBps, priceGateMaxStaleness${target.tx ? ", priceGateTx" : ""})`);
  }
  say("price gate: set and ok");
}

const COMMANDS = { preflight, keys, fund, "agent-id": agentId, dryrun, deploy, checks, "add-cfo": addCfo, l1: l1Step, demo, rate, harden, "replace-ceo": replaceCeo, manifest, relayers, "l1-cfo": l1Cfo, "price-gate": priceGateCmd };
if (!COMMANDS[cmd]) {
  console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 31).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  process.exit(cmd ? 2 : 0);
}
Promise.resolve(COMMANDS[cmd]()).catch((e) => {
  console.error(redact(e instanceof Stop ? `\nSTOP: ${e.message}` : `\nERROR: ${e?.shortMessage || e?.message || e}`));
  process.exitCode = 1;
});
