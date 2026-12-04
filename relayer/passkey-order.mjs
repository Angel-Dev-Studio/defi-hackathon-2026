import { readFileSync } from "node:fs";
import { isAddressEqual, parseAbi, parseEventLogs } from "viem";
import { TELEPORTER, deliverLog, loadEnv, makeChain, teleporterAbi, waitDelivered, walletFor, warpLogsFor } from "./lib.mjs";
import { fileURLToPath } from "node:url";

const DEFAULT_L1_RPC = "https://managed-nodes.avax.network/ext/bc/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5/rpc";
const orderSentAbi = parseAbi([
  "event PolicyOrderSent(uint256 indexed nonce, address indexed target, bytes4 selector, bytes32 actionHash, bytes32 messageId)",
]);
const orderResultAbi = parseAbi([
  "event PolicyOrderApplied(uint256 indexed nonce, address indexed target, bytes4 selector)",
  "event PolicyOrderRejected(uint256 indexed nonce, address indexed target, bytes reason)",
]);
const registryAbi = parseAbi([
  "function marketConfig(bytes32 marketId) view returns ((bool approved, bool paused, uint16 capBps, uint16 shockBps, uint16 liquidityPenaltyBps))",
]);
const receiveEvent = teleporterAbi.find((item) => item.name === "ReceiveCrossChainMessage");
const receivedMethod = { address: TELEPORTER, abi: teleporterAbi, functionName: "messageReceived" };

function deployment(name) {
  return JSON.parse(readFileSync(new URL(`../contracts/deployments/${name}.json`, import.meta.url), "utf8"));
}

async function findDelivery(dst, messageId) {
  let toBlock = await dst.client.getBlockNumber({ cacheTime: 0 });
  for (;;) {
    const fromBlock = toBlock > 1999n ? toBlock - 1999n : 0n;
    const [received] = await dst.client.getLogs({
      address: TELEPORTER,
      event: receiveEvent,
      args: { messageID: messageId },
      fromBlock,
      toBlock,
    });
    if (received) return dst.client.getTransactionReceipt({ hash: received.transactionHash });
    if (fromBlock === 0n) throw new Error(`Fuji receipt missing for Teleporter message ${messageId}`);
    toBlock = fromBlock - 1n;
  }
}

async function deliverOrder(dst, warpLog, messageId, dryRun) {
  if (!dryRun && await dst.client.readContract({ ...receivedMethod, args: [messageId] })) {
    return findDelivery(dst, messageId);
  }

  const key = process.env.PRIVATE_KEY;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key || "")) throw new Error("PRIVATE_KEY missing or invalid in ../.env");
  const wallet = walletFor(dst, key);
  // The managed relayer may win the race even after the first messageReceived check.
  let sent;
  let deliveryError;
  try {
    sent = await deliverLog(dst, wallet, warpLog, { dryRun });
  } catch (error) {
    if (dryRun) throw error;
    deliveryError = error;
  }
  if (dryRun) return null;
  if (!await waitDelivered(dst, messageId)) {
    if (deliveryError) throw deliveryError;
    throw new Error(`Teleporter did not receive ${messageId} (delivery tx ${sent.hash}, ${sent.outcome})`);
  }
  if (sent && sent.outcome !== "reverted") {
    const receipt = await dst.client.getTransactionReceipt({ hash: sent.hash });
    const events = parseEventLogs({
      abi: teleporterAbi,
      eventName: "ReceiveCrossChainMessage",
      logs: receipt.logs.filter((log) => isAddressEqual(log.address, TELEPORTER)),
    });
    if (events.some((event) => event.args.messageID === messageId)) return receipt;
  }
  return findDelivery(dst, messageId);
}

async function main() {
  const [txHash, extra] = process.argv.slice(2);
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash || "") || extra !== undefined) {
    throw new Error("usage: node passkey-order.mjs <l1SubmitTxHash>");
  }

  delete process.env.PRIVATE_KEY;
  loadEnv(fileURLToPath(new URL("../.env", import.meta.url)));
  const tag = process.env.DEPLOY_TAG ?? "";
  if (!/^[\w.-]*$/.test(tag)) throw new Error("invalid DEPLOY_TAG");
  const fuji = deployment("43113");
  const receiver = deployment(`43113-passkey${tag}`);
  const [src, dst] = await Promise.all([makeChain(process.env.L1_RPC_URL || DEFAULT_L1_RPC), makeChain("fuji")]);
  if (src.chain.id !== 161901 || dst.chain.id !== 43113) throw new Error("expected policy L1 (161901) and Fuji (43113)");

  const submission = await src.client.getTransactionReceipt({ hash: txHash });
  if (submission.status !== "success") throw new Error("L1 submission reverted");
  const orders = parseEventLogs({
    abi: orderSentAbi,
    logs: submission.logs.filter((log) => isAddressEqual(log.address, receiver.peer)),
  });
  const warpLogs = warpLogsFor(submission, dst);
  if (orders.length !== 1 || warpLogs.length !== 1) {
    throw new Error("expected one governor order and one Teleporter Warp log to Fuji");
  }
  const { nonce, target, messageId } = orders[0].args;
  const delivery = await deliverOrder(dst, warpLogs[0], messageId, process.env.DRY_RUN === "1");
  if (!delivery) return;

  const events = parseEventLogs({
    abi: orderResultAbi,
    logs: delivery.logs.filter((log) => isAddressEqual(log.address, receiver.PolicyAdminReceiver)),
  });
  const outcome = events.find((event) => event.args.nonce === nonce && isAddressEqual(event.args.target, target));
  const [l1Block, fujiBlock, low] = await Promise.all([
    src.client.getBlock({ blockHash: submission.blockHash }),
    dst.client.getBlock({ blockHash: delivery.blockHash }),
    dst.client.readContract({
      address: fuji.PolicyRegistry,
      abi: registryAbi,
      functionName: "marketConfig",
      args: [fuji.markets.low.id],
      blockNumber: delivery.blockNumber,
    }),
  ]);
  console.log(`Fuji tx ${delivery.transactionHash}`);
  console.log(`Order ${nonce}: ${outcome?.eventName ?? "no receiver outcome"}`);
  if (outcome?.eventName === "PolicyOrderRejected") console.log(`Rejection data ${outcome.args.reason}`);
  console.log(`LOW cap ${low.capBps} bps`);
  console.log(`L1 submission to Fuji delivery: ${fujiBlock.timestamp - l1Block.timestamp} seconds`);
  if (outcome?.eventName !== "PolicyOrderApplied") process.exitCode = 1;
}

main().catch((error) => {
  const key = process.env.PRIVATE_KEY;
  const message = error.shortMessage || error.message;
  console.error(key ? message.replaceAll(key, "[redacted]") : message);
  process.exitCode = 1;
});
