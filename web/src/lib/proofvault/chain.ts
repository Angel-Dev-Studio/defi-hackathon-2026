"use client";

import { BaseError, CallExecutionError, ContractFunctionRevertedError, ContractFunctionZeroDataError, createPublicClient, type Abi, type Address, type Hex } from "viem";
import lensJson from "@/abi/proofvault/ProofVaultLens.json";
import vaultJson from "@/abi/proofvault/ProofVault.json";
import registryJson from "@/abi/proofvault/PolicyRegistry.json";
import breakerJson from "@/abi/proofvault/CircuitBreaker.json";
import erc20Json from "@/abi/proofvault/IERC20Metadata.json";
import { transportFor } from "../rpc-transport";
import { address, chain } from "./config";

export const lensAbi = lensJson as Abi;
export const vaultAbi = vaultJson as Abi;
export const registryAbi = registryJson as Abi;
export const breakerAbi = breakerJson as Abi;
export const erc20Abi = erc20Json as Abi;

/** Mirrors IProofVaultLens.VaultView. */
export type VaultView = {
  totalAssets: bigint;
  totalSupply: bigint;
  idle: bigint;
  reserveBps: bigint;
  minReserveBps: bigint;
  stressBudgetBps: bigint;
  portfolioStressBps: bigint;
};

/** Mirrors IProofVaultLens.MarketView. */
export type MarketView = {
  marketId: Hex;
  approved: boolean;
  paused: boolean;
  allocated: bigint;
  policyCapBps: bigint;
  stressLossBps: bigint;
  stressCapBps: bigint;
  effectiveCapBps: bigint;
  utilizationBps: bigint;
  availableLiquidity: bigint;
  price: bigint;
  refPrice: bigint;
  wouldTrip: number;
};

/** Mirrors ProofVaultTypes.Policy. Read only to pre-fill the admin form: setPolicy writes the whole struct. */
export type Policy = {
  minReserveBps: number;
  stressBudgetBps: number;
  priceDropTripBps: number;
  utilizationTripBps: number;
};

export const publicClient = createPublicClient({ chain, transport: transportFor(chain.rpcUrls.default.http, { timeout: 8_000, retryCount: 1 }) });

async function read<T>(target: Address | null, abi: Abi, functionName: string, args: readonly unknown[] = []) {
  if (!target) throw new Error("Not deployed yet");
  return await publicClient.readContract({ address: target, abi, functionName, args }) as T;
}

/** vaultView plus a flag when the lens call reverted and the numbers came from the fallback below. */
export type VaultSnapshot = VaultView & { portfolioStressKnown: boolean; lensReverted: boolean };

/** Lens reads (K08): the dashboard's source of vault and market state. */
export async function readVaultView(): Promise<VaultSnapshot> {
  try {
    const v = await read<VaultView>(address("ProofVaultLens"), lensAbi, "vaultView");
    return { ...v, portfolioStressKnown: true, lensReverted: false };
  } catch (error) {
    // Found on a local rehearsal (report G1B-02): with funds in the vault, vaultView reverts inside
    // RiskEngine.stressLossAfter(0, 0) -> adapter UnknownMorphoMarket(0). Until that is fixed, show the
    // ERC-4626 / reserve / policy numbers that are still readable and mark portfolio stress as unknown.
    if (!(error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError))) throw error;
    return readVaultFallback();
  }
}

async function readVaultFallback(): Promise<VaultSnapshot> {
  const vault = address("ProofVault");
  const [totalAssets, totalSupply, idle, policy] = await Promise.all([
    read<bigint>(vault, vaultAbi, "totalAssets"),
    read<bigint>(vault, vaultAbi, "totalSupply"),
    read<bigint>(vault, vaultAbi, "idle"),
    read<Policy>(address("PolicyRegistry"), registryAbi, "policy"),
  ]);
  return {
    totalAssets, totalSupply, idle,
    reserveBps: totalAssets === 0n ? 0n : idle * 10_000n / totalAssets,
    minReserveBps: BigInt(policy.minReserveBps),
    stressBudgetBps: BigInt(policy.stressBudgetBps),
    portfolioStressBps: 0n,
    portfolioStressKnown: false,
    lensReverted: true,
  };
}

export function readAllMarkets() {
  return read<readonly MarketView[]>(address("ProofVaultLens"), lensAbi, "allMarkets");
}

/** ERC-4626 position of one account, plus its USDC wallet balance and allowance to the vault. */
export type Position = { shares: bigint; assets: bigint; maxWithdraw: bigint; usdcBalance: bigint; allowance: bigint };

export async function readPosition(account: Address): Promise<Position> {
  const vault = address("ProofVault");
  const usdcToken = address("USDC");
  if (!vault || !usdcToken) throw new Error("Not deployed yet");
  const [shares, maxWithdraw, usdcBalance, allowance] = await Promise.all([
    read<bigint>(vault, vaultAbi, "balanceOf", [account]),
    read<bigint>(vault, vaultAbi, "maxWithdraw", [account]),
    read<bigint>(usdcToken, erc20Abi, "balanceOf", [account]),
    read<bigint>(usdcToken, erc20Abi, "allowance", [account, vault]),
  ]);
  const assets = shares === 0n ? 0n : await read<bigint>(vault, vaultAbi, "convertToAssets", [shares]);
  return { shares, assets, maxWithdraw, usdcBalance, allowance };
}

/** Admin panel: who may write, and the current global policy. */
export type Governance = { policyAdmin: Address; policy: Policy };

export async function readGovernance(): Promise<Governance> {
  const registry = address("PolicyRegistry");
  const [policyAdmin, policy] = await Promise.all([
    read<Address>(registry, registryAbi, "policyAdmin"),
    read<Policy>(registry, registryAbi, "policy"),
  ]);
  return { policyAdmin, policy };
}

const ZERO_ADDRESS_RE = /^0x0{40}$/i;

const referenceOracleAbi = [
  {
    type: "function",
    name: "price",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const satisfies Abi;

export type PriceGateInfo = {
  oracle: Address;
  maxDeviationBps: number;
  referencePrice: bigint | null;
};

export type PriceGateRead =
  | { supported: false }
  | ({ supported: true } & PriceGateInfo);

export type PriceGatesSnapshot =
  | { supported: false }
  | { supported: true; byMarket: Record<string, PriceGateInfo> };

function isContractRevert(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  if (error.walk((e) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError)) return true;
  const callErr = error.walk((e) => e instanceof CallExecutionError);
  if (callErr instanceof CallExecutionError) {
    return /revert|invalid opcode|execution/i.test(`${callErr.shortMessage} ${callErr.details ?? ""}`);
  }
  return false;
}

/** Price Gate read (G2-07): reads CircuitBreaker.referenceOracle(marketId) and, if set, reference.price(). */
export async function readPriceGate(marketId: Hex): Promise<PriceGateRead> {
  const breaker = address("CircuitBreaker");
  if (!breaker) return { supported: false };

  let oracle: Address;
  let maxDeviationBps: number;
  try {
    const [addr, maxDev] = await publicClient.readContract({
      address: breaker,
      abi: breakerAbi,
      functionName: "referenceOracle",
      args: [marketId],
    }) as readonly [Address, number | bigint];
    oracle = addr;
    maxDeviationBps = Number(maxDev);
  } catch (error) {
    if (isContractRevert(error)) return { supported: false };
    throw error;
  }

  if (ZERO_ADDRESS_RE.test(oracle)) {
    return { supported: true, oracle, maxDeviationBps, referencePrice: null };
  }

  let referencePrice: bigint | null = null;
  try {
    referencePrice = await publicClient.readContract({
      address: oracle,
      abi: referenceOracleAbi,
      functionName: "price",
    }) as bigint;
  } catch {
    referencePrice = null;
  }

  return { supported: true, oracle, maxDeviationBps, referencePrice };
}

/** Batch Price Gate reads for all listed markets; stops immediately if the breaker lacks referenceOracle. */
export async function readPriceGates(marketIds: readonly Hex[]): Promise<PriceGatesSnapshot> {
  if (marketIds.length === 0) return { supported: true, byMarket: {} };
  const first = await readPriceGate(marketIds[0]);
  if (!first.supported) return { supported: false };

  const rest = await Promise.all(marketIds.slice(1).map((id) => readPriceGate(id)));
  const byMarket: Record<string, PriceGateInfo> = {
    [marketIds[0]]: { oracle: first.oracle, maxDeviationBps: first.maxDeviationBps, referencePrice: first.referencePrice },
  };
  for (let i = 0; i < rest.length; i++) {
    const entry = rest[i];
    if (!entry.supported) return { supported: false };
    byMarket[marketIds[i + 1]] = { oracle: entry.oracle, maxDeviationBps: entry.maxDeviationBps, referencePrice: entry.referencePrice };
  }
  return { supported: true, byMarket };
}
