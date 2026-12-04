"use client";

import { useState } from "react";
import { parseUnits, type Address } from "viem";
import type { ReadState } from "@/lib/use-polling";
import { address } from "@/lib/proofvault/config";
import { erc20Abi, vaultAbi, type Position } from "@/lib/proofvault/chain";
import { USDC_DECIMALS, usdc } from "@/lib/proofvault/labels";
import { useTx, type WriteRequest } from "@/lib/proofvault/wallet";
import { NotDeployed, TxLine, readFailed } from "./ui";
import s from "../proofvault.module.css";

function parseAmount(text: string): bigint | null {
  if (!/^\d+(\.\d{0,6})?$/.test(text.trim())) return null;
  const value = parseUnits(text.trim(), USDC_DECIMALS);
  return value > 0n ? value : null;
}

/** Vault screen (K08): ERC-4626 deposit / withdraw of USDC, 6 decimals. */
export function VaultActions({ wallet, position }: {
  wallet: { account: Address | null; connect: () => void; hasProvider: boolean; wrongChain: boolean };
  position: ReadState<Position>;
}) {
  const [mode, setMode] = useState<"deposit" | "withdraw">("deposit");
  const [text, setText] = useState("");
  const tx = useTx();
  const vault = address("ProofVault");
  const token = address("USDC");
  if (!vault || !token) return <NotDeployed names={[...(!vault ? ["ProofVault" as const] : []), ...(!token ? ["USDC" as const] : [])]} />;

  const p = position.data;
  const amount = parseAmount(text);
  const limit = p ? mode === "deposit" ? p.usdcBalance : p.maxWithdraw : undefined;
  const tooMuch = amount !== null && limit !== undefined && amount > limit;

  function submit() {
    if (!wallet.account) return wallet.connect();
    if (amount === null || !vault || !token) return;
    const steps: { label: string; request: WriteRequest }[] = [];
    if (mode === "deposit") {
      if (!p || p.allowance < amount) steps.push({ label: "Approve USDC", request: { address: token, abi: erc20Abi, functionName: "approve", args: [vault, amount] } });
      steps.push({ label: "Deposit into vault", request: { address: vault, abi: vaultAbi, functionName: "deposit", args: [amount, wallet.account] } });
    } else {
      steps.push({ label: "Withdraw from vault", request: { address: vault, abi: vaultAbi, functionName: "withdraw", args: [amount, wallet.account, wallet.account] } });
    }
    void tx.run(wallet.account, steps, () => setText(""));
  }

  return <>
    <div className={s.tabs} role="tablist">
      {(["deposit", "withdraw"] as const).map((item) => <button key={item} type="button" role="tab" aria-selected={mode === item}
        className={`${s.tab} ${mode === item ? s.tabActive : ""}`} onClick={() => { setMode(item); tx.reset(); }}>{item === "deposit" ? "Deposit" : "Withdraw"}</button>)}
    </div>
    <div className={s.stats}>
      <span>Your position<b>{p ? `${usdc(p.assets)} USDC` : wallet.account ? readFailed(position.status) : "—"}</b></span>
      <span>Vault shares<b>{p ? usdc(p.shares) : "—"}</b></span>
      <span>Wallet USDC<b>{p ? usdc(p.usdcBalance) : "—"}</b></span>
      <span>Withdrawable now<b>{p ? `${usdc(p.maxWithdraw)} USDC` : "—"}</b></span>
    </div>
    <div className={s.field}>
      <label htmlFor="pv-amount">Amount (USDC)</label>
      <div className={s.inputRow}>
        <input id="pv-amount" className={s.input} inputMode="decimal" placeholder="0.00" value={text} onChange={(e) => setText(e.target.value)} />
        {limit !== undefined && <button type="button" className={`${s.button} ${s.buttonSmall}`} onClick={() => setText(usdc(limit, 6).replace(/,/g, ""))}>Max</button>}
      </div>
    </div>
    <button type="button" className={`${s.button} ${s.buttonSolid}`} onClick={submit}
      disabled={!!wallet.account && (amount === null || tooMuch || tx.state.status === "pending")}>
      {!wallet.account ? wallet.hasProvider ? "Connect wallet" : "No browser wallet found"
        : tooMuch ? "Amount above limit" : mode === "deposit" ? p && amount !== null && p.allowance < amount ? "Approve and deposit" : "Deposit" : "Withdraw"}
    </button>
    {wallet.wrongChain && <p className={s.hint}>Your wallet is on another network; it will be asked to switch to Avalanche Fuji.</p>}
    <TxLine state={tx.state} />
    <p className={s.hint}>Withdrawals are paid from the liquid reserve first, then pulled from markets in queue order (AuditMove reason &quot;Withdraw queue pull&quot;). &quot;Withdrawable now&quot; is the vault&apos;s own maxWithdraw.</p>
  </>;
}
