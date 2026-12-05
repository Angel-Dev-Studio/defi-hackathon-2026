"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import type { AgentView, Snapshot, VendorView } from "@/lib/float402/chain";
import type { Activity } from "@/lib/float402/events";
import { brakeCauseText, pct, usdc, usdcExact } from "@/lib/float402/format";
import { COMPANY } from "@/lib/float402/site";
import { readNote, useF402 } from "./data";
import { useI18n } from "./i18n";
import type { Lang, TParams, PluralBase, TKey } from "@/lib/i18n";
import { Addr, c, Empty, KeyIcon, Mark, Meter, Roll, Stat, Tx, utcDateTime, utcTime } from "./ui";

type T = (key: TKey | PluralBase, params?: TParams) => string;

const MAX = 2n ** 256n - 1n;

export function agentState(a: AgentView): "active" | "idle" | "braked" | "off" {
  if (a.brakeCause !== 0) return "braked";
  if (a.dailyLimit === 0n) return "off";
  return a.dailyAvailable >= a.dailyLimit && a.hourlyAvailable >= a.hourlyLimit ? "idle" : "active";
}

export function vendorLine(a: AgentView, vendors: VendorView[], t: T): string {
  const v = vendors.find((x) => a.allowedVendors.some((y) => y.toLowerCase() === x.address.toLowerCase()));
  if (!v) return t("tre.noVendor");
  return v.termsDays === 0 ? t("tre.paysPerCall", { vendor: v.label }) : t("tre.paysNet", { vendor: v.label, days: v.termsDays });
}

function label(addr: Address, snap: Snapshot): string {
  return snap.agents.find((a) => a.address.toLowerCase() === addr.toLowerCase())?.label
    ?? snap.vendors.find((v) => v.address.toLowerCase() === addr.toLowerCase())?.label
    ?? `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

/** One audit-log line per treasury event (redeems live on the Payments screen). */
export function auditText(x: Activity, snap: Snapshot, r: (key: TKey, params?: Record<string, React.ReactNode>) => React.ReactNode, lang: Lang): React.ReactNode | null {
  const u = (v: bigint) => usdc(v);
  switch (x.kind) {
    case "swept": return r("audit.swept", { amount: u(x.assets) });
    case "refilled": return r("audit.refilled", { amount: u(x.assets) });
    case "rebalanced": return r("audit.rebalanced", { amount: u(x.assets) });
    case "funded": return r("audit.funded", { amount: u(x.assets) });
    case "receivableCreated": return r("audit.created", { rid: String(x.rid), vendor: label(x.vendor, snap), amount: u(x.amount), due: utcDateTime(x.dueAt, lang) });
    case "receivableSettled": return r("audit.settled", { rid: String(x.rid), amount: u(x.paid) });
    case "agentSet": return r("audit.agentSet", { agent: label(x.agent, snap), daily: u(x.dailyLimit), hourly: u(x.hourlyLimit) });
    case "braked": return r(x.cause === 4 ? "audit.frozen" : "audit.braked", { agent: label(x.agent, snap) });
    case "unbraked": return r("audit.unbraked", { agent: label(x.agent, snap) });
    case "paused": return r("audit.paused");
    case "resumed": return r("audit.resumed");
    case "vendorSet": return r(x.allowed ? "audit.vendorAllowed" : "audit.vendorRemoved", { vendor: label(x.vendor, snap) });
    case "bought": return r("audit.bought", { rid: String(x.rid), amount: u(x.advance) });
    // F-27: treasury v3 session reservations (per-call sized amounts: every decimal, not truncated to cents)
    case "reserved": return r("audit.reserved", { amount: usdcExact(x.amount), vendor: label(x.vendor, snap), agent: label(x.agent, snap), until: utcDateTime(x.expiry, lang) });
    case "reservationUsed": return r("audit.reservationUsed", { amount: usdcExact(x.used), vendor: label(x.vendor, snap), remaining: usdcExact(x.remaining) });
    case "reservationReleased": return r("audit.reservationReleased", { amount: usdcExact(x.amount), vendor: label(x.vendor, snap) });
    default: return null;
  }
}

export function TreasuryScreen() {
  const f = useF402();
  const { t, r, lang } = useI18n();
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
  const tr = snap?.treasury;

  return (
    <main className={c("view")} data-screen="treasury" aria-labelledby="t-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="t-h">{t("land.h1")}</h1>
          <p>{t("tre.sub", { company: COMPANY })}</p>
        </div>
        <Link className={c("btn", "btn-ink")} href="/panel/passkey"><KeyIcon />{t("tre.editRules")}</Link>
      </div>

      <div className={c("tg")}>
        <section className={c("pn", "t-coll")} data-beat-key="treasury-money" aria-labelledby="t-bal">
          <div className={c("pn-h")}><h2 id="t-bal">{t("tre.collateral")}</h2>{tr ? <span className={c("k")}>Float402Treasury <Addr value={tr.address} live={f.live} /></span> : null}</div>
          {!tr ? <Empty title={note ?? t("common.notDeployed")}>{note === "Not deployed yet" ? t("tre.noAddress") : null}</Empty> : (
            <>
              <p className={c("hero-n")}><Roll text={usdc(mock ? total : tr.totalValue)} /><span className={c("unit")}>USDC</span></p>
              <p className={c("sub")}>{t("tre.keepsEarning")}</p>
              <div className={c("split-wrap")}>
                <div className={c("split")} aria-hidden="true">
                  <div className={c("seg", "seg-vault")} />
                  <div className={c("seg", "seg-cash")} style={{ flexBasis: `${Math.max(cashPct, 1.5)}%` }} />
                </div>
                {mock ? <span className={c("mover")} style={{ opacity: phase === 1 || phase === 2 ? 1 : 0, right: phase >= 2 ? "55%" : "2%" }}>{usdc(mock.sweep.amount)}</span> : null}
              </div>
              <div className={c("legend")}>
                <div className={c("lg-i")}><b><Roll text={usdc(vault)} /></b><span className={c("k")}>{t("tre.inVault")}</span></div>
                <div className={c("lg-i")}><b><Roll text={usdc(cash)} /></b><span className={c("k")}>{t("tre.drawer", { target: usdc(tr.floatTarget) })}</span></div>
              </div>
              <p className={c("covline")}>
                <span>{r("tre.promised", { v: usdc(tr.encumbered) })}</span>
                <span>{r("tre.coverage", { v: tr.vaultCoverageBps === null ? t("tre.na") : tr.vaultCoverageBps === MAX ? t("tre.cashCovers") : pct(tr.vaultCoverageBps) })}{tr.rebalanceNeeded ? <> · {r("tre.rebalanceDue", { v: usdc(tr.rebalanceNeeded) })}</> : null}</span>
                <span>{tr.paymentsPaused ? <b>{t("tre.paused")}</b> : tr.gateOk ? t("tre.gateOk") : <b>{t("tre.gateFail")}</b>}</span>
                {tr.controlPlane ? <span>{t("tre.l1cp")} <Addr value={tr.controlPlane} live={f.live} /></span> : null}
              </p>
            </>
          )}
        </section>

        <section className={c("pn", "t-log")} aria-labelledby="t-lg">
          <div className={c("pn-h")}><h2 id="t-lg">{t("tre.today")}</h2><span className={c("k")}>{t("tre.auditLog")}</span></div>
          {!snap ? <Empty title={note ?? t("common.notDeployed")} /> : (
            <ol className={c("alog")}>
              {log.map((x) => ({ x, text: auditText(x, snap, r, lang) })).filter((r) => r.text).slice(0, 6).map(({ x, text }, i) => (
                <li key={x.id} className={c(mock && i === 0 && "event", mock && i === 0 && phase >= 2 && "show")}>
                  <time>{utcTime(x.time, false)}</time><span>{text}</span><Tx hash={x.tx} live={f.live} prefix="" />
                </li>
              ))}
              {f.live && f.activity.status === "success" && !log.some((x) => auditText(x, snap, r, lang)) ? <li><time>··:··</time><span>{t("tre.noEvents")}</span><span /></li> : null}
            </ol>
          )}
        </section>

        <section className={c("pn", "t-cards")} data-beat-key="agents" aria-labelledby="t-ag">
          <div className={c("pn-h")}><h2 id="t-ag">{t("tre.cards")}</h2><span className={c("k")}>{t("tre.limitsOnChain")}</span></div>
          {!snap ? <Empty title={note ?? t("common.notDeployed")} /> : snap.agents.length === 0 ? <Empty title={t("tre.noCards")}>{t("tre.noCardsBody")}</Empty> : (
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
                      <div className={c("row1")}><b>{usdc(a.dailyAvailable)}<small>{t("tre.availToday")}</small></b><Stat kind={st} /></div>
                      <Meter used={used} limit={a.dailyLimit} label={t("tre.dailyUse", { agent: a.label })} tone={st === "braked" ? "bad" : undefined} className={c("meter")} />
                      <span className={c("lims")}>{t("tre.lims", { daily: usdc(a.dailyLimit), hourly: usdc(a.hourlyLimit), free: usdc(a.hourlyAvailable) })}<br />{vendorLine(a, snap.vendors, t)}</span>
                      {st === "braked" ? <span className={c("causeNote")}>{brakeCauseText(a.brakeCause, t)}</span> : null}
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
