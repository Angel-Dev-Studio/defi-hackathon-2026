import { isAddress, type Address } from "viem";
import { avalancheFuji } from "viem/chains";
import chainConfig from "@/config/deployments.json";
import deployment from "./deployment.json";
import { jevAddress } from "./jev";
import { fujiRpcUrls } from "../rpc-transport";

/** The five contracts the ProofVault screens talk to. Every address comes from deployment.json (K10). */
export const CONTRACT_NAMES = ["ProofVault", "ProofVaultLens", "PolicyRegistry", "CircuitBreaker", "USDC"] as const;
export type ContractName = (typeof CONTRACT_NAMES)[number];

/** Same shape as contracts/deployments/<chainId>.json from DeployProofVault.s.sol, so it can be copied verbatim. */
type DeploymentFile = {
  chainId: number;
  deployBlock?: number | string | null;
  LoanToken?: string | null;
  PolicyRegistry?: string | null;
  ProofVault?: string | null;
  CircuitBreaker?: string | null;
  ProofVaultLens?: string | null;
  JevSentinel?: string | null;
  markets?: Record<string, { id?: string } | undefined>;
};

const file = deployment as DeploymentFile;

/** UI name -> key in the deployments JSON. */
const KEYS: Record<ContractName, keyof DeploymentFile> = {
  ProofVault: "ProofVault",
  ProofVaultLens: "ProofVaultLens",
  PolicyRegistry: "PolicyRegistry",
  CircuitBreaker: "CircuitBreaker",
  USDC: "LoanToken",
};

function valid(value: unknown): value is Address {
  return typeof value === "string" && isAddress(value) && !/^0x0{40}$/i.test(value);
}

/** Raw value from deployment.json, so the UI can tell "missing" from "malformed". */
export function rawAddress(name: ContractName): string | null {
  const value = file[KEYS[name]];
  return typeof value === "string" ? value : null;
}

/** Address of a contract, or null when deployment.json has no usable address for it. */
export function address(name: ContractName): Address | null {
  const value = rawAddress(name);
  return valid(value) ? value : null;
}

export const missingContracts = CONTRACT_NAMES.filter((name) => address(name) === null);
export const isDeployed = missingContracts.length === 0;

/** Optional JevSentinel contract address (K11); null when omitted or zero in deployment.json. */
export const jevSentinelAddress: Address | null = jevAddress(file);

/** A deployments JSON from a local anvil rehearsal (chainId 31337) points the UI at anvil's default RPC. */
const LOCAL = file.chainId === 31337;

/** Chain and RPC reuse the existing app config (web/src/config), which this card only reads. */
const fujiDefault = avalancheFuji.rpcUrls.default.http;
const rpcUrls: string[] = LOCAL ? ["http://127.0.0.1:8545"]
  : chainConfig.cChain.chainId === file.chainId ? fujiRpcUrls(chainConfig.cChain, fujiDefault) : [...fujiDefault];

export const network = {
  chainId: file.chainId,
  name: LOCAL ? "Local anvil (rehearsal)" : chainConfig.cChain.name,
  rpcUrl: rpcUrls[0] ?? fujiDefault[0],
  /** Ordered Fuji RPCs (F-14); reads fall back to the next one when an endpoint fails. */
  rpcUrls,
  explorer: (chainConfig.cChain.explorer ?? avalancheFuji.blockExplorers.default.url).replace(/\/$/, ""),
};

export const chain = {
  ...avalancheFuji,
  id: network.chainId,
  rpcUrls: { default: { http: network.rpcUrls } },
};

/** First block to scan for audit events. Not written by the deploy script; null = scan only a recent window. */
export const deployBlock: bigint | null = file.deployBlock === undefined || file.deployBlock === null || file.deployBlock === "" ? null : BigInt(file.deployBlock);

/** Market name from the deployments JSON: markets.low.id -> "Low-risk market". */
export function marketLabel(id: string): string | null {
  const entry = Object.entries(file.markets ?? {}).find(([, market]) => market?.id?.toLowerCase() === id.toLowerCase());
  if (!entry) return null;
  const key = entry[0];
  return `${key.charAt(0).toUpperCase()}${key.slice(1)}-risk market`;
}

export function explorerAddress(value: string) {
  return `${network.explorer}/address/${value}`;
}

export function explorerTx(hash: string) {
  return `${network.explorer}/tx/${hash}`;
}
