import { getAddress, isAddress, type Address } from "viem";
import { avalancheFuji } from "viem/chains";
import chainConfig from "@/config/deployments.json";
import deployment from "./deployment.json";

/** Same shape F-08's deploy step writes (card F-07 §2). Everything else is read from the chain. */
type DeploymentFile = {
  chainId: number;
  deployBlock?: number | string | null;
  Float402Treasury?: string | null;
  Float402ReceivablePool?: string | null;
  VendorTreasury?: string | null;
  agents?: { address?: string; label?: string }[];
  vendors?: { address?: string; label?: string; pricePerCall?: string }[];
  receiptFeedUrl?: string | null;
};

const file = deployment as DeploymentFile;

function valid(value: unknown): value is string {
  return typeof value === "string" && isAddress(value, { strict: false }) && !/^0x0{40}$/i.test(value);
}

function addr(value: unknown): Address | null {
  return valid(value) ? getAddress(value) : null;
}

export const treasuryAddress = addr(file.Float402Treasury);
export const poolAddress = addr(file.Float402ReceivablePool);
export const vendorTreasuryAddress = addr(file.VendorTreasury);
export const isDeployed = treasuryAddress !== null;

export type AgentEntry = { address: Address; label: string };
export type VendorEntry = { address: Address; label: string; pricePerCall: bigint | null };

export const configAgents: AgentEntry[] = (file.agents ?? [])
  .filter((a) => valid(a.address))
  .map((a, i) => ({ address: getAddress(a.address!), label: a.label?.trim() || `agent ${i + 1}` }));

export const configVendors: VendorEntry[] = (file.vendors ?? [])
  .filter((v) => valid(v.address))
  .map((v, i) => ({
    address: getAddress(v.address!),
    label: v.label?.trim() || `vendor ${i + 1}`,
    pricePerCall: typeof v.pricePerCall === "string" && /^\d+$/.test(v.pricePerCall) ? BigInt(v.pricePerCall) : null,
  }));

export const receiptFeedUrl: string | null =
  typeof file.receiptFeedUrl === "string" && /^https?:\/\//.test(file.receiptFeedUrl) ? file.receiptFeedUrl : null;

/** First block to scan for events; null = only the last 20,000 blocks. */
export const deployBlock: bigint | null =
  file.deployBlock === undefined || file.deployBlock === null || file.deployBlock === "" ? null : BigInt(file.deployBlock);

/** chainId 31337 = a local anvil rehearsal (badge "Local rehearsal"). */
export const isLocal = file.chainId === 31337;

export const network = {
  chainId: file.chainId,
  name: isLocal ? "Local anvil (rehearsal)" : chainConfig.cChain.name,
  rpcUrl: isLocal ? "http://127.0.0.1:8545"
    : chainConfig.cChain.chainId === file.chainId && chainConfig.cChain.rpcUrl ? chainConfig.cChain.rpcUrl : avalancheFuji.rpcUrls.default.http[0],
  explorer: isLocal ? null : (chainConfig.cChain.explorer ?? avalancheFuji.blockExplorers.default.url).replace(/\/$/, ""),
};

export const chain = isLocal
  ? { ...avalancheFuji, id: 31337, name: "Anvil", rpcUrls: { default: { http: [network.rpcUrl] } }, contracts: {} }
  : { ...avalancheFuji, id: network.chainId, rpcUrls: { default: { http: [network.rpcUrl] } } };

export function explorerAddress(value: string): string | null {
  return network.explorer ? `${network.explorer}/address/${value}` : null;
}

export function explorerTx(hash: string): string | null {
  return network.explorer ? `${network.explorer}/tx/${hash}` : null;
}

export type NetStatus = "live" | "not-deployed" | "local";
export const netStatus: NetStatus = !isDeployed ? "not-deployed" : isLocal ? "local" : "live";
