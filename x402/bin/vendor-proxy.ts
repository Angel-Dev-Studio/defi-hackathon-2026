import { createServer } from "node:http";
import { createPublicClient, createWalletClient, defineChain, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { avalanche, avalancheFuji } from "viem/chains";
import { createVendorProxy, readProxyConfig } from "../src/index.ts";
import type { ProxyConfig } from "../src/index.ts";

let config: ProxyConfig;
try {
  config = readProxyConfig(process.env);
} catch (err) {
  const message = err instanceof Error ? err.message : "Invalid configuration";
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const treasuryAbi = parseAbi([
  "function available(address agent, address vendor) view returns (uint256)",
  "function paidCumulative(address agent, address vendor) view returns (uint256)",
  "function brakeCause(address agent) view returns (uint8)",
  "function redeem((address agent, address vendor, uint256 cumulative, bytes32 requestHash, uint64 deadline) receipt, bytes signature) returns (uint256 paid)",
]);

const chain =
  config.chainId === avalancheFuji.id
    ? avalancheFuji
    : config.chainId === avalanche.id
      ? avalanche
      : defineChain({
          id: config.chainId,
          name: `EVM ${config.chainId}`,
          nativeCurrency: { name: "AVAX", symbol: "AVAX", decimals: 18 },
          rpcUrls: { default: { http: [config.rpcUrl] } },
        });

const account = privateKeyToAccount(config.vendorPrivateKey);
const transport = http(config.rpcUrl);
const publicClient = createPublicClient({ chain, transport });
const walletClient = createWalletClient({ account, chain, transport });

const secrets = [
  config.vendorPrivateKey,
  config.vendorPrivateKey.slice(2),
  config.upstreamApiKey,
  config.rpcUrl,
].filter((s) => s.length > 0);

function scrub(text: string): string {
  let out = text;
  for (const secret of secrets) {
    out = out.replaceAll(secret, "***");
  }
  return out;
}

const proxy = createVendorProxy({
  upstreamBaseUrl: config.upstreamBaseUrl,
  upstreamApiKey: config.upstreamApiKey,
  price: config.price,
  chainId: config.chainId,
  treasury: config.treasury,
  asset: config.asset,
  payTo: config.payTo,
  thresholds: config.thresholds,
  deps: {
    readAvailable: (agent, vendor) =>
      publicClient.readContract({
        address: config.treasury,
        abi: treasuryAbi,
        functionName: "available",
        args: [agent, vendor],
      }),
    readPaid: (agent, vendor) =>
      publicClient.readContract({
        address: config.treasury,
        abi: treasuryAbi,
        functionName: "paidCumulative",
        args: [agent, vendor],
      }),
    readBrakeCause: (agent) =>
      publicClient.readContract({
        address: config.treasury,
        abi: treasuryAbi,
        functionName: "brakeCause",
        args: [agent],
      }),
    redeem: async (receipt, signature) => {
      const hash = await walletClient.writeContract({
        address: config.treasury,
        abi: treasuryAbi,
        functionName: "redeem",
        args: [receipt, signature],
        account,
        chain,
      });
      const mined = await publicClient.waitForTransactionReceipt({ hash });
      if (mined.status !== "success") {
        throw new Error(`Redeem transaction reverted (${hash})`);
      }
      return hash;
    },
  },
});

const server = createServer((req, res) => void proxy.handler(req, res));

const timer = setInterval(async () => {
  const outcomes = await proxy.redeemDue();
  for (const item of outcomes) {
    console.log(
      JSON.stringify({
        agent: item.agent,
        cumulative: item.cumulative.toString(),
        paid: item.paid.toString(),
        ...(item.txHash ? { txHash: item.txHash } : {}),
        ...(item.error ? { error: scrub(item.error) } : {}),
      }),
    );
  }
}, config.pollSeconds * 1000);

function shutdown(): void {
  clearInterval(timer);
  server.close();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

server.listen(config.port, config.host, () => {
  console.log(
    JSON.stringify({
      event: "listening",
      host: config.host,
      port: config.port,
      payTo: config.payTo,
      treasury: config.treasury,
      chainId: config.chainId,
      price: config.price.toString(),
      maxUnredeemed: config.thresholds.maxUnredeemed.toString(),
      maxAgeSeconds: config.thresholds.maxAgeSeconds,
      pollSeconds: config.pollSeconds,
    }),
  );
});
