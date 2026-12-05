"use client";

import { useState } from "react";
import { usdSig } from "@/lib/float402/cost";
import { advise } from "@/lib/float402/settlement";
import { useI18n } from "./i18n";
import { c } from "./ui";

const PRESETS = [
  { key: "cost.adv.low", calls: "10" },
  { key: "cost.adv.mid", calls: "1000" },
  { key: "cost.adv.high", calls: "100000" },
] as const;

const num = (s: string) => Number(s.trim().replace(",", "."));
const usd = (v: number) => `$${usdSig(BigInt(Math.round(v * 1e8)))}`;
const amount = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: v >= 1 ? 2 : 4 });

export function SettlementAdvisor() {
  const { t } = useI18n();
  const [calls, setCalls] = useState("1000");
  const [price, setPrice] = useState("0.005");
  const [hours, setHours] = useState("24");
  const a = advise({ callsPerDay: num(calls), price: num(price), hours: num(hours) });
  const dur = (min: number) => min >= 60 ? t("cost.adv.hoursVal", { n: Number((min / 60).toFixed(1)) }) : t("cost.adv.minutes", { n: Math.round(min) });
  const err = !a.ok ? ({ calls: "cost.adv.errCalls", price: "cost.adv.errPrice", hours: "cost.adv.errHours" } as const)[a.error] : null;

  return (
    <section className={c("adv")} aria-labelledby="adv-h">
      <h2 id="adv-h">{t("cost.adv.title")}</h2>
      <p className={c("cost-sub")}>{t("cost.adv.sub")}</p>
      <div className={c("adv-presets")} role="group" aria-label={t("cost.adv.presets")}>
        {PRESETS.map((p) => (
          <button key={p.key} type="button" className={c("btn", "btn-line", "btn-sm")} onClick={() => { setCalls(p.calls); setPrice("0.005"); setHours("24"); }}>
            {t(p.key)} · {Number(p.calls).toLocaleString("en-US")}
          </button>
        ))}
      </div>
      <div className={c("calc")}>
        <label>{t("cost.adv.callsPerDay")}<input inputMode="decimal" value={calls} onChange={(e) => setCalls(e.target.value)} /></label>
        <label>{t("cost.adv.price")}<input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <label>{t("cost.adv.hours")}<input inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} /></label>
      </div>
      {a.ok ? (
        <>
          <dl className={c("adv-out")}>
            <div><dt>{t("cost.adv.hourly")}</dt><dd>{t("cost.adv.usdc", { v: amount(a.hourlyLimit) })}</dd></div>
            <div><dt>{t("cost.adv.cap")}</dt><dd>{t("cost.adv.usdc", { v: amount(a.receiptCap) })}</dd></div>
            <div><dt>{t("cost.adv.interval")}</dt><dd>{t("cost.adv.intervalVal", { n: a.batch.toLocaleString("en-US"), x: dur(a.intervalMin) })}</dd></div>
            <div><dt>{t("cost.adv.perCall")}</dt><dd>{usd(a.costPerCall)}</dd></div>
          </dl>
          {a.costTargetMet ? null : <p className={c("calc-note")}>{t("cost.adv.costMissed")}</p>}
          <p className={c("calc-note")}>{t("cost.adv.brake", { x: dur(a.intervalMin) })}</p>
        </>
      ) : (
        <p className={c("calc-note")} role="alert">{err ? t(err) : null}</p>
      )}
      <p className={c("calc-note")}>{t("cost.adv.foot")}</p>
    </section>
  );
}
