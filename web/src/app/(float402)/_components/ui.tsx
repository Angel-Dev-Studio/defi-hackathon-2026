"use client";

import type { ReactNode } from "react";
import { shortAddress } from "@/lib/format";
import { explorerAddress, explorerTx } from "@/lib/float402/config";
import { usdc } from "@/lib/float402/format";
import { dateLocale, formatDueTime, type Lang } from "@/lib/i18n";
import { useT } from "./i18n";
import s from "../float402.module.css";

/** Module class names: c("pn", cond && "braked") -> hashed classes. Unknown names pass through. */
export function c(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).map((n) => s[n as string] ?? n).join(" ");
}

const DIGITS = "0123456789".split("");

/** Rolling digits (TASARIM-v2 .roll): each digit is a strip that slides to its value; no tabular-nums. */
export function Roll({ text, className }: { text: string; className?: string }) {
  return (
    <span className={c("roll", className)}>
      <span className={c("vhOnly")}>{text}</span>
      {[...text].map((ch, i) => (/\d/.test(ch)
        ? (
          <span key={i} className={c("dg")} aria-hidden="true">
            <span className={c("rs")} style={{ transform: `translateY(${-Number(ch) * 1.08}em)` }}>
              {DIGITS.map((d) => <span key={d}>{d}</span>)}
            </span>
          </span>
        )
        : <span key={i} className={c("ch")} aria-hidden="true">{ch}</span>))}
    </span>
  );
}

export const money = (v: bigint) => usdc(v);

/** Short address; links to the explorer only for real (live) addresses. */
export function Addr({ value, live, label }: { value: string; live: boolean; label?: string }) {
  const href = live ? explorerAddress(value) : null;
  const text = <span className={c("mono")}>{label ?? shortAddress(value)}</span>;
  return href ? <a className={c("xl")} href={href} target="_blank" rel="noopener noreferrer" title={value}>{text} ↗</a> : text;
}

/** Short tx hash; live: explorer link; mock: "not sent". */
export function Tx({ hash, live, prefix = "tx " }: { hash: string; live: boolean; prefix?: string }) {
  const t = useT();
  const href = live ? explorerTx(hash) : null;
  const text = <span className={c("mono")}>{prefix}{shortAddress(hash)}</span>;
  if (!live) return <span title={t("ui.mockNotSent")}>{text}</span>;
  return href ? <a className={c("xl")} href={href} target="_blank" rel="noopener noreferrer" title={hash}>{text} ↗</a> : text;
}

export function Ext({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return <a className={className} href={href} target="_blank" rel="noopener noreferrer">{children} ↗</a>;
}

export function Stat({ kind }: { kind: "active" | "idle" | "braked" | "off" }) {
  const t = useT();
  const text = t(`stat.${kind}`);
  return <span className={c("stat", kind === "idle" || kind === "off" ? "idle" : null, kind === "braked" && "braked")}>{text}</span>;
}

/** Progress meter with the progressbar role (value printed by the caller too). */
export function Meter({ used, limit, label, tone, className }: { used: bigint; limit: bigint; label: string; tone?: "warn" | "bad"; className?: string }) {
  const t = useT();
  const width = limit === 0n ? 0 : Math.min(100, Number((used * 10_000n) / limit) / 100);
  return (
    <div className={c("meter", tone, className)} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={Number(usdc(limit).replace(/,/g, ""))}
      aria-valuenow={Number(usdc(used).replace(/,/g, ""))} aria-valuetext={t("ui.meterText", { used: usdc(used), limit: usdc(limit) })}>
      <i style={{ width: `${width}%` }} />
    </div>
  );
}

export function utcTime(t: bigint | null, seconds = true): string {
  if (t === null) return "··:··";
  const d = new Date(Number(t) * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}${seconds ? `:${p(d.getUTCSeconds())}` : ""}`;
}

export function utcDate(t: bigint, lang: Lang = "en"): string {
  return new Date(Number(t) * 1000).toLocaleDateString(dateLocale(lang), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "07:09 UTC, 5 Dec" / "5 Ara, 07:09 UTC": a due date with its time (the demo term day is 60 s, so the date alone hides the minute). */
export function utcDateTime(t: bigint, lang: Lang = "en"): string {
  return formatDueTime(t, lang);
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className={c("empty")}><b>{title}</b>{children ? <span>{children}</span> : null}</div>;
}

/* ---------- icons (from the mockup's symbol sheet) ---------- */
export function Mark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="#0A2E40" /><circle cx="16" cy="13.2" r="7.2" fill="#C9F158" /><rect x="5.5" y="19.6" width="21" height="3.2" rx="1.6" fill="#fff" />
    </svg>
  );
}
export function KeyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="12" r="4" /><path d="M12 12h9M18 12v3.5M21 12v2.5" />
    </svg>
  );
}
export function BrakeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="13" r="8" /><circle cx="11" cy="13" r="2.6" /><path d="M15.5 3.2h4a1.5 1.5 0 0 1 1.5 1.5v6" stroke="#FF7F75" strokeWidth="3" />
    </svg>
  );
}
export function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}
export function FingerprintPaths() {
  return (
    <>
      <path d="M32 37v11" /><path d="M26.4 38.2A6 6 0 1 1 37.6 38.2V45" /><path d="M20.7 46V40.1A12 12 0 1 1 43.3 40.1V48" />
      <path d="M15.1 46.5V42.2A18 18 0 0 1 32 18" /><path d="M38.2 19.1A18 18 0 0 1 48.9 42.2V44" /><path d="M9.5 27.8A24 24 0 0 1 50.4 20.6" />
    </>
  );
}
