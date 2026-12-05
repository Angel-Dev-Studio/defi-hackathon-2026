#!/usr/bin/env node
// Card F-37: ERC-4337 account abstraction mini demo on our L1 (chain 161901), with a self-bundler.
//
// Pieces (contracts/src/aa, built by `forge build` in contracts/):
//   EntryPoint v0.7        eth-infinitism account-abstraction v0.7.0, unmodified (contracts/lib/account-abstraction).
//                          Not at the canonical 0x0000000071727De2… address: the L1 has no Arachnid CREATE2 deployer.
//   P256PasskeyAccount     ERC-4337 account controlled by one P-256 key in passkey (WebAuthn) form; the key signs the
//                          userOpHash; verified with OpenZeppelin P256 (secp256r1 precompile 0x100 on the L1).
//   SingleAccountPaymaster sponsors only that account, from its EntryPoint deposit, under a per-op cost cap.
//   PolicyNoteLog          the target: an append-only control-plane audit log; the account writes a note about the
//                          L1 governor #3 (read only, never called or changed).
// Self-bundler: this script. It checks the userOp against its own policy (sender, paymaster, target, gas caps),
// simulates handleOps with eth_call, then the L1 relayer (tx allow-list role 1) sends EntryPoint.handleOps([op], relayer).
// The L1 has no debug_traceCall, so no standard bundler (ERC-7562 rules) can run there; deployer allow-list checks
// tx.origin, so the deployer pre-deploys the account (no initCode).
//
// Usage (dry run is the default and sends nothing):
//   AA_P256_KEY=<decimal scalar> node scripts/l1-aa-demo.mjs --env-dir <dir with .env + .env.float402> [--go]
//       [--rpc <url>] [--state <json>] [--note "<text>"] [--deploy-only]
//   dry run: read-only checks, predicted addresses, deploy gas estimates; once deployed it also builds and signs the
//            userOp and simulates handleOps with eth_call (no transaction).
//   --go:    deploys what is missing (deployer key), tops up the paymaster deposit, then bundles ONE userOp (relayer key).
//            Re-running with --go after a complete deploy sends one more userOp (the next account nonce).
//   --deploy-only: stop after the deploys and the paymaster deposit (no userOp).
//   --rpc:   default the L1 RPC; a 127.0.0.1 RPC (e.g. `anvil --fork-url <L1 RPC>`) is a rehearsal and needs --state.
// Secrets: PRIVATE_KEY (deployer) from <env-dir>/.env, L1_RELAYER_PRIVATE_KEY from <env-dir>/.env.float402,
// AA_P256_KEY (the demo account's software P-256 key) from the environment. None is ever printed or written.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createECDH, createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const GO = flag("--go");

let viem, aa, accounts;
for (const base of [process.env.AA_VIEM_FROM, join(root, "x402"), join(root, "web"), join(root, "..", "app", "x402")].filter(Boolean)) {
  try {
    const req = createRequire(join(base, "package.json"));
    viem = req("viem");
    aa = req("viem/account-abstraction");
    accounts = req("viem/accounts");
    break;
  } catch {}
}
if (!viem) {
  console.error("viem not found: run `npm install` in x402/ (or set AA_VIEM_FROM to a folder whose node_modules has viem)");
  process.exit(2);
}
const { createPublicClient, createWalletClient, http, defineChain, encodeFunctionData, decodeFunctionData, decodeEventLog, decodeErrorResult,
  encodeAbiParameters, getContractAddress, parseAbi, formatEther, parseEther, concat, pad, numberToHex, toHex, isAddressEqual } = viem;
const { getUserOperationHash } = aa;
const { privateKeyToAccount } = accounts;

// ------------------------------------------------------------------ constants

const L1_CHAIN = 161901;
const L1_RPC = "https://managed-nodes.avax.network/ext/bc/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5/rpc";
const FUJI_CHAIN = 43113;
const GOVERNOR3 = "0xD7EfC0763F70bC2472b591111238c7ed3E75234E"; // PasskeyPolicyGovernor #3: subject of the note, read only
const DEPLOYER_ALLOW = "0x0200000000000000000000000000000000000000";
const TX_ALLOW = "0x0200000000000000000000000000000000000002";
const P256_PRECOMPILE = "0x0000000000000000000000000000000000000100";
const CANONICAL_EP07 = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

// userOp gas (signed by the key; the EntryPoint charges only what is used, plus 10% of unused call gas)
const VERIFICATION_GAS = 600_000n; // covers the Solidity P-256 fallback on chains without 0x100; ~40-60k with the precompile
const CALL_GAS = 120_000n;
const PRE_VERIFICATION_GAS = 60_000n; // bundler's calldata + intrinsic overhead, paid to the bundler
const PM_VERIFICATION_GAS = 60_000n;
const PM_POSTOP_GAS = 0n;
const MAX_COST_PER_OP = parseEther("0.01"); // paymaster cap (immutable)
const PM_DEPOSIT_TARGET = parseEther("0.05");
const PM_DEPOSIT_MIN = parseEther("0.01");
const MAX_FEE_CAP = 50_000_000_000n; // bundler refuses userOps paying more than 50 gwei
const MAX_TX_GAS = 2_000_000n;
const MAX_TXS_PER_RUN = 7; // 4 deploys + 1 deposit + 1 handleOps (+1 spare)

// ------------------------------------------------------------------ io helpers

const say = (...a) => console.log(...a);
class Stop extends Error {}
const die = (m) => {
  throw new Stop(m);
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
const f402 = readEnvFile(join(envDir, ".env.float402"));
const secrets = [base.PRIVATE_KEY, f402.L1_RELAYER_PRIVATE_KEY, process.env.AA_P256_KEY].filter((v) => v && v.length >= 8);
const redact = (s) => {
  let out = String(s);
  for (const v of secrets) {
    out = out.split(v).join("[redacted]");
    if (/^0x/i.test(v)) out = out.split(v.slice(2)).join("[redacted]");
  }
  return out;
};
const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);
const artifact = (file, name) => {
  const p = join(root, "contracts", "out", file, `${name}.json`);
  if (!existsSync(p)) die(`${p} missing: run \`forge build\` in contracts/ first`);
  const j = JSON.parse(readFileSync(p, "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
};
const ART = {
  ep: artifact("EntryPoint.sol", "EntryPoint"),
  log: artifact("PolicyNoteLog.sol", "PolicyNoteLog"),
  account: artifact("P256PasskeyAccount.sol", "P256PasskeyAccount"),
  pm: artifact("SingleAccountPaymaster.sol", "SingleAccountPaymaster"),
};
const allowAbi = parseAbi(["function readAllowList(address) view returns (uint256)"]);
const govAbi = parseAbi(["function nonce() view returns (uint256)", "function qx() view returns (bytes32)"]);

// ------------------------------------------------------------------ P-256 key (software stand-in for a passkey)

function p256Key() {
  const raw = (process.env.AA_P256_KEY || "").trim();
  if (!raw) die("AA_P256_KEY (decimal or 0x scalar of the demo account's P-256 key) is not set");
  const d = BigInt(raw);
  if (d <= 0n || d >= N) die("AA_P256_KEY out of range");
  const dBytes = Buffer.from(d.toString(16).padStart(64, "0"), "hex");
  const e = createECDH("prime256v1");
  e.setPrivateKey(dBytes);
  const p = e.getPublicKey();
  const x = p.subarray(1, 33), y = p.subarray(33, 65);
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: dBytes.toString("base64url"), x: x.toString("base64url"), y: y.toString("base64url") }, format: "jwk" });
  return { key, pub: createPublicKey(key), qx: `0x${x.toString("hex")}`, qy: `0x${y.toString("hex")}` };
}

const RP_ID = "f37-aa-demo.software-key";
const ORIGIN = "software-key://f37-aa-demo"; // honest: not a browser origin, no phone; nothing on chain checks it
/** A WebAuthn-shaped assertion over `challenge` (the userOpHash), as a passkey would return it, signed in software. */
function assertion(k, challenge) {
  const authenticatorData = Buffer.concat([createHash("sha256").update(RP_ID).digest(), Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])]);
  const clientDataJSON = JSON.stringify({ type: "webauthn.get", challenge: Buffer.from(challenge.slice(2), "hex").toString("base64url"), origin: ORIGIN, crossOrigin: false });
  const msg = Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]);
  const sig = sign("sha256", msg, { key: k.key, dsaEncoding: "ieee-p1363" });
  if (!verify("sha256", msg, { key: k.pub, dsaEncoding: "ieee-p1363" }, sig)) die("local P-256 self-check failed");
  const r = BigInt(`0x${sig.subarray(0, 32).toString("hex")}`);
  let s = BigInt(`0x${sig.subarray(32, 64).toString("hex")}`);
  if (s > N / 2n) s = N - s; // low-s (OpenZeppelin P256)
  return {
    auth: {
      authenticatorData: toHex(authenticatorData),
      clientDataJSON,
      challengeIndex: BigInt(clientDataJSON.indexOf('"challenge":"')),
      typeIndex: BigInt(clientDataJSON.indexOf('"type":"webauthn.get"')),
      r: pad(numberToHex(r), { size: 32 }),
      s: pad(numberToHex(s), { size: 32 }),
    },
    digest: `0x${createHash("sha256").update(msg).digest("hex")}`,
  };
}
const AUTH_TUPLE = [{ type: "tuple", components: [
  { name: "authenticatorData", type: "bytes" }, { name: "clientDataJSON", type: "string" }, { name: "challengeIndex", type: "uint256" },
  { name: "typeIndex", type: "uint256" }, { name: "r", type: "bytes32" }, { name: "s", type: "bytes32" }] }];

// ------------------------------------------------------------------ main

async function main() {
  const rpc = opt("--rpc", L1_RPC);
  const local = /^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(rpc);
  if (!local && rpc !== L1_RPC) die("only our L1 RPC or a 127.0.0.1 rehearsal RPC is accepted");
  const pub = createPublicClient({ transport: http(rpc, { timeout: 60_000, retryCount: 2 }) });
  const chainId = await pub.getChainId();
  if (chainId === FUJI_CHAIN) die("Fuji C-Chain: card F-37 sends no transaction there");
  if (chainId !== L1_CHAIN && !local) die(`unexpected chain ${chainId}`);
  const statePath = resolve(opt("--state", local ? "" : join(root, "contracts", "deployments", `${L1_CHAIN}-aa.json`)) || die("a 127.0.0.1 rehearsal needs --state <file> (keeps the real deployments file untouched)"));
  if (local && statePath === resolve(join(root, "contracts", "deployments", `${L1_CHAIN}-aa.json`))) die("rehearsal must not write the real deployments file");
  const chain = defineChain({ id: chainId, name: `chain ${chainId}`, nativeCurrency: { name: "PVLT", symbol: "PVLT", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });

  if (!/^0x[0-9a-fA-F]{64}$/.test(base.PRIVATE_KEY || "")) die(`PRIVATE_KEY (deployer) missing in ${join(envDir, ".env")}`);
  if (!/^0x[0-9a-fA-F]{64}$/.test(f402.L1_RELAYER_PRIVATE_KEY || "")) die(`L1_RELAYER_PRIVATE_KEY missing in ${join(envDir, ".env.float402")}`);
  const deployer = privateKeyToAccount(base.PRIVATE_KEY);
  const relayer = privateKeyToAccount(f402.L1_RELAYER_PRIVATE_KEY);
  const k = p256Key();
  const wDeployer = createWalletClient({ account: deployer, chain, transport: http(rpc, { timeout: 60_000 }) });
  const wRelayer = createWalletClient({ account: relayer, chain, transport: http(rpc, { timeout: 60_000 }) });

  const state = readJson(statePath) ?? {};
  const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
  let txs = 0;
  const countTx = () => {
    if (++txs > MAX_TXS_PER_RUN) die(`more than ${MAX_TXS_PER_RUN} transactions in one run: stopping`);
  };

  const block = await pub.getBlock();
  say(`F-37 ERC-4337 demo · chain ${chainId} · ${local ? "LOCAL REHEARSAL " : ""}${rpc === L1_RPC ? "L1 RPC" : rpc} · block ${block.number} · base fee ${block.baseFeePerGas} wei · ${GO ? "--go" : "DRY RUN (no transaction)"}`);
  say(`  state file: ${statePath}${existsSync(statePath) ? "" : " (new)"}`);
  const role = async (pre, a) => {
    try {
      return String(await pub.readContract({ address: pre, abi: allowAbi, functionName: "readAllowList", args: [a] }));
    } catch {
      return "n/a";
    }
  };
  say(`  deployer ${deployer.address}: ${formatEther(await pub.getBalance({ address: deployer.address }))} PVLT, deployer-allowlist ${await role(DEPLOYER_ALLOW, deployer.address)}, tx-allowlist ${await role(TX_ALLOW, deployer.address)}`);
  say(`  bundler = L1 relayer ${relayer.address}: ${formatEther(await pub.getBalance({ address: relayer.address }))} PVLT, tx-allowlist ${await role(TX_ALLOW, relayer.address)}, deployer-allowlist ${await role(DEPLOYER_ALLOW, relayer.address)}`);
  say(`  account key (software P-256, public): qx ${k.qx} qy ${k.qy}`);
  say(`  canonical EntryPoint v0.7 ${CANONICAL_EP07} code size here: ${((await pub.getCode({ address: CANONICAL_EP07 })) ?? "0x").length / 2 - 1} (ours is deployed at a normal CREATE address)`);
  let govNonce = null; // a flaky RPC read must not end up as "n/a" in an on-chain note (it did once, userOp #0)
  for (let i = 0; i < 4 && govNonce === null; i++) govNonce = await pub.readContract({ address: GOVERNOR3, abi: govAbi, functionName: "nonce" }).catch(() => null);
  say(`  governor #3 ${GOVERNOR3}: nonce ${govNonce ?? "n/a"} (read only)`);

  // ---------------------------------------------------------------- deploy (deployer) what is missing
  const hasCode = async (a) => !!a && ((await pub.getCode({ address: a })) ?? "0x") !== "0x";
  for (const key of ["entryPoint", "policyNoteLog", "account", "paymaster"]) {
    if (state[key]?.address && !(await hasCode(state[key].address))) die(`${key} ${state[key].address} in the state file has no code on this chain`);
  }
  let nonce = await pub.getTransactionCount({ address: deployer.address, blockTag: "pending" });
  const predict = () => getContractAddress({ from: deployer.address, nonce: BigInt(nonce++) });
  const plan = [
    ["entryPoint", "EntryPoint v0.7 (unmodified)", ART.ep, () => []],
    ["policyNoteLog", "PolicyNoteLog", ART.log, () => []],
    ["account", "P256PasskeyAccount", ART.account, (s) => [s.entryPoint.address, k.qx, k.qy]],
    ["paymaster", "SingleAccountPaymaster", ART.pm, (s) => [s.entryPoint.address, s.account.address, MAX_COST_PER_OP]],
  ];
  const sim = {};
  for (const [key, label, art, args] of plan) {
    if (state[key]?.address) {
      say(`  ${label}: ${state[key].address} (deployed, tx ${state[key].deployTx})`);
      continue;
    }
    if (!GO) {
      const at = predict();
      sim[key] = { address: at };
      let gas = "after the EntryPoint exists";
      if (key !== "paymaster") {
        const data = encodeDeployData(art, args({ ...state, ...sim }));
        gas = String(await pub.estimateGas({ account: deployer.address, data }).catch((e) => `estimate failed: ${redact(e.shortMessage ?? e.message)}`));
      }
      say(`  ${label}: would deploy at ${at} (deployer nonce ${nonce - 1}), gas ${gas}`);
      continue;
    }
    countTx();
    const hash = await wDeployer.deployContract({ abi: art.abi, bytecode: art.bytecode, args: args(state) });
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (rc.status !== "success" || !rc.contractAddress) die(`${label} deploy reverted (${hash})`);
    state[key] = { address: rc.contractAddress, deployTx: hash, block: Number(rc.blockNumber), gasUsed: Number(rc.gasUsed) };
    if (key === "account") Object.assign(state[key], { qx: k.qx, qy: k.qy, keyKind: "software P-256 key (WebAuthn-shaped assertions), not a phone passkey" });
    if (key === "paymaster") Object.assign(state[key], { sponsoredAccount: state.account.address, maxCostPerOp: MAX_COST_PER_OP.toString() });
    if (key === "entryPoint") Object.assign(state[key], { version: "eth-infinitism account-abstraction v0.7.0, unmodified", canonical: CANONICAL_EP07, note: "not at the canonical address: no Arachnid CREATE2 deployer on the L1" });
    Object.assign(state, { chainId, card: "F-37", deployer: deployer.address, bundler: relayer.address });
    save();
    say(`  ${label}: deployed ${rc.contractAddress} · tx ${hash} · block ${rc.blockNumber} · gas ${rc.gasUsed}`);
  }
  if (!state.paymaster?.address) {
    say("\nDRY RUN: contracts not deployed yet; run with --go to deploy, fund the paymaster and bundle one userOp.");
    return;
  }
  const EP = state.entryPoint.address, ACC = state.account.address, PM = state.paymaster.address, LOG = state.policyNoteLog.address;
  const qxOnChain = await pub.readContract({ address: ACC, abi: ART.account.abi, functionName: "qx" });
  if (qxOnChain.toLowerCase() !== k.qx.toLowerCase()) die("AA_P256_KEY does not match the deployed account's key");

  // ---------------------------------------------------------------- paymaster deposit (deployer)
  const pmDeposit = await pub.readContract({ address: EP, abi: ART.ep.abi, functionName: "balanceOf", args: [PM] });
  say(`  paymaster EntryPoint deposit: ${formatEther(pmDeposit)} PVLT`);
  if (pmDeposit < PM_DEPOSIT_MIN) {
    const value = PM_DEPOSIT_TARGET - pmDeposit;
    if (!GO) say(`  would deposit ${formatEther(value)} PVLT for the paymaster (deployer -> paymaster.deposit)`);
    else {
      countTx();
      const hash = await wDeployer.writeContract({ address: PM, abi: ART.pm.abi, functionName: "deposit", value });
      const rc = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (rc.status !== "success") die(`paymaster deposit reverted (${hash})`);
      (state.paymasterDeposits ??= []).push({ tx: hash, block: Number(rc.blockNumber), value: value.toString() });
      save();
      say(`  paymaster deposit +${formatEther(value)} PVLT · tx ${hash}`);
    }
  }

  if (flag("--deploy-only")) {
    say("\n--deploy-only: stopping before the userOp.");
    return;
  }

  // ---------------------------------------------------------------- build and sign the userOp
  const opNonce = await pub.readContract({ address: EP, abi: ART.ep.abi, functionName: "getNonce", args: [ACC, 0n] });
  if (govNonce === null && !flag("--note")) die("could not read governor #3 nonce; not writing a note without it (pass --note to override)");
  const note = opt("--note", `F-37 audit note: ERC-4337 userOp #${opNonce} from a P-256 account, gas sponsored by a paymaster, self-bundled by the L1 relayer; governor #3 nonce ${govNonce} observed`);
  const inner = encodeFunctionData({ abi: ART.log.abi, functionName: "record", args: [GOVERNOR3, note] });
  const callData = encodeFunctionData({ abi: ART.account.abi, functionName: "execute", args: [LOG, 0n, inner] });
  const baseFee = (await pub.getBlock()).baseFeePerGas ?? 1_000_000_000n;
  const tip = await pub.estimateMaxPriorityFeePerGas().catch(() => 1n);
  const maxFeePerGas = 2n * baseFee + tip;
  const uo = {
    sender: ACC, nonce: opNonce, callData, callGasLimit: CALL_GAS, verificationGasLimit: VERIFICATION_GAS, preVerificationGas: PRE_VERIFICATION_GAS,
    maxFeePerGas, maxPriorityFeePerGas: tip, paymaster: PM, paymasterVerificationGasLimit: PM_VERIFICATION_GAS, paymasterPostOpGasLimit: PM_POSTOP_GAS,
    paymasterData: "0x", signature: "0x",
  };
  const packed = (sig) => ({
    sender: ACC, nonce: opNonce, initCode: "0x", callData,
    accountGasLimits: concat([pad(numberToHex(VERIFICATION_GAS), { size: 16 }), pad(numberToHex(CALL_GAS), { size: 16 })]),
    preVerificationGas: PRE_VERIFICATION_GAS,
    gasFees: concat([pad(numberToHex(tip), { size: 16 }), pad(numberToHex(maxFeePerGas), { size: 16 })]),
    paymasterAndData: concat([PM, pad(numberToHex(PM_VERIFICATION_GAS), { size: 16 }), pad(numberToHex(PM_POSTOP_GAS), { size: 16 })]),
    signature: sig,
  });
  const userOpHash = await pub.readContract({ address: EP, abi: ART.ep.abi, functionName: "getUserOpHash", args: [packed("0x")] });
  const localHash = getUserOperationHash({ chainId, entryPointAddress: EP, entryPointVersion: "0.7", userOperation: uo });
  if (localHash !== userOpHash) die(`userOpHash mismatch: viem ${localHash} vs EntryPoint ${userOpHash}`);
  const { auth, digest } = assertion(k, userOpHash);
  const signature = encodeAbiParameters(AUTH_TUPLE, [auth]);
  const op = packed(signature);
  say(`\n  userOp: sender ${ACC} nonce ${opNonce} · userOpHash ${userOpHash} (EntryPoint == viem) · signature ${(signature.length - 2) / 2} bytes`);
  say(`  note: "${note}"`);
  const pre = await pub.call({ to: P256_PRECOMPILE, data: concat([digest, auth.r, auth.s, k.qx, k.qy]) }).catch(() => ({ data: "error" }));
  say(`  P-256 precompile 0x100 on this chain for this signature: ${pre.data === pad("0x01", { size: 32 }) ? "valid (0x…01)" : `${pre.data} (OpenZeppelin falls back to Solidity)`}`);

  // ---------------------------------------------------------------- self-bundler policy, simulation, send
  if (!isAddressEqual(op.sender, ACC)) die("bundler policy: unknown sender");
  const ex = decodeFunctionData({ abi: ART.account.abi, data: op.callData });
  if (ex.functionName !== "execute" || !isAddressEqual(ex.args[0], LOG) || ex.args[1] !== 0n) die("bundler policy: only execute(PolicyNoteLog, 0, …)");
  if (maxFeePerGas > MAX_FEE_CAP) die("bundler policy: maxFeePerGas over cap");
  const maxCost = (VERIFICATION_GAS + CALL_GAS + PRE_VERIFICATION_GAS + PM_VERIFICATION_GAS + PM_POSTOP_GAS) * maxFeePerGas;
  if (maxCost > MAX_COST_PER_OP) die("bundler policy: maxCost over the paymaster cap");
  const accBal = await pub.getBalance({ address: ACC });
  const accDep = await pub.readContract({ address: EP, abi: ART.ep.abi, functionName: "balanceOf", args: [ACC] });
  say(`  account ${ACC}: balance ${formatEther(accBal)} PVLT, EntryPoint deposit ${formatEther(accDep)}, tx-allowlist ${await role(TX_ALLOW, ACC)}`);

  const handleData = encodeFunctionData({ abi: ART.ep.abi, functionName: "handleOps", args: [[op], relayer.address] });
  try {
    await pub.call({ account: relayer.address, to: EP, data: handleData });
  } catch (e) {
    die(`simulation (eth_call handleOps) reverted: ${decodeRevert(e)}`);
  }
  const est = await pub.estimateGas({ account: relayer.address, to: EP, data: handleData });
  const gas = (est * 13n) / 10n > MAX_TX_GAS ? MAX_TX_GAS : (est * 13n) / 10n;
  say(`  simulation: eth_call handleOps from the relayer OK · estimateGas ${est} -> tx gas ${gas}`);
  if (!GO) {
    say("\nDRY RUN: nothing sent. Re-run with --go to bundle this userOp.");
    return;
  }
  const relBefore = await pub.getBalance({ address: relayer.address });
  countTx();
  const hash = await wRelayer.sendTransaction({ to: EP, data: handleData, gas, maxFeePerGas, maxPriorityFeePerGas: tip });
  const rc = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (rc.status !== "success") die(`handleOps reverted (${hash})`);
  const relAfter = await pub.getBalance({ address: relayer.address });
  let ev, noteEv;
  for (const l of rc.logs) {
    try {
      if (isAddressEqual(l.address, EP)) {
        const d = decodeEventLog({ abi: ART.ep.abi, data: l.data, topics: l.topics });
        if (d.eventName === "UserOperationEvent") ev = d.args;
      } else if (isAddressEqual(l.address, LOG)) {
        const d = decodeEventLog({ abi: ART.log.abi, data: l.data, topics: l.topics });
        if (d.eventName === "PolicyNote") noteEv = d.args;
      }
    } catch {}
  }
  if (!ev) die(`no UserOperationEvent in ${hash}`);
  const accBalAfter = await pub.getBalance({ address: ACC });
  const pmAfter = await pub.readContract({ address: EP, abi: ART.ep.abi, functionName: "balanceOf", args: [PM] });
  const rec = {
    handleOpsTx: hash, block: Number(rc.blockNumber), bundler: relayer.address, beneficiary: relayer.address, txGasUsed: Number(rc.gasUsed),
    userOpHash: ev.userOpHash, sender: ev.sender, paymaster: ev.paymaster, nonce: Number(ev.nonce), success: ev.success,
    actualGasCost: ev.actualGasCost.toString(), actualGasUsed: Number(ev.actualGasUsed),
    policyNote: noteEv ? { id: Number(noteEv.id), author: noteEv.author, subject: noteEv.subject, head: noteEv.head, note: noteEv.note } : null,
    accountBalanceBefore: accBal.toString(), accountBalanceAfter: accBalAfter.toString(), accountEntryPointDeposit: accDep.toString(),
    paymasterDepositAfter: pmAfter.toString(), relayerBalanceDelta: (relAfter - relBefore).toString(),
    p256Precompile: pre.data === pad("0x01", { size: 32 }) ? "valid" : String(pre.data),
  };
  (state.userOps ??= []).push(rec);
  save();
  say(`\n  handleOps tx ${hash} · block ${rc.blockNumber} · tx gas ${rc.gasUsed}`);
  say(`  UserOperationEvent: success ${ev.success} · sender ${ev.sender} · paymaster ${ev.paymaster} · actualGasCost ${formatEther(ev.actualGasCost)} PVLT · actualGasUsed ${ev.actualGasUsed}`);
  say(`  PolicyNote: ${noteEv ? `id ${noteEv.id} author ${noteEv.author} subject ${noteEv.subject}` : "MISSING"}`);
  say(`  account balance before/after: ${formatEther(accBal)} / ${formatEther(accBalAfter)} PVLT · paymaster deposit now ${formatEther(pmAfter)} · relayer delta ${formatEther(relAfter - relBefore)} PVLT`);
  if (!ev.success || !noteEv || !isAddressEqual(ev.paymaster, PM)) die("userOp did not do what it should");
}

function encodeDeployData(art, args) {
  return viem.encodeDeployData({ abi: art.abi, bytecode: art.bytecode, args });
}

function decodeRevert(e) {
  let data;
  for (let c = e; c && !data; c = c.cause) if (typeof c.data === "string" && c.data.startsWith("0x")) data = c.data;
  if (data) {
    try {
      const d = decodeErrorResult({ abi: ART.ep.abi, data });
      return `${d.errorName}(${d.args.map((a) => String(a)).join(", ")})`;
    } catch {
      return data;
    }
  }
  return redact(e.shortMessage ?? e.message);
}

main().catch((e) => {
  console.error(`\nSTOP: ${redact(e instanceof Stop ? e.message : (e.shortMessage ?? e.message ?? e))}`);
  process.exit(1);
});
