"use client";

import { useEffect, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { shortAddress } from "@/lib/format";
import type { Activity } from "@/lib/float402/events";
import { l1FreezeAgents } from "@/lib/float402/activity";
import { configAgents, isDeployed, controlReceiverAddress, l1Deployment } from "@/lib/float402/config";
import { creationOptions, spkiToXY } from "@/lib/float402/passkey";
import { brakeCauseText, usdc } from "@/lib/float402/format";
import { useRelayStatus, type RelayResponse } from "@/lib/float402/relay-client";
import { COMPANY, L1_CONTROL_PLANE } from "@/lib/float402/site";
import { readNote, useF402 } from "./data";
import { entityLabel, useI18n } from "./i18n";
import { dateLocale, type TKey } from "@/lib/i18n";
import {
  approveWithPasskey, bytesToB64url, describeAction, freezeFromL1, keyLabel, Sheet, unbrakeData, useLocalKey, usePendingApprovals,
  type SheetSigner,
} from "./passkey";
import { Addr, c, CheckIcon, FingerprintPaths, KeyIcon, Tx, utcDate, utcTime } from "./ui";

/** F-12: agents the L1 may freeze; on the live deployment that is the dedicated L1-demo agent (F-08b decision 3). */
function l1Agents(items: Activity[]): { address: Address; dailyLimit: bigint }[] {
  return l1FreezeAgents(items, configAgents);
}

const L1_KEY = "l1-freeze";

const SELECTOR_NAMES: Record<string, TKey> = { "0x61f658b5": "appr.selUnbrake", "0x9a32bbc0": "appr.selLimits" };

type Item = {
  key: string;
  critical: boolean;
  title: string;
  sub: string;
  line: string;
  count: bigint;
  required: bigint;
  approvedQx: string[];
  approvedNames?: string[];
  facts: [string, React.ReactNode][];
  target?: Address;
  data?: Hex;
  deadline?: bigint;
};

function Setup() {
  const f = useF402();
  const { t, lang } = useI18n();
  const [local, save] = useLocalKey();
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [support, setSupport] = useState(true);
  const [host, setHost] = useState("");
  useEffect(() => { setSupport(!!window.PublicKeyCredential); setHost(window.location.host); }, []);
  const ap = f.live ? f.snap.data?.approver : f.mock?.snapshot().approver;
  const registered = !!(local && ap?.keys.some((k) => k.qx.toLowerCase() === local.qx.toLowerCase() && k.qy.toLowerCase() === local.qy.toLowerCase()));

  async function create() {
    setBusy(true);
    setMsg(null);
    try {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const userId = crypto.getRandomValues(new Uint8Array(16));
      const cred = (await navigator.credentials.create({ publicKey: creationOptions({ challenge, userId, userName: `cfo@${COMPANY.toLowerCase()}-example` }) })) as PublicKeyCredential | null;
      if (!cred) throw new Error(t("setup.noPasskey"));
      const spki = (cred.response as AuthenticatorAttestationResponse).getPublicKey();
      if (!spki) throw new Error(t("setup.noPubKey"));
      const { qx, qy } = spkiToXY(spki);
      save({ credentialId: bytesToB64url(cred.rawId), qx, qy, createdAt: Date.now() });
      setMsg(t("setup.created"));
    } catch (e) {
      setMsg(e instanceof Error ? (e.name === "NotAllowedError" ? t("setup.cancelled") : e.message) : t("setup.failed"));
    } finally {
      setBusy(false);
    }
  }
  const copy = (v: string) => { void navigator.clipboard?.writeText(v); setMsg(t("setup.copied")); };

  return (
    <>
      <div className={c("fp", local && "done")}>
        <span className={c("ring")} />
        <svg className={c("base")} viewBox="0 0 64 64" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><FingerprintPaths /></svg>
        <span className={c("ok")}><CheckIcon /></span>
      </div>
      <div className={c("tagrow")}><span className={c("chip", "chip-line")}>{t("setup.thisDevice")}</span><span className={c("chip", "chip-line")}>{t("setup.p256")}</span></div>
      <h3 id="ap-h">{local ? t("appr.cfoOnDevice") : t("setup.createTitle")}</h3>
      <p className={c("sub")}>{local ? t("setup.createdOn", { date: new Date(local.createdAt).toLocaleDateString(dateLocale(lang), { day: "numeric", month: "short", year: "numeric" }), host: host || t("setup.thisSite") }) : t("setup.bound", { host: host || t("setup.thisSite") })}</p>
      {local ? (
        <div className={c("keyBox")}>
          <div><code>qx {local.qx}</code><button className={c("btn", "btn-line", "btn-sm")} type="button" onClick={() => copy(local.qx)}>{t("setup.copyQx")}</button></div>
          <div><code>qy {local.qy}</code><button className={c("btn", "btn-line", "btn-sm")} type="button" onClick={() => copy(local.qy)}>{t("setup.copyQy")}</button></div>
        </div>
      ) : null}
      <div className={c("facts")}>
        <div><span>{t("setup.approver")}</span><span>{ap ? <Addr value={ap.address} live={f.live} /> : f.live && f.snap.data ? t("setup.ownerNot") : isDeployed && f.mode !== "mock" ? t("common.loadingChain") : t("common.notDeployed")}</span></div>
        <div><span>{t("setup.onChainKeys")}</span><span>{ap ? t("setup.keysLine", { n: ap.keys.length, op: String(ap.opThreshold), crit: String(ap.critThreshold) }) : "–"}</span></div>
        <div><span>{t("setup.thisKey")}</span><span>{!local ? "–" : !ap ? t("setup.notChecked") : registered ? t("setup.registered") : t("setup.notRegistered")}</span></div>
        <div><span>{t("setup.nonce")}</span><span>{ap ? String(ap.nonce) : "–"}</span></div>
      </div>
      <div className={c("acts")}>
        <button className={c("btn", "btn-ink")} type="button" onClick={create} disabled={busy || !support}><KeyIcon />{busy ? t("setup.waiting") : local ? t("setup.createNew") : t("setup.createHere")}</button>
      </div>
      {!support ? <p className={c("sheetErr")}>{t("sheet.noWebauthn")}</p> : null}
      {msg ? <p className={c("sheetOk")} role="status">{msg}</p> : null}
      <p className={c("fine")}>{t("setup.fine")}</p>
    </>
  );
}

export function ApprovalsScreen() {
  const f = useF402();
  const { t, lang } = useI18n();
  const note = readNote(f, lang);
  const mock = f.mode === "mock" ? f.mock : null;
  const snap = mock ? mock.snapshot() : f.snap.data;
  const [localKey] = useLocalKey();
  const pending = usePendingApprovals(f.live ? f.snap.data : undefined, f.live ? f.activity.items : []);
  const [sel, setSel] = useState<string | null>(null);
  const detailRef = useRef<HTMLElement>(null);
  // phones (<=980px) show the detail sheet above the queue (css .ap-d order -1): bring the picked item's sheet into view
  useEffect(() => {
    if (sel === null || !window.matchMedia("(max-width: 980px)").matches) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    detailRef.current?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  }, [sel]);
  const ap = snap?.approver ?? null;

  const items: Item[] = [];
  if (mock) {
    for (const it of mock.approvals.items) {
      items.push({ key: it.key, critical: it.critical, title: it.title, sub: it.sub, line: it.line, count: it.count, required: it.required, approvedQx: [], approvedNames: it.approvedBy, facts: it.facts as [string, string][] });
    }
  } else if (snap && ap) {
    for (const p of pending) {
      const d = describeAction(p.target, p.data, snap, t);
      items.push({
        key: p.actionHash, critical: p.critical, title: d.title, sub: d.sub, count: p.count, required: p.required, approvedQx: p.signers,
        line: `${t(p.firstTime ? "appr.approvedAt" : "appr.approved", { n: String(p.count), at: p.firstTime ? utcTime(p.firstTime, false) : "" })} · ${t("appr.expires", { at: utcTime(p.deadline, false) })}`,
        facts: [[t("appr.target"), <Addr key="t" value={p.target} live />], [t("appr.actionHash"), <span key="h" className={c("mono")}>{p.actionHash.slice(0, 10)}…{p.actionHash.slice(-6)}</span>], [t("appr.expiresLabel"), `${utcTime(p.deadline, false)} UTC, ${utcDate(p.deadline, lang)}`]],
        target: p.target, data: p.data, deadline: p.deadline,
      });
    }
    for (const a of snap.agents.filter((x) => x.brakeCause !== 0)) {
      const required = ap.unbrakeOperational ? ap.opThreshold : ap.critThreshold;
      const agent = entityLabel(a.label, t);
      items.push({
        key: `unbrake-${a.address}`, critical: !ap.unbrakeOperational, title: t("sheet.unbrake", { agent }), sub: t("sheet.unbrakeSub"), count: 0n, required, approvedQx: [],
        line: `${brakeCauseText(a.brakeCause, t)} · ${t("appr.hourlyLimit", { v: usdc(a.hourlyLimit) })}`,
        facts: [[t("sheet.change"), t("sheet.liftBrake")], [t("sheet.agent"), <>{agent} <Addr value={a.address} live /></>], [t("appr.cause"), brakeCauseText(a.brakeCause, t)], [t("sheet.hourlyLimit"), t("sheet.unchanged", { v: usdc(a.hourlyLimit) })], [t("sheet.availNow"), `${usdc(a.hourlyAvailable)} USDC`]],
        target: snap.treasury.address, data: unbrakeData(a.address),
      });
    }
  }
  const done = mock
    ? mock.approvals.done.map((d) => ({ id: d.title, title: d.title, line: d.line, tx: d.tx as string }))
    : (f.live ? f.activity.items : []).filter((x): x is Extract<Activity, { kind: "executed" }> => x.kind === "executed").slice(0, 2)
      .map((x) => ({ id: x.id, title: SELECTOR_NAMES[x.selector] ? t(SELECTOR_NAMES[x.selector]) : t("appr.ownerAction", { sel: x.selector }), line: `${t("appr.actionNonce", { n: String(x.nonce) })} · ${utcTime(x.time, false)} UTC`, tx: x.tx as string }));

  // F-12: the L1 freeze order (live only; needs the governor and the receiver in deployment.json)
  const l1Ready = f.live && !!l1Deployment.governor && !!controlReceiverAddress;
  const l1Status = useRelayStatus("l1", l1Ready);
  const l1Agent = l1Ready ? l1Agents(f.activity.items)[0] ?? null : null;
  const [l1Result, setL1Result] = useState<(RelayResponse & { nonce: bigint }) | null>(null);
  const l1KeyMatch = !l1Status?.qx || !localKey ? null : l1Status.qx.toLowerCase() === localKey.qx.toLowerCase();
  const l1Name = l1Deployment.name ?? L1_CONTROL_PLANE.label;

  const current = sel === "setup" || sel === L1_KEY ? null : items.find((i) => i.key === sel) ?? items[0] ?? null;
  const critical = items.filter((i) => i.critical);
  const operational = items.filter((i) => !i.critical);
  const names = mock?.KEY_NAMES;
  const signers: SheetSigner[] | null = current && current.critical && ap
    ? ap.keys.map((k, i) => {
      const me = localKey ?? (mock ? { credentialId: "", qx: mock.approvals.keys.cfo.qx, qy: mock.approvals.keys.cfo.qy, createdAt: 0 } : null);
      const label = keyLabel(k.qx, i, me, names, t);
      const approved = current.approvedQx.some((q) => q.toLowerCase() === k.qx.toLowerCase()) || !!current.approvedNames?.some((n) => label.startsWith(n));
      const mine = !!me && me.qx.toLowerCase() === k.qx.toLowerCase();
      return { label, state: approved ? "signed" : mine ? "turn" : "", note: approved ? `${t("sheet.approved")}${mock ? ` ${mock.approvals.items[0].approvedAt}` : ""}` : mine ? t("sheet.yourTurn") : t("sheet.standingBy") };
    })
    : null;

  return (
    <main className={c("view", "view-ap")} data-screen="passkey" aria-labelledby="p-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="p-h">{t("appr.h1")}</h1>
          <p>{ap ? t(mock ? "appr.subMock" : "appr.sub", { op: String(ap.opThreshold), crit: String(ap.critThreshold), n: ap.keys.length }) : t("appr.subNoAp")}</p>
        </div>
      </div>
      <div className={c("ap")}>
        <section className={c("pn", "ap-q")} aria-labelledby="q-h">
          <h2 id="q-h">{t("appr.waiting")}</h2>
          {!snap ? <p className={c("qnone")}>{note ?? t("common.notDeployed")}</p> : !ap ? <p className={c("qnone")}>{t("appr.ownerNot")}</p> : (
            <>
              <p className={c("qh")}>{t("appr.critical", { m: String(ap.critThreshold), n: ap.keys.length })}</p>
              {critical.length ? critical.map((i) => (
                <button key={i.key} className={c("qi")} type="button" aria-pressed={current?.key === i.key} onClick={() => setSel(i.key)}>
                  <b>{i.title}</b><span>{i.line}</span><span className={c("chip", "chip-ink")}>{t("appr.xOfY", { x: String(i.count), y: String(i.required) })}</span>
                </button>
              )) : <p className={c("qnone")}>{t("appr.nothing")}</p>}
              <p className={c("qh")}>{t("appr.operational", { n: String(ap.opThreshold) })}</p>
              {operational.length ? operational.map((i) => (
                <button key={i.key} className={c("qi")} type="button" aria-pressed={current?.key === i.key} onClick={() => setSel(i.key)}>
                  <b>{i.title}</b><span>{i.line}</span><span className={c("chip", "chip-line")}>{t("appr.xOfY", { x: String(i.count), y: String(i.required) })}</span>
                </button>
              )) : <p className={c("qnone")}>{t("appr.nothing")}</p>}
              {l1Ready ? (
                <>
                  <p className={c("qh")}>{t("appr.l1Head")}</p>
                  {l1Agent ? (
                    <button className={c("qi")} type="button" aria-pressed={sel === L1_KEY} onClick={() => setSel(L1_KEY)}>
                      <b>{t("appr.l1Freeze")}</b><span>{t("appr.l1Line", { agent: t("entity.l1Agent"), addr: shortAddress(l1Agent.address), chain: l1Deployment.chainId ?? "–" })}</span><span className={c("chip", "chip-line")}>{t("appr.onePasskey")}</span>
                    </button>
                  ) : <p className={c("qnone")}>{f.activity.status === "success" ? t("appr.noL1Agent") : t("appr.readingAgents")}</p>}
                </>
              ) : null}
              <p className={c("qh")}>{t("appr.done")}</p>
              {done.length ? done.map((d) => (
                <div key={d.id} className={c("qi", "done")}><b>{d.title}</b><span>{d.line} · <Tx hash={d.tx} live={f.live} /></span><span className={c("chip", "chip-lime")}>{t("appr.executed")}</span></div>
              )) : <p className={c("qnone")}>{t("appr.noExecuted")}</p>}
            </>
          )}
          <div className={c("dev")}>
            <span className={c("ico")}><KeyIcon /></span>
            <div><b>{localKey ? t("appr.cfoOnDevice") : t("appr.noPasskey")}</b><span>{localKey ? t("appr.p256Checked") : t("appr.createToApprove")}</span></div>
            <button className={c("btn", "btn-line", "btn-sm")} type="button" onClick={() => setSel("setup")}>{localKey ? t("appr.deviceKey") : t("appr.createPasskey")}</button>
          </div>
        </section>

        <section ref={detailRef} className={c("ap-d")} data-beat-key="passkey" aria-label={t("appr.detail")}>
          <div className={c("sheet")}>
            {sel === L1_KEY && l1Agent && l1Deployment.governor && controlReceiverAddress ? (
              <Sheet
                key={L1_KEY}
                idPrefix="l1" critical={false} required={1n} count={0n} live={f.live} signers={null}
                relay={{ kind: "l1", only: true }} network={t("appr.ourL1")} tags={[t("appr.l1Order"), t("appr.needs1")]}
                title={t("appr.l1Freeze")}
                sub={t("appr.l1Sub")}
                facts={[
                  [t("appr.fOrder"), t("appr.fOrderV")],
                  [t("sheet.agent"), <>{t("entity.l1Agent")} <Addr key="a" value={l1Agent.address} live /></>],
                  [t("appr.fOurL1"), `${l1Name} · ${t("l1.chainId")} ${l1Deployment.chainId ?? "–"}`],
                  // address (mono, no wrap) and the order number apart, so the line can wrap on a phone instead of widening the page
                  [t("l1.governor"), <span key="g"><span className={c("mono")}>{shortAddress(l1Deployment.governor)}</span>{l1Status?.nonce ? ` · ${t("appr.nextOrder", { n: l1Status.nonce })}` : ""}</span>],
                  [t("appr.fGovKey"), l1KeyMatch === null ? t("appr.keyChecked") : l1KeyMatch ? t("appr.keyThis") : t("appr.keyOther")],
                  [t("appr.fReaches"), t("appr.fReachesV")],
                ]}
                note={l1Status && !l1Status.enabled ? t("appr.relayNotReady") : null}
                doneTitle={t("appr.l1Done")}
                renderDone={(hash) => (
                  <>{t("sheet.signedOn")} · {t("appr.l1Tx")} <span className={c("mono")}>{shortAddress(hash)}</span>
                    {l1Result?.order ? <> · {t("appr.orderNo", { n: String(l1Result.order.nonce) })} (PolicyOrderSent)</> : l1Result?.status === "pending" ? ` · ${t("appr.waitL1")}` : null}
                    {" "}· {t("sheet.gasRelay")}</>
                )}
                onDecline={() => setSel(null)}
                onApprove={async (onStep) => {
                  const r = await freezeFromL1({ agent: l1Agent.address, credentialId: localKey?.credentialId ?? null, onStep, t });
                  setL1Result(r);
                  return { hash: r.hash, executed: true };
                }}
              />
            ) : current ? (
              <Sheet
                key={current.key}
                idPrefix="ap" critical={current.critical} required={current.required} count={current.count} live={f.live}
                title={current.title} sub={current.sub} facts={current.facts} signers={signers}
                doneTitle={current.critical ? t("appr.doneCrit", { m: String(current.required), n: ap?.keys.length ?? 3 }) : t("appr.doneOp")}
                onDecline={() => setSel("setup")}
                onApprove={async (onStep, account, via) => {
                  if (mock) {
                    await new Promise((r) => setTimeout(r, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 300 : 1700));
                    return { hash: null, executed: current.count + 1n >= current.required };
                  }
                  if (!ap || !current.target || !current.data) throw new Error(t("sheet.notApprover"));
                  const r = await approveWithPasskey({ approver: ap, target: current.target, data: current.data, deadline: current.deadline, account, via, credentialId: localKey?.credentialId ?? null, onStep, t });
                  f.refresh();
                  return r;
                }}
              />
            ) : <Setup />}
          </div>
        </section>
      </div>
    </main>
  );
}
