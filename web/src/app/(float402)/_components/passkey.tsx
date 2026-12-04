"use client";

// The passkey sheet (TASARIM-v2 .sheet): one component, a dialog on Payments and the detail pane on Approvals.
// Live flow (card F-07 §4, K-03 M-of-N): approver = treasury.owner(); actionHash computed locally AND read on chain (must
// match); navigator.credentials.get with userVerification "required"; toWebAuthnAuth fails early; the connected wallet relays
// execute() (any account may relay, nothing secret in the page). Below the threshold the approval is only recorded.
import { useEffect, useMemo, useState } from "react";
import { decodeFunctionData, encodeFunctionData, parseEventLogs, type Abi, type Address, type Hash, type Hex } from "viem";
import { useWallet } from "@/lib/proofvault/wallet";
import { chain } from "@/lib/float402/config";
import { approverAbi, publicClient, treasuryAbi, type ApproverView, type Snapshot } from "@/lib/float402/chain";
import { actionHash, requestOptions, toWebAuthnAuth } from "@/lib/float402/passkey";
import { decodeExecuteTx, type Activity } from "@/lib/float402/events";
import { KEY_LABELS } from "@/lib/float402/site";
import { send, txError } from "@/lib/float402/tx";
import { c, CheckIcon, FingerprintPaths, KeyIcon, Tx } from "./ui";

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

export function keyLabel(qx: string, index: number, local: LocalKey | null, mockNames?: { qx: string; label: string }[]): string {
  const named = (mockNames ?? KEY_LABELS).find((k) => k.qx.toLowerCase() === qx.toLowerCase())?.label ?? `Key ${index + 1}`;
  return local && local.qx.toLowerCase() === qx.toLowerCase() ? `${named} · you` : named;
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
export function describeAction(target: Address, data: Hex, snap: Snapshot): { title: string; sub: string } {
  try {
    if (target.toLowerCase() !== snap.treasury.address.toLowerCase()) return { title: `Call ${target.slice(0, 8)}…`, sub: "Owner action on another contract." };
    const d = decodeFunctionData({ abi: treasuryAbi as Abi, data });
    const name = (a: unknown) => snap.agents.find((x) => x.address.toLowerCase() === String(a).toLowerCase())?.label ?? String(a).slice(0, 10);
    switch (d.functionName) {
      case "unbrake": return { title: `Unbrake ${name(d.args?.[0])}`, sub: "Lift the brake. Limits stay as they are." };
      case "ownerWithdraw": return { title: `Withdraw ${fmt(d.args?.[1])} USDC`, sub: "Takes cash out of the treasury." };
      case "setAgent": return { title: `Change ${name(d.args?.[0])} limits`, sub: "New daily, hourly and per-receipt limits." };
      case "setVendor": return { title: "Change a vendor's access", sub: "Allow-list change for every agent." };
      default: return { title: d.functionName, sub: "Treasury owner action." };
    }
  } catch {
    return { title: "Owner action", sub: "Calldata could not be decoded." };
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
  approver: ApproverView; target: Address; data: Hex; deadline?: bigint; account: Address; credentialId: string | null;
  onStep: (s: FlowState) => void;
}): Promise<{ hash: Hash; executed: boolean }> {
  if (typeof window === "undefined" || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("This browser has no passkey (WebAuthn) support.");
  }
  const code = await publicClient.getCode({ address: o.approver.address });
  if (!code || code === "0x") throw new Error("The treasury owner is not a passkey approver yet.");
  const [nonce, block] = await Promise.all([
    publicClient.readContract({ address: o.approver.address, abi: approverAbi, functionName: "nonce" }) as Promise<bigint>,
    publicClient.getBlock(),
  ]);
  const deadline = o.deadline ?? block.timestamp + 600n;
  const local = actionHash(BigInt(chain.id), o.approver.address, nonce, o.target, o.data, deadline);
  const onchain = (await publicClient.readContract({
    address: o.approver.address, abi: approverAbi, functionName: "actionHash", args: [o.target, o.data, deadline, nonce],
  })) as Hex;
  if (onchain.toLowerCase() !== local.toLowerCase()) throw new Error("Action hash mismatch: wrong chain or approver.");
  o.onStep({ step: "waiting" });
  const ids = o.credentialId ? [b64urlToBytes(o.credentialId)] : [];
  const cred = (await navigator.credentials.get({ publicKey: requestOptions(local, ids) })) as PublicKeyCredential | null;
  if (!cred) throw new Error("No passkey was used.");
  const r = cred.response as AuthenticatorAssertionResponse;
  const auth = toWebAuthnAuth({ authenticatorData: r.authenticatorData, clientDataJSON: r.clientDataJSON, signature: r.signature }, local);
  o.onStep({ step: "signed" });
  o.onStep({ step: "sending" });
  const hash = await send(o.account, { address: o.approver.address, abi: approverAbi, functionName: "execute", args: [o.target, o.data, deadline, auth] });
  const receipt = await publicClient.getTransactionReceipt({ hash });
  const executed = parseEventLogs({ abi: approverAbi, logs: receipt.logs, eventName: "Executed" }).length > 0;
  return { hash, executed };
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
  /** run the approval; resolves with the tx hash (live) or null (mock) */
  onApprove: (onStep: (s: FlowState) => void, account: Address | null) => Promise<{ hash: Hash | null; executed: boolean }>;
  onDecline?: () => void;
  doneTitle: string;
  autoFocus?: boolean;
};

export function Sheet(p: SheetProps) {
  const [st, setSt] = useState<FlowState>({ step: "idle" });
  const [doneHash, setDoneHash] = useState<Hash | null>(null);
  const { account, connect, hasProvider } = useWallet();
  const busy = st.step === "waiting" || st.step === "signed" || st.step === "sending";
  const done = st.step === "confirmed";
  const executed = done && st.executed;
  const count = done ? p.count + 1n : p.count;

  async function go() {
    if (p.live && !account) {
      await connect();
      return;
    }
    try {
      setSt({ step: "waiting" });
      const r = await p.onApprove(setSt, account);
      setDoneHash(r.hash);
      setSt({ step: "confirmed", hash: (r.hash ?? "0x") as Hash, executed: r.executed });
    } catch (e) {
      setSt({ step: "failed", message: txError(e) });
    }
  }

  const goLabel = p.live && !account
    ? (hasProvider ? "Connect wallet to relay" : "Approve with passkey")
    : st.step === "waiting" ? "Waiting for fingerprint or face"
      : st.step === "signed" || st.step === "sending" ? "Sending to Fuji…"
        : done ? "Done" : "Approve with passkey";

  const signers = useMemo(() => {
    if (!p.signers) return null;
    if (!done) return p.signers;
    return p.signers.map((s) => (s.state === "turn" ? { ...s, state: "signed" as const, note: "Approved now" } : s.state === "" && executed ? { ...s, note: "Not needed" } : s));
  }, [p.signers, done, executed]);

  return (
    <>
      <div className={c("fp", busy && "scanning", done && "done")}>
        <span className={c("ring")} />
        <svg className={c("base")} viewBox="0 0 64 64" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><FingerprintPaths /></svg>
        <svg className={c("scan")} viewBox="0 0 64 64" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true" style={{ position: "absolute" }}><FingerprintPaths /></svg>
        <span className={c("ok")}><CheckIcon /></span>
      </div>
      <div className={c("tagrow")}>
        <span className={c("chip", p.critical ? "chip-ink" : "chip-line")}>{p.critical ? "Critical" : "Operational"}</span>
        <span className={c("chip", "chip-line")}>{p.critical ? `Needs ${p.required} of ${p.signers?.length ?? p.required}` : `Needs ${p.required}${p.required === 1n ? ": CFO" : ""}`}</span>
      </div>
      <h3 id={`${p.idPrefix}-h`}>{done ? (executed ? p.doneTitle : `${count} of ${p.required} approvals collected`) : p.title}</h3>
      <p className={c("sub")}>
        {st.step === "waiting" ? "Touch the sensor or look at the camera."
          : done ? (p.live ? <>Signed on this device · <Tx hash={doneHash ?? "0x"} live /> on Fuji</> : <>Signed on this device · Mock · not sent</>)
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
          <p className={c("need")}><span className={c("hero-n")}>{String(count)}</span><span>of {String(p.required)} approvals collected</span></p>
        </>
      ) : null}
      <div className={c("facts")}>
        {p.facts.map(([k, v]) => <div key={k}><span>{k}</span><span>{v}</span></div>)}
      </div>
      <div className={c("acts")}>
        {!done ? <button className={c("btn", "btn-line")} type="button" onClick={p.onDecline} disabled={busy}>Decline</button> : null}
        <button className={c("btn", "btn-ink", done && "done")} type="button" onClick={go} disabled={busy || done} autoFocus={p.autoFocus}>
          {done ? null : <KeyIcon />}{goLabel}
        </button>
      </div>
      {st.step === "failed" ? <p className={c("sheetErr")} role="alert">{st.message}</p> : null}
      <p className={c("fine")}>Passkey: cryptographic approval on this device. No password, no private key in the page.{p.live ? " Your wallet relays it and pays the gas." : ""}</p>
    </>
  );
}
