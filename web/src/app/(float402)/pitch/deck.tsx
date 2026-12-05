"use client";

// F-39: the /pitch deck. Eleven 16:9 slides (<section id="s1"> … "s11">), each exactly one viewport on desktop; the document
// itself scrolls (scroll-snap on <html>), so the video recorder's window.scrollTo / scrollIntoView and /pitch#s6 land on a
// slide. ←/→, PageUp/PageDown and Space move one slide. Print: one slide per 1280x720 page. Every figure comes from
// lib/float402/pitch.ts (cost.ts, deployment.json, competitors.ts, contract constants, README measurements).
import { Fragment, useEffect, type ReactNode } from "react";
import deployment from "@/lib/float402/deployment.json";
import { DECK_PATH, PITCH_SLIDES, SITE_HOST, deckDate, pitchFigures, type SlideId } from "@/lib/float402/pitch";
import { REPO_URL } from "@/lib/float402/site";
import { dateLocale } from "@/lib/i18n";
import { useI18n } from "../_components/i18n";
import { Quadrant } from "../_components/positioning";
import { Mark } from "../_components/ui";
import p from "./pitch.module.css";

const F = pitchFigures(deployment);
const TOTAL = PITCH_SLIDES.length;
const REPO_HOST = REPO_URL.replace(/^https?:\/\//, "");
const SITE_URL = `https://${SITE_HOST}`;

/** Document-level rules a CSS module cannot hold (html, @page). Only present while /pitch is mounted. */
const GLOBAL = "html{scroll-snap-type:y mandatory;scrollbar-width:none}html::-webkit-scrollbar{display:none}"
  + "@media (max-width:700px){html{scroll-snap-type:none}}"
  + "@page{size:1280px 720px;margin:0}@media print{html{scroll-snap-type:none}body{background:none}}";

function cx(...names: (string | false | undefined)[]): string {
  return names.filter(Boolean).map((n) => p[n as string] ?? n).join(" ");
}

function Slide({ id, dark, children, label }: { id: SlideId; dark?: boolean; children: ReactNode; label: string }) {
  const n = PITCH_SLIDES.indexOf(id) + 1;
  return (
    <section id={id} className={cx("slide", dark && "dark")} aria-label={label} data-slide={n}>
      <div className={cx("frame")}>
        {children}
        <footer className={cx("mark")} aria-hidden="true">
          <span><Mark className={p.markIc} />{SITE_HOST}</span>
          <span>{n} / {TOTAL}</span>
        </footer>
      </div>
    </section>
  );
}

function Kicker({ children }: { children: ReactNode }) {
  return <p className={cx("kicker")}>{children}</p>;
}

function Node({ name, sub, tone }: { name: string; sub?: string; tone?: "ink" | "lime" }) {
  return (
    <span className={cx("node", tone)}>
      <b>{name}</b>
      {sub ? <small>{sub}</small> : null}
    </span>
  );
}

const Arrow = ({ label }: { label?: string }) => (
  <span className={cx("arrow")} aria-hidden="true">{label ? <small>{label}</small> : null}<i>→</i></span>
);

export function Deck() {
  const { t, r, lang } = useI18n();
  const locale = dateLocale(lang);
  const tagline = (
    <p className={cx("coverSub")}>
      <span>{t("pitch.tagline1")}</span>
      <span className={cx("earn")}>{t("pitch.tagline2")}</span>
    </p>
  );

  useEffect(() => {
    const ids = PITCH_SLIDES as readonly string[];
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const fwd = e.key === "ArrowRight" || e.key === "PageDown" || (e.key === " " && !e.shiftKey);
      const back = e.key === "ArrowLeft" || e.key === "PageUp" || (e.key === " " && e.shiftKey);
      if (!fwd && !back) return;
      const els = ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => !!el);
      if (!els.length) return;
      e.preventDefault();
      // the current slide: the last one whose top is at or above the middle of the viewport
      let cur = 0;
      els.forEach((el, i) => { if (el.getBoundingClientRect().top <= window.innerHeight / 2) cur = i; });
      const next = Math.min(els.length - 1, Math.max(0, cur + (fwd ? 1 : -1)));
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      els[next].scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <main className={cx("deck")} aria-label={t("pitch.label", { n: TOTAL })} lang={lang}>
      <style>{GLOBAL}</style>

      {/* s1 cover */}
      <Slide id="s1" dark label="Float402">
        <Kicker>{t("pitch.s1.kicker")}</Kicker>
        <div className={cx("coverMain")}>
          <h1 className={cx("brandTitle")}><Mark className={p.brandIc} />Float402</h1>
          {tagline}
          <p className={cx("coverLine")}>{t("pitch.s1.line")}</p>
        </div>
        <p className={cx("coverFoot")}>{t("pitch.s1.foot", { date: deckDate(F.eventDate, locale) })}</p>
      </Slide>

      {/* s2 problem */}
      <Slide id="s2" label={t("pitch.s2.kicker")}>
        <Kicker>{t("pitch.s2.kicker")}</Kicker>
        <h2 className={cx("h")}>{t("pitch.s2.h")}</h2>
        <div className={cx("cards3")}>
          {(["1", "2", "3"] as const).map((k) => (
            <div key={k} className={cx("card")}>
              <h3>{t(`pitch.s2.c${k}h`)}</h3>
              <p>{t(`pitch.s2.c${k}p`)}</p>
            </div>
          ))}
        </div>
      </Slide>

      {/* s3 solution */}
      <Slide id="s3" label={t("pitch.s3.kicker")}>
        <Kicker>{t("pitch.s3.kicker")}</Kicker>
        <h2 className={cx("h")}>{t("pitch.s3.h")}</h2>
        <ol className={cx("steps")}>
          {(["1", "2", "3", "4"] as const).map((k) => (
            <li key={k}>
              <span className={cx("num")}>{k}</span>
              <h3>{t(`pitch.s3.n${k}h`)}</h3>
              <p>{k === "4" ? t("pitch.s3.n4p", { usd: F.perRedeem }) : t(`pitch.s3.n${k}p`)}</p>
            </li>
          ))}
        </ol>
        <p className={cx("band")}>{t("pitch.s3.foot", { yield: F.fujiYieldPct })}</p>
      </Slide>

      {/* s4 before / after */}
      <Slide id="s4" label={t("pitch.s4.kicker")}>
        <Kicker>{t("pitch.s4.kicker")}</Kicker>
        <h2 className={cx("h")}>{t("pitch.s4.h")}</h2>
        <div className={cx("ba")} role="table">
          <div className={cx("baRow", "baHead")} role="row">
            <span role="columnheader" />
            <span role="columnheader">{t("pitch.s4.today")}</span>
            <span role="columnheader"><Mark className={p.inlineIc} />{t("pitch.s4.with")}</span>
          </div>
          {(["1", "2", "3", "4", "5"] as const).map((k) => (
            <div key={k} className={cx("baRow")} role="row">
              <span role="rowheader">{t(`pitch.s4.r${k}`)}</span>
              <span role="cell" className={cx("before")}>{t(`pitch.s4.r${k}a`)}</span>
              <span role="cell" className={cx("after")}>
                {t(`pitch.s4.r${k}b`, { usd: F.perCallCeiling, calls: F.batchCalls, pct: F.coveragePct, yield: F.fujiYieldPct })}
              </span>
            </div>
          ))}
        </div>
      </Slide>

      {/* s5 why Avalanche */}
      <Slide id="s5" label={t("pitch.s5.kicker")}>
        <Kicker>{t("pitch.s5.kicker")}</Kicker>
        <div className={cx("split")}>
          <div>
            <h2 className={cx("h")}>{t("pitch.s5.h")}</h2>
            <ul className={cx("ticks")}>
              <li>{t("pitch.s5.p1", { gas: F.p256Gas, sol: F.solidityGas })}</li>
              <li>{t("pitch.s5.p2", { usd: F.perRedeem })}</li>
              <li>{t("pitch.s5.p3", { name: F.l1Name, id: F.l1ChainId })}</li>
            </ul>
          </div>
          <div className={cx("proof")}>
            <h3>{t("pitch.s5.proof")}</h3>
            <dl>
              <dt>{t("pitch.s5.network")}</dt><dd>Avalanche Fuji · {F.fujiChainId}</dd>
              <dt>{t("pitch.s5.treasury")}</dt><dd><a href={F.treasuryUrl}><code>{F.treasury}</code></a> <span className={cx("ok")}>{t("pitch.s5.verified")}</span></dd>
              <dt>{t("pitch.s5.integrations")}</dt><dd>{t("pitch.s5.intVal")}</dd>
              <dt>{t("pitch.s5.ownL1")}</dt><dd>{F.l1ChainId} · {F.l1Order ? r("pitch.s5.order", { tx: <code>{F.l1Order}</code> }) : null}</dd>
            </dl>
          </div>
        </div>
        <p className={cx("note")}>{t("pitch.s5.honest")}</p>
      </Slide>

      {/* s6 architecture */}
      <Slide id="s6" label={t("pitch.s6.kicker")}>
        <Kicker>{t("pitch.s6.kicker")}</Kicker>
        <h2 className={cx("h", "hOne")}>{t("pitch.s6.h")}</h2>
        <div className={cx("arch")}>
          <div className={cx("lane", "off")}>
            <span className={cx("laneName")}>{t("pitch.s6.off")}</span>
            <div className={cx("laneBody")}>
              <div className={cx("flowRow")}>
                <Node name={t("pitch.s6.agent")} />
                <Arrow />
                <Node name={t("pitch.s6.proxy")} />
                <Arrow />
                <Node name={t("pitch.s6.api")} sub={t("pitch.s6.apiSub")} />
                <span className={cx("gap")} />
                <Node name={t("pitch.s6.keeper")} />
                <Node name={t("pitch.s6.web")} sub={t("pitch.s6.webSub")} />
              </div>
            </div>
          </div>
          <div className={cx("lane", "chain")}>
            <span className={cx("laneName")}>{t("pitch.s6.cchain").split(/ (?=C-Chain)/).map((w) => <span key={w}>{w}</span>)}</span>
            <div className={cx("laneBody")}>
              <div className={cx("flowRow")}>
                <Node name="PasskeyApprover" sub={t("pitch.s6.approverSub")} />
                <Arrow />
                <Node name="Float402Treasury" sub={t("pitch.s6.treasurySub", { pct: F.coveragePct })} tone="ink" />
                <Arrow />
                <Node name="Receivables" sub="ERC-721" />
                <Arrow />
                <Node name="ReceivablePool" sub={t("pitch.s6.poolSub")} />
              </div>
              <div className={cx("flowRow", "side")}>
                <Node name="ProofVault" sub={t("pitch.s6.vaultSub")} tone="lime" />
                <Node name="Chainlink" sub={t("pitch.s6.chainlinkSub")} />
                <Node name="ERC-8004" sub={t("pitch.s6.ercSub")} />
              </div>
            </div>
          </div>
          <div className={cx("lane", "l1")}>
            <span className={cx("laneName")}>{t("pitch.s6.l1", { id: F.l1ChainId })}</span>
            <div className={cx("laneBody")}>
              <div className={cx("flowRow")}>
                <Node name={F.l1Name} sub="PasskeyPolicyGovernor" />
                <Arrow label={`${t("pitch.s6.orders")} · ICM`} />
                <Node name="Float402ControlReceiver" sub={t("pitch.s6.receiverSub")} />
              </div>
            </div>
          </div>
        </div>
        <div className={cx("risk")}>
          <p>
            {t("pitch.s6.risk")}<br />
            {t("pitch.s6.admin", { unbrake: F.unbrakeApprovals, critical: F.criticalApprovals, device: F.deviceApprovals })}
          </p>
          <p>
            <b>{t("pitch.s6.tests", { foundry: F.foundryTests, keeper: F.keeperTests, x402: F.x402Tests })}</b><br />
            <b>{t("pitch.s6.otherTests", { web: F.webTests, relayer: F.relayerTests, high: F.slitherHigh })}</b>
          </p>
        </div>
      </Slide>

      {/* s7 business model */}
      <Slide id="s7" label={t("pitch.s7.kicker")}>
        <Kicker>{t("pitch.s7.kicker")}</Kicker>
        <h2 className={cx("h")}>{t("pitch.s7.h")}</h2>
        <div className={cx("biz")} role="table">
          <div className={cx("bizRow", "bizHead")} role="row">
            <span role="columnheader">{t("pitch.s7.who")}</span>
            <span role="columnheader">{t("pitch.s7.what")}</span>
            <span role="columnheader">{t("pitch.s7.much")}</span>
          </div>
          {(["1", "2", "3"] as const).map((k) => (
            <div key={k} className={cx("bizRow", k === "3" && "planned")} role="row">
              <span role="cell">{t(`pitch.s7.r${k}a`)}</span>
              <span role="cell">{t(`pitch.s7.r${k}b`)}</span>
              <span role="cell">
                {k === "1" ? t("pitch.s7.r1c", { pct: F.feePct, max: F.maxFeePct }) : k === "2" ? t("pitch.s7.r2c", { pct: F.sharePct, max: F.maxSharePct }) : t("pitch.s7.r3c")}
              </span>
            </div>
          ))}
        </div>
        <p className={cx("lines")}>{t("pitch.s7.users")}</p>
      </Slide>

      {/* s8 market */}
      <Slide id="s8" label={t("pitch.s8.kicker")}>
        <Kicker>{t("pitch.s8.kicker")}</Kicker>
        <h2 id="pitch-pos" className={cx("h", "hOne")}>{t("pitch.s8.h")}</h2>
        <p className={cx("swipe")} aria-hidden="true">{t("pos.swipe")} →</p>
        <div className={cx("chart")}>
          <Quadrant labelledBy="pitch-pos" plot="minmax(0,1fr)" />
        </div>
        <p className={cx("note", "noteTight")}>
          {t("pitch.s8.line", { date: deckDate(F.checked, locale), yield: F.fujiYieldPct })}
        </p>
      </Slide>

      {/* s9 team */}
      <Slide id="s9" label={t("pitch.s9.kicker")}>
        <Kicker>{t("pitch.s9.kicker")}</Kicker>
        <div className={cx("team")}>
          <h2 className={cx("person")}>Serdar Arif</h2>
          <p className={cx("role")}>{t("pitch.s9.role")}</p>
          <p className={cx("lead")}>{t("pitch.s9.p", { hours: F.weeklyHours })}</p>
        </div>
        <p className={cx("lines")}>{t("pitch.s9.after")}</p>
      </Slide>

      {/* s10 live demo */}
      <Slide id="s10" dark label={t("pitch.s10.kicker")}>
        <Kicker>{t("pitch.s10.kicker")}</Kicker>
        <h2 className={cx("h", "demoH")}>{t("pitch.s10.h")} <span className={cx("host")}>{SITE_HOST}</span></h2>
        <ol className={cx("demo")}>
          {(["1", "2", "3"] as const).map((k) => (
            <li key={k}>
              <span className={cx("num")}>{k}</span>
              <h3>{t(`pitch.s10.b${k}`)}</h3>
              <p>{t(`pitch.s10.b${k}s`)}</p>
            </li>
          ))}
        </ol>
        <p className={cx("note")}>
          {t("pitch.s10.real")}<br />
          {r("pitch.s10.boundless", {
            paid: F.boundlessPaid,
            vendor: F.boundlessVendor,
            fee: F.feePct,
            tx: <a href={F.boundlessUrl}>{F.boundlessTx}</a>,
          })}
        </p>
      </Slide>

      {/* s11 thank you */}
      <Slide id="s11" dark label={t("pitch.s11.kicker")}>
        <Kicker>{t("pitch.s11.kicker")}</Kicker>
        <div className={cx("coverMain")}>
          <h2 className={cx("brandTitle", "brandSm")}><Mark className={p.brandIc} />Float402</h2>
          {tagline}
        </div>
        <dl className={cx("links")}>
          {([
            ["pitch.s11.github", REPO_HOST, REPO_URL],
            ["pitch.s11.demo", SITE_HOST, SITE_URL],
            ["pitch.s11.deck", `${SITE_HOST}${DECK_PATH}`, `${SITE_URL}${DECK_PATH}?lang=${lang}`],
            ["pitch.s11.treasury", F.treasuryFull, F.treasuryUrl],
          ] as const).map(([k, v, href]) => (
            <Fragment key={k}><dt>{t(k)}</dt><dd><a href={href}>{v}</a></dd></Fragment>
          ))}
        </dl>
      </Slide>
    </main>
  );
}
