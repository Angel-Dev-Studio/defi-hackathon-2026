"use client";

import { useEffect, useState } from "react";
import type { Hash } from "viem";
import { readGasUsed } from "@/lib/float402/chain";
import { MEASURED, redeemCostE8, usdSig } from "@/lib/float402/cost";
import type { Activity } from "@/lib/float402/events";
import { explorerTx, l1Plate } from "@/lib/float402/config";
import { callsIn, usdc } from "@/lib/float402/format";
import { L1_NOTE, l1State } from "@/lib/float402/l1";
import { ERC8004_FUJI_REPUTATION, L1_CONTROL_PLANE } from "@/lib/float402/site";
import { useF402 } from "./data";
import { Addr, c, Ext, Roll, Tx } from "./ui";

const PER_REDEEM = redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8);
const PER_CALL = PER_REDEEM / 100n;
const fmtUsd = (e8: bigint) => `$${usdSig(e8)}`;
/** "$0.004400" and "$0.000044" have the same length, so the digits roll in place */
const pad = (s: string, len: number) => (s.length >= len ? s : s + "0".repeat(len - s.length));

export function CostScreen() {
  const f = useF402();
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
    <main className={c("view")} data-screen="cost" aria-labelledby="a-h">
      <div className={c("avg")}>
        <div className={c("av-l")}>
          <h1 id="a-h">Built for <span className={c("nw")}>machine-scale</span> commerce.</h1>
          <div className={c("av-num")} data-beat-key="cost">
            <p className={c("hero-n")}><Roll text={heroText} /></p>
            <p className={c("hk")}>{end ? "per paid API call, settled on Avalanche C-Chain" : "for one redeem, before it is split across its calls"}</p>
            <p className={c("eqn", end && "show")}><b>{fmtUsd(PER_REDEEM)}</b> one redeem <span>÷</span> <b>100</b> calls in its receipt</p>
          </div>
          <p className={c("src")}>
            {MEASURED.source} Demo contracts run on Fuji.
            {redeem ? (
              <><br />Latest Fuji redeem: {liveCalls !== null ? `${liveCalls} paid calls` : `${usdc(redeem.amount)} USDC`} in one transaction
                {gas && liveCost !== null ? <>, {gas.gas.toLocaleString("en-US")} gas: ≈ {fmtUsd(liveCost)} at mainnet prices{liveCalls ? <>, ≈ {fmtUsd(liveCost / liveCalls)} per call</> : null}</> : null}.</>
            ) : null}
          </p>
        </div>

        <div className={c("av-r", folded && "folded", scored && "scored")} aria-label="One receipt's path: signed through x402, redeemed in one C-Chain transaction, written to ERC-8004">
          <div className={c("l1")}>
            <div className={c("nm")}>
              {plate.state === "preview" ? <>{L1_CONTROL_PLANE.label}<span className={c("pv")}>preview</span></> : plate.orderUrl ? <Ext href={plate.orderUrl}>{L1_CONTROL_PLANE.label}</Ext> : L1_CONTROL_PLANE.label}
              <span>Control layer, our Avalanche L1</span>
              {plate.state === "ordered" ? (
                <span className={c("l1note")}>
                  {plate.orderUrl ? <Ext href={plate.orderUrl}>{L1_NOTE.ordered}</Ext> : L1_NOTE.ordered}. {L1_NOTE.orderedTail}
                </span>
              ) : null}
              {plate.state === "delivered" ? (
                <span className={c("l1note")}>{deliveryUrl ? <Ext href={deliveryUrl}>{L1_NOTE.delivered}</Ext> : L1_NOTE.delivered}.</span>
              ) : null}
            </div>
            <ul><li>Policies</li><li>Passkey approvals</li><li>Audit log</li></ul>
          </div>
          <div className={c("icm")}><span><b>ICM</b>rules reach C-Chain; money never leaves it</span></div>
          <div className={c("lane")}>
            <span className={c("lane-k")}><b>Avalanche C-Chain</b><span>where USDC moves</span></span>
            <div className={c("tape", "rcpt")}>
              <span className={c("stamp", "stamp-x")}><span><b>x402 v2</b>on Fuji</span></span>
              <div className={c("slot")} />
              <div className={c("paper")}>
                {mock ? (
                  <>
                    <div className={c("cnt")}><b>{count}</b><span>signed receipts</span></div>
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
                    <div className={c("cnt")}><b>{liveCalls !== null ? String(liveCalls) : "1"}</b><span>{liveCalls !== null ? "paid calls" : "receipt"}</span></div>
                    <div className={c("rt")}>{snap?.agents.find((a) => a.address === redeem.agent)?.label ?? "agent"} to {vendor?.label ?? "vendor"}</div>
                    <ol>
                      <li><span>paid before</span><span>{usdc(redeem.cumulative - redeem.amount)}</span></li>
                      <li className={c("fold")}><span>every call folded into the latest</span></li>
                      <li className={c("last")}><span>latest total</span><span>{usdc(redeem.cumulative)}</span></li>
                    </ol>
                  </>
                ) : (
                  <>
                    <div className={c("cnt")}><b>100</b><span>signed receipts</span></div>
                    <div className={c("rt")}>One cumulative receipt per agent and vendor</div>
                    <ol>
                      <li className={c("fold")}><span>99 folded into the latest</span></li>
                      <li className={c("last")}><span>No redeem on Fuji yet</span><span>–</span></li>
                    </ol>
                  </>
                )}
              </div>
            </div>
            <i className={c("l-arrow")} aria-hidden="true" />
            <div className={c("txs")}>
              <p className={c("t1")}>1 transaction</p>
              <p className={c("t2")}>The vendor redeems the latest receipt. {mock ? "100 receipts paid." : liveCalls ? `${liveCalls} calls paid.` : "Every call in it is paid."}</p>
              <dl>
                <div><dt>{redeem && gas ? "Gas, this tx" : "Gas, median"}</dt><dd>{(redeem && gas ? gas.gas : mock ? mock.cost.gasUsed : MEASURED.redeemGasMedian).toLocaleString("en-US")}</dd></div>
                <div><dt>Cost, mainnet</dt><dd>{fmtUsd(liveCost ?? PER_REDEEM)}</dd></div>
                <div><dt>Tx</dt><dd className={c("mono")}>{mock ? <Tx hash={mock.cost.tx} live={false} prefix="" /> : redeem ? <Tx hash={redeem.tx} live prefix="" /> : "–"}</dd></div>
              </dl>
            </div>
            <i className={c("l-arrow")} aria-hidden="true" />
            <div className={c("erc")}>
              <span className={c("stamp", "stamp-e")}><span><b>Live</b>on Fuji</span></span>
              <p className={c("e1")}>ERC-8004</p>
              <p className={c("e2")}>Payment-backed history, not a credit score</p>
              <p className={c("entry")}>{mock ? "+1 settled payment" : rep ? `${rep.value > 0n ? "+" : ""}${String(rep.value)} ${rep.ok ? "written" : "not written"}` : "Written when a receivable settles"}</p>
              <p className={c("addr")}>Reputation registry<br /><Addr value={registry} live={!mock} /></p>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
