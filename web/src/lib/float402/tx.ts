"use client";

// Float402 writes through the injected wallet (card F-07 §2): simulate, switch/add Fuji, write, wait, throw unless success.
// Errors decode with a combined ABI because PasskeyApprover.execute bubbles the target's revert data byte for byte.
import {
  BaseError, ContractFunctionRevertedError, UserRejectedRequestError, createWalletClient, custom,
  type Abi, type Address, type EIP1193Provider, type Hash,
} from "viem";
import { chain } from "./config";
import { approverAbi, poolAbi, publicClient, receivablesAbi, treasuryAbi } from "./chain";

const errorsOnly = (abi: Abi) => abi.filter((x) => x.type === "error");
/** Every custom error a Float402 write can surface. */
export const combinedErrorAbi: Abi = [
  ...errorsOnly(approverAbi), ...errorsOnly(treasuryAbi), ...errorsOnly(poolAbi), ...errorsOnly(receivablesAbi),
].filter((x, i, all) => all.findIndex((y) => y.type === "error" && x.type === "error" && y.name === x.name) === i);

export type WriteRequest = { address: Address; abi: Abi; functionName: string; args: readonly unknown[] };

function injected(): EIP1193Provider | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { ethereum?: EIP1193Provider }).ethereum ?? null;
}

export async function send(account: Address, request: WriteRequest): Promise<Hash> {
  const abi = [...request.abi, ...combinedErrorAbi] as Abi;
  await publicClient.simulateContract({ ...request, abi, account });
  const provider = injected();
  if (!provider) throw new Error("No browser wallet found. Install Core or MetaMask.");
  const wallet = createWalletClient({ account, chain, transport: custom(provider) });
  if ((await wallet.getChainId()) !== chain.id) {
    try {
      await wallet.switchChain({ id: chain.id });
    } catch {
      await wallet.addChain({ chain });
    }
  }
  const hash = await wallet.writeContract({ ...request, abi, account, chain });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("Transaction reverted.");
  return hash;
}

/** One readable line for any write error. */
export function txError(e: unknown): string {
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError)) return "Rejected in wallet.";
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) return `Reverted on-chain: ${revert.data.errorName}`;
    return e.shortMessage;
  }
  if (e instanceof Error) return e.name === "NotAllowedError" ? "Passkey prompt cancelled or timed out." : e.message;
  return "Unknown error";
}
