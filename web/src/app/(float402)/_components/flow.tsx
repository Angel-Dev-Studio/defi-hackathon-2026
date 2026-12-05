"use client";

// F-24 "Three financial engines. One network." Earn / Spend / Finance (hazirlik/Float402_Rekabet_Tasarim_Degerlendirmesi.html,
// B) on top of ONE money-flow animation (Float402_Landing_Page_Tasarim.html §7): company -> treasury -> agent -> vendor, the
// yield loop under the treasury (it turns all the time: the capital keeps earning) and the early-pay branch under the vendor.
// CSS only (float402.module.css ".flow"); timing from lib/float402/landing.ts. The steps start lighting when the figure
// scrolls into view; prefers-reduced-motion: everything stands still and the text carries the flow. Amounts are live reads.
import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { configVendors } from "@/lib/float402/config";
import { usdc } from "@/lib/float402/format";
import { BRANCH_DELAY_MS, FLOW_STEPS, flowTiming, type FlowStep } from "@/lib/float402/landing";
import { COMPANY } from "@/lib/float402/site";
import { useF402 } from "./data";
import { useT } from "./i18n";
import { c } from "./ui";

type K = Parameters<ReturnType<typeof useT>>[0];
const TEXT: Record<FlowStep, { title: K; sub: K }> = {
  company: { title: "home.fCompany", sub: "home.fCompanySub" },
  treasury: { title: "home.fTreasury", sub: "home.fTreasurySub" },
  agent: { title: "home.fAgent", sub: "home.fAgentSub" },
  vendor: { title: "home.fVendor", sub: "home.fVendorSub" },
};

const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
function Icon({ step }: { step: FlowStep }) {
  if (step === "company") return <svg {...svg}><path d="M4 20V6l6-2v16M10 9h8a2 2 0 0 1 2 2v9M4 20h16M14 13h2M14 16h2M6.5 9h1M6.5 13h1" /></svg>;
  if (step === "treasury") return <svg {...svg}><path d="M3 10h18L12 3 3 10zM3 21h18M5 12v7m5-7v7m4-7v7m5-7v7" /></svg>;
  if (step === "agent") return <svg {...svg}><rect x="2" y="5" width="20" height="14" rx="3" /><path d="M2 10h20M5 15h4" /></svg>;
  return <svg {...svg}><path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" /><path d="M9 8h6M9 11.5h6M9 15h3.5" /></svg>;
}
const ENGINE_ICON: ReactNode[] = [
  <svg key="e" {...svg}><path d="M3 10h18L12 3 3 10zM3 21h18M5 12v7m5-7v7m4-7v7m5-7v7" /></svg>,
  <svg key="s" {...svg}><rect x="2" y="5" width="20" height="14" rx="3" /><path d="M2 10h20M5 15h4" /></svg>,
  <svg key="f" {...svg}><ellipse cx="9" cy="6" rx="6" ry="3" /><path d="M3 6v8c0 2 3 3 6 3m-6-7c0 2 3 3 6 3" /><ellipse cx="16" cy="15" rx="5" ry="3" /><path d="M11 15v4c0 4 10 4 10 0v-4" /></svg>,
];

const ENGINES = [
  { n: "home.eng1Name", h: "home.eng1Head", b: "home.eng1Body", l: "home.eng1Link", href: "/panel" },
  { n: "home.eng2Name", h: "home.eng2Head", b: "home.eng2Body", l: "home.eng2Link", href: "/panel/payments" },
  { n: "home.eng3Name", h: "home.eng3Head", b: "home.eng3Body", l: "home.eng3Link", href: "/panel/vendor" },
] as const;

const vars = (v: Record<string, string>) => v as CSSProperties;

export function Engines() {
  const t = useT();
  const f = useF402();
  const snap = f.mode === "mock" && f.mock ? f.mock.snapshot() : f.snap.data;
  const agent = snap?.agents.find((a) => a.allowedVendors.length) ?? snap?.agents[0];
  const price = configVendors.find((v) => v.pricePerCall !== null)?.pricePerCall ?? null;
  const live: Record<FlowStep, string | null> = {
    company: t("home.fvCompany", { company: COMPANY }),
    treasury: snap ? t("home.fvTreasury", { v: usdc(snap.treasury.totalValue) }) : null,
    agent: agent ? t("home.fvAgent", { v: usdc(agent.dailyLimit) }) : null,
    vendor: price !== null ? t("home.fvVendor", { v: usdc(price) }) : null,
  };

  // the steps start when the figure is on screen (scroll-triggered), then loop
  const fig = useRef<HTMLElement>(null);
  const [play, setPlay] = useState(false);
  useEffect(() => {
    const el = fig.current;
    if (!el || typeof IntersectionObserver === "undefined") { setPlay(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setPlay(true); io.disconnect(); } }, { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <section id="engines" className={c("sec", "sec-eng")} aria-labelledby="eng-title">
      <div className={c("sec-head")}>
        <p className={c("kicker")}>{t("home.navProduct")}</p>
        <h2 id="eng-title" className={c("sec-title")}>{t("home.engTitle")}</h2>
        <p className={c("sec-lede")}>{t("home.flowLede")}</p>
      </div>

      <ol className={c("engines")}>
        {ENGINES.map((e, i) => (
          <li key={e.n} className={c("eng")}>
            <span className={c("eng-top")}><span className={c("eng-i")}>0{i + 1}</span>{ENGINE_ICON[i]}</span>
            <h3>{t(e.n)}</h3>
            <p className={c("eng-h")}>{t(e.h)}</p>
            <p>{t(e.b)}</p>
            <Link className={c("tlink")} href={e.href}>{t(e.l)} →</Link>
          </li>
        ))}
      </ol>

      <figure id="flow" ref={fig} className={c("flow-card", play && "play")} aria-labelledby="flow-title">
        <h3 id="flow-title" className={c("flow-h")}>{t("home.flowTitle")}</h3>
        <ol className={c("mflow")}>
          {FLOW_STEPS.map((step, i) => {
            const { litDelayMs, linkDelayMs } = flowTiming(i);
            return (
              <li key={step} className={c("fl-step")} data-step={step} style={vars({ "--lit-delay": `${litDelayMs}ms`, "--link-delay": `${linkDelayMs ?? 0}ms` })}>
                <div className={c("fl-node")}>
                  <span className={c("fl-ic")}><Icon step={step} /></span>
                  <span className={c("fl-tx")}>
                    <b>{t(TEXT[step].title)}</b><span>{t(TEXT[step].sub)}</span>
                    {live[step] ? <span className={c("fl-v")}>{live[step]}</span> : null}
                  </span>
                </div>
                {step === "treasury" ? (
                  <div className={c("fl-branch", "fl-yield")}>
                    <svg className={c("fl-ring")} viewBox="0 0 32 32" aria-hidden="true">
                      <circle cx="16" cy="16" r="11" fill="none" stroke="currentColor" strokeWidth="3" strokeDasharray="52 17" strokeLinecap="round" />
                      <path d="M24.5 4.5l1.6 6.1-6.1-1.2" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span className={c("fl-tx")}>
                      <b>{t("home.fYield")}</b><span>{t("home.fYieldSub")}</span>
                      {snap ? <span className={c("fl-v")}>{t("home.fvVault", { v: usdc(snap.treasury.vaultAssets) })}</span> : null}
                    </span>
                  </div>
                ) : null}
                {step === "vendor" ? (
                  <div className={c("fl-branch", "fl-pool")} style={vars({ "--lit-delay": `${BRANCH_DELAY_MS}ms` })}>
                    <span className={c("fl-pool-ic")} aria-hidden="true">↳</span>
                    <span className={c("fl-tx")}>
                      <b>{t("home.fPool")}</b><span>{t("home.fPoolSub")}</span>
                      {snap?.pool ? <span className={c("fl-v")}>{t("home.fvPool", { v: usdc(snap.pool.totalAssets) })}</span> : null}
                    </span>
                  </div>
                ) : null}
                {linkDelayMs !== null ? <span className={c("fl-link")} aria-hidden="true"><i /></span> : null}
              </li>
            );
          })}
        </ol>
        <div className={c("flow-bar")}>
          <span>{t("home.flowBar")}</span>
          <span className={c("flow-pulse")}><i aria-hidden="true" />{t("home.flowPulse")}</span>
        </div>
        <figcaption className={c("flow-note")}>{t("home.flowNote")}</figcaption>
      </figure>
    </section>
  );
}
