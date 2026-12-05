"use client";

import { useEffect, useState } from "react";
import type { Address, Hex } from "viem";
import { shortAddress } from "@/lib/format";
import type { Activity } from "@/lib/float402/events";
import { configAgents, controlReceiverAddress, l1Deployment } from "@/lib/float402/config";
import { creationOptions, spkiToXY } from "@/lib/float402/passkey";
import { brakeCauseLabel, usdc } from "@/lib/float402/format";
import { useRelayStatus, type RelayResponse } from "@/lib/float402/relay-client";
import { COMPANY, L1_CONTROL_PLANE } from "@/lib/float402/site";
import { readNote, useF402 } from "./data";
import {
  approveWithPasskey, bytesToB64url, describeAction, freezeFromL1, keyLabel, Sheet, unbrakeData, useLocalKey, usePendingApprovals,
  type SheetSigner,
} from "./passkey";
import { Addr, c, CheckIcon, FingerprintPaths, KeyIcon, Tx, utcDate, utcTime } from "./ui";

/** F-12: agents the L1 may freeze = active agents on the treasury (AgentSet, newest first) that are not the demo's main agents
 *  from deployment.json; on the live deployment that is the dedicated L1-demo agent (F-08b decision 3). */
function l1Agents(items: Activity[]): { address: Address; dailyLimit: bigint }[] {
  const main = new Set(configAgents.map((a) => a.address.toLowerCase()));
  const seen = new Set<string>();
  const out: { address: Address; dailyLimit: bigint }[] = [];
  for (const x of items) {
    if (x.kind !== "agentSet" || seen.has(x.agent.toLowerCase())) continue;
    seen.add(x.agent.toLowerCase());
    if (x.dailyLimit > 0n && !main.has(x.agent.toLowerCase())) out.push({ address: x.agent, dailyLimit: x.dailyLimit });
  }
  return out;
}

const L1_KEY = "l1-freeze";

const SELECTOR_NAMES: Record<string, string> = { "0x61f658b5": "Unbrake an agent", "0x9a32bbc0": "Change agent limits" };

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
      if (!cred) throw new Error("No passkey was created.");
      const spki = (cred.response as AuthenticatorAttestationResponse).getPublicKey();
      if (!spki) throw new Error("This authenticator did not return a public key.");
      const { qx, qy } = spkiToXY(spki);
      save({ credentialId: bytesToB64url(cred.rawId), qx, qy, createdAt: Date.now() });
      setMsg("Passkey created on this device. Copy qx and qy for the deploy (F-08) or for addKey.");
    } catch (e) {
      setMsg(e instanceof Error ? (e.name === "NotAllowedError" ? "Passkey prompt cancelled or timed out." : e.message) : "Passkey creation failed.");
    } finally {
      setBusy(false);
    }
  }
  const copy = (v: string) => { void navigator.clipboard?.writeText(v); setMsg("Copied."); };

  return (
    <>
      <div className={c("fp", local && "done")}>
        <span className={c("ring")} />
        <svg className={c("base")} viewBox="0 0 64 64" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><FingerprintPaths /></svg>
        <span className={c("ok")}><CheckIcon /></span>
      </div>
      <div className={c("tagrow")}><span className={c("chip", "chip-line")}>This device</span><span className={c("chip", "chip-line")}>P-256 · user verification</span></div>
      <h3 id="ap-h">{local ? "CFO passkey on this device" : "Create the CFO passkey"}</h3>
      <p className={c("sub")}>{local ? `Created ${new Date(local.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} · works only on ${host || "this site"}` : `A passkey is bound to the site that created it (${host || "this site"}): create it on the site used for recording.`}</p>
      {local ? (
        <div className={c("keyBox")}>
          <div><code>qx {local.qx}</code><button className={c("btn", "btn-line", "btn-sm")} type="button" onClick={() => copy(local.qx)}>Copy qx</button></div>
          <div><code>qy {local.qy}</code><button className={c("btn", "btn-line", "btn-sm")} type="button" onClick={() => copy(local.qy)}>Copy qy</button></div>
        </div>
      ) : null}
      <div className={c("facts")}>
        <div><span>Approver</span><span>{ap ? <Addr value={ap.address} live={f.live} /> : f.live && f.snap.data ? "Treasury owner is not a PasskeyApprover yet" : "Not deployed yet"}</span></div>
        <div><span>On-chain keys</span><span>{ap ? `${ap.keys.length} · ${String(ap.opThreshold)} operational / ${String(ap.critThreshold)} critical` : "–"}</span></div>
        <div><span>This key</span><span>{!local ? "–" : !ap ? "Not checked (no approver)" : registered ? "Registered on the approver" : "Not registered: owners add it with addKey"}</span></div>
        <div><span>Approver nonce</span><span>{ap ? String(ap.nonce) : "–"}</span></div>
      </div>
      <div className={c("acts")}>
        <button className={c("btn", "btn-ink")} type="button" onClick={create} disabled={busy || !support}><KeyIcon />{busy ? "Waiting for the passkey…" : local ? "Create a new passkey" : "Create passkey on this device"}</button>
      </div>
      {!support ? <p className={c("sheetErr")}>This browser has no passkey (WebAuthn) support.</p> : null}
      {msg ? <p className={c("sheetOk")} role="status">{msg}</p> : null}
      <p className={c("fine")}>The private key never leaves the device. The page stores only the credential id and the public key (localStorage).</p>
    </>
  );
}

export function ApprovalsScreen() {
  const f = useF402();
  const note = readNote(f);
  const mock = f.mode === "mock" ? f.mock : null;
  const snap = mock ? mock.snapshot() : f.snap.data;
  const [localKey] = useLocalKey();
  const pending = usePendingApprovals(f.live ? f.snap.data : undefined, f.live ? f.activity.items : []);
  const [sel, setSel] = useState<string | null>(null);
  const ap = snap?.approver ?? null;

  const items: Item[] = [];
  if (mock) {
    for (const it of mock.approvals.items) {
      items.push({ key: it.key, critical: it.critical, title: it.title, sub: it.sub, line: it.line, count: it.count, required: it.required, approvedQx: [], approvedNames: it.approvedBy, facts: it.facts as [string, string][] });
    }
  } else if (snap && ap) {
    for (const p of pending) {
      const d = describeAction(p.target, p.data, snap);
      items.push({
        key: p.actionHash, critical: p.critical, title: d.title, sub: d.sub, count: p.count, required: p.required, approvedQx: p.signers,
        line: `${p.count} approved${p.firstTime ? ` at ${utcTime(p.firstTime, false)}` : ""} · expires ${utcTime(p.deadline, false)} UTC`,
        facts: [["Target", <Addr key="t" value={p.target} live />], ["Action hash", <span key="h" className={c("mono")}>{p.actionHash.slice(0, 10)}…{p.actionHash.slice(-6)}</span>], ["Expires", `${utcTime(p.deadline, false)} UTC, ${utcDate(p.deadline)}`]],
        target: p.target, data: p.data, deadline: p.deadline,
      });
    }
    for (const a of snap.agents.filter((x) => x.brakeCause !== 0)) {
      const required = ap.unbrakeOperational ? ap.opThreshold : ap.critThreshold;
      items.push({
        key: `unbrake-${a.address}`, critical: !ap.unbrakeOperational, title: `Unbrake ${a.label}`, sub: "Lift the brake. Limits stay as they are.", count: 0n, required, approvedQx: [],
        line: `${brakeCauseLabel(a.brakeCause)} · hourly limit ${usdc(a.hourlyLimit)}`,
        facts: [["Change", "Lift brake"], ["Agent", <>{a.label} <Addr value={a.address} live /></>], ["Brake cause", brakeCauseLabel(a.brakeCause)], ["Hourly limit", `${usdc(a.hourlyLimit)} USDC, unchanged`], ["Available now", `${usdc(a.hourlyAvailable)} USDC`]],
        target: snap.treasury.address, data: unbrakeData(a.address),
      });
    }
  }
  const done = mock
    ? mock.approvals.done.map((d) => ({ id: d.title, title: d.title, line: d.line, tx: d.tx as string }))
    : (f.live ? f.activity.items : []).filter((x): x is Extract<Activity, { kind: "executed" }> => x.kind === "executed").slice(0, 2)
      .map((x) => ({ id: x.id, title: SELECTOR_NAMES[x.selector] ?? `Owner action ${x.selector}`, line: `nonce ${String(x.nonce)} · ${utcTime(x.time, false)} UTC`, tx: x.tx as string }));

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
      const label = keyLabel(k.qx, i, localKey ?? (mock ? { credentialId: "", qx: mock.approvals.keys.cfo.qx, qy: mock.approvals.keys.cfo.qy, createdAt: 0 } : null), names);
      const approved = current.approvedQx.some((q) => q.toLowerCase() === k.qx.toLowerCase()) || !!current.approvedNames?.some((n) => label.startsWith(n));
      const mine = label.endsWith("· you");
      return { label, state: approved ? "signed" : mine ? "turn" : "", note: approved ? `Approved${mock ? ` ${mock.approvals.items[0].approvedAt}` : ""}` : mine ? "Your turn" : "Standing by" };
    })
    : null;

  return (
    <main className={c("view")} data-screen="passkey" aria-labelledby="p-h">
      <div className={c("vhead")}>
        <div>
          <h1 id="p-h">Nothing changes without a passkey.</h1>
          <p>{ap ? `Operational changes need ${String(ap.opThreshold)} passkey. Critical ones need ${String(ap.critThreshold)} of ${ap.keys.length}${mock ? ": CFO, CEO, backup" : ""}.` : "Operational changes need the CFO. Critical ones need more than one passkey."}</p>
        </div>
      </div>
      <div className={c("ap")}>
        <section className={c("pn", "ap-q")} aria-labelledby="q-h">
          <h2 id="q-h">Waiting for you</h2>
          {!snap ? <p className={c("qnone")}>{note ?? "Not deployed yet"}</p> : !ap ? <p className={c("qnone")}>The treasury owner is not a PasskeyApprover yet.</p> : (
            <>
              <p className={c("qh")}>Critical · {String(ap.critThreshold)} of {ap.keys.length}</p>
              {critical.length ? critical.map((i) => (
                <button key={i.key} className={c("qi")} type="button" aria-pressed={current?.key === i.key} onClick={() => setSel(i.key)}>
                  <b>{i.title}</b><span>{i.line}</span><span className={c("chip", "chip-ink")}>{String(i.count)} of {String(i.required)}</span>
                </button>
              )) : <p className={c("qnone")}>Nothing waiting</p>}
              <p className={c("qh")}>Operational · {String(ap.opThreshold)} passkey</p>
              {operational.length ? operational.map((i) => (
                <button key={i.key} className={c("qi")} type="button" aria-pressed={current?.key === i.key} onClick={() => setSel(i.key)}>
                  <b>{i.title}</b><span>{i.line}</span><span className={c("chip", "chip-line")}>{String(i.count)} of {String(i.required)}</span>
                </button>
              )) : <p className={c("qnone")}>Nothing waiting</p>}
              {l1Ready ? (
                <>
                  <p className={c("qh")}>Our L1 · tighten only</p>
                  {l1Agent ? (
                    <button className={c("qi")} type="button" aria-pressed={sel === L1_KEY} onClick={() => setSel(L1_KEY)}>
                      <b>Freeze agent from our L1</b><span>L1-demo agent {shortAddress(l1Agent.address)} · order on chain {l1Deployment.chainId ?? "–"}</span><span className={c("chip", "chip-line")}>1 passkey</span>
                    </button>
                  ) : <p className={c("qnone")}>{f.activity.status === "success" ? "No dedicated L1-demo agent on this treasury" : "Reading agents…"}</p>}
                </>
              ) : null}
              <p className={c("qh")}>Done</p>
              {done.length ? done.map((d) => (
                <div key={d.id} className={c("qi", "done")}><b>{d.title}</b><span>{d.line} · <Tx hash={d.tx} live={f.live} /></span><span className={c("chip", "chip-lime")}>Executed</span></div>
              )) : <p className={c("qnone")}>No executed action in the scanned blocks</p>}
            </>
          )}
          <div className={c("dev")}>
            <span className={c("ico")}><KeyIcon /></span>
            <div><b>{localKey ? "CFO passkey on this device" : "No passkey on this device"}</b><span>{localKey ? "P-256, checked on-chain" : "Create one to approve from here"}</span></div>
            <button className={c("btn", "btn-line", "btn-sm")} type="button" onClick={() => setSel("setup")}>{localKey ? "Device key" : "Create passkey"}</button>
          </div>
        </section>

        <section className={c("ap-d")} data-beat-key="passkey" aria-label="Approval detail">
          <div className={c("sheet")}>
            {sel === L1_KEY && l1Agent && l1Deployment.governor && controlReceiverAddress ? (
              <Sheet
                key={L1_KEY}
                idPrefix="l1" critical={false} required={1n} count={0n} live={f.live} signers={null}
                relay={{ kind: "l1", only: true }} network="our L1" tags={["L1 order", "Needs 1 passkey"]}
                title="Freeze agent from our L1"
                sub="A passkey-signed order on our Avalanche L1. It can only tighten C-Chain (brake this agent), never loosen it or move money."
                facts={[
                  ["Order", "Brake (freeze) one agent"],
                  ["Agent", <>L1-demo agent <Addr key="a" value={l1Agent.address} live /></>],
                  ["Our L1", `${l1Name} · chain ${l1Deployment.chainId ?? "–"}`],
                  ["Governor", <span key="g" className={c("mono")}>{shortAddress(l1Deployment.governor)}{l1Status?.nonce ? ` · next order #${l1Status.nonce}` : ""}</span>],
                  ["Governor key", l1KeyMatch === null ? "Checked on the L1 when you sign" : l1KeyMatch ? "This device's passkey" : "Another passkey: this device cannot sign it"],
                  ["Reaches C-Chain", "Over ICM once delivered; until then C-Chain is unchanged"],
                ]}
                note={l1Status && !l1Status.enabled ? <>L1 relay not ready: {l1Status.reason ?? "off"}.</> : null}
                doneTitle="Freeze order recorded on our L1."
                renderDone={(hash) => (
                  <>Signed on this device · L1 tx <span className={c("mono")}>{shortAddress(hash)}</span>
                    {l1Result?.order ? <> · order #{l1Result.order.nonce} (PolicyOrderSent)</> : l1Result?.status === "pending" ? " · waiting for the L1 block" : null}
                    {" "}· gas paid by the Float402 relay</>
                )}
                onDecline={() => setSel(null)}
                onApprove={async (onStep) => {
                  const r = await freezeFromL1({ agent: l1Agent.address, credentialId: localKey?.credentialId ?? null, onStep });
                  setL1Result(r);
                  return { hash: r.hash, executed: true };
                }}
              />
            ) : current ? (
              <Sheet
                key={current.key}
                idPrefix="ap" critical={current.critical} required={current.required} count={current.count} live={f.live}
                title={current.title} sub={current.sub} facts={current.facts} signers={signers}
                doneTitle={current.critical ? `${String(current.required)} of ${ap?.keys.length ?? 3} approved. Executed.` : "Done. Executed."}
                onDecline={() => setSel("setup")}
                onApprove={async (onStep, account, via) => {
                  if (mock) {
                    await new Promise((r) => setTimeout(r, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 300 : 1700));
                    return { hash: null, executed: current.count + 1n >= current.required };
                  }
                  if (!ap || !current.target || !current.data) throw new Error("The treasury owner is not a passkey approver yet.");
                  const r = await approveWithPasskey({ approver: ap, target: current.target, data: current.data, deadline: current.deadline, account, via, credentialId: localKey?.credentialId ?? null, onStep });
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
