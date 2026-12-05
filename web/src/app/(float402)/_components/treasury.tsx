"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { shortAddress } from "@/lib/format";
import type { AgentView, Snapshot, VendorView } from "@/lib/float402/chain";
import type { Activity } from "@/lib/float402/events";
import { isDeployed } from "@/lib/float402/config";
import { brakeCauseText, pct, shareBps, usdc, usdcExact } from "@/lib/float402/format";
import { COMPANY } from "@/lib/float402/site";
import { readNote, useF402 } from "./data";
import { entityLabel, useI18n } from "./i18n";
import { translate, type Lang, type TParams, type PluralBase, type TKey } from "@/lib/i18n";
import { Addr, BrakeIcon, c, Empty, KeyIcon, Mark, Roll, Tx, utcDateTime, utcTime } from "./ui";

type T = (key: TKey | PluralBase, params?: TParams) => string;

const MAX = 2n ** 256n - 1n;
const MIN_VAULT_COVERAGE_BPS = 11_000n;

export function agentState(a: AgentView): "active" | "idle" | "braked" | "off" {
  if (a.brakeCause !== 0) return "braked";
  if (a.dailyLimit === 0n) return "off";
  return a.dailyAvailable >= a.dailyLimit && a.hourlyAvailable >= a.hourlyLimit ? "idle" : "active";
}

export function vendorLine(a: AgentView, vendors: VendorView[], t: T): string {
  const v = vendors.find((x) => a.allowedVendors.some((y) => y.toLowerCase() === x.address.toLowerCase()));
  if (!v) return t("tre.noVendor");
  const vendor = entityLabel(v.label, t);
  return v.termsDays === 0 ? t("tre.paysPerCall", { vendor }) : t("tre.paysNet", { vendor, days: v.termsDays });
}

function StatusTile({ label, children, tone }: {
  label: string;
  children: ReactNode;
  tone?: "good" | "warn" | "bad";
}) {
  return (
    <div className={c("status-tile")} data-tone={tone}>
      <dt><i className={c("status-dot")} aria-hidden="true" />{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function BudgetUse({ period, agent, available, limit, braked }: {
  period: "daily" | "hourly";
  agent: string;
  available: bigint;
  limit: bigint;
  braked: boolean;
}) {
  const { t } = useI18n();
  const used = limit > available ? limit - available : 0n;
  const usedBps = shareBps(used, limit);
  const amounts = { used: usdc(used), limit: usdc(limit) };
  return (
    <div className={c("budget-use")}>
      <p><span>{t(`tre.${period}Used`)}</span><b>{amounts.used} / {amounts.limit}</b></p>
      <progress className={c("overview-progress", braked || usedBps >= 9_000n ? "progress-alert" : null)}
        max={10_000} value={Number(usedBps)}
        aria-label={t(`tre.${period}Use`, { agent })} aria-valuetext={t("ui.meterText", amounts)} />
    </div>
  );
}

/** One audit-log line per treasury event (redeems live on the Payments screen). */
export function auditText(x: Activity, snap: Snapshot, r: (key: TKey, params?: Record<string, React.ReactNode>) => React.ReactNode, lang: Lang): React.ReactNode | null {
  const u = (v: bigint) => usdc(v);
  const label = (address: Address) => {
    const matches = (item: { address: Address }) => item.address.toLowerCase() === address.toLowerCase();
    const party = snap.agents.find(matches) ?? snap.vendors.find(matches);
    return party ? entityLabel(party.label, (key, params) => translate(lang, key, params)) : shortAddress(address);
  };
  switch (x.kind) {
    case "swept": return r("audit.swept", { amount: u(x.assets) });
    case "refilled": return r("audit.refilled", { amount: u(x.assets) });
    case "rebalanced": return r("audit.rebalanced", { amount: u(x.assets) });
    case "funded": return r("audit.funded", { amount: u(x.assets) });
    case "receivableCreated": return r("audit.created", { rid: String(x.rid), vendor: label(x.vendor), amount: u(x.amount), due: utcDateTime(x.dueAt, lang) });
    case "receivableSettled": return r("audit.settled", { rid: String(x.rid), amount: u(x.paid) });
    case "agentSet": return r("audit.agentSet", { agent: label(x.agent), daily: u(x.dailyLimit), hourly: u(x.hourlyLimit) });
    case "braked": return r(x.cause === 4 ? "audit.frozen" : "audit.braked", { agent: label(x.agent) });
    case "unbraked": return r("audit.unbraked", { agent: label(x.agent) });
    case "paused": return r("audit.paused");
    case "resumed": return r("audit.resumed");
    case "vendorSet": return r(x.allowed ? "audit.vendorAllowed" : "audit.vendorRemoved", { vendor: label(x.vendor) });
    case "bought": return r("audit.bought", { rid: String(x.rid), amount: u(x.advance) });
    // F-27: treasury v3 session reservations (per-call sized amounts: every decimal, not truncated to cents)
    case "reserved": return r("audit.reserved", { amount: usdcExact(x.amount), vendor: label(x.vendor), agent: label(x.agent), until: utcDateTime(x.expiry, lang) });
    case "reservationUsed": return r("audit.reservationUsed", { amount: usdcExact(x.used), vendor: label(x.vendor), remaining: usdcExact(x.remaining) });
    case "reservationReleased": return r("audit.reservationReleased", { amount: usdcExact(x.amount), vendor: label(x.vendor) });
    default: return null;
  }
}

export function TreasuryScreen() {
  const f = useF402();
  const { t, r, lang } = useI18n();
  const note = readNote(f, lang);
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
  const tr = snap?.treasury;
  const cashShare = shareBps(cash, total);
  const cashTarget = tr?.floatTarget ?? 0n;
  const coverage = tr?.vaultCoverageBps ?? null;
  const coverageTone = coverage === null ? undefined
    : coverage >= MIN_VAULT_COVERAGE_BPS ? "good"
    : coverage >= 10_000n ? "warn" : "bad";
  const coverageStatus = coverageTone === "good" ? t("tre.covered")
    : coverageTone === "warn" ? t("tre.coverageLow")
    : coverageTone === "bad" ? t("tre.undercovered") : t("tre.coverageUnknown");

  return (
    <main className={c("view")} data-screen="treasury" aria-labelledby="t-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="t-h">{t("tre.h1")}</h1>
          <p>{t("tre.sub", { company: COMPANY })}</p>
        </div>
        <Link className={c("btn", "btn-ink")} href="/panel/passkey"><KeyIcon />{t("tre.editRules")}</Link>
      </div>

      <div className={c("tg")}>
        <section className={c("pn", "t-coll")} data-beat-key="treasury-money" aria-labelledby="t-bal">
          <div className={c("pn-h")}><h2 id="t-bal">{t("tre.collateral")}</h2>{tr ? <span className={c("k")}>Float402Treasury <Addr value={tr.address} live={f.live} /></span> : null}</div>
          {!tr ? <Empty title={note ?? t("common.notDeployed")}>{!isDeployed ? t("tre.noAddress") : null}</Empty> : (
            <>
              <div className={c("collateral-summary")}>
                <div>
                  <p className={c("overview-label")}>{t("tre.totalCollateral")}</p>
                  <p className={c("hero-n")}><Roll text={usdc(mock ? total : tr.totalValue)} /><span className={c("unit")}>USDC</span></p>
                </div>
                <span className={c("coverage-pill")} data-tone={coverageTone}>
                  <i className={c("status-dot")} aria-hidden="true" />{coverageStatus}
                </span>
              </div>
              <p className={c("collateral-note")}>{t("tre.keepsEarning")}</p>
              <div className={c("split-wrap")}>
                <div className={c("split")} aria-hidden="true">
                  {vault > 0n ? <div className={c("seg-vault")} /> : null}
                  {cash > 0n ? <div className={c("seg-cash")} style={{ flexBasis: `${Number(cashShare) / 100}%` }} /> : null}
                </div>
                {mock ? <span className={c("mover")} style={{ opacity: phase === 1 || phase === 2 ? 1 : 0, right: phase >= 2 ? "55%" : "2%" }}>{usdc(mock.sweep.amount)}</span> : null}
              </div>
              <dl className={c("collateral-legend")}>
                <div>
                  <dt><i className={c("legend-dot", "seg-vault")} aria-hidden="true" />{t("tre.inVault")}</dt>
                  <dd><b><Roll text={usdc(vault)} /></b><span>{pct(shareBps(vault, total))}</span></dd>
                </div>
                <div>
                  <dt><i className={c("legend-dot", "seg-cash")} aria-hidden="true" />{t("tre.cashDrawer")}</dt>
                  <dd><b><Roll text={usdc(cash)} /></b><span>{pct(cashShare)}</span></dd>
                  <dd className={c("cash-target")}>
                    <span>{t("tre.cashTarget", { target: usdc(cashTarget) })}</span>
                    <progress className={c("overview-progress")} max={10_000}
                      value={Math.min(10_000, Number(shareBps(cash, cashTarget)))}
                      aria-label={t("tre.cashTargetLabel")}
                      aria-valuetext={t("tre.cashTargetProgress", { cash: usdc(cash), target: usdc(cashTarget) })} />
                  </dd>
                </div>
              </dl>
              <dl className={c("collateral-status")}>
                <StatusTile label={t("tre.reservedReceivables")}>{usdc(tr.encumbered)} <small>USDC</small></StatusTile>
                <StatusTile label={t("tre.vaultCoverage")} tone={coverageTone}>
                  {coverage === null ? t("tre.na") : coverage === MAX ? t("tre.cashCovers") : pct(coverage)}
                  {tr.rebalanceNeeded ? <small className={c("coverage-detail")}>{r("tre.rebalanceDue", { v: usdc(tr.rebalanceNeeded) })}</small> : null}
                </StatusTile>
                <StatusTile label={t("tre.priceGate")} tone={tr.paymentsPaused ? "warn" : tr.gateOk ? "good" : "bad"}>
                  {tr.paymentsPaused ? t("tre.paused") : tr.gateOk ? t("tre.priceHealthy") : t("tre.priceFailing")}
                </StatusTile>
                <StatusTile label={t("tre.l1cp")} tone={tr.controlPlane ? "good" : undefined}>
                  {tr.controlPlane ? <Addr value={tr.controlPlane} live={f.live} /> : t("tre.na")}
                </StatusTile>
              </dl>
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
            <ul className={c("cardlist")}>
              {snap.agents.slice(0, 3).map((a) => {
                const st = agentState(a);
                return (
                  <li key={a.address} className={c("crow")}>
                    <div className={c("virtual-card")} data-state={st}>
                      <div className={c("virtual-card-line")}><Mark /><span>{COMPANY}</span></div>
                      <div className={c("virtual-card-line")}>
                        <span className={c("virtual-chip")} aria-hidden="true" />
                        <span className={c("card-status")}>
                          {st === "braked" ? <BrakeIcon /> : <i aria-hidden="true" />}
                          {t(`stat.${st}`)}
                        </span>
                      </div>
                      <div className={c("virtual-card-id")}>
                        <h3>{entityLabel(a.label, t)}</h3>
                        <span className={c("mono")} title={a.address}>{shortAddress(a.address)}</span>
                      </div>
                    </div>
                    <div className={c("agent-budget")}>
                      <p className={c("overview-label")}>{t("tre.availableToday")}</p>
                      <p className={c("budget-amount")}><b>{usdc(a.dailyAvailable)}</b> <span>USDC</span></p>
                      <BudgetUse period="daily" agent={entityLabel(a.label, t)} available={a.dailyAvailable} limit={a.dailyLimit} braked={st === "braked"} />
                      <BudgetUse period="hourly" agent={entityLabel(a.label, t)} available={a.hourlyAvailable} limit={a.hourlyLimit} braked={st === "braked"} />
                      <span className={c("vendor-chip")}>{vendorLine(a, snap.vendors, t)}</span>
                      {st === "braked" ? <span className={c("causeNote")}>{brakeCauseText(a.brakeCause, t)}</span> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
