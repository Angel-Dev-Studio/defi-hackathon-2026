"use client";

import { useT } from "../_components/i18n";
import s from "../float402.module.css";

export function Search({ defaultValue }: { defaultValue?: string }) {
  const t = useT();
  return (
    <form action="/l1" method="get" role="search" style={{ display: "flex", gap: ".6rem", flexWrap: "wrap" }}>
      <label className={s.vhOnly} htmlFor="l1q">{t("l1.searchLabel")}</label>
      <input id="l1q" name="q" defaultValue={defaultValue} placeholder={t("l1.searchPlaceholder")} autoComplete="off" spellCheck={false}
        className={s.mono} style={{ flex: "1 1 12rem", minWidth: 0, height: "3.1rem", padding: "0 1.1rem", borderRadius: "var(--r-pill)", border: "1.5px solid var(--line)", background: "#fff", font: "inherit" }} />
      <button type="submit" className={`${s.btn} ${s["btn-line"]}`}>{t("l1.lookUp")}</button>
    </form>
  );
}
