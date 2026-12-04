"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { decodeFunctionData, type Abi, type Address, type Hash } from "viem";
import { useWallet } from "@/lib/proofvault/wallet";
import { poolAbi, readGasUsed, readReceivable, receivablesAbi, treasuryAbi, type ReceivableView } from "@/lib/float402/chain";
import type { Activity } from "@/lib/float402/events";
import { callsIn, pct, usdc } from "@/lib/float402/format";
import { COMPANY } from "@/lib/float402/site";
import { send, txError } from "@/lib/float402/tx";
import { readNote, useF402 } from "./data";
import { c, Empty, Roll, Tx, utcDate, utcTime } from "./ui";

const DAY = 86_400n;
type Stage = 0 | 1 | 2 | 3; // mock: start, redeemed, sold, settled

function Calculator() {
  const [a, setA] = useState("10,000");
  const [d, setD] = useState("30");
  const [r, setR] = useState("1");
  const num = (v: string) => parseFloat(v.replace(/,/g, ""));
  const A = num(a), D = num(d), R = num(r) / 100;
  const ok = A > 0 && D >= 1 && R > 0 && R < 1;
  const f2 = (x: number) => x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <section className={c("pn", "v-calc")} aria-labelledby="v-c">
      <div className={c("pn-h")}><h2 id="v-c">Early payment calculator</h2></div>
      <div className={c("calc")}>
        <label>Invoice, USDC<input inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} /></label>
        <label>Days to due<input inputMode="numeric" value={d} onChange={(e) => setD(e.target.value)} /></label>
        <label>Discount, %<input inputMode="decimal" value={r} onChange={(e) => setR(e.target.value)} /></label>
      </div>
      <div className={c("calc-out")} aria-live="polite">
        <span className={c("k")}>Vendor gets today</span><span className={c("hero-n", "r")}>{ok ? f2(A * (1 - R)) : "–"}</span>
        <span className={c("k")}>Liquidity earns</span><span className={c("r")}>{ok ? f2(A * R) : "–"}</span>
        <span className={c("k")}>Gross, annualized</span><span className={c("r")}>{ok ? `≈ ${(R / (1 - R) * 365 / D * 100).toFixed(2)}%` : "Enter an amount, days ≥ 1, discount under 100%"}</span>
      </div>
      <p className={c("calc-note")}>Arithmetic, not a market rate: discount ÷ cash paid × 365 ÷ days. The pool&apos;s own price comes from the contract.</p>
    </section>
  );
}

export function VendorScreen() {
  const f = useF402();
  const note = readNote(f);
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
      setErr(txError(e));
    } finally {
      setBusy(null);
    }
  }

  /* ---------- mock clicks (TASARIM-v2 §5.4) ---------- */
  function mockRedeem() { setStage(1); setSay("100 calls paid in one transaction."); }
  function mockSell() {
    const a = nftRef.current?.getBoundingClientRect();
    const t = slotRef.current?.getBoundingClientRect();
    if (a && t && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setFlying(`translate(${t.left - a.left}px,${t.top - a.top}px) scale(${t.width / a.width})`);
      setTimeout(() => { setStage(2); setFlying(null); }, 950);
    } else setStage(2);
  }
  function mockSettle() { setStage(3); setSay("Receivable settled; +1 paid on time."); }

  const MV = mock?.vendor;
  const redeemed = mock ? stage >= 1 : !!redeem;
  const sold = mock ? stage >= 2 : !!(rcv && snap?.pool && rcv.holder.toLowerCase() === snap.pool.address.toLowerCase());
  const settled = mock ? stage >= 3 : false;
  const poolNow = MV ? (stage >= 3 ? MV.pool.settled : stage >= 2 ? MV.pool.sold : MV.pool.before) : null;
  const pool = snap?.pool;
  const held = poolNow ? Number(poolNow.held) : Number(pool?.openPositions ?? 0n);
  const now = snap?.time ?? 0n;

  // receivable card numbers: mock from the pool formula mirror, live from pool.quote()
  const R = MV ? { id: MV.receivable.id, amount: MV.receivable.amount, dueAt: MV.receivable.dueAt, holdbackBps: MV.receivable.holdbackBps, quote: MV.receivable.quote as ReceivableView["quote"] } : rcv;
  const days = R ? (R.dueAt > now ? (R.dueAt - now + DAY - 1n) / DAY : 0n) : 0n;
  const due = R ? now >= R.dueAt : false;

  return (
    <main className={c("view")} data-screen="vendor" aria-labelledby="v-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="v-h">Merchants get paid. Liquidity earns.</h1>
          <p>Pay-per-call vendors collect in one transaction. Term vendors sell their receivable and take cash today.</p>
        </div>
      </div>

      <div className={c("vg")}>
        <section className={c("pn", "v-redeem", redeemed && "redeemed")} data-beat-key="redeem-batch" aria-labelledby="v-r">
          <div className={c("pn-h")}><h2 id="v-r">{payNow ? `${payNow.label} collects` : "Pay-per-call vendor collects"}</h2><span className={c("k")}>Paid per call</span></div>
          {!snap ? <Empty title={note ?? "Not deployed yet"} /> : (
            <>
              <div className={c("slips")} aria-hidden="true">
                {mock ? Array.from({ length: 12 }, (_, i) => 11 - i).map((i) => (
                  <span key={i} className={c("slip", i === 0 && "top")} style={{ transform: redeemed ? "translate(0,0) scale(.92)" : `translate(${i * 3}px,${-i * 4.5}px)` }}>
                    {i === 0 ? <><b>Receipt #{MV!.redeem.lastNo.toLocaleString("en-US")}</b><span>cumulative {usdc(MV!.redeem.latestCumulative)}</span></> : null}
                  </span>
                )) : null}
                <span className={c("txchip")}>
                  <b>1 transaction</b>
                  <span>{mock ? <Tx hash={MV!.redeem.tx} live={false} /> : redeem ? <Tx hash={redeem.tx} live /> : null}{" · "}{(mock ? MV!.redeem.gasUsed : gas?.gas ?? 0n).toLocaleString("en-US")} gas</span>
                </span>
                {mock ? <span className={c("count")}>×100</span> : null}
              </div>
              {!mock && !redeem ? <Empty title="No redeem yet">The vendor proxy redeems the latest receipt on Fuji; it shows up here.</Empty> : (
                <div className={c("kv")}>
                  <div><span className={c("k")}>{mock ? "Receipts" : "Calls paid"}</span><span>{mock ? `#${MV!.redeem.firstNo.toLocaleString("en-US")} to #${MV!.redeem.lastNo.toLocaleString("en-US")}` : payNow?.pricePerCall ? String(callsIn(redeem!.amount, payNow.pricePerCall)) : "–"}</span></div>
                  <div><span className={c("k")}>Latest cumulative</span><span>{usdc(mock ? MV!.redeem.latestCumulative : redeem!.cumulative)}</span></div>
                  <div><span className={c("k")}>Already paid</span><span>{usdc(mock ? MV!.redeem.alreadyPaid : redeem!.cumulative - redeem!.amount)}</span></div>
                  <div className={c("em")}><span>{redeemed ? "Collected" : "To collect"}</span><span>{usdc(mock ? MV!.redeem.latestCumulative - MV!.redeem.alreadyPaid : redeem!.amount)} USDC</span></div>
                </div>
              )}
              {mock ? (
                <button className={c("btn", "btn-ink", redeemed && "done")} type="button" disabled={redeemed} onClick={mockRedeem}>{redeemed ? "Redeemed in 1 transaction" : "Redeem 100 receipts in one transaction"}</button>
              ) : null}
              {snap.vendorTreasury || mock ? (
                <div className={c("vt")}>
                  <span className={c("k")}>{payNow?.label ?? "Vendor"}&apos;s own Float402 treasury</span>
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
          <div className={c("pn-h")}><h2 id="v-s">{termVendor ? `${termVendor.label} sells a receivable` : "A term vendor sells a receivable"}</h2><span className={c("k")}>{termVendor ? `Net ${termVendor.termsDays} · ` : ""}priced by the pool contract</span></div>
          <div className={c("sell-body")}>
            <div className={c("nft-col")}>
              {!R ? <Empty title={snap ? "No open receivable" : note ?? "Not deployed yet"}>{snap ? "A receivable is minted when a term vendor redeems a receipt." : null}</Empty> : (
                <>
                  <div className={c("nft-slot")}>
                    {!sold ? (
                      <div ref={nftRef} className={c("nft", flying && "flying")} style={flying ? { transform: flying, opacity: 0 } : undefined}>
                        <div className={c("nt")}><b>Receivable #{String(R.id)}</b><span>ERC-721</span></div>
                        <div className={c("amt")}>{usdc(R.amount)}<small>USDC</small></div>
                        <div className={c("rows")}><div>Payer<b>{COMPANY}</b></div><div>Due<b>{utcDate(R.dueAt)}</b></div><div>Holdback<b>{pct(R.holdbackBps)}</b></div></div>
                      </div>
                    ) : null}
                    <div className={c("cash-in")}>
                      <span className={c("chip", "chip-lime")}>Paid now</span>
                      <b>{usdc(bought?.advance ?? R.quote?.advance ?? 0n)} <small>USDC</small></b>
                      <span className={c("k")}>Receivable #{String(R.id)} sold to the pool. {termVendor?.label ?? "The vendor"} has the cash today.</span>
                      <span className={c("k")}>{usdc(R.quote?.holdbackRoom ?? 0n)} held back until {utcDate(R.dueAt)}</span>
                    </div>
                  </div>
                  {!sold && R.quote ? (
                    <div className={c("offer")}>
                      <div className={c("em")}><span>Cash now</span><span>{usdc(R.quote.advance)} USDC</span></div>
                      <p className={c("k")}>{usdc(R.amount)} minus {usdc(R.quote.holdbackRoom)} holdback, minus {usdc(R.quote.discount)} discount ({String(days)} days{mock ? `, ${pct(MV!.receivable.rateBps)} a year` : ""})</p>
                    </div>
                  ) : null}
                  {!sold && R.quote ? (
                    <button className={c("btn", "btn-ink")} type="button" disabled={!!busy || (!mock && !!account && rcv?.holder.toLowerCase() !== account.toLowerCase())}
                      onClick={() => (mock ? mockSell() : run("sell", [
                        { address: snap!.treasury.receivables!, abi: receivablesAbi, functionName: "approve", args: [pool!.address, R.id] },
                        { address: pool!.address, abi: poolAbi, functionName: "sell", args: [snap!.treasury.address, R.id, R.quote!.advance] },
                      ]))}>
                      {busy === "sell" ? "Selling…" : !mock && !account ? "Connect wallet to sell" : `Sell to pool for ${usdc(R.quote.advance)} USDC`}
                    </button>
                  ) : null}
                  {!mock && rcv && account && rcv.holder.toLowerCase() !== account.toLowerCase() && !sold ? <p className={c("k")}>Only the token holder can sell it.</p> : null}
                </>
              )}
            </div>
            <div className={c("pool")}>
              <h3>Liquidity pool</h3><span className={c("k")}>ERC-4626 · idle cash earns in ProofVault</span>
              {!pool ? <Empty title={snap ? "Pool not deployed yet" : note ?? "Not deployed yet"} /> : (
                <>
                  <div className={c("pstats")}>
                    <div><b><Roll text={usdc(poolNow ? poolNow.totalAssets : pool.totalAssets)} /></b><span className={c("k")}>Pool assets</span></div>
                    <div><b><Roll text={usdc(poolNow ? poolNow.liquid : pool.liquidAssets)} /></b><span className={c("k")}>Available liquidity</span></div>
                    <div><b><Roll text={String(held)} /></b><span className={c("k")}>Receivables held</span></div>
                    <div><b>{pool.treasuryCoverage === null ? "–" : pct((pool.treasuryCoverage * 10_000n) / 10n ** 18n)}</b><span className={c("k")}>{COMPANY} coverage</span></div>
                  </div>
                  {pool.timelock ? (
                    <div className={c("tl")}>
                      <span>Owner: timelock, <b>{String(pool.timelock.minDelay)} s</b> delay. Changes are public first.</span>
                      <ul>
                        {(mock ? MV!.scheduled.map((s, i) => ({ id: `s${i}`, what: s.what, eta: s.eta })) : scheduled.map((s) => ({ id: s.id, what: poolCall(s.data), eta: s.time !== null ? s.time + s.delay : null }))).map((s) => (
                          <li key={s.id}><span>{s.what}</span><b>{s.eta === null ? "ETA pending" : `after ${utcTime(s.eta, false)} UTC`}</b></li>
                        ))}
                        {!mock && scheduled.length === 0 ? <li><span>No change scheduled</span></li> : null}
                      </ul>
                    </div>
                  ) : null}
                  <div className={c("held")} aria-hidden="true">
                    {Array.from({ length: Math.min(Math.max(held, 1) + (sold || settled ? 0 : 1), 9) }, (_, i) => {
                      const slot = i === Math.min(held, 8) && !sold;
                      return <span key={i} ref={slot ? slotRef : undefined} className={c("mini", slot && "slotm", mock && settled && i === held && "settled")} />;
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
          {err ? <p className={c("sheetErr")} role="alert">{err}</p> : null}
        </section>

        <section className={c("pn", "v-settle")} data-beat-key="reputation" aria-labelledby="v-t">
          <div className={c("pn-h")}><h2 id="v-t">Settle on the due date</h2><span className={c("k")}>Anyone can trigger it</span></div>
          {!termVendor && !mock ? <Empty title={snap ? "No term vendor yet" : note ?? "Not deployed yet"} /> : (
            <>
              <div className={c("repn")}><Roll className={c("hero-n")} text={String(mock ? MV ? (settled ? 12 : 11) : 0 : termVendor!.settledCount)} /><span>payments settled · {String(mock ? 0n : termVendor!.disputedCount)} disputed</span></div>
              <span className={c("k")}>{mock ? "Data API" : termVendor!.label}&apos;s payment-backed history, ERC-8004</span>
              <ul className={c("hist")}>
                {mock ? (
                  <>
                    {settled ? <li className={c("new")}><span>Receivable #7 · {usdc(MV!.receivable.amount)} paid on time</span><span>{utcDate(MV!.receivable.dueAt)}</span></li> : null}
                    {MV!.history.map((h) => <li key={String(h.id)}><span>Receivable #{String(h.id)} · {usdc(h.amount)} paid on time</span><span>{h.date}</span></li>)}
                  </>
                ) : history.length ? history.map((h) => <li key={h.id}><span>Receivable #{String(h.rid)} · {usdc(h.paid)} paid</span><span><Tx hash={h.tx} live prefix="" /></span></li>)
                  : <li><span>No settlement yet</span><span /></li>}
                {!mock && lastRep ? <li><span>ERC-8004 entry {lastRep.value > 0n ? "+" : ""}{String(lastRep.value)} · {lastRep.ok ? "written" : "registry refused"}</span><span><Tx hash={lastRep.tx} live prefix="" /></span></li> : null}
              </ul>
              {R ? (
                <button className={c("btn", "btn-ink", "btn-sm", settled && "done")} type="button" disabled={settled || !!busy || (mock ? stage < 2 : !due)}
                  onClick={() => (mock ? mockSettle() : run("settle", [sold
                    ? { address: pool!.address, abi: poolAbi, functionName: "collect", args: [snap!.treasury.address, R.id] }
                    : { address: snap!.treasury.address, abi: treasuryAbi, functionName: "settle", args: [R.id] }]))}>
                  {settled ? <>Settled · <Tx hash={MV!.settleTx} live={false} /></> : busy === "settle" ? "Settling…" : !mock && !due ? `Settle receivable #${String(R.id)} on ${utcDate(R.dueAt)}` : `Settle receivable #${String(R.id)}`}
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
