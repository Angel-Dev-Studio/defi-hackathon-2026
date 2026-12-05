import { getAddress, isAddress, type Address } from "viem";
import { avalancheFuji } from "viem/chains";
import chainConfig from "@/config/deployments.json";
import deployment from "./deployment.json";
import { cleanTx, cleanUrl, l1State, type L1State } from "./l1.ts";
import { L1_CONTROL_PLANE } from "./site.ts";
import { fujiRpcUrls } from "../rpc-transport.ts";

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
  /** F-10 (F-08b writes it after the Fuji deploy). Both keys are optional; a missing key is null. */
  Float402ControlReceiver?: string | null;
  l1?: {
    chainId?: number | null;
    name?: string | null;
    governor?: string | null;
    orderTx?: string | null;
    orderTxUrl?: string | null;
    deliveryTx?: string | null;
  } | null;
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
export const controlReceiverAddress = addr(file.Float402ControlReceiver);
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

/** The L1 control plane (K-06) as deployment.json records it; every field null when absent. */
const l1File = file.l1 ?? {};
export const l1Deployment = {
  chainId: typeof l1File.chainId === "number" ? l1File.chainId : null,
  name: typeof l1File.name === "string" && l1File.name.trim() ? l1File.name.trim() : null,
  governor: addr(l1File.governor),
  orderTx: cleanTx(l1File.orderTx),
  orderTxUrl: cleanUrl(l1File.orderTxUrl),
  deliveryTx: cleanTx(l1File.deliveryTx),
};

/** Plate state from deployment.json first, then the site.ts constant for the order link. */
export const l1Plate: L1State = l1State({
  orderTx: l1Deployment.orderTx,
  orderTxUrl: l1Deployment.orderTxUrl,
  deliveryTx: l1Deployment.deliveryTx,
  fallbackUrl: L1_CONTROL_PLANE.txUrl,
});

/** First block to scan for events; null = only the last 20,000 blocks. */
export const deployBlock: bigint | null =
  file.deployBlock === undefined || file.deployBlock === null || file.deployBlock === "" ? null : BigInt(file.deployBlock);

/** chainId 31337 = a local anvil rehearsal (badge "Local rehearsal"). */
export const isLocal = file.chainId === 31337;

const fujiDefault = avalancheFuji.rpcUrls.default.http;
const rpcUrls: string[] = isLocal ? ["http://127.0.0.1:8545"]
  : chainConfig.cChain.chainId === file.chainId ? fujiRpcUrls(chainConfig.cChain, fujiDefault) : [...fujiDefault];

export const network = {
  chainId: file.chainId,
  name: isLocal ? "Local anvil (rehearsal)" : chainConfig.cChain.name,
  rpcUrl: rpcUrls[0] ?? fujiDefault[0],
  /** Ordered Fuji RPCs (F-14); the browser falls back to the next one when a read fails. */
  rpcUrls,
  explorer: isLocal ? null : (chainConfig.cChain.explorer ?? avalancheFuji.blockExplorers.default.url).replace(/\/$/, ""),
};

/** Where the panel reads EVENT LOGS (card F-12). The public Fuji RPC refuses eth_getLogs over 100 blocks and throttles bursts
 *  (measured 5 Dec 2026: about 9 getLogs, then HTTP 429 with no CORS header and retry-after 20-60 s, which also blocks the
 *  snapshot reads). publicnode's Fuji RPC serves up to 50,000 blocks per eth_getLogs with CORS "*" (measured the same day; 12
 *  calls in a row all 200), so the whole history is a few requests. NEXT_PUBLIC_F402_LOG_RPC_URL (+ _RANGE) overrides it; if the
 *  log RPC fails the panel falls back to 100-block windows on the main RPC. Logs only: balances and limits use `network.rpcUrl`. */
const PUBLICNODE_FUJI = "https://avalanche-fuji-c-chain-rpc.publicnode.com";
const envLogUrl = process.env.NEXT_PUBLIC_F402_LOG_RPC_URL;
const envLogRange = process.env.NEXT_PUBLIC_F402_LOG_RANGE;
export const logSource: { url: string; range: bigint } = isLocal
  ? { url: network.rpcUrl, range: 10_000n }
  : envLogUrl && /^https:\/\//.test(envLogUrl)
    ? { url: envLogUrl, range: envLogRange && /^\d+$/.test(envLogRange) ? BigInt(envLogRange) : 100n }
    : file.chainId === 43113 ? { url: PUBLICNODE_FUJI, range: 10_000n } : { url: network.rpcUrl, range: 100n };

export const chain = isLocal
  ? { ...avalancheFuji, id: 31337, name: "Anvil", rpcUrls: { default: { http: [network.rpcUrl] } }, contracts: {} }
  : { ...avalancheFuji, id: network.chainId, rpcUrls: { default: { http: network.rpcUrls } } };

export function explorerAddress(value: string): string | null {
  return network.explorer ? `${network.explorer}/address/${value}` : null;
}

export function explorerTx(hash: string): string | null {
  return network.explorer ? `${network.explorer}/tx/${hash}` : null;
}

export type NetStatus = "live" | "not-deployed" | "local";
export const netStatus: NetStatus = !isDeployed ? "not-deployed" : isLocal ? "local" : "live";
