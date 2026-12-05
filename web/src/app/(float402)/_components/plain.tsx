"use client";

// F-33: "Float402 in 30 seconds", a plain-language intro right under the hero for readers with no crypto background:
// three everyday pictures (spend, earn, get paid early), who it is for, a closed glossary and the testnet note.
// Every sentence restates a fact from README.md (sections 1, 6, 13); nothing here is read from chain or invented.
// Styles live in plain.module.css on top of the tokens of float402.module.css (.root); the section frame reuses .sec.
import type { ReactNode } from "react";
import type { TKey } from "@/lib/i18n";
import { useI18n } from "./i18n";
import { c } from "./ui";
import p from "./plain.module.css";

const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

/** a card with a limit line */
function CardIcon() {
  return <svg {...svg}><rect x="2.5" y="5" width="19" height="14" rx="2.5" /><path d="M2.5 9.5h19M6 15h4" /></svg>;
}
/** money that keeps growing */
function GrowIcon() {
  return <svg {...svg}><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></svg>;
}
/** a clock turned back: paid before the due date */
function EarlyIcon() {
  return <svg {...svg}><path d="M4 12a8 8 0 1 0 2.35-5.65" /><path d="M4 4.5v4h4" /><path d="M12 8v4l2.8 1.8" /></svg>;
}
function InfoIcon() {
  return <svg {...svg}><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.6v.1" /></svg>;
}

const STEPS: { icon: () => ReactNode; tag: TKey; head: TKey; body: TKey }[] = [
  { icon: CardIcon, tag: "plain.s1Tag", head: "plain.s1Head", body: "plain.s1Body" },
  { icon: GrowIcon, tag: "plain.s2Tag", head: "plain.s2Head", body: "plain.s2Body" },
  { icon: EarlyIcon, tag: "plain.s3Tag", head: "plain.s3Head", body: "plain.s3Body" },
];
const FOR: TKey[] = ["plain.for1", "plain.for2", "plain.for3"];
const TERMS: [TKey, TKey][] = [
  ["plain.g1Term", "plain.g1"],
  ["plain.g2Term", "plain.g2"],
  ["plain.g3Term", "plain.g3"],
  ["plain.g4Term", "plain.g4"],
  ["plain.g5Term", "plain.g5"],
  ["plain.g6Term", "plain.g6"],
  ["plain.g7Term", "plain.g7"],
  ["plain.g8Term", "plain.g8"],
  ["plain.g9Term", "plain.g9"],
];

export function Plain() {
  const { t, r } = useI18n();
  return (
    <section id="intro" className={`${c("sec")} ${p.plain}`} aria-labelledby="plain-title">
      <div className={c("sec-head")}>
        <p className={c("kicker")}>{t("plain.kicker")}</p>
        <h2 id="plain-title" className={c("sec-title")}>{t("plain.title")}</h2>
        <p className={c("sec-lede")}>{t("plain.lede")}</p>
      </div>

      <ol className={p.steps} aria-label={t("plain.steps")}>
        {STEPS.map((s, i) => (
          <li key={s.tag} className={p.step}>
            <div className={p.top}>
              <span className={p.ic}><s.icon /></span>
              <span className={p.no} aria-hidden="true">0{i + 1}</span>
            </div>
            <p className={p.tag}>{t(s.tag)}</p>
            <h3 className={p.head}>{t(s.head)}</h3>
            <p className={p.body}>{t(s.body)}</p>
          </li>
        ))}
      </ol>

      <div className={p.for}>
        <h3 className={p.forTitle}>{t("plain.forTitle")}</h3>
        <ul>
          {FOR.map((k) => <li key={k}>{r(k)}</li>)}
        </ul>
      </div>

      <details className={p.gloss}>
        <summary>
          <span className={p.glossTitle}>{t("plain.glossTitle")}</span>
          <span className={p.glossHint}>{t("plain.glossHint", { n: TERMS.length })}</span>
          <i className={p.chev} aria-hidden="true" />
        </summary>
        <dl className={p.terms}>
          {TERMS.map(([term, def]) => (
            <div key={term}><dt>{t(term)}</dt><dd>{t(def)}</dd></div>
          ))}
        </dl>
      </details>

      <p className={p.note}><InfoIcon />{t("plain.note")}</p>
    </section>
  );
}
