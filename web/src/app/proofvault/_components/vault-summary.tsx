"use client";

import type { ReadState } from "@/lib/use-polling";
import type { MarketView, VaultSnapshot } from "@/lib/proofvault/chain";
import { barWidth, pct, usdc } from "@/lib/proofvault/labels";
import { readFailed } from "./ui";
import s from "../proofvault.module.css";

function Gauge({ fillBps, markBps, warn }: { fillBps: bigint; markBps?: bigint; warn?: boolean }) {
  return <div className={s.gauge} aria-hidden="true">
    <div className={`${s.gaugeFill} ${warn ? s.gaugeFillWarn : ""}`} style={{ width: barWidth(fillBps) }} />
    {markBps !== undefined && <div className={s.gaugeMark} style={{ left: barWidth(markBps) }} />}
  </div>;
}

/** Headline numbers from ProofVaultLens.vaultView() (K08), all USDC with 6 decimals. */
export function VaultSummary({ vault, markets }: { vault: ReadState<VaultSnapshot>; markets: ReadState<readonly MarketView[]> }) {
  const v = vault.data;
  const m = markets.data;
  const deployed = v ? v.totalAssets - v.idle : undefined;
  const budgetUse = v && v.stressBudgetBps > 0n ? v.portfolioStressBps * 10_000n / v.stressBudgetBps : 0n;
  const paused = m?.filter((x) => x.paused).length ?? 0;
  const empty = readFailed(vault.status);

  return <div className={s.kpis}>
    <div className={s.kpi}>
      <div className={s.kpiLabel}>Total assets under policy</div>
      <div className={s.kpiValue}>{v ? usdc(v.totalAssets) : "—"}<span>USDC</span></div>
      <div className={s.kpiNote}>{v ? `${usdc(v.totalSupply)} vault shares outstanding` : empty}</div>
    </div>
    <div className={s.kpi}>
      <div className={s.kpiLabel}>Liquid reserve (idle)</div>
      <div className={s.kpiValue}>{v ? pct(v.reserveBps) : "—"}<span>{v ? `${usdc(v.idle)} USDC` : ""}</span></div>
      {v && <Gauge fillBps={v.reserveBps} markBps={v.minReserveBps} warn={v.totalAssets > 0n && v.reserveBps < v.minReserveBps} />}
      <div className={s.kpiNote}>{v ? `Policy floor ${pct(v.minReserveBps)} (amber mark)` : empty}</div>
    </div>
    <div className={s.kpi}>
      <div className={s.kpiLabel}>Portfolio stress loss</div>
      <div className={s.kpiValue}>{v?.portfolioStressKnown ? pct(v.portfolioStressBps) : "—"}<span>{v ? `of ${pct(v.stressBudgetBps)} budget` : ""}</span></div>
      {v?.portfolioStressKnown && <Gauge fillBps={budgetUse} warn={budgetUse > 10_000n} />}
      <div className={s.kpiNote}>{!v ? empty : v.portfolioStressKnown ? `${pct(budgetUse, 0)} of the stress budget in use`
        : "Unavailable: lens vaultView reverted (see report G1B-02)"}</div>
    </div>
    <div className={s.kpi}>
      <div className={s.kpiLabel}>Deployed to lending markets</div>
      <div className={s.kpiValue}>{deployed !== undefined ? usdc(deployed) : "—"}<span>USDC</span></div>
      <div className={s.kpiNote}>{m ? `${m.length} market${m.length === 1 ? "" : "s"} · ${paused} paused by breaker or admin` : readFailed(markets.status)}</div>
    </div>
  </div>;
}
