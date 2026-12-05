"use client";

import { useEffect, useRef, useState } from "react";
import type { Address, Hash } from "viem";
import type { AgentView, Snapshot, VendorView } from "@/lib/float402/chain";
import type { Activity } from "@/lib/float402/events";
import { useReceiptFeed } from "@/lib/float402/feed";
import { usdc } from "@/lib/float402/format";
import type { Step } from "@/lib/float402/mock";
import { readNote, useF402 } from "./data";
import { entityLabel, useI18n } from "./i18n";
import type { TKey, TParams, PluralBase } from "@/lib/i18n";
import { approveWithPasskey, keyLabel, Sheet, unbrakeData, useLocalKey, type SheetSigner } from "./passkey";
import { Addr, BrakeIcon, c, Empty, KeyIcon, Meter, Roll, Stat, Tx, utcTime } from "./ui";

type Row = { id: string; time: bigint | null; who: string; kind: "ok" | "redeemed" | "brake" | "refused"; no?: number; amount: bigint; tx?: Hash; cause?: number };
type Line = { id: string; time: bigint | null; label: string; amount: bigint };
type Pipe = { on: [boolean, boolean, boolean, boolean]; bad: boolean; tok: number; n1: React.ReactNode; n2: string; n3: string };

type T = (key: TKey | PluralBase, params?: TParams) => string;
const idlePipe = (t: T): Pipe => ({
  on: [false, false, false, false], bad: false, tok: 12.5,
  n1: <><span className={c("code")}>402</span> {t("pay.idle1")}</>, n2: t("pay.idle2"), n3: t("pay.idle3"),
});

function pickAgent(snap: Snapshot): { agent: AgentView; vendor: VendorView | null } | null {
  const withVendor = snap.agents.find((a) => snap.vendors.some((v) => v.termsDays === 0 && a.allowedVendors.includes(v.address)));
  const agent = withVendor ?? snap.agents[0];
  if (!agent) return null;
  const vendor = snap.vendors.find((v) => agent.allowedVendors.includes(v.address)) ?? null;
  return { agent, vendor };
}

function rowFlow(r: Row, t: T) {
  if (r.kind === "brake" || r.kind === "refused") {
    return <span className={c("flow")}><em className={c("c402")}>402</em><i className={c("ar")} /><em className={c("no")}>{r.kind === "brake" ? (r.cause === 4 ? t("pay.frozen") : t("pay.overLimit")) : t("pay.refused")}</em></span>;
  }
  return (
    <span className={c("flow")}>
      <em className={c("c402")}>402</em><i className={c("ar")} />
      <em>{r.kind === "redeemed" ? t("pay.redeemed") : t("pay.receiptSigned", { no: r.no?.toLocaleString("en-US") ?? "" })}</em><i className={c("ar")} />
      <em className={c("ok")}>{r.kind === "redeemed" ? t("pay.paid") : "200 OK"}</em>
    </span>
  );
}

const sleep = (ms: number, alive: () => boolean) => new Promise<void>((res, rej) => setTimeout(() => (alive() ? res() : rej(new Error("stopped"))), ms));

export function PaymentsScreen() {
  const f = useF402();
  const { t, lang } = useI18n();
  const note = readNote(f, lang);
  const mock = f.mode === "mock" ? f.mock : null;
  const [localKey] = useLocalKey();
  const feed = useReceiptFeed(f.live);
  const [dialog, setDialog] = useState(false);
  const [say, setSay] = useState("");

  /* ---------- mock timeline (TASARIM-v2 §5.3) ---------- */
  const [m, setM] = useState<{ used: bigint; cum: bigint; no: number; sec: bigint; braked: boolean; rows: Row[]; lines: Line[]; pipe: Pipe; pipeK: [string, string]; brakeAt: bigint | null; fresh: string | null } | null>(null);
  const afterRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!mock) return;
    let alive = true;
    const ok = () => alive;
    const P = mock.payments;
    const ch = mock.channel;
    let s = {
      used: P.hourStartUsed, cum: ch.startCumulative, no: ch.startNo, sec: P.startTime, braked: false, brakeAt: null as bigint | null, fresh: null as string | null,
      rows: [
        { id: "r4", time: ch.rows[0].time, who: "try-on-agent", kind: "ok", no: ch.rows[0].no, amount: ch.rows[0].amount },
        { id: "r3", time: ch.rows[0].time - 1n, who: "research-agent", kind: "ok", no: 911, amount: 50_000n },
        { id: "r2", time: ch.rows[1].time, who: "try-on-agent", kind: "ok", no: ch.rows[1].no, amount: ch.rows[1].amount },
        { id: "r1", time: ch.rows[3].time, who: "try-on-agent", kind: "ok", no: ch.rows[3].no, amount: ch.rows[3].amount },
      ] as Row[],
      lines: ch.rows.map((r, i) => ({ id: `l${i}`, time: r.time, label: r.label, amount: r.amount })) as Line[],
      pipe: idlePipe(t), pipeK: [t("pay.mockPace"), ""] as [string, string],
    };
    setM(s);
    const put = (patch: Partial<typeof s>) => { s = { ...s, ...patch }; if (alive) setM(s); };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let k = 0;
    async function call(c0: Step) {
      const d = Math.round(420 * c0.speed * (reduced ? 0.1 : 1));
      const n1 = <><span className={c("code")}>402</span> {c0.refused ? t("pay.agentBraked") : t("pay.pay", { v: usdc(c0.amount) })}</>;
      const n2 = c0.refused ? t("pay.notSigned") : t("pay.mockSignedTotal", { n: (s.no + 1).toLocaleString("en-US"), v: usdc(s.cum + c0.amount) });
      const images = c0.out ? Number.parseInt(c0.out, 10) : 0;
      const n3 = c0.refused ? t("pay.noResponse") : images ? `200 OK · ${t("pay.mockImages", { n: images })}` : "200 OK";
      put({ pipe: { on: [true, false, false, false], bad: false, tok: 37.5, n1, n2, n3 } });
      await sleep(d * 1.5, ok);
      if (c0.refused) {
        put({ pipe: { on: [true, true, false, false], bad: true, tok: 37.5, n1, n2, n3 } });
      } else {
        put({ pipe: { on: [true, true, false, false], bad: false, tok: 62.5, n1, n2, n3 } });
        await sleep(d, ok);
        put({ pipe: { on: [true, true, true, false], bad: false, tok: 87.5, n1, n2, n3 } });
        await sleep(d, ok);
        put({ pipe: { on: [true, true, true, true], bad: false, tok: 87.5, n1, n2, n3 } });
      }
      await sleep(d * 0.4, ok);
      const sec = s.sec + (c0.burst ? 1n : 2n + (s.sec % 2n));
      k++;
      if (c0.refused) {
        const row: Row = { id: `x${k}`, time: sec, who: "try-on-agent", kind: c0.brake ? "brake" : "refused", amount: 0n };
        put({ sec, rows: [row, ...s.rows].slice(0, 12), fresh: row.id, ...(c0.brake ? { braked: true, brakeAt: sec, pipeK: [t("pay.brakedOnChain"), "bad"] as [string, string] } : {}) });
        if (c0.brake) setSay(t("pay.sayBraked", { agent: t("entity.tryOnAgent") }));
      } else {
        const no = s.no + 1;
        const row: Row = { id: `x${k}`, time: sec, who: "try-on-agent", kind: "ok", no, amount: c0.amount };
        const line: Line = { id: `y${k}`, time: sec, label: c0.label, amount: c0.amount };
        put({
          sec, no, cum: s.cum + c0.amount, used: s.used + c0.amount, rows: [row, ...s.rows].slice(0, 12), lines: [line, ...s.lines].slice(0, 14), fresh: row.id,
          ...(c0.burst ? { pipeK: [t("pay.mockBurst"), "warn"] as [string, string] } : {}),
        });
      }
      await sleep(c0.gapMs * (reduced ? 0.1 : 1), ok);
    }
    (async () => {
      try {
        await sleep(700, ok);
        for (const step of P.plan) await call(step);
        await sleep(1300, ok);
        setDialog(true);
      } catch { /* unmounted */ }
    })();
    afterRef.current = () => {
      put({ braked: false, pipeK: [t("pay.mockUnbraked"), ""], pipe: idlePipe(t) });
      setSay(t("pay.mockActive", { agent: t("entity.tryOnAgent") }));
      (async () => {
        try {
          await sleep(900, ok);
          for (const step of P.after) await call(step);
        } catch { /* unmounted */ }
      })();
    };
    return () => { alive = false; };
  }, [mock, t]);

  /* ---------- live view ---------- */
  const snap = mock ? mock.snapshot() : f.snap.data;
  const pick = snap ? pickAgent(snap) : null;
  const agent = pick?.agent;
  const vendor = pick?.vendor ?? null;
  const agentName = agent ? entityLabel(agent.label, t) : t("common.agent");
  const vendorName = vendor ? entityLabel(vendor.label, t) : t("common.vendor");
  const requestRef = (hash: string) => t("pay.req", { hash: `${hash.slice(0, 6)}…${hash.slice(-4)}` });
  const items: Activity[] = f.live ? f.activity.items : [];
  const mine = agent ? items.filter((x) => (x.kind === "redeemed" || x.kind === "braked" || x.kind === "unbraked") && x.agent.toLowerCase() === agent.address.toLowerCase()) : [];
  const lastBrake = mine.find((x) => x.kind === "braked") as Extract<Activity, { kind: "braked" }> | undefined;
  const redeems = mine.filter((x) => x.kind === "redeemed") as Extract<Activity, { kind: "redeemed" }>[];

  let used = agent ? agent.hourlyLimit - agent.hourlyAvailable : 0n;
  let braked = agent ? agent.brakeCause !== 0 : false;
  let rows: Row[] = [];
  let lines: Line[] = [];
  let cum: bigint | null = redeems[0]?.cumulative ?? null;
  let pipe = idlePipe(t);
  let pipeK: [string, string] = [note ?? t("pay.liveFuji"), ""];
  let meta: [string, string] = [redeems.length ? t("pay.scanned", { n: redeems.length }) : t("pay.noRedeem"), redeems[0] ? requestRef(redeems[0].requestHash) : ""];
  let brakeAt: bigint | null = lastBrake?.time ?? null;
  let brakeTx: string | null = lastBrake?.tx ?? null;

  if (f.live && agent) {
    const feedMine = feed.entries.filter((e) => e.receipt.agent.toLowerCase() === agent.address.toLowerCase());
    if (feedMine.length) {
      // per-call receipts (F-08 demo agent's feed): newest last in the feed
      const list = [...feedMine].reverse();
      rows = list.slice(0, 12).map((e, i) => ({ id: `f${e.at}-${i}`, time: BigInt(Math.floor(e.at / 1000)), who: agent.label, kind: e.status === 200 ? "ok" : "refused", amount: i + 1 < list.length ? e.receipt.cumulative - list[i + 1].receipt.cumulative : 0n }));
      cum = list[0].receipt.cumulative;
      lines = rows.filter((r) => r.kind === "ok").map((r) => ({ id: r.id, time: r.time, label: t("pay.paidCall"), amount: r.amount }));
      meta = [t("pay.perCall"), requestRef(list[0].receipt.requestHash)];
    } else {
      rows = mine.filter((x) => x.kind !== "unbraked").slice(0, 12).map((x) => (x.kind === "redeemed"
        ? { id: x.id, time: x.time, who: agent.label, kind: "redeemed" as const, amount: x.amount, tx: x.tx }
        : { id: x.id, time: x.time, who: agent.label, kind: "brake" as const, amount: 0n, tx: x.tx, cause: x.kind === "braked" ? x.cause : undefined }));
      lines = redeems.slice(0, 14).map((x) => ({ id: x.id, time: x.time, label: vendor?.pricePerCall ? t("calls", { n: Number(x.amount / vendor.pricePerCall) }) : t("land.redeem"), amount: x.amount }));
    }
    const last = mine[0];
    if (braked) {
      pipe = { on: [true, true, false, false], bad: true, tok: 37.5, n1: <><span className={c("code")}>402</span> {t("pay.agentBraked")}</>, n2: t("pay.notSigned"), n3: t("pay.noResponse") };
      pipeK = [agent.brakeCause === 4 ? t("pay.frozen") : t("pay.brakedOnChain"), "bad"];
    } else if (last?.kind === "redeemed") {
      pipe = { on: [true, true, true, true], bad: false, tok: 87.5, n1: <><span className={c("code")}>402</span> {t("pay.pay", { v: usdc(last.amount) })}</>, n2: t("pay.total", { v: usdc(last.cumulative) }), n3: "200 OK" };
    }
    if (!braked && agent.hourlyLimit > 0n && used * 100n >= agent.hourlyLimit * 95n) pipeK = [t("pay.nearLimit"), "warn"];
  }
  if (mock && m) {
    used = m.used; braked = m.braked; rows = m.rows; lines = m.lines; cum = m.cum; pipe = m.pipe; pipeK = m.pipeK;
    meta = [`#${m.no.toLocaleString("en-US")}`, t("pay.sig", { hash: mock.channel.sig })];
    brakeAt = m.brakeAt; brakeTx = mock.payments.brakeTx;
  }
  const byControlPlane = !mock && braked && agent?.brakeCause === 4;
  const limit = agent?.hourlyLimit ?? 0n;
  const tone = braked ? "bad" : limit > 0n && used * 100n >= limit * 95n ? "warn" : undefined;
  const others = snap?.agents.filter((a) => a.address !== agent?.address).slice(0, 2) ?? [];
  const approver = snap?.approver ?? null;
  const operational = approver ? approver.unbrakeOperational : true;
  const required = approver ? (operational ? approver.opThreshold : approver.critThreshold) : 1n;
  const signers: SheetSigner[] | null = !operational && approver
    ? approver.keys.map((k, i) => ({ label: keyLabel(k.qx, i, localKey, mock?.KEY_NAMES, t), state: localKey && localKey.qx.toLowerCase() === k.qx.toLowerCase() ? "turn" : "", note: localKey && localKey.qx.toLowerCase() === k.qx.toLowerCase() ? t("sheet.yourTurn") : t("sheet.standingBy") }))
    : null;

  return (
    <main className={c("view", "payments-view")} data-screen="payments" aria-labelledby="l-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="l-h">{t("pay.h1")}</h1>
          <p>{agent && vendor?.pricePerCall != null ? t("pay.subAgent", { agent: agentName, vendor: vendorName, price: usdc(vendor.pricePerCall) }) : t("pay.sub")}</p>
        </div>
      </div>

      <div className={c("pg")}>
        <div className={c("pg-left")}>
          <section className={c("pn", "hm", braked && "braked")} data-beat-key="speed-meter" aria-labelledby="hm-h">
            {!agent ? <Empty title={note ?? t("pay.noAgent")} /> : (
              <>
                <div className={c("hm-top")}><b id="hm-h">{t("pay.thisHour", { agent: agentName })}</b><Stat kind={braked ? "braked" : "active"} /></div>
                <div className={c("hm-v")}><Roll className={c("hero-n")} text={usdc(used)} /><span className={c("of")}>{t("pay.ofLimit", { v: usdc(limit) })}</span></div>
                <Meter used={used} limit={limit} label={t("pay.spentHour", { agent: agentName })} tone={tone} />
                <div className={c("hm-others")}>
                  {others.map((o) => <span key={o.address}><b>{entityLabel(o.label, t)}</b> {o.hourlyAvailable >= o.hourlyLimit ? t("pay.idle") : t("pay.xOfY", { x: usdc(o.hourlyLimit - o.hourlyAvailable), y: usdc(o.hourlyLimit) })}{" "}<Addr value={o.address} live={f.live} /></span>)}
                </div>
              </>
            )}
            <div className={c("plate")} data-beat-key="brake" inert={!braked}>
              <div>
                <div className={c("pt")}><BrakeIcon />{byControlPlane ? t("pay.frozenDot") : t("pay.brakedDot")}</div>
                <div className={c("ps")}>
                  {byControlPlane
                    ? <>{t(brakeAt ? "pay.cpAt" : "pay.cp", { at: brakeAt ? utcTime(brakeAt) : "" })}</>
                    : <>{t(brakeAt ? "pay.limitAt" : "pay.limit", { v: usdc(limit), at: brakeAt ? utcTime(brakeAt) : "" })}</>}{" "}
                  {brakeTx ? <Tx hash={brakeTx} live={f.live} /> : null}
                </div>
              </div>
              <button className={c("btn", "btn-lime")} type="button" onClick={() => setDialog(true)}><KeyIcon />{t("pay.unbrakeBtn")}</button>
            </div>
          </section>

          <section className={c("pn")} aria-labelledby="l-cc">
            <div className={c("pn-h")}><h2 id="l-cc">{t("pay.current")}</h2><span className={c("pipe-k", pipeK[1])}>{pipeK[0]}</span></div>
            <div className={c("track")}>
              <div className={c("rail")} />
              <i className={c("tok", pipe.bad && "bad")} style={{ left: `${pipe.tok}%`, transition: "left 380ms var(--ease-std), background-color .3s" }} />
              <div className={c("node", pipe.on[0] && "on")}><span className={c("dot")} /><b>{agentName}</b><small className={c("code")}>POST /v1/chat</small></div>
              <div className={c("node", pipe.on[1] && "on", pipe.bad && "bad")}><span className={c("dot")} /><b>{t("pay.proxy")}</b><small>{pipe.n1}</small></div>
              <div className={c("node", pipe.on[2] && "on")}><span className={c("dot")} /><b>{t("pay.signedReceipt")}</b><small>{pipe.n2}</small></div>
              <div className={c("node", pipe.on[3] && "on")}><span className={c("dot")} /><b>{vendor ? vendorName : t("pay.llmApi")}</b><small>{pipe.n3}</small></div>
            </div>
          </section>

          <section className={c("pn", "log")} data-beat-key="receipt-stream" aria-labelledby="l-st">
            <div className={c("pn-h")}><h2 id="l-st">{t("pay.stream")}</h2><span className={c("k")}>{f.live && !feed.entries.length ? t("pay.onChainNewest") : t("pay.x402Newest")}</span></div>
            {!snap ? <Empty title={note ?? t("common.notDeployed")} /> : rows.length === 0 ? <Empty title={t("pay.noPayment")}>{t("pay.noPaymentBody")}</Empty> : (
              <ol aria-live="off">
                {rows.map((r) => (
                  <li key={r.id} className={c(r.kind === "brake" || r.kind === "refused" ? "refused" : null, m?.fresh === r.id && "fresh")}>
                    <time>{utcTime(r.time)}</time><span className={c("lw")}>{entityLabel(r.who, t)}</span>{rowFlow(r, t)}
                    <span className={c("amt")}>{r.kind === "brake" || r.kind === "refused" ? "0.00" : `+${usdc(r.amount)}`}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <p className={c("vhOnly")} aria-live="polite">{say || (braked ? t("pay.sayBraked", { agent: agentName }) : "")}</p>
        </div>

        <div className={c("pg-right")}>
          <div className={c("rcpt", "live-rc")}>
            <div className={c("slot")} />
            <div className={c("paper")}>
              <div className={c("rc-route")}>
                <span className={c("payment-party")}><b>{agentName}</b>{agent ? <Addr value={agent.address} live={f.live} /> : null}</span>
                {" → "}
                <span className={c("payment-party")}><b>{vendorName}</b>{vendor ? <Addr value={vendor.address} live={f.live} /> : null}</span>
              </div>
              <div className={c("rc-label")}>{t("pay.cumSince")}</div>
              <div className={c("rc-total")}>{cum !== null ? <Roll text={usdc(cum)} /> : <span className={c("dash")}>–</span>}<span className={c("unit")}>USDC</span></div>
              <div className={c("rc-meta")}><span>{meta[0]}</span><span>{meta[1]}</span></div>
              <hr className={c("rc-rule")} />
              <div className={c("rc-lines")}>
                {lines.map((l, i) => (
                  <div key={l.id} className={c("rc-line", mock && i === 0 && m?.fresh?.startsWith("x") && "fresh")}><span>{utcTime(l.time)}</span><span>{mock ? entityLabel(l.label, t) : l.label}</span><span className={c("amt")}>+{usdc(l.amount)}</span></div>
                ))}
              </div>
              <p className={c("rc-foot")}>{t("pay.latestOnly")}</p>
            </div>
          </div>
        </div>
      </div>

      {dialog && agent ? (
        <div className={c("scrim", "on")} onKeyDown={(e) => { if (e.key === "Escape") setDialog(false); }}>
          <div className={c("sheet")} role="dialog" aria-modal="true" aria-labelledby="sh-h">
            <Sheet
              idPrefix="sh" critical={!operational} required={required} count={0n} live={f.live}
              title={t("sheet.unbrake", { agent: agentName })} sub={t("sheet.unbrakeSub")}
              facts={[
                [t("sheet.change"), t("sheet.liftBrake")],
                [t("sheet.agent"), <>{agentName} <Addr value={agent.address} live={f.live} /></>],
                [t("sheet.hourlyLimit"), t("sheet.unchanged", { v: usdc(agent.hourlyLimit) })],
                [t("sheet.availNow"), `${usdc(mock ? (m ? limit - m.used : 0n) : agent.hourlyAvailable)} USDC`],
              ]}
              signers={signers}
              doneTitle={t("sheet.brakeLifted")}
              autoFocus
              onDecline={() => setDialog(false)}
              onApprove={async (onStep, account, via) => {
                if (mock) {
                  await new Promise((r) => setTimeout(r, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 300 : 1700));
                  setTimeout(() => { setDialog(false); setTimeout(() => afterRef.current(), 350); }, 1300);
                  return { hash: null, executed: true };
                }
                if (!approver || !snap) throw new Error(t("sheet.notApprover"));
                const res = await approveWithPasskey({ approver, target: snap.treasury.address, data: unbrakeData(agent.address as Address), account, via, credentialId: localKey?.credentialId ?? null, onStep, t });
                f.refresh();
                return res;
              }}
            />
          </div>
        </div>
      ) : null}
    </main>
  );
}
