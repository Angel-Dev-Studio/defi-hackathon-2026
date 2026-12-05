"use client";

import { useI18n } from "@/app/(float402)/_components/i18n";
import s from "../proofvault.module.css";

/** EN | TR switch for the ProofVault top bar (shares the Float402 i18n state and storage key). */
export function LangSwitch() {
  const { lang, setLang, t } = useI18n();
  return (
    <div className={s.langSw} role="group" aria-label={t("lang.label")}>
      {(["en", "tr"] as const).map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}>{l.toUpperCase()}</button>
      ))}
    </div>
  );
}
