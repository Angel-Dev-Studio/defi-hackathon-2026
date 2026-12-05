"use client";

import { useEffect, useState } from "react";
import type { Hash } from "viem";
import { readGasUsed } from "@/lib/float402/chain";
import { MEASURED, redeemCostE8, usdSig } from "@/lib/float402/cost";
import type { Activity } from "@/lib/float402/events";
import { explorerTx, l1Plate } from "@/lib/float402/config";
import { callsIn, usdc } from "@/lib/float402/format";
import { l1State } from "@/lib/float402/l1";
import { ERC8004_FUJI_REPUTATION, L1_CONTROL_PLANE } from "@/lib/float402/site";
import { useF402 } from "./data";
import { entityLabel, useI18n } from "./i18n";
import { SettlementAdvisor } from "./settlement-advisor";
import { Addr, c, Ext, Roll, Tx } from "./ui";

const PER_REDEEM = redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8);
const PER_CALL = PER_REDEEM / 100n;
const fmtUsd = (e8: bigint) => `$${usdSig(e8)}`;
/** "$0.004400" and "$0.000044" have the same length, so the digits roll in place */
const pad = (s: string, len: number) => (s.length >= len ? s : s + "0".repeat(len - s.length));

export function CostScreen() {
  const f = useF402();
  const { t, r } = useI18n();
  const mock = f.mode === "mock" ? f.mock : null;
  const snap = mock ? mock.snapshot() : f.snap.data;
  const [phase, setPhase] = useState<"start" | "folded" | "scored" | "done">("done");
  const [count, setCount] = useState(100);

  useEffect(() => {
    if (f.mode === null) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { setPhase("done"); return; }
    setPhase("start");
    setCount(0);
    const t: ReturnType<typeof setTimeout>[] = [];
    for (let i = 1; i <= 100; i++) t.push(setTimeout(() => setCount(i), 400 + i * 16));
    t.push(setTimeout(() => setPhase("folded"), 2100), setTimeout(() => setPhase("scored"), 3100), setTimeout(() => setPhase("done"), 3600));
    return () => t.forEach(clearTimeout);
  }, [f.mode]);

  // live: the latest redeem on Fuji, its gasUsed priced at the measured mainnet gas price and AVAX/USD
  const redeem = (f.live ? f.activity.items : []).find((x): x is Extract<Activity, { kind: "redeemed" }> => x.kind === "redeemed");
  const [gas, setGas] = useState<{ tx: Hash; gas: bigint } | null>(null);
  useEffect(() => {
    if (!redeem || gas?.tx === redeem.tx) return;
    let stop = false;
    readGasUsed(redeem.tx).then((g) => { if (!stop) setGas({ tx: redeem.tx, gas: g }); }).catch(() => undefined);
    return () => { stop = true; };
  }, [redeem, gas?.tx]);
  const vendor = redeem && snap ? snap.vendors.find((v) => v.address === redeem.vendor) : undefined;
  const agent = redeem && snap ? snap.agents.find((a) => a.address === redeem.agent) : undefined;
  const liveCalls = redeem && vendor?.pricePerCall ? callsIn(redeem.amount, vendor.pricePerCall) : null;
  const liveCost = gas && redeem && gas.tx === redeem.tx ? redeemCostE8(gas.gas, MEASURED.gasPriceWei, MEASURED.avaxUsdE8) : null;
  const rep = (f.live ? f.activity.items : []).find((x): x is Extract<Activity, { kind: "reputation" }> => x.kind === "reputation");
  const registry = snap?.treasury.reputationRegistry ?? ERC8004_FUJI_REPUTATION;

  // L1 plate: only claims what deployment.json (or the mock) has evidence for (card F-10)
  const plate = mock ? l1State(mock.l1Input(window.location.search)) : l1Plate;
  const deliveryUrl = !mock && plate.state === "delivered" ? explorerTx(plate.deliveryTx) : null;

  const folded = phase !== "start";
  const scored = phase === "scored" || phase === "done";
  const end = phase === "done";
  const heroText = end ? fmtUsd(PER_CALL) : pad(fmtUsd(PER_REDEEM), fmtUsd(PER_CALL).length);
  const shown = (k: number, of: number) => count >= Math.floor((k / of) * 100);

  return (
    <main className={c("view", "view-scroll")} data-screen="cost" aria-labelledby="a-h">
      <div className={c("avg")}>
        <div className={c("av-l")}>
          <h1 id="a-h">{t("cost.h1")}</h1>
          <p className={c("cost-sub")}>{t("cost.sub")}</p>
          <div className={c("av-num")} data-beat-key="cost">
            <p className={c("hero-n")}><Roll text={heroText} /></p>
            <p className={c("hk")}>{end ? t("cost.perCall") : t("cost.perRedeem")}</p>
            <p className={c("eqn", end && "show")}>{r("cost.eqn", { v: fmtUsd(PER_REDEEM) })}</p>
          </div>
          <p className={c("src")}>
            {t("cost.source", { at: t("cost.measuredAt"), gas: MEASURED.redeemGasMedian.toLocaleString("en-US"), n: MEASURED.redeemSamples.toLocaleString("en-US") })} {t("cost.demoFuji")}
            {redeem ? (
              <><br />{t("cost.latest", { what: liveCalls !== null ? t("cost.paidCalls", { n: Number(liveCalls) }) : `${usdc(redeem.amount)} USDC` })}
                {gas && liveCost !== null ? <>, {t("cost.gasAt", { gas: gas.gas.toLocaleString("en-US"), v: fmtUsd(liveCost) })}{liveCalls ? <>, {t("cost.perCallApprox", { v: fmtUsd(liveCost / liveCalls) })}</> : null}</> : null}.</>
            ) : null}
          </p>
        </div>

        <div className={c("av-r", folded && "folded", scored && "scored")} aria-label={t("cost.pathLabel")}>
          <div className={c("l1")}>
            <div className={c("nm")}>
              {plate.state === "preview" ? <>{L1_CONTROL_PLANE.label}<span className={c("pv")}>{t("cost.preview")}</span></> : plate.orderUrl ? <Ext href={plate.orderUrl}>{L1_CONTROL_PLANE.label}</Ext> : L1_CONTROL_PLANE.label}
              <span>{t("cost.controlLayer")}</span>
              {plate.state === "ordered" ? (
                <span className={c("l1note")}>
                  {plate.orderUrl ? <Ext href={plate.orderUrl}>{t("cost.l1Ordered")}</Ext> : t("cost.l1Ordered")}. {t("cost.l1OrderedTail")}
                </span>
              ) : null}
              {plate.state === "delivered" ? (
                <span className={c("l1note")}>{deliveryUrl ? <Ext href={deliveryUrl}>{t("cost.l1Delivered")}</Ext> : t("cost.l1Delivered")}.</span>
              ) : null}
            </div>
            <ul><li>{t("cost.policies")}</li><li>{t("cost.passkeyApprovals")}</li><li>{t("cost.auditLog")}</li></ul>
          </div>
          <div className={c("icm")}><span><b>ICM</b>{t("cost.icm")}</span></div>
          <div className={c("lane")}>
            <span className={c("lane-k")}><b>Avalanche C-Chain</b><span>{t("cost.whereMoves")}</span></span>
            <div className={c("tape", "rcpt")}>
              <span className={c("stamp", "stamp-x")}><span><b>x402 v2</b>{t("cost.onFuji")}</span></span>
              <div className={c("slot")} />
              <div className={c("paper")}>
                {mock ? (
                  <>
                    <div className={c("cnt")}><b>{count}</b><span>{t("cost.signedReceipts")}</span></div>
                    <div className={c("rt")}>try-on-agent to Try-on API</div>
                    <ol>
                      <li className={c(!shown(1, 7) && "off")}><span>#4,124 try-on</span><span>+0.20</span></li>
                      <li className={c(!shown(2, 7) && "off")}><span>#4,125 batch</span><span>+0.40</span></li>
                      <li className={c(!shown(3, 7) && "off")}><span>#4,126 try-on</span><span>+0.20</span></li>
                      <li className={c("gap", !shown(4, 7) && "off")}><span>⋮ 95 more</span></li>
                      <li className={c(!shown(5, 7) && "off")}><span>#4,222 try-on</span><span>+0.20</span></li>
                      <li className={c("fold")}><span>99 folded into the latest</span></li>
                      <li className={c("last", !shown(7, 7) && "off")}><span>#{mock.cost.lastNo.toLocaleString("en-US")} total</span><span>{usdc(mock.cost.total)}</span></li>
                    </ol>
                  </>
                ) : redeem ? (
                  <>
                    <div className={c("cnt")}><b>{liveCalls !== null ? String(liveCalls) : "1"}</b><span>{liveCalls !== null ? t("cost.paidCallsLabel") : t("cost.receipt")}</span></div>
                    <div className={c("rt")}>{agent ? entityLabel(agent.label, t) : t("common.agent")} {t("cost.to")} {vendor ? entityLabel(vendor.label, t) : t("common.vendor")}</div>
                    <ol>
                      <li><span>{t("cost.paidBefore")}</span><span>{usdc(redeem.cumulative - redeem.amount)}</span></li>
                      <li className={c("fold")}><span>{t("cost.everyFolded")}</span></li>
                      <li className={c("last")}><span>{t("cost.latestTotal")}</span><span>{usdc(redeem.cumulative)}</span></li>
                    </ol>
                  </>
                ) : (
                  <>
                    <div className={c("cnt")}><b>100</b><span>{t("cost.signedReceipts")}</span></div>
                    <div className={c("rt")}>{t("cost.oneCum")}</div>
                    <ol>
                      <li className={c("fold")}><span>{t("cost.fold99")}</span></li>
                      <li className={c("last")}><span>{t("cost.noRedeemFuji")}</span><span>–</span></li>
                    </ol>
                  </>
                )}
              </div>
            </div>
            <i className={c("l-arrow")} aria-hidden="true" />
            <div className={c("txs")}>
              <p className={c("t1")}>{t("ven.oneTx")}</p>
              <p className={c("t2")}>{t("cost.t2")} {mock ? t("cost.paid100") : liveCalls ? t("cost.callsPaid", { n: Number(liveCalls) }) : t("cost.everyPaid")}</p>
              <dl>
                <div><dt>{redeem && gas ? t("cost.gasThis") : t("cost.gasMedian")}</dt><dd>{(redeem && gas ? gas.gas : mock ? mock.cost.gasUsed : MEASURED.redeemGasMedian).toLocaleString("en-US")}</dd></div>
                <div><dt>{t("cost.costMainnet")}</dt><dd>{fmtUsd(liveCost ?? PER_REDEEM)}</dd></div>
                <div><dt>Tx</dt><dd className={c("mono")}>{mock ? <Tx hash={mock.cost.tx} live={false} prefix="" /> : redeem ? <Tx hash={redeem.tx} live prefix="" /> : "–"}</dd></div>
              </dl>
            </div>
            <i className={c("l-arrow")} aria-hidden="true" />
            <div className={c("erc")}>
              <span className={c("stamp", "stamp-e")}><span><b>{t("cost.live")}</b>{t("cost.onFuji")}</span></span>
              <p className={c("e1")}>ERC-8004</p>
              <p className={c("e2")}>{t("cost.e2")}</p>
              <p className={c("entry")}>{mock ? t("cost.plus1") : rep ? `${rep.value > 0n ? "+" : ""}${String(rep.value)} ${rep.ok ? t("ven.written") : t("cost.notWritten")}` : t("cost.writtenWhen")}</p>
              <p className={c("addr")}>{t("cost.registry")}<br /><Addr value={registry} live={!mock} /></p>
            </div>
          </div>
        </div>
      </div>
      <SettlementAdvisor />
    </main>
  );
}
