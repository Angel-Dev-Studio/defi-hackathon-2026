"use client";

import { createPublicClient, isAddress, isHex, type Abi, type Address } from "viem";
import deployments from "@/config/deployments.json";
import escrowAbi from "@/abi/LienEscrow.json";
import bondAbi from "@/abi/PermissionedRWA.json";
import receiverAbi from "@/abi/LienReceiver.json";
import oracleAbi from "@/abi/NavGuardOracle.json";
import morphoAbi from "@/abi/Morpho.json";
import { usePolling } from "./use-polling";
import { fujiRpcUrls, transportFor } from "./rpc-transport";

export const config = deployments as {
  l1: NetworkConfig;
  cChain: NetworkConfig & { marketId: string | null; lltv: string };
};
export type NetworkConfig = {
  chainId: number | null;
  name: string;
  rpcUrl: string | null;
  /** Optional ordered fallback list (F-14). */
  rpcUrls?: string[];
  explorer: string | null;
  contracts: Record<string, string | null>;
};
export type Snapshot = readonly [number, bigint, bigint, bigint, bigint, bigint, number, bigint];
export type Market = readonly [bigint, bigint, bigint, bigint, bigint, bigint];

export function validAddress(value: string | null | undefined): value is Address {
  return !!value && isAddress(value) && !/^0x0{40}$/i.test(value);
}

function clientFor(network: NetworkConfig) {
  if (!network.rpcUrl) return null;
  const urls = network === config.cChain ? fujiRpcUrls(network, []) : [network.rpcUrl];
  return createPublicClient({ transport: transportFor(urls, { timeout: 3_500, retryCount: 0 }), cacheTime: 0 });
}

function readers(network: NetworkConfig) {
  const client = clientFor(network);
  async function verifyChain() {
    if (!client) throw new Error("RPC not configured");
    if (network.chainId !== null && await client.getChainId() !== network.chainId) {
      throw new Error("RPC network mismatch");
    }
    return client;
  }
  return {
    block: client ? async () => (await verifyChain()).getBlockNumber() : null,
    contract<T>(name: string, abi: Abi, functionName: string, args?: readonly unknown[]) {
      const address = network.contracts[name];
      if (!client || !validAddress(address)) return null;
      return async () => {
        const verified = await verifyChain();
        return await verified.readContract({ address, abi, functionName, args }) as T;
      };
    },
  };
}

const l1 = readers(config.l1);
const cChain = readers(config.cChain);
const readLocked = l1.contract<bigint>("LienEscrow", escrowAbi as Abi, "totalLocked");
const readBondSupply = l1.contract<bigint>("PermissionedRWA", bondAbi as Abi, "totalSupply");
const readReceipts = cChain.contract<bigint>("LienReceiver", receiverAbi as Abi, "totalSupply");
const readOracle = cChain.contract<Snapshot>("NavGuardOracle", oracleAbi as Abi, "snapshot");
const marketId = config.cChain.marketId;
const readMarket = marketId && isHex(marketId) && marketId.length === 66
  ? cChain.contract<Market>("Morpho", morphoAbi as Abi, "market", [marketId]) : null;

export function useChainData() {
  return {
    l1Block: usePolling(l1.block),
    cChainBlock: usePolling(cChain.block),
    locked: usePolling(readLocked),
    bondSupply: usePolling(readBondSupply),
    receipts: usePolling(readReceipts),
    oracle: usePolling(readOracle),
    market: usePolling(readMarket),
  };
}
