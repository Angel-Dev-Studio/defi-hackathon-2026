// LienLink relayer-lite: delivers Avalanche ICM (Teleporter v1) messages by hand.
//
// It does what an ICM relayer does, without running one:
//   1. read the Warp `SendWarpMessage` log of a Teleporter send on the source chain,
//   2. ask the public Glacier signature aggregator for the validators' BLS aggregate signature,
//   3. call TeleporterMessenger.receiveCrossChainMessage on the destination chain with the signed
//      Warp message packed into the transaction access list (the Warp predicate).
// The message is verified on chain by the Warp precompile; this script is only the courier.
//
// Usage:
//   node relay.mjs tx    <src> <dst> <sourceTxHash> [signingSubnetId]
//   node relay.mjs watch <src> <dst> [fromBlock]   [signingSubnetId]
// <src>/<dst> are chain keys: "fuji" (C-Chain) or "l1" (RPC from L1_RPC_URL), or a raw RPC URL.
// Env (../.env): PRIVATE_KEY pays destination gas. Never printed.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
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

const here = dirname(fileURLToPath(import.meta.url));
loadEnv(join(here, "..", ".env"));

const WARP = "0x0200000000000000000000000000000000000005";
const TELEPORTER = "0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf";
const AGGREGATOR = "https://glacier-api.avax.network/v1/signatureAggregator/fuji/aggregateSignatures";

const warpAbi = parseAbi([
  "event SendWarpMessage(address indexed sourceAddress, bytes32 indexed unsignedMessageID, bytes message)",
  "function getBlockchainID() view returns (bytes32)",
]);
const teleporterAbi = parseAbi([
  "function receiveCrossChainMessage(uint32 messageIndex, address relayerRewardAddress)",
  "function messageReceived(bytes32 messageID) view returns (bool)",
  "event MessageExecuted(bytes32 indexed messageID, bytes32 indexed sourceBlockchainID)",
  "event MessageExecutionFailed(bytes32 indexed messageID, bytes32 indexed sourceBlockchainID, (uint256 messageNonce, address originSenderAddress, bytes32 destinationBlockchainID, address destinationAddress, uint256 requiredGasLimit, address[] allowedRelayerAddresses, (uint256 receivedMessageNonce, address relayerRewardAddress)[] receipts, bytes message) message)",
]);

function loadEnv(p) {
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

function rpcFor(key) {
  if (key === "fuji") return process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";
  if (key === "l1") {
    if (!process.env.L1_RPC_URL) throw new Error("L1_RPC_URL missing in .env");
    return process.env.L1_RPC_URL;
  }
  return key;
}

async function makeChain(key) {
  const url = rpcFor(key);
  const probe = createPublicClient({ transport: http(url) });
  const id = await probe.getChainId();
  const chain = defineChain({
    id,
    name: key,
    nativeCurrency: { name: "gas", symbol: "GAS", decimals: 18 },
    rpcUrls: { default: { http: [url] } },
  });
  const client = createPublicClient({ chain, transport: http(url) });
  const blockchainId = await client.readContract({ address: WARP, abi: warpAbi, functionName: "getBlockchainID" });
  return { key, url, chain, client, blockchainId };
}

function packWarpIntoAccessList(hex) {
  const bytes = Buffer.from(hex.replace(/^0x/, ""), "hex");
  const padded = Buffer.concat([bytes, Buffer.from([0xff])]);
  const total = Math.ceil(padded.length / 32) * 32;
  const buf = Buffer.concat([padded, Buffer.alloc(total - padded.length)]);
  const keys = [];
  for (let i = 0; i < buf.length; i += 32) keys.push("0x" + buf.subarray(i, i + 32).toString("hex"));
  return [{ address: WARP, storageKeys: keys }];
}

async function aggregate(unsignedHex, signingSubnetId) {
  const body = { message: unsignedHex };
  if (signingSubnetId) body.signingSubnetId = signingSubnetId;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(AGGREGATOR, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (res.ok) {
      const j = JSON.parse(text);
      return j.signedMessage.startsWith("0x") ? j.signedMessage : "0x" + j.signedMessage;
    }
    console.log(`  aggregator ${res.status} (attempt ${attempt}): ${text.slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 3000 * attempt));
  }
  throw new Error("signature aggregation failed");
}

async function deliver(src, dst, wallet, log) {
  const { args } = decodeEventLog({ abi: warpAbi, data: log.data, topics: log.topics });
  if (args.sourceAddress.toLowerCase() !== TELEPORTER.toLowerCase()) return null;
  console.log(`warp msg ${args.unsignedMessageID} from ${src.key} block ${log.blockNumber}`);
  const signed = await aggregate(args.message, process.env.SIGNING_SUBNET_ID || globalThis.SIGNING_SUBNET);
  const accessList = packWarpIntoAccessList(signed);
  const data = encodeFunctionData({
    abi: teleporterAbi,
    functionName: "receiveCrossChainMessage",
    args: [0, wallet.account.address],
  });
  if (process.env.DRY_RUN === "1") {
    // Preflight only: simulate delivery on the destination chain, send nothing.
    try {
      await dst.client.call({ account: wallet.account.address, to: TELEPORTER, data, accessList, gas: 2_000_000n });
      console.log("  dry-run: delivery would succeed");
    } catch (e) {
      console.log(`  dry-run: delivery reverts: ${e.shortMessage || e.message}`.slice(0, 400));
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
      if (ev.eventName === "MessageExecutionFailed") outcome = "EXECUTION FAILED (kept by Teleporter for retry)";
    } catch {}
  }
  console.log(`  -> ${dst.key} tx ${hash} status ${receipt.status} ${outcome}`);
  return hash;
}

async function main() {
  const [mode, srcKey, dstKey, a3, a4] = process.argv.slice(2);
  if (!mode || !srcKey || !dstKey) {
    console.log("usage: node relay.mjs tx <src> <dst> <txHash> [signingSubnetId] | watch <src> <dst> [fromBlock] [signingSubnetId]");
    process.exit(1);
  }
  const pk = process.env.PRIVATE_KEY;
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk || "")) throw new Error("PRIVATE_KEY missing in .env");
  const src = await makeChain(srcKey);
  const dst = await makeChain(dstKey);
  const wallet = createWalletClient({ account: privateKeyToAccount(pk), chain: dst.chain, transport: http(dst.url) });
  console.log(`src ${src.key} chainId ${src.chain.id} blockchainID ${src.blockchainId}`);
  console.log(`dst ${dst.key} chainId ${dst.chain.id} blockchainID ${dst.blockchainId}`);

  const isForDst = (log) => {
    const { args } = decodeEventLog({ abi: warpAbi, data: log.data, topics: log.topics });
    // Unsigned warp message: codec(2) | networkID(4) | sourceChainID(32) | payload; the Teleporter payload
    // carries the destination ID, so we filter cheaply by searching for it.
    return args.message.toLowerCase().includes(dst.blockchainId.slice(2).toLowerCase());
  };

  if (mode === "tx") {
    globalThis.SIGNING_SUBNET = a4;
    const receipt = await src.client.getTransactionReceipt({ hash: a3 });
    const logs = receipt.logs.filter((l) => l.address.toLowerCase() === WARP.toLowerCase());
    if (!logs.length) throw new Error("no SendWarpMessage log in that tx");
    for (const l of logs) if (isForDst(l)) await deliver(src, dst, wallet, l);
    return;
  }

  if (mode === "watch") {
    globalThis.SIGNING_SUBNET = a4;
    let from = a3 ? BigInt(a3) : (await src.client.getBlockNumber()) - 20n;
    const done = new Set();
    console.log(`watching ${src.key} from block ${from} ...`);
    for (;;) {
      const head = await src.client.getBlockNumber();
      if (head >= from) {
        const to = head - from > 2000n ? from + 2000n : head;
        const logs = await src.client.getLogs({
          address: WARP,
          event: warpAbi[0],
          fromBlock: from,
          toBlock: to,
        });
        for (const l of logs) {
          const key = l.transactionHash + ":" + l.logIndex;
          if (done.has(key) || !isForDst(l)) continue;
          done.add(key);
          try {
            await deliver(src, dst, wallet, l);
          } catch (e) {
            console.log(`  delivery error: ${e.shortMessage || e.message}`);
            done.delete(key);
          }
        }
        from = to + 1n;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

main().catch((e) => {
  console.error(e.shortMessage || e.message);
  process.exit(1);
});
