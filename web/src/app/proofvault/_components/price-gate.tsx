"use client";

import type { PriceGateInfo } from "@/lib/proofvault/chain";
import { pct, usdPrice } from "@/lib/proofvault/labels";
import { deviationBps, gateState, gateText, type GateState } from "@/lib/proofvault/price-gate";
import { Addr } from "./ui";
import s from "../proofvault.module.css";

export type MarketGateStatus =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "unsupported" }
  | { kind: "ready"; info: PriceGateInfo };

function stateBadge(state: GateState): { className: string; label: string } {
  if (state === "ok") return { className: `${s.badge} ${s.badgeOk}`, label: "OK" };
  if (state === "blocked") return { className: `${s.badge} ${s.badgeBad}`, label: "Blocked" };
  if (state === "reference-down") return { className: `${s.badge} ${s.badgeBad}`, label: "Reference down" };
  return { className: s.badge, label: "Off" };
}

/** Price Gate panel per market (card G2-07): market price vs independent reference feed, deviation, and status. */
export function PriceGate({ marketPrice, gate }: { marketPrice: bigint; gate: MarketGateStatus }) {
  if (gate.kind === "unsupported") {
    return <div className={s.gateCard}>
      <div className={s.gateHead}>
        <span className={s.gateTitle}>Price Gate</span>
        <span className={s.badge}>Not deployed</span>
      </div>
      <p className={s.gateReason}>Price gate not deployed yet</p>
    </div>;
  }

  if (gate.kind === "loading") {
    return <div className={s.gateCard}>
      <div className={s.gateHead}>
        <span className={s.gateTitle}>Price Gate</span>
        <span className={s.badge}>Checking…</span>
      </div>
      <p className={s.gateReason}>Reading price gate…</p>
    </div>;
  }

  if (gate.kind === "error") {
    return <div className={s.gateCard}>
      <div className={s.gateHead}>
        <span className={s.gateTitle}>Price Gate</span>
        <span className={s.badge}>Unavailable</span>
      </div>
      <p className={s.gateReason}>Read unavailable · retrying</p>
    </div>;
  }

  const { oracle, maxDeviationBps, referencePrice } = gate.info;
  const state = gateState({ oracle, maxDeviationBps, marketPrice, referencePrice });
  const dev = deviationBps(marketPrice, referencePrice);
  const badge = stateBadge(state);
  const danger = state === "blocked" || state === "reference-down";

  return <div className={`${s.gateCard} ${danger ? s.gateCardBad : ""}`}>
    <div className={s.gateHead}>
      <div className={s.gateTitleRow}>
        <span className={s.gateTitle}>Price Gate</span>
        {state !== "off" && <span className={s.gateOracle}>Ref <Addr value={oracle} /></span>}
      </div>
      <span className={badge.className}>{badge.label}</span>
    </div>

    <p className={s.gateReason}>{gateText(state)}</p>

    <div className={s.gateFacts}>
      <span>Market price<b>{usdPrice(marketPrice)}</b></span>
      <span>Independent price<b>{state === "off" ? "—" : referencePrice !== null && referencePrice > 0n ? usdPrice(referencePrice) : "Unavailable"}</b></span>
      <span>Deviation<b className={danger ? s.gateBad : undefined}>{state === "off" ? "—" : dev !== null ? pct(dev, 2) : "Unavailable"}</b></span>
      <span>Max deviation<b>{state === "off" ? "—" : pct(BigInt(maxDeviationBps), 2)}</b></span>
    </div>
  </div>;
}
