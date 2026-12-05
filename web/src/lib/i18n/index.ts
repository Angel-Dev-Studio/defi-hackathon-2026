// Tiny dictionary i18n (card F-17). Pure: no React, no DOM, so node --test can run it.
import { en } from "./en.ts";
import { tr } from "./tr.ts";

export type Lang = "en" | "tr";
export const LANGS: readonly Lang[] = ["en", "tr"];
export const DEFAULT_LANG: Lang = "en";
export const STORAGE_KEY = "float402.lang";

export type TKey = keyof typeof en;
/** "calls" for the pair calls_one / calls_other */
export type PluralBase = TKey extends infer K ? (K extends `${infer B}_one` ? B : never) : never;
export type TParams = Record<string, string | number>;

export const dictionaries: Record<Lang, Record<TKey, string>> = { en, tr };

export function isLang(v: unknown): v is Lang {
  return v === "en" || v === "tr";
}

/** `?lang=tr` / `?lang=en` from a query string ("?lang=tr", "lang=tr&x=1", a full search); null when absent or unknown. */
export function parseLang(search: string | null | undefined): Lang | null {
  if (!search) return null;
  const v = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("lang");
  const low = v?.trim().toLowerCase();
  return isLang(low) ? low : null;
}

export function interpolate(template: string, params?: TParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** Picks key_one / key_other when `n` is given and the key has plural forms (English and Turkish both: 1 = one). */
export function pickKey(lang: Lang, key: string, params?: TParams): string {
  const d = dictionaries[lang] as Record<string, string>;
  if (params && typeof params.n === "number" && `${key}_one` in d) return params.n === 1 ? `${key}_one` : `${key}_other`;
  return key;
}

export function translate(lang: Lang, key: TKey | PluralBase, params?: TParams): string {
  const d = dictionaries[lang] as Record<string, string>;
  const k = pickKey(lang, key, params);
  return interpolate(d[k] ?? (en as Record<string, string>)[k] ?? k, params);
}

/** Number text uses a decimal point and "," thousands in both languages (decided: on-chain amounts match the video). */
export const NUMBER_LOCALE = "en-US";
/** Dates and month names follow the language. */
export function dateLocale(lang: Lang): string {
  return lang === "tr" ? "tr-TR" : "en-GB";
}

/** "07:09 UTC, 5 Dec" (en) / "5 Ara, 07:09 UTC" (tr): a due date with its time. On the Fuji demo one term day is 60 s, so the date alone hides when it falls due. */
export function formatDueTime(unixSeconds: bigint, lang: Lang): string {
  const d = new Date(Number(unixSeconds) * 1000);
  const hm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  const day = d.toLocaleDateString(dateLocale(lang), { day: "numeric", month: "short", timeZone: "UTC" });
  return lang === "tr" ? `${day}, ${hm} UTC` : `${hm} UTC, ${day}`;
}
