"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BaseError, ContractFunctionRevertedError, UserRejectedRequestError, createWalletClient, custom,
  getAddress, type Abi, type Address, type EIP1193Provider, type Hash,
} from "viem";
import { chain } from "./config";
import { publicClient } from "./chain";
import { VIOLATIONS, label } from "./labels";

type InjectedProvider = EIP1193Provider & {
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
};

function injected(): InjectedProvider | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { ethereum?: InjectedProvider }).ethereum ?? null;
}

/** Minimal injected-wallet hook (no extra package). The app has no wallet layer yet, only chain config. */
export function useWallet() {
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [hasProvider, setHasProvider] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const provider = injected();
    setHasProvider(!!provider);
    if (!provider) return;
    const onAccounts = (...args: unknown[]) => {
      const list = args[0] as string[] | undefined;
      setAccount(list?.[0] ? getAddress(list[0]) : null);
    };
    const onChain = (...args: unknown[]) => setChainId(Number(args[0] as string));
    provider.request({ method: "eth_accounts" }).then((list) => onAccounts(list)).catch(() => undefined);
    provider.request({ method: "eth_chainId" }).then(onChain).catch(() => undefined);
    provider.on?.("accountsChanged", onAccounts);
    provider.on?.("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, []);

  const connect = useCallback(async () => {
    const provider = injected();
    if (!provider) return setError("No browser wallet found. Install Core or MetaMask.");
    setError(null);
    try {
      const list = await provider.request({ method: "eth_requestAccounts" });
      setAccount(list[0] ? getAddress(list[0]) : null);
      setChainId(Number(await provider.request({ method: "eth_chainId" })));
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  return { account, chainId, hasProvider, connect, error, wrongChain: account !== null && chainId !== null && chainId !== chain.id };
}

/** One contract write, sent by the user's own wallet after a button press, then awaited on chain. */
export type WriteRequest = { address: Address; abi: Abi; functionName: string; args: readonly unknown[] };

async function walletFor(account: Address) {
  const provider = injected();
  if (!provider) throw new Error("No browser wallet found.");
  const wallet = createWalletClient({ account, chain, transport: custom(provider) });
  if (await wallet.getChainId() !== chain.id) {
    try {
      await wallet.switchChain({ id: chain.id });
    } catch {
      await wallet.addChain({ chain });
    }
  }
  return wallet;
}

export async function send(account: Address, request: WriteRequest): Promise<Hash> {
  // Simulate first so a policy breach shows its reason before the wallet pops up.
  await publicClient.simulateContract({ ...request, account });
  const wallet = await walletFor(account);
  const hash = await wallet.writeContract({ ...request, account, chain });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("Transaction reverted.");
  return hash;
}

export type TxState = { status: "idle" | "pending" | "success" | "error"; step?: string; hash?: Hash; message?: string };

/** Runs a sequence of writes (e.g. approve then deposit) and reports progress for the UI. */
export function useTx() {
  const [state, setState] = useState<TxState>({ status: "idle" });
  const run = useCallback(async (account: Address, steps: { label: string; request: WriteRequest }[], onDone?: () => void) => {
    let hash: Hash | undefined;
    try {
      for (const step of steps) {
        setState({ status: "pending", step: step.label, hash });
        hash = await send(account, step.request);
      }
      setState({ status: "success", hash });
      onDone?.();
    } catch (e) {
      setState({ status: "error", hash, message: errorText(e) });
    }
  }, []);
  return { state, run, reset: () => setState({ status: "idle" }) };
}

/** Turns a viem error into one readable line; PolicyViolation(code) gets its K02 label. */
export function errorText(e: unknown): string {
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError)) return "Rejected in wallet.";
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data) {
      const { errorName, args } = revert.data;
      if (errorName === "PolicyViolation") {
        const name = label(VIOLATIONS, Number(args?.[0] ?? -1));
        return `Policy violation: ${name.en} · ${name.tr}`;
      }
      return `Reverted: ${errorName}`;
    }
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : "Unknown error";
}
