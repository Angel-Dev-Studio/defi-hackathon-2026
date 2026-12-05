"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import type { AgentView, Snapshot, VendorView } from "@/lib/float402/chain";
import type { Activity } from "@/lib/float402/events";
import { brakeCauseLabel, pct, usdc } from "@/lib/float402/format";
import { COMPANY } from "@/lib/float402/site";
import { readNote, useF402 } from "./data";
import { Addr, c, Empty, KeyIcon, Mark, Meter, Roll, Stat, Tx, utcTime } from "./ui";

const MAX = 2n ** 256n - 1n;

export function agentState(a: AgentView): "active" | "idle" | "braked" | "off" {
  if (a.brakeCause !== 0) return "braked";
  if (a.dailyLimit === 0n) return "off";
  return a.dailyAvailable >= a.dailyLimit && a.hourlyAvailable >= a.hourlyLimit ? "idle" : "active";
}

export function vendorLine(a: AgentView, vendors: VendorView[]): string {
  const v = vendors.find((x) => a.allowedVendors.some((y) => y.toLowerCase() === x.address.toLowerCase()));
  if (!v) return "No vendor allowed yet";
  return v.termsDays === 0 ? `Pays ${v.label} per call` : `Pays ${v.label} on Net ${v.termsDays} terms`;
}

function label(addr: Address, snap: Snapshot): string {
  return snap.agents.find((a) => a.address.toLowerCase() === addr.toLowerCase())?.label
    ?? snap.vendors.find((v) => v.address.toLowerCase() === addr.toLowerCase())?.label
    ?? `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

/** One audit-log line per treasury event (redeems live on the Payments screen). */
export function auditText(x: Activity, snap: Snapshot): React.ReactNode | null {
  switch (x.kind) {
    case "swept": return <><b>Moved {usdc(x.assets)} USDC</b> from the cash drawer into ProofVault</>;
    case "refilled": return <><b>Refilled {usdc(x.assets)} USDC</b> from ProofVault into the cash drawer</>;
    case "rebalanced": return <><b>Rebalanced {usdc(x.assets)} USDC</b> to keep collateral coverage at 110%</>;
    case "funded": return <><b>Funded {usdc(x.assets)} USDC</b> into the treasury</>;
    case "receivableCreated": return <><b>Receivable #{String(x.rid)}</b> created · {label(x.vendor, snap)} · {usdc(x.amount)} due {new Date(Number(x.dueAt) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</>;
    case "receivableSettled": return <><b>Receivable #{String(x.rid)}</b> settled · {usdc(x.paid)} paid</>;
    case "agentSet": return <><b>{label(x.agent, snap)}</b> limits set to {usdc(x.dailyLimit)} a day · {usdc(x.hourlyLimit)} an hour</>;
    case "braked": return <><b>{label(x.agent, snap)}</b> {x.cause === 4 ? "frozen by the L1 control plane" : "braked on-chain"}</>;
    case "unbraked": return <><b>{label(x.agent, snap)}</b> brake lifted</>;
    case "paused": return <><b>Payments paused</b> by the price gate</>;
    case "resumed": return <><b>Payments resumed</b></>;
    case "vendorSet": return <><b>{label(x.vendor, snap)}</b> {x.allowed ? "allowed" : "removed"} as a vendor</>;
    case "bought": return <><b>Receivable #{String(x.rid)}</b> sold to the pool for {usdc(x.advance)}</>;
    default: return null;
  }
}

export function TreasuryScreen() {
  const f = useF402();
  const note = readNote(f);
  const mock = f.mode === "mock" ? f.mock : null;
  const snap: Snapshot | undefined = mock ? mock.snapshot() : f.snap.data;
  // mock beat: the keeper's sweep (220.00 cash above need -> ProofVault)
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    if (!mock) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setPhase(3); return; }
    const t = [setTimeout(() => setPhase(1), 900), setTimeout(() => setPhase(2), 1300), setTimeout(() => setPhase(3), 2500)];
    return () => t.forEach(clearTimeout);
  }, [mock]);

  let vault = snap?.treasury.vaultAssets ?? 0n;
  let cash = snap?.treasury.floatBalance ?? 0n;
  let log: Activity[] = f.live ? f.activity.items : [];
  if (mock) {
    const s = phase >= 2 ? mock.sweep.after : mock.sweep.before;
    vault = s.vault;
    cash = s.cash;
    log = mock.auditLog();
  }
  const total = vault + cash;
  const cashPct = total === 0n ? 0 : Number((cash * 10_000n) / total) / 100;
  const t = snap?.treasury;

  return (
    <main className={c("view")} data-screen="treasury" aria-labelledby="t-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="t-h">Give your agent a corporate card.</h1>
          <p>{COMPANY}&apos;s treasury earns in ProofVault and backs every agent card.</p>
        </div>
        <Link className={c("btn", "btn-ink")} href="/panel/passkey"><KeyIcon />Edit rules</Link>
      </div>

      <div className={c("tg")}>
        <section className={c("pn", "t-coll")} data-beat-key="treasury-money" aria-labelledby="t-bal">
          <div className={c("pn-h")}><h2 id="t-bal">Collateral</h2>{t ? <span className={c("k")}>Float402Treasury <Addr value={t.address} live={f.live} /></span> : null}</div>
          {!t ? <Empty title={note ?? "Not deployed yet"}>{note === "Not deployed yet" ? "The treasury address is not in deployment.json yet. Nothing on this screen is invented." : null}</Empty> : (
            <>
              <p className={c("hero-n")}><Roll text={usdc(mock ? total : t.totalValue)} /><span className={c("unit")}>USDC</span></p>
              <p className={c("sub")}>Collateral-backed credit: it keeps earning while it backs agent spending.</p>
              <div className={c("split-wrap")}>
                <div className={c("split")} aria-hidden="true">
                  <div className={c("seg", "seg-vault")} />
                  <div className={c("seg", "seg-cash")} style={{ flexBasis: `${Math.max(cashPct, 1.5)}%` }} />
                </div>
                {mock ? <span className={c("mover")} style={{ opacity: phase === 1 || phase === 2 ? 1 : 0, right: phase >= 2 ? "55%" : "2%" }}>{usdc(mock.sweep.amount)}</span> : null}
              </div>
              <div className={c("legend")}>
                <div className={c("lg-i")}><b><Roll text={usdc(vault)} /></b><span className={c("k")}>In ProofVault, earning</span></div>
                <div className={c("lg-i")}><b><Roll text={usdc(cash)} /></b><span className={c("k")}>Cash drawer, target {usdc(t.floatTarget)}</span></div>
              </div>
              <p className={c("covline")}>
                <span>Promised to receivables <b>{usdc(t.encumbered)}</b></span>
                <span>Vault coverage <b>{t.vaultCoverageBps === null ? "n/a" : t.vaultCoverageBps === MAX ? "cash covers it" : pct(t.vaultCoverageBps)}</b>{t.rebalanceNeeded ? <> · rebalance <b>{usdc(t.rebalanceNeeded)}</b> due</> : null}</span>
                <span>{t.paymentsPaused ? <b>Payments paused</b> : t.gateOk ? "Price gate ok" : <b>Price gate failing</b>}</span>
                {t.controlPlane ? <span>L1 control plane <Addr value={t.controlPlane} live={f.live} /></span> : null}
              </p>
            </>
          )}
        </section>

        <section className={c("pn", "t-log")} aria-labelledby="t-lg">
          <div className={c("pn-h")}><h2 id="t-lg">Today, on-chain</h2><span className={c("k")}>Audit log · UTC</span></div>
          {!snap ? <Empty title={note ?? "Not deployed yet"} /> : (
            <ol className={c("alog")}>
              {log.map((x) => ({ x, text: auditText(x, snap) })).filter((r) => r.text).slice(0, 6).map(({ x, text }, i) => (
                <li key={x.id} className={c(mock && i === 0 && "event", mock && i === 0 && phase >= 2 && "show")}>
                  <time>{utcTime(x.time, false)}</time><span>{text}</span><Tx hash={x.tx} live={f.live} prefix="" />
                </li>
              ))}
              {f.live && f.activity.status === "success" && !log.some((x) => auditText(x, snap)) ? <li><time>··:··</time><span>No treasury events in the scanned blocks yet.</span><span /></li> : null}
            </ol>
          )}
        </section>

        <section className={c("pn", "t-cards")} data-beat-key="agents" aria-labelledby="t-ag">
          <div className={c("pn-h")}><h2 id="t-ag">Agent cards</h2><span className={c("k")}>Limits enforced on-chain</span></div>
          {!snap ? <Empty title={note ?? "Not deployed yet"} /> : snap.agents.length === 0 ? <Empty title="No agent cards yet">Agents appear here once the treasury owner adds them (setAgent).</Empty> : (
            <div className={c("cardlist")}>
              {snap.agents.slice(0, 3).map((a) => {
                const st = agentState(a);
                const used = a.dailyLimit - a.dailyAvailable;
                return (
                  <div key={a.address} className={c("crow", st === "idle" || st === "off" ? "idle" : null)}>
                    <div className={c("card-obj")}>
                      <span className={c("co")}><span>{COMPANY}</span><Mark /></span>
                      <span className={c("chipm")} aria-hidden="true" />
                      <span className={c("cn")}>{a.label}</span>
                    </div>
                    <div>
                      <div className={c("row1")}><b>{usdc(a.dailyAvailable)}<small>available today</small></b><Stat kind={st} /></div>
                      <Meter used={used} limit={a.dailyLimit} label={`${a.label} daily budget in use`} tone={st === "braked" ? "bad" : undefined} className={c("meter")} />
                      <span className={c("lims")}>{usdc(a.dailyLimit)} a day · {usdc(a.hourlyLimit)} an hour · {usdc(a.hourlyAvailable)} free this hour<br />{vendorLine(a, snap.vendors)}</span>
                      {st === "braked" ? <span className={c("causeNote")}>{brakeCauseLabel(a.brakeCause)}</span> : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
