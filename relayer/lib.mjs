// Shared helpers: chain clients, Warp/Teleporter hand delivery through a signature aggregator
// (public Glacier by default; AGGREGATOR_URL = own icm-services signature-aggregator).
import { readFileSync, existsSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  decodeEventLog,
  encodeFunctionData,
  defineChain,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const WARP = "0x0200000000000000000000000000000000000005";
export const TELEPORTER = "0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf";
export const AGGREGATOR = "https://glacier-api.avax.network/v1/signatureAggregator/fuji/aggregateSignatures";

/**
 * Which signature aggregator to ask. Default: the public Glacier API (camelCase JSON).
 * AGGREGATOR_URL overrides it; a non-Glacier URL is treated as an ava-labs icm-services
 * `signature-aggregator` (kebab-case JSON on POST /aggregate-signatures; a bare base URL gets that path).
 */
export function aggregatorEndpoint(env = process.env) {
  const raw = (env.AGGREGATOR_URL || "").trim();
  if (!raw || /glacier-api\.avax\.network/.test(raw)) return { url: raw || AGGREGATOR, kind: "glacier" };
  const u = new URL(raw);
  if (u.pathname === "/" || u.pathname === "") u.pathname = "/aggregate-signatures";
  return { url: u.toString(), kind: "icm" };
}

/** Request body for the chosen aggregator kind. */
export function aggregatorBody(kind, unsignedHex, signingSubnetId) {
  if (kind === "icm") {
    const body = { message: unsignedHex.replace(/^0x/, "") };
    if (signingSubnetId) body["signing-subnet-id"] = signingSubnetId;
    return body;
  }
  const body = { message: unsignedHex };
  if (signingSubnetId) body.signingSubnetId = signingSubnetId;
  return body;
}

/** Signed message (0x-prefixed) from either response shape. */
export function signedFromResponse(j) {
  const s = j.signedMessage ?? j["signed-message"];
  if (typeof s !== "string" || !s) throw new Error("aggregator response has no signed message");
  return s.startsWith("0x") ? s : "0x" + s;
}

export const warpAbi = parseAbi([
  "event SendWarpMessage(address indexed sourceAddress, bytes32 indexed unsignedMessageID, bytes message)",
  "function getBlockchainID() view returns (bytes32)",
]);
export const teleporterAbi = parseAbi([
  "function receiveCrossChainMessage(uint32 messageIndex, address relayerRewardAddress)",
  "function messageReceived(bytes32 messageID) view returns (bool)",
  "event MessageExecuted(bytes32 indexed messageID, bytes32 indexed sourceBlockchainID)",
  "event ReceiveCrossChainMessage(bytes32 indexed messageID, bytes32 indexed sourceBlockchainID, address indexed deliverer, address rewardRedeemer, (uint256 messageNonce, address originSenderAddress, bytes32 destinationBlockchainID, address destinationAddress, uint256 requiredGasLimit, address[] allowedRelayerAddresses, (uint256 receivedMessageNonce, address relayerRewardAddress)[] receipts, bytes message) message)",
  "event MessageExecutionFailed(bytes32 indexed messageID, bytes32 indexed sourceBlockchainID, (uint256 messageNonce, address originSenderAddress, bytes32 destinationBlockchainID, address destinationAddress, uint256 requiredGasLimit, address[] allowedRelayerAddresses, (uint256 receivedMessageNonce, address relayerRewardAddress)[] receipts, bytes message) message)",
]);

export function loadEnv(p) {
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

export function rpcFor(key) {
  if (key === "fuji") return process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";
  if (key === "l1") {
    if (!process.env.L1_RPC_URL) throw new Error("L1_RPC_URL missing in .env");
    return process.env.L1_RPC_URL;
  }
  return key;
}

export async function makeChain(key) {
  const url = rpcFor(key);
  const probe = createPublicClient({ transport: http(url) });
  const id = await probe.getChainId();
  const chain = defineChain({
    id,
    name: key,
    nativeCurrency: { name: "gas", symbol: "GAS", decimals: 18 },
    rpcUrls: { default: { http: [url] } },
  });
  const client = createPublicClient({ chain, transport: http(url), pollingInterval: 500 });
  const blockchainId = await client.readContract({ address: WARP, abi: warpAbi, functionName: "getBlockchainID" });
  return { key, url, chain, client, blockchainId };
}

export function walletFor(chain, pk) {
  return createWalletClient({ account: privateKeyToAccount(pk), chain: chain.chain, transport: http(chain.url) });
}

export function packWarpIntoAccessList(hex) {
  const bytes = Buffer.from(hex.replace(/^0x/, ""), "hex");
  const padded = Buffer.concat([bytes, Buffer.from([0xff])]);
  const total = Math.ceil(padded.length / 32) * 32;
  const buf = Buffer.concat([padded, Buffer.alloc(total - padded.length)]);
  const keys = [];
  for (let i = 0; i < buf.length; i += 32) keys.push("0x" + buf.subarray(i, i + 32).toString("hex"));
  return [{ address: WARP, storageKeys: keys }];
}

export async function aggregate(unsignedHex, signingSubnetId, log = console.log) {
  const { url, kind } = aggregatorEndpoint();
  const body = aggregatorBody(kind, unsignedHex, signingSubnetId);
  if (kind === "icm") log(`  aggregator: ${url}`);
  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (res.ok) return signedFromResponse(JSON.parse(text));
    log(`  aggregator ${res.status} (attempt ${attempt}): ${text.slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
  throw new Error("signature aggregation failed");
}

/** Warp logs in a source receipt that carry a Teleporter message addressed to `dst`. */
export function warpLogsFor(receipt, dst) {
  return receipt.logs.filter((l) => {
    if (l.address.toLowerCase() !== WARP.toLowerCase()) return false;
    const { args } = decodeEventLog({ abi: warpAbi, data: l.data, topics: l.topics });
    return (
      args.sourceAddress.toLowerCase() === TELEPORTER.toLowerCase() &&
      args.message.toLowerCase().includes(dst.blockchainId.slice(2).toLowerCase())
    );
  });
}

/**
 * Deliver one Warp log to `dst`. Returns { hash, outcome } or null in dry-run.
 * outcome: "executed" | "execution-failed" | "delivered".
 */
export async function deliverLog(dst, wallet, warpLog, { signingSubnetId, dryRun = false, log = console.log } = {}) {
  const { args } = decodeEventLog({ abi: warpAbi, data: warpLog.data, topics: warpLog.topics });
  let signed = await aggregate(args.message, signingSubnetId, log);
  if (process.env.CORRUPT_SIG === "1") {
    // Negative control for dry runs: flip the last signature byte; the Warp precompile must reject it.
    const last = parseInt(signed.slice(-2), 16) ^ 0xff;
    signed = signed.slice(0, -2) + last.toString(16).padStart(2, "0");
  }
  const accessList = packWarpIntoAccessList(signed);
  const data = encodeFunctionData({
    abi: teleporterAbi,
    functionName: "receiveCrossChainMessage",
    args: [0, wallet.account.address],
  });
  if (dryRun) {
    try {
      await dst.client.call({ account: wallet.account.address, to: TELEPORTER, data, accessList, gas: 2_000_000n });
      log("  dry-run: delivery would succeed");
    } catch (e) {
      log(`  dry-run: delivery reverts: ${(e.shortMessage || e.message).slice(0, 300)}`);
    }
    return null;
  }
  const hash = await wallet.sendTransaction({ to: TELEPORTER, data, accessList, gas: 2_000_000n });
  const receipt = await dst.client.waitForTransactionReceipt({ hash });
  let outcome = "delivered";
  for (const l of receipt.logs) {
    try {
      const ev = decodeEventLog({ abi: teleporterAbi, data: l.data, topics: l.topics });
      if (ev.eventName === "MessageExecuted") outcome = "executed";
      if (ev.eventName === "MessageExecutionFailed") outcome = "execution-failed";
    } catch {}
  }
  if (receipt.status !== "success") outcome = "reverted";
  return { hash, outcome, unsignedMessageID: args.unsignedMessageID };
}

/** Has the Teleporter on `dst` already received a message whose Warp log we hold? (managed relayer may race us) */
export async function waitDelivered(dst, messageId, ms = 30_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const got = await dst.client.readContract({
      address: TELEPORTER,
      abi: teleporterAbi,
      functionName: "messageReceived",
      args: [messageId],
    });
    if (got) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
