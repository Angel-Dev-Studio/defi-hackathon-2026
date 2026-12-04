"use client";

import { useState } from "react";
import type { Address } from "viem";
import type { ReadState } from "@/lib/use-polling";
import { address } from "@/lib/proofvault/config";
import { breakerAbi, registryAbi, type Governance, type MarketView, type Policy } from "@/lib/proofvault/chain";
import { pct } from "@/lib/proofvault/labels";
import { useTx, type WriteRequest } from "@/lib/proofvault/wallet";
import { Addr, NotDeployed, TxLine, marketName, readFailed } from "./ui";
import s from "../proofvault.module.css";

const FIELDS: { key: keyof Policy; label: string; hint: string }[] = [
  { key: "minReserveBps", label: "Minimum liquid reserve", hint: "USDC that must stay idle after any allocation" },
  { key: "stressBudgetBps", label: "Portfolio stress budget", hint: "Max stressed loss of the whole book" },
  { key: "priceDropTripBps", label: "Breaker: price-drop trip", hint: "Pause a market when collateral falls this far" },
  { key: "utilizationTripBps", label: "Breaker: utilization trip", hint: "Pause a market at or above this utilization" },
];

/** "12.5" (percent) -> 1250 bps; null when not a number in 0..100 with at most 2 decimals. */
function toBps(text: string): number | null {
  if (!/^\d{1,3}(\.\d{0,2})?$/.test(text.trim())) return null;
  const bps = Math.round(Number(text) * 100);
  return bps >= 0 && bps <= 10_000 ? bps : null;
}

const asPercent = (bps: number | bigint) => (Number(bps) / 100).toString();

function AdminForms({ account, policy, markets }: { account: Address; policy: Policy; markets: readonly MarketView[] }) {
  const tx = useTx();
  const registry = address("PolicyRegistry")!;
  const breaker = address("CircuitBreaker");
  const [draft, setDraft] = useState<Record<keyof Policy, string>>(() => ({
    minReserveBps: asPercent(policy.minReserveBps), stressBudgetBps: asPercent(policy.stressBudgetBps),
    priceDropTripBps: asPercent(policy.priceDropTripBps), utilizationTripBps: asPercent(policy.utilizationTripBps),
  }));
  const [caps, setCaps] = useState<Record<string, string>>({});
  const parsed = Object.fromEntries(FIELDS.map((f) => [f.key, toBps(draft[f.key])])) as Record<keyof Policy, number | null>;
  const valid = FIELDS.every((f) => parsed[f.key] !== null);
  const changed = FIELDS.some((f) => parsed[f.key] !== Number(policy[f.key]));
  const busy = tx.state.status === "pending";

  function write(label: string, request: WriteRequest) {
    void tx.run(account, [{ label, request }]);
  }

  return <>
    <div className={s.policyGrid}>
      {FIELDS.map((f) => <div className={s.field} key={f.key}>
        <label htmlFor={`pv-${f.key}`} title={f.hint}>{f.label} (%)</label>
        <input id={`pv-${f.key}`} className={s.input} inputMode="decimal" value={draft[f.key]}
          onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} aria-invalid={parsed[f.key] === null} />
      </div>)}
    </div>
    <button type="button" className={`${s.button} ${s.buttonSolid}`} disabled={!valid || !changed || busy}
      onClick={() => write("Update global policy", { address: registry, abi: registryAbi, functionName: "setPolicy", args: [parsed] })}>
      Save global policy
    </button>

    {markets.length > 0 && <table className={s.adminTable}>
      <thead><tr><th>Market</th><th>Policy cap</th><th>New cap (%)</th><th /></tr></thead>
      <tbody>{markets.map((m) => {
        const capBps = toBps(caps[m.marketId] ?? "");
        return <tr key={m.marketId}>
          <td>{marketName(m.marketId)}</td>
          <td>{pct(m.policyCapBps)}</td>
          <td><input className={s.smallInput} inputMode="decimal" placeholder={asPercent(m.policyCapBps)} value={caps[m.marketId] ?? ""}
            onChange={(e) => setCaps({ ...caps, [m.marketId]: e.target.value })} aria-label={`New cap for ${marketName(m.marketId)}`} /></td>
          <td style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
            <button type="button" className={`${s.button} ${s.buttonSmall}`} disabled={capBps === null || busy}
              onClick={() => write("Set market cap", { address: registry, abi: registryAbi, functionName: "setMarketCap", args: [m.marketId, capBps] })}>Set cap</button>
            {m.paused && <button type="button" className={`${s.button} ${s.buttonSmall}`} disabled={busy}
              onClick={() => write("Unpause market", { address: registry, abi: registryAbi, functionName: "unpauseMarket", args: [m.marketId] })}>Unpause</button>}
            {breaker && m.approved && <button type="button" className={`${s.button} ${s.buttonSmall}`} disabled={busy} title="Snapshot the current collateral price as the breaker reference"
              onClick={() => write("Arm breaker reference", { address: breaker, abi: breakerAbi, functionName: "arm", args: [m.marketId] })}>{m.refPrice === 0n ? "Arm" : "Re-arm"}</button>}
          </td>
        </tr>;
      })}</tbody>
    </table>}
    <TxLine state={tx.state} />
  </>;
}

/** Policy screen (K08): everyone sees the rules; only the policy admin wallet gets the write forms. */
export function PolicyPanel({ governance, markets, account }: {
  governance: ReadState<Governance>; markets: ReadState<readonly MarketView[]>; account: Address | null;
}) {
  if (!address("PolicyRegistry")) return <NotDeployed names={["PolicyRegistry"]} />;
  const g = governance.data;
  if (!g) return <p className={s.empty}>{readFailed(governance.status)}</p>;
  const isAdmin = !!account && account.toLowerCase() === g.policyAdmin.toLowerCase();

  return <>
    {FIELDS.map((f) => <div className={s.policyRow} key={f.key}><span title={f.hint}>{f.label}</span><b>{pct(BigInt(g.policy[f.key]))}</b></div>)}
    <div className={s.policyRow}><span>Policy admin</span><b><Addr value={g.policyAdmin} /></b></div>
    <p className={s.hint}>{isAdmin
      ? "Connected wallet is the policy admin. Every change below is written on chain and appears in the audit trail as PolicyChanged."
      : "Read only. Writes unlock only when the connected wallet is the policy admin; every change is logged as PolicyChanged."}</p>
    {isAdmin && <AdminForms key={JSON.stringify(g.policy)} account={account!} policy={g.policy} markets={markets.data ?? []} />}
  </>;
}
