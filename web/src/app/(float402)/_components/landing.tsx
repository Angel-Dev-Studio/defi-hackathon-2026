"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MEASURED, redeemCostE8, usdSig } from "@/lib/float402/cost";
import type { Activity } from "@/lib/float402/events";
import { usdc } from "@/lib/float402/format";
import { COMPANY, REPO_URL, VIDEO_URL } from "@/lib/float402/site";
import { readNote, useF402 } from "./data";
import { LangToggle, useI18n } from "./i18n";
import { Engines } from "./flow";
import { Controls, Dev, End, Proof, WhyAvalanche } from "./home";
import { Plain } from "./plain";
import { Positioning } from "./positioning";
import { MockBadge } from "./shell";
import { c, Ext, Mark, Roll, utcTime } from "./ui";

const PER_REDEEM = redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8);
type Line = { id: string; time: bigint | null; label: string; amount: bigint };

function goIntro(e: React.MouseEvent<HTMLAnchorElement>) {
  const el = document.getElementById("intro");
  if (!el) return;
  e.preventDefault();
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  history.replaceState(null, "", "#intro");
}

export function Landing() {
  const f = useF402();
  const { t, r } = useI18n();
  const mock = f.mode === "mock" ? f.mock : null;
  const note = readNote(f);
  const snap = mock ? mock.snapshot() : f.snap.data;
  const agent = snap?.agents.find((a) => a.allowedVendors.length) ?? snap?.agents[0];
  const vendor = agent ? snap?.vendors.find((v) => agent.allowedVendors.includes(v.address)) : undefined;

  // mock: the receipt prints one line about every 2 s and the total rolls (TASARIM-v2 §5.1)
  const [tick, setTick] = useState<{ cum: bigint; no: number; lines: Line[]; fresh: string | null } | null>(null);
  useEffect(() => {
    if (!mock) return;
    const ch = mock.channel;
    let s = { cum: ch.startCumulative, no: ch.startNo, lines: ch.rows.slice(0, 7).map((r, i) => ({ id: `h${i}`, time: r.time, label: r.label, amount: r.amount })), fresh: null as string | null };
    setTick(s);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let i = 0;
    let sec = ch.rows[0].time + 2n;
    const id = setInterval(() => {
      const step = ch.landingSeq[i % ch.landingSeq.length];
      sec += 2n + BigInt(i % 2);
      i++;
      const line = { id: `t${i}`, time: sec, label: step.label, amount: step.amount };
      s = { cum: s.cum + step.amount, no: s.no + 1, lines: [line, ...s.lines].slice(0, 9), fresh: line.id };
      setTick(s);
    }, 2000);
    return () => clearInterval(id);
  }, [mock]);

  const redeems = (f.live ? f.activity.items : []).filter((x): x is Extract<Activity, { kind: "redeemed" }> => x.kind === "redeemed" && !!agent && x.agent === agent.address);
  const cum = tick ? tick.cum : redeems[0]?.cumulative ?? null;
  const lines: Line[] = tick ? tick.lines : redeems.slice(0, 8).map((x) => ({ id: x.id, time: x.time, label: t("land.redeem"), amount: x.amount }));
  const meta = tick ? `#${tick.no.toLocaleString("en-US")}` : redeems.length ? t("land.onChain") : note ?? "";
  // headline B on two lines, split at the sentence break ("Your agents spend." / "Your capital keeps earning.")
  const h1 = t("land.h1").split(/(?<=\.)\s+/);

  return (
    <div data-screen="landing">
      <div className={c("hero")} id="top">
        <header className={c("nav")}>
          <Link className={c("brand")} href="/" aria-label={t("land.home")}><Mark />Float402</Link>
          <nav className={c("nav-links")} aria-label={t("land.main")}>
            <a href="#engines">{t("home.navProduct")}</a>
            <a href="#flow">{t("home.navHow")}</a>
            <Link href="/panel/cost">{t("nav.cost")}</Link>
            <a href="#dev">{t("home.navDev")}</a>
            <Ext href={REPO_URL}>GitHub</Ext>
            {VIDEO_URL ? <Ext href={VIDEO_URL}>{t("land.video")}</Ext> : null}
            <LangToggle />
            <MockBadge />
            <Link className={c("btn", "btn-ink", "btn-sm")} href="/panel">{t("land.openPanelShort")}</Link>
          </nav>
        </header>

        <main className={c("hero-main")} data-beat-key="hero">
          <div>
            <p className={c("kicker")}>{t("land.kicker")}</p>
            <h1 className={c("display", "h1b")}>
              {h1.length === 2 ? <><span>{h1[0]}</span> <span><span className={c("earn")}>{h1[1]}</span></span></> : h1[0]}
            </h1>
            <p className={c("lede")}>{t("land.lede")}</p>
            <div className={c("cta")}>
              <Link className={c("btn", "btn-ink")} href="/panel">{t("land.openPanel")}</Link>
              <a className={c("btn", "btn-line")} href="#flow">{t("home.navHow")}</a>
              {VIDEO_URL ? <Ext className={c("btn", "btn-line")} href={VIDEO_URL}>{t("land.watch")}</Ext> : <Ext className={c("btn", "btn-line", "cta-code")} href={REPO_URL}>{t("land.code")}</Ext>}
            </div>
            <a className={c("intro-link")} href="#intro" onClick={goIntro}>{t("land.intro")} <span aria-hidden="true">↓</span></a>
          </div>

          <div className={c("stage")} aria-label={t("land.stageLabel", { company: COMPANY })}>
            <div className={c("card-obj")} aria-hidden="true">
              <div className={c("top")}><span><Mark />{COMPANY}</span></div>
              <span className={c("chipm")} />
              <div>
                <div className={c("name")}>{agent?.label ?? t("land.yourAgent")}</div>
                <div className={c("lim")}>
                  {agent ? <>{usdc(agent.dailyLimit)} USDC <span>{t("land.aDay")}</span><br />{usdc(agent.hourlyLimit)} USDC <span>{t("land.anHour")}</span></> : <span>{note ?? t("common.notDeployed")}</span>}
                </div>
              </div>
            </div>
            <span className={c("stamp", "hero-stamp")} aria-hidden="true"><span><b>402</b>{t("land.stamp")}</span></span>
            <div className={c("rcpt", "hero-rc")}>
              <div className={c("slot")} />
              <div className={c("paper")}>
                <div className={c("rc-route")}><span>{r("land.route", { agent: agent?.label ?? t("common.agent"), vendor: vendor?.label ?? t("common.vendor") })}</span></div>
                <div className={c("rc-label")}>{t("land.cumulative")}</div>
                <div className={c("rc-total")}>{cum !== null ? <Roll text={usdc(cum)} /> : <span className={c("dash")}>–</span>}<span className={c("unit")}>USDC</span></div>
                <div className={c("rc-meta")}><span>{meta}</span><span>{mock ? `sig ${mock.channel.sig}` : ""}</span></div>
                <hr className={c("rc-rule")} />
                <div className={c("rc-lines")}>
                  {lines.map((l) => (
                    <div key={l.id} className={c("rc-line", tick?.fresh === l.id && "fresh")}><span>{utcTime(l.time)}</span><span>{l.label}</span><span className={c("amt")}>+{usdc(l.amount)}</span></div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </main>

        <div className={c("slogan")}>
          <p>
            <Link href="/panel/payments">{t("land.s1")}</Link> <Link href="/panel/passkey">{t("land.s2")}</Link>{" "}
            <Link href="/panel/vendor">{t("land.s3")}</Link> <Link href="/panel/vendor">{t("land.s4")}</Link>
          </p>
          <div className={c("fact")}>
            <b>${usdSig(PER_REDEEM / 100n)}</b>{t("land.fact")}<br />{t("land.measured", { at: t("cost.measuredAt") })}
          </div>
        </div>
      </div>

      <Plain />
      <Proof />
      <Positioning />
      <Engines />
      <Controls />
      <WhyAvalanche />
      <Dev />
      <End />

      <footer className={c("foot")}>
        <p>{t("land.footer", { company: COMPANY })}</p>
        <nav aria-label={t("shell.links")}>
          <Ext className={c("btn", "btn-line", "btn-sm")} href={REPO_URL}>GitHub</Ext>
          <Link className={c("btn", "btn-line", "btn-sm")} href="/proofvault">ProofVault</Link>
          <Link className={c("btn", "btn-line", "btn-sm")} href="/l1">{t("shell.l1viewer")}</Link>
          <Link className={c("btn", "btn-ink", "btn-sm")} href="/panel">{t("land.openPanelShort")}</Link>
        </nav>
      </footer>
    </div>
  );
}
