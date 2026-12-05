"use client";

import { useEffect, useRef, useState } from "react";
import type { Address, Hash } from "viem";
import type { AgentView, Snapshot, VendorView } from "@/lib/float402/chain";
import type { Activity } from "@/lib/float402/events";
import { useReceiptFeed } from "@/lib/float402/feed";
import { usdc } from "@/lib/float402/format";
import type { Step } from "@/lib/float402/mock";
import { readNote, useF402 } from "./data";
import { approveWithPasskey, keyLabel, Sheet, unbrakeData, useLocalKey, type SheetSigner } from "./passkey";
import { Addr, BrakeIcon, c, Empty, KeyIcon, Meter, Roll, Stat, Tx, utcTime } from "./ui";

type Row = { id: string; time: bigint | null; who: string; kind: "ok" | "redeemed" | "brake" | "refused"; no?: number; amount: bigint; tx?: Hash; cause?: number };
type Line = { id: string; time: bigint | null; label: string; amount: bigint };
type Pipe = { on: [boolean, boolean, boolean, boolean]; bad: boolean; tok: number; n1: React.ReactNode; n2: string; n3: string };

const IDLE_PIPE: Pipe = { on: [false, false, false, false], bad: false, tok: 12.5, n1: <><span className={c("code")}>402</span> Payment Required</>, n2: "EIP-712, cumulative", n3: "waiting for a call" };

function pickAgent(snap: Snapshot): { agent: AgentView; vendor: VendorView | null } | null {
  const withVendor = snap.agents.find((a) => snap.vendors.some((v) => v.termsDays === 0 && a.allowedVendors.includes(v.address)));
  const agent = withVendor ?? snap.agents[0];
  if (!agent) return null;
  const vendor = snap.vendors.find((v) => agent.allowedVendors.includes(v.address)) ?? null;
  return { agent, vendor };
}

function rowFlow(r: Row) {
  if (r.kind === "brake" || r.kind === "refused") {
    return <span className={c("flow")}><em className={c("c402")}>402</em><i className={c("ar")} /><em className={c("no")}>{r.kind === "brake" ? (r.cause === 4 ? "Frozen by the L1 control plane" : "Over the hourly limit, braked") : "Refused on-chain, agent braked"}</em></span>;
  }
  return (
    <span className={c("flow")}>
      <em className={c("c402")}>402</em><i className={c("ar")} />
      <em>{r.kind === "redeemed" ? "Redeemed on-chain" : `Receipt #${r.no?.toLocaleString("en-US")} signed`}</em><i className={c("ar")} />
      <em className={c("ok")}>{r.kind === "redeemed" ? "Paid" : "200 OK"}</em>
    </span>
  );
}

const sleep = (ms: number, alive: () => boolean) => new Promise<void>((res, rej) => setTimeout(() => (alive() ? res() : rej(new Error("stopped"))), ms));

export function PaymentsScreen() {
  const f = useF402();
  const note = readNote(f);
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
      pipe: IDLE_PIPE, pipeK: ["About 1 call every 2 s", ""] as [string, string],
    };
    setM(s);
    const put = (patch: Partial<typeof s>) => { s = { ...s, ...patch }; if (alive) setM(s); };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let k = 0;
    async function call(c0: Step) {
      const d = Math.round(420 * c0.speed * (reduced ? 0.1 : 1));
      const n1 = c0.refused ? <><span className={c("code")}>402</span> agent braked</> : <><span className={c("code")}>402</span> pay {usdc(c0.amount)} USDC</>;
      const n2 = c0.refused ? "not signed" : `#${(s.no + 1).toLocaleString("en-US")}, total ${usdc(s.cum + c0.amount)}`;
      const n3 = c0.refused ? "no response" : `200 OK, ${c0.out}`;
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
        put({ sec, rows: [row, ...s.rows].slice(0, 12), fresh: row.id, ...(c0.brake ? { braked: true, brakeAt: sec, pipeK: ["Braked on-chain", "bad"] as [string, string] } : {}) });
        if (c0.brake) setSay("try-on-agent braked on-chain.");
      } else {
        const no = s.no + 1;
        const row: Row = { id: `x${k}`, time: sec, who: "try-on-agent", kind: "ok", no, amount: c0.amount };
        const line: Line = { id: `y${k}`, time: sec, label: c0.label, amount: c0.amount };
        put({
          sec, no, cum: s.cum + c0.amount, used: s.used + c0.amount, rows: [row, ...s.rows].slice(0, 12), lines: [line, ...s.lines].slice(0, 14), fresh: row.id,
          ...(c0.burst ? { pipeK: ["Speeding up: 1 batch a second", "warn"] as [string, string] } : {}),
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
      put({ braked: false, pipeK: ["Unbraked by CFO passkey · Mock · not sent", ""], pipe: IDLE_PIPE });
      setSay("Brake lifted. try-on-agent is active.");
      (async () => {
        try {
          await sleep(900, ok);
          for (const step of P.after) await call(step);
        } catch { /* unmounted */ }
      })();
    };
    return () => { alive = false; };
  }, [mock]);

  /* ---------- live view ---------- */
  const snap = mock ? mock.snapshot() : f.snap.data;
  const pick = snap ? pickAgent(snap) : null;
  const agent = pick?.agent;
  const vendor = pick?.vendor ?? null;
  const items: Activity[] = f.live ? f.activity.items : [];
  const mine = agent ? items.filter((x) => (x.kind === "redeemed" || x.kind === "braked" || x.kind === "unbraked") && x.agent.toLowerCase() === agent.address.toLowerCase()) : [];
  const lastBrake = mine.find((x) => x.kind === "braked") as Extract<Activity, { kind: "braked" }> | undefined;
  const redeems = mine.filter((x) => x.kind === "redeemed") as Extract<Activity, { kind: "redeemed" }>[];

  let used = agent ? agent.hourlyLimit - agent.hourlyAvailable : 0n;
  let braked = agent ? agent.brakeCause !== 0 : false;
  let rows: Row[] = [];
  let lines: Line[] = [];
  let cum: bigint | null = redeems[0]?.cumulative ?? null;
  let pipe = IDLE_PIPE;
  let pipeK: [string, string] = [note ?? "Live on Fuji", ""];
  let meta: [string, string] = [redeems.length ? `${redeems.length} redeems scanned` : "no redeem yet", redeems[0] ? `req ${redeems[0].requestHash.slice(0, 6)}…${redeems[0].requestHash.slice(-4)}` : ""];
  let brakeAt: bigint | null = lastBrake?.time ?? null;
  let brakeTx: string | null = lastBrake?.tx ?? null;

  if (f.live && agent) {
    const feedMine = feed.entries.filter((e) => e.receipt.agent.toLowerCase() === agent.address.toLowerCase());
    if (feedMine.length) {
      // per-call receipts (F-08 demo agent's feed): newest last in the feed
      const list = [...feedMine].reverse();
      rows = list.slice(0, 12).map((e, i) => ({ id: `f${e.at}-${i}`, time: BigInt(Math.floor(e.at / 1000)), who: agent.label, kind: e.status === 200 ? "ok" : "refused", amount: i + 1 < list.length ? e.receipt.cumulative - list[i + 1].receipt.cumulative : 0n }));
      cum = list[0].receipt.cumulative;
      lines = rows.filter((r) => r.kind === "ok").map((r) => ({ id: r.id, time: r.time, label: "paid call", amount: r.amount }));
      meta = ["per-call receipts", `req ${list[0].receipt.requestHash.slice(0, 6)}…${list[0].receipt.requestHash.slice(-4)}`];
    } else {
      rows = mine.filter((x) => x.kind !== "unbraked").slice(0, 12).map((x) => (x.kind === "redeemed"
        ? { id: x.id, time: x.time, who: agent.label, kind: "redeemed" as const, amount: x.amount, tx: x.tx }
        : { id: x.id, time: x.time, who: agent.label, kind: "brake" as const, amount: 0n, tx: x.tx, cause: x.kind === "braked" ? x.cause : undefined }));
      lines = redeems.slice(0, 14).map((x) => ({ id: x.id, time: x.time, label: vendor?.pricePerCall ? `${String(x.amount / vendor.pricePerCall)} calls` : "redeem", amount: x.amount }));
    }
    const last = mine[0];
    if (braked) {
      pipe = { on: [true, true, false, false], bad: true, tok: 37.5, n1: <><span className={c("code")}>402</span> agent braked</>, n2: "not signed", n3: "no response" };
      pipeK = [agent.brakeCause === 4 ? "Frozen by the L1 control plane" : "Braked on-chain", "bad"];
    } else if (last?.kind === "redeemed") {
      pipe = { on: [true, true, true, true], bad: false, tok: 87.5, n1: <><span className={c("code")}>402</span> pay {usdc(last.amount)} USDC</>, n2: `total ${usdc(last.cumulative)}`, n3: "200 OK" };
    }
    if (!braked && agent.hourlyLimit > 0n && used * 100n >= agent.hourlyLimit * 95n) pipeK = ["Near the hourly limit", "warn"];
  }
  if (mock && m) {
    used = m.used; braked = m.braked; rows = m.rows; lines = m.lines; cum = m.cum; pipe = m.pipe; pipeK = m.pipeK;
    meta = [`#${m.no.toLocaleString("en-US")}`, `EIP-712 sig ${mock.channel.sig}`];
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
    ? approver.keys.map((k, i) => ({ label: keyLabel(k.qx, i, localKey, mock?.KEY_NAMES), state: localKey && localKey.qx.toLowerCase() === k.qx.toLowerCase() ? "turn" : "", note: localKey && localKey.qx.toLowerCase() === k.qx.toLowerCase() ? "Your turn" : "Standing by" }))
    : null;

  return (
    <main className={c("view")} data-screen="payments" aria-labelledby="l-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="l-h">Autonomous, but never uncontrolled.</h1>
          <p>{agent ? `${agent.label} pays ${vendor?.label ?? "its vendor"} per call, through our x402 vendor proxy in front of an LLM API.` : "Agents pay per call through our x402 vendor proxy in front of an LLM API."}</p>
        </div>
      </div>

      <div className={c("pg")}>
        <div className={c("pg-left")}>
          <section className={c("pn", "hm", braked && "braked")} data-beat-key="speed-meter" aria-labelledby="hm-h">
            {!agent ? <Empty title={note ?? "No agent yet"} /> : (
              <>
                <div className={c("hm-top")}><b id="hm-h">{agent.label} · this hour</b><Stat kind={braked ? "braked" : "active"} /></div>
                <div className={c("hm-v")}><Roll className={c("hero-n")} text={usdc(used)} /><span className={c("of")}>of {usdc(limit)} USDC hourly limit · refills continuously</span></div>
                <Meter used={used} limit={limit} label={`${agent.label} spent this hour`} tone={tone} />
                <div className={c("hm-others")}>
                  {others.map((o) => <span key={o.address}><b>{o.label}</b> {o.hourlyAvailable >= o.hourlyLimit ? "idle" : `${usdc(o.hourlyLimit - o.hourlyAvailable)} of ${usdc(o.hourlyLimit)}`}</span>)}
                </div>
              </>
            )}
            <div className={c("plate")} data-beat-key="brake" inert={!braked}>
              <div>
                <div className={c("pt")}><BrakeIcon />{byControlPlane ? "Frozen by the L1 control plane." : "Braked on-chain."}</div>
                <div className={c("ps")}>
                  {byControlPlane
                    ? <>A passkey-signed order from our L1 froze this agent{brakeAt ? ` at ${utcTime(brakeAt)}` : ""}. New spend is refused on-chain.</>
                    : <>Hourly limit {usdc(limit)} reached{brakeAt ? ` at ${utcTime(brakeAt)}` : ""}. New spend is refused on-chain.</>}{" "}
                  {brakeTx ? <Tx hash={brakeTx} live={f.live} /> : null}
                </div>
              </div>
              <button className={c("btn", "btn-lime")} type="button" onClick={() => setDialog(true)}><KeyIcon />Unbrake with passkey</button>
            </div>
          </section>

          <section className={c("pn")} aria-labelledby="l-cc">
            <div className={c("pn-h")}><h2 id="l-cc">Current call</h2><span className={c("pipe-k", pipeK[1])}>{pipeK[0]}</span></div>
            <div className={c("track")}>
              <div className={c("rail")} />
              <i className={c("tok", pipe.bad && "bad")} style={{ left: `${pipe.tok}%`, transition: "left 380ms var(--ease-std), background-color .3s" }} />
              <div className={c("node", pipe.on[0] && "on")}><span className={c("dot")} /><b>{agent?.label ?? "agent"}</b><small className={c("code")}>POST /v1/chat</small></div>
              <div className={c("node", pipe.on[1] && "on", pipe.bad && "bad")}><span className={c("dot")} /><b>Vendor proxy</b><small>{pipe.n1}</small></div>
              <div className={c("node", pipe.on[2] && "on")}><span className={c("dot")} /><b>Signed receipt</b><small>{pipe.n2}</small></div>
              <div className={c("node", pipe.on[3] && "on")}><span className={c("dot")} /><b>{vendor?.label ?? "LLM API"}</b><small>{pipe.n3}</small></div>
            </div>
          </section>

          <section className={c("pn", "log")} data-beat-key="receipt-stream" aria-labelledby="l-st">
            <div className={c("pn-h")}><h2 id="l-st">Payment stream</h2><span className={c("k")}>{f.live && !feed.entries.length ? "on-chain redeems, newest first" : "x402, newest first"}</span></div>
            {!snap ? <Empty title={note ?? "Not deployed yet"} /> : rows.length === 0 ? <Empty title="No payment yet">Redeems appear here as the vendor proxy settles receipts on Fuji.</Empty> : (
              <ol aria-live="off">
                {rows.map((r) => (
                  <li key={r.id} className={c(r.kind === "brake" || r.kind === "refused" ? "refused" : null, m?.fresh === r.id && "fresh")}>
                    <time>{utcTime(r.time)}</time><span className={c("lw")}>{r.who}</span>{rowFlow(r)}
                    <span className={c("amt")}>{r.kind === "brake" || r.kind === "refused" ? "0.00" : `+${usdc(r.amount)}`}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <p className={c("vhOnly")} aria-live="polite">{say || (braked ? `${agent?.label} braked on-chain.` : "")}</p>
        </div>

        <div className={c("pg-right")}>
          <div className={c("rcpt", "live-rc")}>
            <div className={c("slot")} />
            <div className={c("paper")}>
              <div className={c("rc-route")}><span><b>{agent?.label ?? "agent"}</b> to <b>{vendor?.label ?? "vendor"}</b></span>{agent ? <Addr value={agent.address} live={f.live} /> : null}</div>
              <div className={c("rc-label")}>Cumulative receipt, since the channel opened</div>
              <div className={c("rc-total")}>{cum !== null ? <Roll text={usdc(cum)} /> : <span className={c("dash")}>–</span>}<span className={c("unit")}>USDC</span></div>
              <div className={c("rc-meta")}><span>{meta[0]}</span><span>{meta[1]}</span></div>
              <hr className={c("rc-rule")} />
              <div className={c("rc-lines")}>
                {lines.map((l, i) => (
                  <div key={l.id} className={c("rc-line", mock && i === 0 && m?.fresh?.startsWith("x") && "fresh")}><span>{utcTime(l.time)}</span><span>{l.label}</span><span className={c("amt")}>+{usdc(l.amount)}</span></div>
                ))}
              </div>
              <p className={c("rc-foot")}>The vendor redeems only the latest receipt.</p>
            </div>
          </div>
        </div>
      </div>

      {dialog && agent ? (
        <div className={c("scrim", "on")} onKeyDown={(e) => { if (e.key === "Escape") setDialog(false); }}>
          <div className={c("sheet")} role="dialog" aria-modal="true" aria-labelledby="sh-h">
            <Sheet
              idPrefix="sh" critical={!operational} required={required} count={0n} live={f.live}
              title={`Unbrake ${agent.label}`} sub="Lift the brake. Limits stay as they are."
              facts={[
                ["Change", "Lift brake"],
                ["Agent", <>{agent.label} <Addr value={agent.address} live={f.live} /></>],
                ["Hourly limit", `${usdc(agent.hourlyLimit)} USDC, unchanged`],
                ["Available now", `${usdc(mock ? (m ? limit - m.used : 0n) : agent.hourlyAvailable)} USDC`],
              ]}
              signers={signers}
              doneTitle="Brake lifted"
              autoFocus
              onDecline={() => setDialog(false)}
              onApprove={async (onStep, account) => {
                if (mock) {
                  await new Promise((r) => setTimeout(r, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 300 : 1700));
                  setTimeout(() => { setDialog(false); setTimeout(() => afterRef.current(), 350); }, 1300);
                  return { hash: null, executed: true };
                }
                if (!approver || !snap) throw new Error("The treasury owner is not a passkey approver yet.");
                const r = await approveWithPasskey({ approver, target: snap.treasury.address, data: unbrakeData(agent.address as Address), account: account!, credentialId: localKey?.credentialId ?? null, onStep });
                f.refresh();
                return r;
              }}
            />
          </div>
        </div>
      ) : null}
    </main>
  );
}
