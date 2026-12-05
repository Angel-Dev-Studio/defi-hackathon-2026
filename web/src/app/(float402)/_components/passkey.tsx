"use client";

// The passkey sheet (TASARIM-v2 .sheet): one component, a dialog on Payments and the detail pane on Approvals.
// Live flow (card F-07 §4, K-03 M-of-N): approver = treasury.owner(); actionHash computed locally AND read on chain (must
// match); navigator.credentials.get with userVerification "required"; toWebAuthnAuth fails early; then execute() is relayed
// either by the connected wallet or (F-12) by the gasless relay /api/relay/fuji: on a phone with no wallet the relay is the
// default. Any account may relay (execute never checks msg.sender), nothing secret in the page. Below the threshold the
// approval is only recorded. F-12 also signs an L1 freeze order with the same passkey (freezeFromL1, relayed to our L1).
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { decodeFunctionData, encodeFunctionData, parseEventLogs, type Abi, type Address, type Hash, type Hex } from "viem";
import { useWallet } from "@/lib/proofvault/wallet";
import { chain } from "@/lib/float402/config";
import { approverAbi, publicClient, treasuryAbi, type ApproverView, type Snapshot } from "@/lib/float402/chain";
import { actionHash, requestOptions, toWebAuthnAuth } from "@/lib/float402/passkey";
import { decodeExecuteTx, type Activity } from "@/lib/float402/events";
import { freezeOrderData, governorActionHash, submitCalldata } from "@/lib/float402/relay";
import { relaySend, relayStatus, useRelayStatus, type RelayKind, type RelayResponse } from "@/lib/float402/relay-client";
import { KEY_LABELS } from "@/lib/float402/site";
import { send, txError } from "@/lib/float402/tx";
import { translate, type PluralBase, type TKey, type TParams } from "@/lib/i18n";
import { useI18n } from "./i18n";
import { c, CheckIcon, FingerprintPaths, KeyIcon, Tx } from "./ui";

type T = (key: TKey | PluralBase, params?: TParams) => string;
const enT: T = (key, params) => translate("en", key, params);

export type Via = "wallet" | "relay";

/* ---------- this device's passkey (localStorage "float402.passkey") ---------- */
export type LocalKey = { credentialId: string; qx: Hex; qy: Hex; createdAt: number };
export const LOCAL_KEY = "float402.passkey";

export function loadLocalKey(): LocalKey | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as LocalKey;
    return typeof v.credentialId === "string" && /^0x[0-9a-f]{64}$/i.test(v.qx) && /^0x[0-9a-f]{64}$/i.test(v.qy) ? v : null;
  } catch {
    return null;
  }
}

export function useLocalKey(): [LocalKey | null, (k: LocalKey) => void] {
  const [key, setKey] = useState<LocalKey | null>(null);
  useEffect(() => setKey(loadLocalKey()), []);
  return [key, (k: LocalKey) => { window.localStorage.setItem(LOCAL_KEY, JSON.stringify(k)); setKey(k); }];
}

export function b64urlToBytes(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (ch) => ch.charCodeAt(0));
}
export function bytesToB64url(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  return btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function keyLabel(qx: string, index: number, local: LocalKey | null, mockNames?: { qx: string; label: string }[], t: T = enT): string {
  const named = (mockNames ?? KEY_LABELS).find((k) => k.qx.toLowerCase() === qx.toLowerCase())?.label ?? t("sheet.key", { n: index + 1 });
  return local && local.qx.toLowerCase() === qx.toLowerCase() ? `${named} · ${t("sheet.you")}` : named;
}

/* ---------- pending approvals (K-03): from ApprovalRecorded, still valid at the current nonce ---------- */
export type PendingAction = {
  actionHash: Hex;
  target: Address;
  data: Hex;
  deadline: bigint;
  count: bigint;
  required: bigint;
  critical: boolean;
  signers: Hex[];
  firstTime: bigint | null;
  tx: Hash;
};

const decoded = new Map<Hash, { target: Address; data: Hex; deadline: bigint } | null>();

export function usePendingApprovals(snap: Snapshot | undefined, items: Activity[]): PendingAction[] {
  const [list, setList] = useState<PendingAction[]>([]);
  const key = items.filter((x) => x.kind === "approval").map((x) => x.id).join(",") + `|${snap?.approver?.nonce}|${snap?.time}`;
  useEffect(() => {
    const ap = snap?.approver;
    if (!snap || !ap) { setList([]); return; }
    let stop = false;
    const groups = new Map<Hex, { ev: Extract<Activity, { kind: "approval" }>[] }>();
    for (const x of items) if (x.kind === "approval") {
      const g = groups.get(x.actionHash) ?? { ev: [] };
      g.ev.push(x);
      groups.set(x.actionHash, g);
    }
    void (async () => {
      const out: PendingAction[] = [];
      for (const [hash, g] of groups) {
        const max = g.ev.reduce((m, e) => (e.count > m ? e.count : m), 0n);
        const required = g.ev[0].required;
        if (max >= required) continue; // executed
        const oldest = g.ev[g.ev.length - 1];
        if (!decoded.has(oldest.tx)) decoded.set(oldest.tx, await decodeExecuteTx(oldest.tx));
        const d = decoded.get(oldest.tx);
        if (!d || d.deadline < snap.time) continue; // expired or not decodable
        if (actionHash(BigInt(chain.id), ap.address, ap.nonce, d.target, d.data, d.deadline).toLowerCase() !== hash.toLowerCase()) continue; // voided by a nonce change
        out.push({ actionHash: hash, ...d, count: max, required, critical: g.ev[0].critical, signers: g.ev.map((e) => e.qx), firstTime: oldest.time, tx: oldest.tx });
      }
      if (!stop) setList(out);
    })();
    return () => { stop = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return list;
}

/** Plain-English title of a treasury action from its calldata. */
export function describeAction(target: Address, data: Hex, snap: Snapshot, t: T = enT): { title: string; sub: string } {
  try {
    if (target.toLowerCase() !== snap.treasury.address.toLowerCase()) return { title: t("act.call", { to: `${target.slice(0, 8)}…` }), sub: t("act.other") };
    const d = decodeFunctionData({ abi: treasuryAbi as Abi, data });
    const name = (a: unknown) => snap.agents.find((x) => x.address.toLowerCase() === String(a).toLowerCase())?.label ?? String(a).slice(0, 10);
    switch (d.functionName) {
      case "unbrake": return { title: t("sheet.unbrake", { agent: name(d.args?.[0]) }), sub: t("sheet.unbrakeSub") };
      case "ownerWithdraw": return { title: t("act.withdraw", { v: fmt(d.args?.[1]) }), sub: t("act.withdrawSub") };
      case "setAgent": return { title: t("act.setAgent", { agent: name(d.args?.[0]) }), sub: t("act.setAgentSub") };
      case "setVendor": return { title: t("act.setVendor"), sub: t("act.setVendorSub") };
      default: return { title: d.functionName, sub: t("act.default") };
    }
  } catch {
    return { title: t("act.owner"), sub: t("act.undecoded") };
  }
}
function fmt(v: unknown) {
  const x = typeof v === "bigint" ? v : 0n;
  return (Number(x / 10_000n) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/* ---------- the live approval flow ---------- */
export type FlowState =
  | { step: "idle" } | { step: "waiting" } | { step: "signed" } | { step: "sending" }
  | { step: "confirmed"; hash: Hash; executed: boolean } | { step: "failed"; message: string };

export async function approveWithPasskey(o: {
  approver: ApproverView; target: Address; data: Hex; deadline?: bigint; account: Address | null; credentialId: string | null;
  via: Via; onStep: (s: FlowState) => void; t?: T;
}): Promise<{ hash: Hash; executed: boolean }> {
  const t = o.t ?? enT;
  if (typeof window === "undefined" || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error(t("sheet.noWebauthn"));
  }
  const code = await publicClient.getCode({ address: o.approver.address });
  if (!code || code === "0x") throw new Error(t("sheet.notApprover"));
  const [nonce, block] = await Promise.all([
    publicClient.readContract({ address: o.approver.address, abi: approverAbi, functionName: "nonce" }) as Promise<bigint>,
    publicClient.getBlock(),
  ]);
  const deadline = o.deadline ?? block.timestamp + 600n;
  const local = actionHash(BigInt(chain.id), o.approver.address, nonce, o.target, o.data, deadline);
  const onchain = (await publicClient.readContract({
    address: o.approver.address, abi: approverAbi, functionName: "actionHash", args: [o.target, o.data, deadline, nonce],
  })) as Hex;
  if (onchain.toLowerCase() !== local.toLowerCase()) throw new Error(t("sheet.hashMismatch"));
  o.onStep({ step: "waiting" });
  const ids = o.credentialId ? [b64urlToBytes(o.credentialId)] : [];
  const cred = (await navigator.credentials.get({ publicKey: requestOptions(local, ids) })) as PublicKeyCredential | null;
  if (!cred) throw new Error(t("sheet.noPasskeyUsed"));
  const r = cred.response as AuthenticatorAssertionResponse;
  const auth = toWebAuthnAuth({ authenticatorData: r.authenticatorData, clientDataJSON: r.clientDataJSON, signature: r.signature }, local);
  o.onStep({ step: "signed" });
  o.onStep({ step: "sending" });
  let hash: Hash;
  if (o.via === "relay") {
    // gasless: the server simulates, then sends execute() from its relayer; the approver checks the passkey signature on chain
    const calldata = encodeFunctionData({ abi: approverAbi, functionName: "execute", args: [o.target, o.data, deadline, auth] });
    hash = (await relaySend("fuji", o.approver.address, calldata)).hash;
    const rc = await publicClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(t("sheet.relayReverted"));
  } else {
    if (!o.account) throw new Error(t("sheet.connectFirst"));
    hash = await send(o.account, { address: o.approver.address, abi: approverAbi, functionName: "execute", args: [o.target, o.data, deadline, auth] });
  }
  const receipt = await publicClient.getTransactionReceipt({ hash });
  const executed = parseEventLogs({ abi: approverAbi, logs: receipt.logs, eventName: "Executed" }).length > 0;
  return { hash, executed };
}

/** F-12: "freeze agent X" signed by this device's passkey as a PasskeyPolicyGovernor order on our L1 and relayed there.
 *  Built exactly like contracts/script/Float402L1.s.sol freezeCalldata(): target = the control receiver, data =
 *  abi.encode(uint8(1), abi.encode(agent)), challenge = governor.actionHash(target, data, nonce) on the L1 chain id. */
export async function freezeFromL1(o: {
  agent: Address; credentialId: string | null; onStep: (s: FlowState) => void; t?: T;
}): Promise<RelayResponse & { nonce: bigint }> {
  const t = o.t ?? enT;
  if (typeof window === "undefined" || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error(t("sheet.noWebauthn"));
  }
  const st = await relayStatus("l1", true); // fresh: the order is signed over the governor's current nonce
  if (!st.enabled) throw new Error(`L1 relay: ${st.reason ?? "off"}`);
  if (!st.governor || !st.receiver || !st.chainId || st.nonce === null || st.nonce === undefined) throw new Error("L1 relay: governor status incomplete");
  const nonce = BigInt(st.nonce);
  const data = freezeOrderData(o.agent);
  const hash = governorActionHash(BigInt(st.chainId), st.governor, nonce, st.receiver, data);
  o.onStep({ step: "waiting" });
  const ids = o.credentialId ? [b64urlToBytes(o.credentialId)] : [];
  const cred = (await navigator.credentials.get({ publicKey: requestOptions(hash, ids) })) as PublicKeyCredential | null;
  if (!cred) throw new Error(t("sheet.noPasskeyUsed"));
  const r = cred.response as AuthenticatorAssertionResponse;
  const auth = toWebAuthnAuth({ authenticatorData: r.authenticatorData, clientDataJSON: r.clientDataJSON, signature: r.signature }, hash);
  o.onStep({ step: "signed" });
  o.onStep({ step: "sending" });
  const res = await relaySend("l1", st.governor, submitCalldata(st.receiver, data, auth));
  if (res.status === "reverted") throw new Error(t("sheet.l1Reverted"));
  void relayStatus("l1", true); // refresh the cached nonce for the next order
  return { ...res, nonce };
}

export function unbrakeData(agent: Address): Hex {
  return encodeFunctionData({ abi: treasuryAbi as Abi, functionName: "unbrake", args: [agent] });
}

/* ---------- the sheet ---------- */
export type SheetSigner = { label: string; state: "signed" | "turn" | "" ; note: string };
export type SheetProps = {
  idPrefix: string;
  critical: boolean;
  required: bigint;
  count: bigint;
  title: string;
  sub: string;
  facts: [string, React.ReactNode][];
  signers: SheetSigner[] | null;
  live: boolean;
  /** run the approval; resolves with the tx hash (live) or null (mock); `via` = who sends it (wallet or gasless relay) */
  onApprove: (onStep: (s: FlowState) => void, account: Address | null, via: Via) => Promise<{ hash: Hash | null; executed: boolean }>;
  onDecline?: () => void;
  doneTitle: string;
  autoFocus?: boolean;
  /** F-12: which relay route can send it; `only` = there is no wallet path (the L1 order). Default: Fuji, wallet or relay. */
  relay?: { kind: RelayKind; only?: boolean };
  /** chain name in the progress line (default "Fuji") */
  network?: string;
  /** subtitle after success (default: the Fuji tx link) */
  renderDone?: (hash: Hash, via: Via) => ReactNode;
  /** the two chips (default: class + approvals needed) */
  tags?: [string, string];
  /** extra line under the buttons before the action (e.g. why the L1 relay is not ready) */
  note?: ReactNode;
};

export function Sheet(p: SheetProps) {
  const { t } = useI18n();
  const [st, setSt] = useState<FlowState>({ step: "idle" });
  const [doneHash, setDoneHash] = useState<Hash | null>(null);
  const [doneVia, setDoneVia] = useState<Via>("wallet");
  const { account, connect, hasProvider } = useWallet();
  const relayKind = p.relay?.kind ?? "fuji";
  const relayOnly = !!p.relay?.only;
  const rs = useRelayStatus(relayKind, p.live);
  const [preferRelay, setPreferRelay] = useState(false);
  const busy = st.step === "waiting" || st.step === "signed" || st.step === "sending";
  const done = st.step === "confirmed";
  const executed = done && st.executed;
  const count = done ? p.count + 1n : p.count;
  // who sends it: no wallet (a phone) -> the gasless relay by default; with a wallet -> the wallet unless the user picks the relay
  const via: Via | "none" | "checking" = !p.live ? "wallet"
    : relayOnly ? (rs === null ? "checking" : rs.enabled ? "relay" : "none")
      : hasProvider && !preferRelay ? "wallet"
        : rs === null ? "checking" : rs.enabled ? "relay" : hasProvider ? "wallet" : "none";
  const network = p.network ?? "Fuji";

  async function go() {
    if (via === "checking") return;
    if (via === "none") {
      setSt({ step: "failed", message: relayOnly ? t("sheet.relayNotReady", { network, reason: rs?.reason ?? "off" }) : t(rs?.reason ? "sheet.noWalletReason" : "sheet.noWallet", { reason: rs?.reason ?? "" }) });
      return;
    }
    if (p.live && via === "wallet" && !account) {
      await connect();
      return;
    }
    try {
      setSt({ step: "waiting" });
      const r = await p.onApprove(setSt, account, via);
      setDoneHash(r.hash);
      setDoneVia(via);
      setSt({ step: "confirmed", hash: (r.hash ?? "0x") as Hash, executed: r.executed });
    } catch (e) {
      setSt({ step: "failed", message: txError(e) });
    }
  }

  const goLabel = via === "checking" ? t("sheet.checking")
    : p.live && via === "wallet" && !account ? t("sheet.connect")
      : st.step === "waiting" ? t("sheet.waitingFp")
        : st.step === "signed" || st.step === "sending" ? t("sheet.sending", { network })
          : done ? t("sheet.done") : t("sheet.approve");
  const canSwitch = p.live && !relayOnly && !done && hasProvider && rs?.enabled === true;

  const signers = useMemo(() => {
    if (!p.signers) return null;
    if (!done) return p.signers;
    return p.signers.map((s) => (s.state === "turn" ? { ...s, state: "signed" as const, note: t("sheet.approvedNow") } : s.state === "" && executed ? { ...s, note: t("sheet.notNeeded") } : s));
  }, [p.signers, done, executed, t]);

  return (
    <>
      <div className={c("fp", busy && "scanning", done && "done")}>
        <span className={c("ring")} />
        <svg className={c("base")} viewBox="0 0 64 64" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><FingerprintPaths /></svg>
        <svg className={c("scan")} viewBox="0 0 64 64" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true" style={{ position: "absolute" }}><FingerprintPaths /></svg>
        <span className={c("ok")}><CheckIcon /></span>
      </div>
      <div className={c("tagrow")}>
        <span className={c("chip", p.critical ? "chip-ink" : "chip-line")}>{p.tags?.[0] ?? (p.critical ? t("sheet.critical") : t("sheet.operational"))}</span>
        <span className={c("chip", "chip-line")}>{p.tags?.[1] ?? (p.critical ? t("sheet.needsOf", { n: String(p.required), of: p.signers?.length ?? String(p.required) }) : t(p.required === 1n ? "sheet.needsCfo" : "sheet.needs", { n: String(p.required) }))}</span>
      </div>
      <h3 id={`${p.idPrefix}-h`}>{done ? (executed ? p.doneTitle : t("sheet.collected", { n: String(count), of: String(p.required) })) : p.title}</h3>
      <p className={c("sub")}>
        {st.step === "waiting" ? t("sheet.touch")
          : done ? (!p.live ? <>{t("sheet.signedMock")}</>
            : p.renderDone ? p.renderDone(doneHash ?? "0x", doneVia)
              : <>{t("sheet.signedOn")} · <Tx hash={doneHash ?? "0x"} live /> {t("sheet.onFuji")}{doneVia === "relay" ? ` · ${t("sheet.gasRelay")}` : ""}</>)
            : p.sub}
      </p>
      {signers ? (
        <>
          <div className={c("signers")}>
            {signers.map((s, i) => (
              <div key={i} className={c("sg", s.state === "signed" && "signed", s.state === "turn" && "turn")}>
                <b><i><CheckIcon /></i>{s.label}</b><span>{s.note}</span>
              </div>
            ))}
          </div>
          <p className={c("need")}><span className={c("hero-n")}>{String(count)}</span><span>{t("sheet.ofCollected", { of: String(p.required) })}</span></p>
        </>
      ) : null}
      <div className={c("facts")}>
        {p.facts.map(([k, v]) => <div key={k}><span>{k}</span><span>{v}</span></div>)}
      </div>
      <div className={c("acts")}>
        {!done ? <button className={c("btn", "btn-line")} type="button" onClick={p.onDecline} disabled={busy}>{t("sheet.decline")}</button> : null}
        <button className={c("btn", "btn-ink", done && "done")} type="button" onClick={go} disabled={busy || done || via === "checking" || (relayOnly && via === "none")} autoFocus={p.autoFocus}>
          {done ? null : <KeyIcon />}{goLabel}
        </button>
      </div>
      {canSwitch ? (
        <button className={c("via")} type="button" onClick={() => setPreferRelay((x) => !x)} disabled={busy}>
          {via === "relay" ? t("sheet.useWallet") : t("sheet.useRelay")}
        </button>
      ) : null}
      {p.note && !done ? <p className={c("sheetNote")}>{p.note}</p> : null}
      {st.step === "failed" ? <p className={c("sheetErr")} role="alert">{st.message}</p> : null}
      <p className={c("fine")}>
        {t("sheet.fine")}
        {!p.live ? "" : via === "relay" || (done && doneVia === "relay")
          ? ` ${t("sheet.fineRelay")}`
          : via === "wallet" ? ` ${t("sheet.fineWallet")}` : ""}
      </p>
    </>
  );
}
