"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DEFAULT_LANG, STORAGE_KEY, dictionaries, interpolate, isLang, parseLang, pickKey, translate, type Lang, type PluralBase, type TKey, type TParams } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";
import { COMPANY } from "@/lib/float402/site";
import { c } from "./ui";

type Key = TKey | PluralBase;
type RichParams = Record<string, ReactNode>;
type I18n = {
  lang: Lang;
  setLang: (l: Lang) => void;
  /** plain text; `{n}` picks key_one / key_other */
  t: (key: Key, params?: TParams) => string;
  /** text with **bold** and ReactNode params */
  r: (key: Key, params?: RichParams) => ReactNode;
};

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(DEFAULT_LANG);

  // first client effect: ?lang= wins (and is remembered), else the stored choice, else English
  useEffect(() => {
    const fromUrl = parseLang(window.location.search);
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(STORAGE_KEY); } catch { /* storage blocked */ }
    const next = fromUrl ?? (isLang(stored) ? stored : DEFAULT_LANG);
    setLangState(next);
    if (fromUrl) try { window.localStorage.setItem(STORAGE_KEY, fromUrl); } catch { /* storage blocked */ }
  }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try { window.localStorage.setItem(STORAGE_KEY, l); } catch { /* storage blocked */ }
  }, []);

  const value = useMemo<I18n>(() => ({
    lang,
    setLang,
    t: (key, params) => translate(lang, key, params),
    r: (key, params) => {
      const d = dictionaries[lang] as Record<string, string>;
      const k = pickKey(lang, key, params as TParams | undefined);
      const text = d[k] ?? (en as Record<string, string>)[k] ?? k;
      return text.split(/(\*\*.+?\*\*|\{\w+\})/g).map((part, i) => {
        if (part.startsWith("**")) return <b key={i}>{interpolate(part.slice(2, -2), params as TParams | undefined)}</b>;
        const m = /^\{(\w+)\}$/.exec(part);
        return m && params && m[1] in params ? <span key={i} style={{ display: "contents" }}>{params[m[1]]}</span> : part;
      });
    },
  }), [lang, setLang]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}
export function useT(): I18n["t"] { return useI18n().t; }

// The chain and the deployment config keep their original labels and addresses.
const ENTITY_KEYS = new Map<string, TKey>([
  [`${COMPANY.toLowerCase()} try-on agent`, "entity.drobeAgent"],
  ["l1 demo agent", "entity.l1Agent"],
  ["pay-now vendor", "entity.payNowVendor"],
  ["term vendor", "entity.termVendor"],
  ["try-on-agent", "entity.tryOnAgent"],
  ["research-agent", "entity.researchAgent"],
  ["catalog-agent", "entity.catalogAgent"],
  ["try-on api", "entity.tryOnService"],
  ["search api", "entity.searchService"],
  ["data api", "entity.dataService"],
  ["try-on render", "entity.tryOnRender"],
  ["batch render", "entity.batchRender"],
]);

export function entityLabel(label: string, t: I18n["t"]): string {
  const name = label.toLowerCase();
  const key = ENTITY_KEYS.get(name);
  if (key) return t(key, { company: COMPANY });
  const numbered = /^(agent|vendor) (\d+)$/.exec(name);
  if (numbered) return t(numbered[1] === "agent" ? "entity.agentNumber" : "entity.vendorNumber", { n: numbered[2] });
  return label;
}

/** Server components (the L1 viewer) render text through this client component. */
export function Tr({ k, p }: { k: Key; p?: TParams }) {
  return <>{useT()(k, p)}</>;
}

/** "EN | TR" switch for the top bars. */
export function LangToggle({ className }: { className?: string }) {
  const { lang, setLang, t } = useI18n();
  return (
    <div className={c("langSw", className)} role="group" aria-label={t("lang.label")}>
      {(["en", "tr"] as const).map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}>{l.toUpperCase()}</button>
      ))}
    </div>
  );
}

/** A row label: an i18n key when it names one (starts with "l1."), else the raw text (event arg names, "topic 0"). */
export function Lbl({ k }: { k: string }) {
  const t = useT();
  return <>{k.startsWith("l1.") ? t(k as Key) : k}</>;
}
