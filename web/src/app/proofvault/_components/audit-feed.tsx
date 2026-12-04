"use client";

import { getAddress, type Hex } from "viem";
import { address } from "@/lib/proofvault/config";
import { actionLabel, confidenceText, modelName, reasonLabel } from "@/lib/proofvault/jev";
import { MOVE_REASONS, POLICY_FIELDS, TRIP_CAUSES, label, pct, shortHash, usdc } from "@/lib/proofvault/labels";
import type { AuditEntry, AuditFeed as Feed } from "@/lib/proofvault/use-audit-feed";
import { Addr, NotDeployed, TxLink, marketName } from "./ui";
import s from "../proofvault.module.css";

/** PolicyChanged value by field kind (K07): bps, bool 0/1 or uint160(address). */
function policyValue(kind: "bps" | "address" | "bool", value: bigint) {
  if (kind === "bps") return pct(value);
  if (kind === "bool") return value === 0n ? "off" : "on";
  return value === 0n ? "none" : <Addr value={getAddress(`0x${value.toString(16).padStart(40, "0")}`)} />;
}

/** PolicyChanged key (K07): 0 = global, market id, or bytes32(uint160(token)) for asset approvals. */
function policyKey(field: number, key: Hex) {
  if (/^0x0{64}$/i.test(key)) return "Global";
  if (POLICY_FIELDS[field]?.en === "Asset approval") return <>Asset <Addr value={getAddress(`0x${key.slice(-40)}`)} /></>;
  return marketName(key);
}

function Row({ e }: { e: AuditEntry }) {
  if (e.kind === "move") {
    const reason = label(MOVE_REASONS, e.reason);
    return <tr>
      <td><span className={s.kindMove}>{reason.en}</span><span className={s.sub}>{reason.tr}</span></td>
      <td>{marketName(e.marketId)}</td>
      <td>{usdc(e.moved)} USDC
        {e.shortfall > 0n && <span className={s.sub} style={{ color: "var(--danger)" }}>requested {usdc(e.requested)} · shortfall {usdc(e.shortfall)}</span>}
        <span className={s.sub}>reserve after {usdc(e.idleAfter)} USDC</span></td>
      <td><Addr value={e.actor} /></td>
      <td><TxLink hash={e.txHash}>#{e.blockNumber.toString()} ↗</TxLink></td>
    </tr>;
  }
  if (e.kind === "policy") {
    const field = label(POLICY_FIELDS, e.field);
    const kind = POLICY_FIELDS[e.field]?.kind ?? "bps";
    return <tr>
      <td><span className={s.kindPolicy}>Policy · {field.en}</span><span className={s.sub}>Politika · {field.tr}</span></td>
      <td>{policyKey(e.field, e.key)}</td>
      <td>{policyValue(kind, e.oldValue)} → {policyValue(kind, e.newValue)}</td>
      <td><Addr value={e.by} /></td>
      <td><TxLink hash={e.txHash}>#{e.blockNumber.toString()} ↗</TxLink></td>
    </tr>;
  }
  if (e.kind === "trip") {
    const cause = label(TRIP_CAUSES, e.cause);
    return <tr>
      <td><span className={s.kindTrip}>Breaker tripped · {cause.en}</span><span className={s.sub}>Devre kesici · {cause.tr}</span></td>
      <td>{marketName(e.marketId)}</td>
      <td>Market paused<span className={s.sub}>utilization {pct(e.utilizationBps)}</span></td>
      <td><Addr value={e.caller} /></td>
      <td><TxLink hash={e.txHash}>#{e.blockNumber.toString()} ↗</TxLink></td>
    </tr>;
  }
  const model = modelName(e.modelId) || "Jev";
  return <tr>
    <td>
      <span className={s.kindJev}>Jev · {actionLabel(e.action)} ({confidenceText(e.confidenceBps)})</span>
      <span className={s.sub}>{e.executed ? "Executed" : "Advisory"} · {reasonLabel(e.reason)}</span>
    </td>
    <td>{marketName(e.marketId)}</td>
    <td>
      {e.executed ? "Sentinel trip executed" : "Recorded only"}
      <span className={s.sub} title={e.summaryHash}>Summary <span className={s.mono}>{shortHash(e.summaryHash)}</span></span>
    </td>
    <td>{model}<span className={s.sub}>AI analyst</span></td>
    <td><TxLink hash={e.txHash}>#{e.blockNumber.toString()} ↗</TxLink></td>
  </tr>;
}

/** Audit screen (K07/K08): every money move and policy change, decoded from on-chain events. */
export function AuditFeed({ feed }: { feed: Feed }) {
  const missing = (["ProofVault", "PolicyRegistry", "CircuitBreaker"] as const).filter((name) => !address(name));
  if (missing.length) return <NotDeployed names={missing} />;
  return <>
    <p className={s.feedMeta}>
      {feed.scannedFrom !== undefined && feed.scannedTo !== undefined
        ? `Blocks ${feed.scannedFrom.toLocaleString("en-US")} → ${feed.scannedTo.toLocaleString("en-US")}${feed.partialHistory ? " (recent window; set deployBlock for full history)" : ""}`
        : "Scanning events…"}
      {feed.status === "error" && " · RPC error, retrying"}
    </p>
    {feed.entries.length === 0
      ? <p className={s.empty}>{feed.status === "success" ? "No audit events in the scanned range yet." : "Reading events…"}</p>
      : <table className={s.feed}>
        <thead><tr><th>Event · reason</th><th>Market</th><th>Amount / change</th><th>By</th><th>Block</th></tr></thead>
        <tbody>{feed.entries.map((e) => <Row key={e.id} e={e} />)}</tbody>
      </table>}
  </>;
}
