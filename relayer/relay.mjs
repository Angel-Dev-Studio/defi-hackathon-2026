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
// <src>/<dst>: "fuji" (C-Chain), "l1" (L1_RPC_URL from ../.env) or a raw RPC URL.
// Env (../.env): PRIVATE_KEY pays destination gas (never printed). DRY_RUN=1 simulates delivery only.
// AGGREGATOR_URL (optional): own ava-labs icm-services signature-aggregator, e.g. http://localhost:18080
// (POST /aggregate-signatures, kebab-case JSON). Unset = public Glacier aggregator (unchanged default).

import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv, makeChain, walletFor, warpLogsFor, deliverLog, warpAbi, WARP } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
loadEnv(join(here, "..", ".env"));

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
  const wallet = walletFor(dst, pk);
  const dryRun = process.env.DRY_RUN === "1";
  console.log(`src ${src.key} chainId ${src.chain.id} blockchainID ${src.blockchainId}`);
  console.log(`dst ${dst.key} chainId ${dst.chain.id} blockchainID ${dst.blockchainId}`);

  const run = async (l) => {
    console.log(`warp log tx ${l.transactionHash} block ${l.blockNumber}`);
    const r = await deliverLog(dst, wallet, l, { signingSubnetId: a4, dryRun });
    if (r) console.log(`  -> ${dst.key} tx ${r.hash} ${r.outcome}`);
  };

  if (mode === "tx") {
    const receipt = await src.client.getTransactionReceipt({ hash: a3 });
    const logs = warpLogsFor(receipt, dst);
    if (!logs.length) throw new Error("no Teleporter warp message to that destination in this tx");
    for (const l of logs) await run(l);
    return;
  }

  if (mode === "watch") {
    let from = a3 ? BigInt(a3) : (await src.client.getBlockNumber()) - 20n;
    const done = new Set();
    console.log(`watching ${src.key} from block ${from} ...`);
    for (;;) {
      const head = await src.client.getBlockNumber();
      if (head >= from) {
        const to = head - from > 2000n ? from + 2000n : head;
        const logs = await src.client.getLogs({ address: WARP, event: warpAbi[0], fromBlock: from, toBlock: to });
        const mine = warpLogsFor({ logs }, dst);
        for (const l of mine) {
          const key = l.transactionHash + ":" + l.logIndex;
          if (done.has(key)) continue;
          done.add(key);
          try {
            await run(l);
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
