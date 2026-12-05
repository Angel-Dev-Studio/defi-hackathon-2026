"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { decodeFunctionData, type Abi, type Address, type Hash } from "viem";
import { useWallet } from "@/lib/proofvault/wallet";
import { poolAbi, readGasUsed, readReceivable, receivablesAbi, treasuryAbi, type ReceivableView } from "@/lib/float402/chain";
import type { Activity } from "@/lib/float402/events";
import { callsIn, pct, usdc } from "@/lib/float402/format";
import { COMPANY } from "@/lib/float402/site";
import { send, txError } from "@/lib/float402/tx";
import deployment from "@/lib/float402/deployment.json";
import { readNote, useF402 } from "./data";
import { entityLabel, useI18n } from "./i18n";
import { Addr, c, Empty, Roll, Tx, utcDate, utcDateTime, utcTime } from "./ui";

const DAY = 86_400n;
/** Seconds in one "term day" on this deployment (60 on the Fuji demo, 86400 in production). */
const TERM_UNIT = BigInt((deployment as { termUnit?: number }).termUnit ?? 86_400);
const DEMO_UNIT = TERM_UNIT > 0n && TERM_UNIT < DAY;
type Stage = 0 | 1 | 2 | 3; // mock: start, redeemed, sold, settled

function Calculator() {
  const { t } = useI18n();
  const [a, setA] = useState("10,000");
  const [d, setD] = useState("30");
  const [r, setR] = useState("1");
  const num = (v: string) => parseFloat(v.replace(/,/g, ""));
  const A = num(a), D = num(d), R = num(r) / 100;
  const ok = A > 0 && D >= 1 && R > 0 && R < 1;
  const f2 = (x: number) => x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <section className={c("pn", "v-calc")} aria-labelledby="v-c">
      <div className={c("pn-h")}><h2 id="v-c">{t("ven.calc")}</h2></div>
      <div className={c("calc")}>
        <label>{t("ven.invoice")}<input inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} /></label>
        <label>{t("ven.daysToDue")}<input inputMode="numeric" value={d} onChange={(e) => setD(e.target.value)} /></label>
        <label>{t("ven.discount")}<input inputMode="decimal" value={r} onChange={(e) => setR(e.target.value)} /></label>
      </div>
      <div className={c("calc-out")} aria-live="polite">
        <span className={c("k")}>{t("ven.getsToday")}</span><span className={c("hero-n", "r")}>{ok ? f2(A * (1 - R)) : "–"}</span>
        <span className={c("k")}>{t("ven.liqEarns")}</span><span className={c("r")}>{ok ? f2(A * R) : "–"}</span>
        <span className={c("k")}>{t("ven.annualized")}</span><span className={c("r")}>{ok ? `≈ ${(R / (1 - R) * 365 / D * 100).toFixed(2)}%` : t("ven.enter")}</span>
      </div>
      <p className={c("calc-note")}>{t("ven.calcNote")}</p>
    </section>
  );
}

export function VendorScreen() {
  const f = useF402();
  const { t, r, lang } = useI18n();
  const note = readNote(f, lang);
  const mock = f.mode === "mock" ? f.mock : null;
  const snap = mock ? mock.snapshot() : f.snap.data;
  const items: Activity[] = useMemo(() => (f.live ? f.activity.items : []), [f.live, f.activity.items]);
  const { account, connect } = useWallet();
  const [stage, setStage] = useState<Stage>(0);
  const [flying, setFlying] = useState<string | null>(null);
  const nftRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLSpanElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [say, setSay] = useState("");

  /* ---------- live reads ---------- */
  const payNow = snap?.vendors.find((v) => v.termsDays === 0 && v.pricePerCall !== null) ?? snap?.vendors.find((v) => v.termsDays === 0);
  const termVendor = snap?.vendors.find((v) => v.termsDays > 0);
  const payNowName = payNow ? entityLabel(payNow.label, t) : t("common.vendorCap");
  const termVendorName = termVendor ? entityLabel(termVendor.label, t) : t("ven.theVendor");
  const redeem = items.find((x): x is Extract<Activity, { kind: "redeemed" }> => x.kind === "redeemed" && (!payNow || x.vendor === payNow.address));
  const [gas, setGas] = useState<{ tx: Hash; gas: bigint } | null>(null);
  useEffect(() => {
    if (!redeem || gas?.tx === redeem.tx) return;
    readGasUsed(redeem.tx).then((g) => setGas({ tx: redeem.tx, gas: g })).catch(() => undefined);
  }, [redeem, gas?.tx]);
  const created = items.filter((x): x is Extract<Activity, { kind: "receivableCreated" }> => x.kind === "receivableCreated");
  const settledIds = new Set(items.filter((x) => x.kind === "receivableSettled").map((x) => (x as Extract<Activity, { kind: "receivableSettled" }>).rid));
  const openId = created.find((x) => !settledIds.has(x.rid))?.rid ?? null;
  const [rcv, setRcv] = useState<ReceivableView | null>(null);
  useEffect(() => {
    if (!f.live || openId === null) { setRcv(null); return; }
    let stop = false;
    readReceivable(openId).then((r) => { if (!stop) setRcv(r); }).catch(() => undefined);
    return () => { stop = true; };
  }, [f.live, openId, f.snap.receivedAt]);
  const bought = rcv ? items.find((x): x is Extract<Activity, { kind: "bought" }> => x.kind === "bought" && x.rid === rcv.id) : undefined;
  const history = items.filter((x): x is Extract<Activity, { kind: "receivableSettled" }> => x.kind === "receivableSettled").slice(0, 4);
  const lastRep = items.find((x): x is Extract<Activity, { kind: "reputation" }> => x.kind === "reputation" && (!termVendor || x.vendor === termVendor.address));
  const scheduled = items.filter((x): x is Extract<Activity, { kind: "scheduled" }> => x.kind === "scheduled")
    .filter((x) => !items.some((y) => (y.kind === "tlExecuted" || y.kind === "tlCancelled") && y.opId === x.opId)).slice(0, 2);

  async function run(label: string, steps: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] }[]) {
    if (!account) { await connect(); return; }
    setErr(null);
    setBusy(label);
    try {
      for (const s of steps) await send(account, s);
      f.refresh();
    } catch (e) {
      setErr(txError(e, t));
    } finally {
      setBusy(null);
    }
  }

  /* ---------- mock clicks (TASARIM-v2 §5.4) ---------- */
  function mockRedeem() { setStage(1); setSay(t("ven.say100")); }
  function mockSell() {
    const a = nftRef.current?.getBoundingClientRect();
    const t = slotRef.current?.getBoundingClientRect();
    if (a && t && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setFlying(`translate(${t.left - a.left}px,${t.top - a.top}px) scale(${t.width / a.width})`);
      setTimeout(() => { setStage(2); setFlying(null); }, 950);
    } else setStage(2);
  }
  function mockSettle() { setStage(3); setSay(t("ven.sayDone")); }

  const MV = mock?.vendor;
  const usedGas = MV?.redeem.gasUsed ?? (gas && gas.tx === redeem?.tx ? gas.gas : null);
  const redeemed = mock ? stage >= 1 : !!redeem;
  const sold = mock ? stage >= 2 : !!(rcv && snap?.pool && rcv.holder.toLowerCase() === snap.pool.address.toLowerCase());
  const settled = mock ? stage >= 3 : false;
  const poolNow = MV ? (stage >= 3 ? MV.pool.settled : stage >= 2 ? MV.pool.sold : MV.pool.before) : null;
  const pool = snap?.pool;
  const held = poolNow ? Number(poolNow.held) : Number(pool?.openPositions ?? 0n);
  const now = snap?.time ?? 0n;

  // receivable card numbers: mock from the pool formula mirror, live from pool.quote()
  const R = MV ? { id: MV.receivable.id, amount: MV.receivable.amount, dueAt: MV.receivable.dueAt, holdbackBps: MV.receivable.holdbackBps, quote: MV.receivable.quote as ReceivableView["quote"] } : rcv;
  const unit = DEMO_UNIT ? TERM_UNIT : DAY;
  const days = R ? (R.dueAt > now ? (R.dueAt - now + unit - 1n) / unit : 0n) : 0n;
  const due = R ? now >= R.dueAt : false;

  return (
    <main className={c("view")} data-screen="vendor" aria-labelledby="v-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="v-h">{t("ven.h1")}</h1>
          <p>{t("ven.sub")}</p>
        </div>
      </div>

      <div className={c("vg")}>
        <section className={c("pn", "v-redeem", redeemed && "redeemed")} data-beat-key="redeem-batch" aria-labelledby="v-r">
          <div className={c("pn-h", "vendor-head")}><h2 id="v-r">{payNow ? t("ven.collects", { vendor: payNowName }) : t("ven.collectsGeneric")}</h2><span className={c("k")}>{payNow ? <Addr value={payNow.address} live={f.live} /> : t("ven.paidPerCall")}</span></div>
          {!snap ? <Empty title={note ?? t("common.notDeployed")} /> : (
            <>
              <div className={c("slips")} aria-hidden="true">
                {mock ? Array.from({ length: 12 }, (_, i) => 11 - i).map((i) => (
                  <span key={i} className={c("slip", i === 0 && "top")} style={{ transform: redeemed ? "translate(0,0) scale(.92)" : `translate(${i * 3}px,${-i * 4.5}px)` }}>
                    {i === 0 ? <><b>{t("ven.receiptNo", { n: MV!.redeem.lastNo.toLocaleString("en-US") })}</b><span>{t("pay.total", { v: usdc(MV!.redeem.latestCumulative) })}</span></> : null}
                  </span>
                )) : null}
                <span className={c("txchip")}>
                  <b>{t("ven.oneTx")}</b>
                  <span>{mock ? <Tx hash={MV!.redeem.tx} live={false} /> : redeem ? <Tx hash={redeem.tx} live /> : null}{usedGas !== null ? ` · ${t("ven.gas", { n: usedGas.toLocaleString("en-US") })}` : null}</span>
                </span>
                {mock ? <span className={c("count")}>×100</span> : null}
              </div>
              {!mock && !redeem ? <Empty title={t("ven.noRedeem")}>{t("ven.noRedeemBody")}</Empty> : (
                <div className={c("kv")}>
                  <div><span className={c("k")}>{mock ? t("ven.receipts") : t("ven.callsPaid")}</span><span>{mock ? t("ven.receiptRange", { first: MV!.redeem.firstNo.toLocaleString("en-US"), last: MV!.redeem.lastNo.toLocaleString("en-US") }) : payNow?.pricePerCall ? String(callsIn(redeem!.amount, payNow.pricePerCall)) : "–"}</span></div>
                  <div><span className={c("k")}>{t("ven.latestCum")}</span><span>{usdc(mock ? MV!.redeem.latestCumulative : redeem!.cumulative)}</span></div>
                  <div><span className={c("k")}>{t("ven.alreadyPaid")}</span><span>{usdc(mock ? MV!.redeem.alreadyPaid : redeem!.cumulative - redeem!.amount)}</span></div>
                  <div className={c("em")}><span>{redeemed ? t("ven.collected") : t("ven.toCollect")}</span><span>{usdc(mock ? MV!.redeem.latestCumulative - MV!.redeem.alreadyPaid : redeem!.amount)} USDC</span></div>
                </div>
              )}
              {mock ? (
                <button className={c("btn", "btn-ink", redeemed && "done")} type="button" disabled={redeemed} onClick={mockRedeem}>{redeemed ? t("ven.redeemedBtn") : t("ven.redeemBtn")}</button>
              ) : null}
              {snap.vendorTreasury || mock ? (
                <div className={c("vt")}>
                  <span className={c("k")}>{t("ven.ownTreasury", { vendor: payNowName })}</span>
                  <div className={c("big")}>
                    <Roll text={usdc(mock ? MV!.redeem.treasuryBefore + (redeemed ? MV!.redeem.latestCumulative - MV!.redeem.alreadyPaid : 0n) : snap.vendorTreasury!.totalValue)} />
                    <span className={c("unit")}>USDC</span>
                    <span className={c("plus", redeemed && "show")}>+{usdc(mock ? MV!.redeem.latestCumulative - MV!.redeem.alreadyPaid : redeem?.amount ?? 0n)}</span>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </section>

        <section className={c("pn", "v-sell", sold && "sold")} data-beat-key="receivable" aria-labelledby="v-s">
          <div className={c("pn-h", "vendor-head")}><h2 id="v-s">{termVendor ? t("ven.sells", { vendor: termVendorName }) : t("ven.sellsGeneric")}</h2><span className={c("k")}>{termVendor ? <><Addr value={termVendor.address} live={f.live} /> · {t("ven.vendorTerms", { n: termVendor.termsDays })} · </> : null}{t("ven.pricedByPool")}</span></div>
          <div className={c("sell-body")}>
            <div className={c("nft-col")}>
              {DEMO_UNIT && snap ? <p className={c("k")} data-testid="demo-unit">{t("ven.demoUnit", { s: String(TERM_UNIT) })}</p> : null}
              {!R ? <Empty title={snap ? t("ven.noReceivable") : note ?? t("common.notDeployed")}>{snap ? t("ven.noReceivableBody") : null}</Empty> : (
                <>
                  <div className={c("nft-slot")}>
                    {!sold ? (
                      <div ref={nftRef} className={c("nft", flying && "flying")} style={flying ? { transform: flying, opacity: 0 } : undefined}>
                        <div className={c("nt")}><b>{t("ven.receivableNo", { id: String(R.id) })}</b><span>ERC-721</span></div>
                        <div className={c("amt")}>{usdc(R.amount)}<small>USDC</small></div>
                        <div className={c("rows")}><div>{t("ven.payer")}<b>{COMPANY}</b></div><div>{t("ven.due")}<b>{DEMO_UNIT ? utcDateTime(R.dueAt, lang) : utcDate(R.dueAt, lang)}</b></div><div>{t("ven.holdback")}<b>{pct(R.holdbackBps)}</b></div></div>
                      </div>
                    ) : null}
                    <div className={c("cash-in")}>
                      <span className={c("chip", "chip-lime")}>{t("ven.paidNow")}</span>
                      <b>{usdc(bought?.advance ?? R.quote?.advance ?? 0n)} <small>USDC</small></b>
                      <span className={c("k")}>{t("ven.soldToPool", { id: String(R.id), vendor: termVendorName })}</span>
                      <span className={c("k")}>{t("ven.heldUntil", { v: usdc(R.quote?.holdbackRoom ?? 0n), at: DEMO_UNIT ? utcDateTime(R.dueAt, lang) : utcDate(R.dueAt, lang) })}</span>
                    </div>
                  </div>
                  {!sold && R.quote ? (
                    <div className={c("offer")}>
                      <div className={c("em")}><span>{t("ven.cashNow")}</span><span>{usdc(R.quote.advance)} USDC</span></div>
                      <p className={c("k")}>{t("ven.offerLine", { amount: usdc(R.amount), hold: usdc(R.quote.holdbackRoom), disc: usdc(R.quote.discount), n: Number(days) })}{mock ? ` (${t("ven.aYear", { v: pct(MV!.receivable.rateBps) })})` : ""}</p>
                    </div>
                  ) : null}
                  {!sold && R.quote ? (
                    <button className={c("btn", "btn-ink")} type="button" disabled={!!busy || (!mock && !!account && rcv?.holder.toLowerCase() !== account.toLowerCase())}
                      onClick={() => (mock ? mockSell() : run("sell", [
                        { address: snap!.treasury.receivables!, abi: receivablesAbi, functionName: "approve", args: [pool!.address, R.id] },
                        { address: pool!.address, abi: poolAbi, functionName: "sell", args: [snap!.treasury.address, R.id, R.quote!.advance] },
                      ]))}>
                      {busy === "sell" ? t("ven.selling") : !mock && !account ? t("ven.connectSell") : t("ven.sellBtn", { v: usdc(R.quote.advance) })}
                    </button>
                  ) : null}
                  {!mock && rcv && account && rcv.holder.toLowerCase() !== account.toLowerCase() && !sold ? <p className={c("k")}>{t("ven.onlyHolder")}</p> : null}
                </>
              )}
            </div>
            <div className={c("pool")}>
              <h3>{t("ven.pool")}</h3><span className={c("k")}>{t("ven.poolSub")}</span>
              {!pool ? <Empty title={snap ? t("ven.noPool") : note ?? t("common.notDeployed")} /> : (
                <>
                  <div className={c("pstats")}>
                    <div><b><Roll text={usdc(poolNow ? poolNow.totalAssets : pool.totalAssets)} /></b><span className={c("k")}>{t("ven.poolAssets")}</span></div>
                    <div><b><Roll text={usdc(poolNow ? poolNow.liquid : pool.liquidAssets)} /></b><span className={c("k")}>{t("ven.availLiq")}</span></div>
                    <div><b><Roll text={String(held)} /></b><span className={c("k")}>{t("ven.held")}</span></div>
                    <div><b>{pool.treasuryCoverage === null ? "–" : pct((pool.treasuryCoverage * 10_000n) / 10n ** 18n)}</b><span className={c("k")}>{t("ven.coverage", { company: COMPANY })}</span></div>
                  </div>
                  {pool.timelock ? (
                    <div className={c("tl")}>
                      <span>{r("ven.timelock", { s: String(pool.timelock.minDelay) })}</span>
                      <ul>
                        {(mock ? MV!.scheduled.map((s, i) => ({ id: `s${i}`, what: s.what, eta: s.eta })) : scheduled.map((s) => ({ id: s.id, what: poolCall(s.data), eta: s.time !== null ? s.time + s.delay : null }))).map((s) => (
                          <li key={s.id}><span>{s.what}</span><b>{s.eta === null ? t("ven.etaPending") : t("ven.after", { at: utcTime(s.eta, false) })}</b></li>
                        ))}
                        {!mock && scheduled.length === 0 ? <li><span>{t("ven.noChange")}</span></li> : null}
                      </ul>
                    </div>
                  ) : null}
                  {mock ? <div className={c("held")} aria-hidden="true">
                    {Array.from({ length: Math.min(Math.max(held, 1) + (sold || settled ? 0 : 1), 9) }, (_, i) => {
                      const slot = i === Math.min(held, 8) && !sold;
                      return <span key={i} ref={slot ? slotRef : undefined} className={c("mini", slot && "slotm", mock && settled && i === held && "settled")} />;
                    })}
                  </div> : null}
                </>
              )}
            </div>
          </div>
          {err ? <p className={c("sheetErr")} role="alert">{err}</p> : null}
        </section>

        <section className={c("pn", "v-settle")} data-beat-key="reputation" aria-labelledby="v-t">
          <div className={c("pn-h")}><h2 id="v-t">{t("ven.settleOn")}</h2><span className={c("k")}>{t("ven.anyone")}</span></div>
          {!termVendor && !mock ? <Empty title={snap ? t("ven.noTerm") : note ?? t("common.notDeployed")} /> : (
            <>
              <div className={c("repn")}><Roll className={c("hero-n")} text={String(mock ? MV ? (settled ? 12 : 11) : 0 : termVendor!.settledCount)} /><span>{t("ven.settledDisputed", { d: String(mock ? 0n : termVendor!.disputedCount) })}</span></div>
              <span className={c("k")}>{t("ven.history", { vendor: termVendorName })}</span>
              <ul className={c("hist")}>
                {mock ? (
                  <>
                    {settled ? <li className={c("new")}><span>Receivable #7 · {usdc(MV!.receivable.amount)} paid on time</span><span>{utcDate(MV!.receivable.dueAt)}</span></li> : null}
                    {MV!.history.map((h) => <li key={String(h.id)}><span>Receivable #{String(h.id)} · {usdc(h.amount)} paid on time</span><span>{h.date}</span></li>)}
                  </>
                ) : history.length ? history.map((h) => <li key={h.id}><span>{t("ven.histLine", { id: String(h.rid), v: usdc(h.paid) })}</span><span><Tx hash={h.tx} live prefix="" /></span></li>)
                  : <li><span>{t("ven.noSettlement")}</span><span /></li>}
                {!mock && lastRep ? <li><span>{t("ven.repEntry", { v: `${lastRep.value > 0n ? "+" : ""}${String(lastRep.value)}` })} · {lastRep.ok ? t("ven.written") : t("ven.refused")}</span><span><Tx hash={lastRep.tx} live prefix="" /></span></li> : null}
              </ul>
              {R ? (
                <button className={c("btn", "btn-ink", "btn-sm", settled && "done")} type="button" disabled={settled || !!busy || (mock ? stage < 2 : !due)}
                  onClick={() => (mock ? mockSettle() : run("settle", [sold
                    ? { address: pool!.address, abi: poolAbi, functionName: "collect", args: [snap!.treasury.address, R.id] }
                    : { address: snap!.treasury.address, abi: treasuryAbi, functionName: "settle", args: [R.id] }]))}>
                  {settled ? <>{t("ven.settledBtn")} · <Tx hash={MV!.settleTx} live={false} /></> : busy === "settle" ? t("ven.settling") : !mock && !due ? t("ven.settleOnDate", { id: String(R.id), at: DEMO_UNIT ? utcDateTime(R.dueAt, lang) : utcDate(R.dueAt, lang) }) : t("ven.settleBtn", { id: String(R.id) })}
                </button>
              ) : null}
            </>
          )}
        </section>

        <Calculator />
      </div>
      <p className={c("vhOnly")} aria-live="polite">{say}</p>
    </main>
  );
}

function poolCall(data: `0x${string}`): string {
  try {
    const d = decodeFunctionData({ abi: poolAbi, data });
    return `${d.functionName}(${(d.args ?? []).map((a) => (typeof a === "bigint" ? usdc(a) : String(a).slice(0, 10))).join(", ")})`;
  } catch {
    return "Owner call";
  }
}
