"use client";

import type { ReactNode } from "react";
import { shortAddress } from "@/lib/format";
import { explorerAddress, explorerTx, marketLabel, type ContractName } from "@/lib/proofvault/config";
import type { TxState } from "@/lib/proofvault/wallet";
import s from "../proofvault.module.css";

export function Addr({ value }: { value: string }) {
  return <a className={s.mono} href={explorerAddress(value)} target="_blank" rel="noopener noreferrer" title={value}>{shortAddress(value)} ↗</a>;
}

export function TxLink({ hash, children }: { hash: string; children?: ReactNode }) {
  return <a className={s.mono} href={explorerTx(hash)} target="_blank" rel="noopener noreferrer" title={hash}>{children ?? `${hash.slice(0, 10)}… ↗`}</a>;
}

const ZERO_ID = /^0x0{64}$/i;

/** Market id as a readable name: optional label from deployment.json, otherwise the short id. */
export function marketName(id: string) {
  if (ZERO_ID.test(id)) return "Reserve";
  return marketLabel(id) ?? `Market ${id.slice(0, 8)}…${id.slice(-4)}`;
}

export function NotDeployed({ names }: { names: readonly ContractName[] }) {
  return <p className={s.inlineNotice}>Not deployed yet · henüz deploy edilmedi ({names.join(", ")} address missing in deployment.json)</p>;
}

export function TxLine({ state }: { state: TxState }) {
  if (state.status === "idle") return null;
  if (state.status === "pending") return <p className={s.txStatus}>{state.step} · confirm in wallet, then waiting for Fuji…</p>;
  if (state.status === "success") return <p className={`${s.txStatus} ${s.txOk}`}>Confirmed on chain {state.hash && <TxLink hash={state.hash} />}</p>;
  return <p className={`${s.txStatus} ${s.txError}`}>{state.message}</p>;
}

export function readFailed(status: string) {
  // usePolling stays "waiting" only when its read is null, i.e. the contract has no address.
  if (status === "waiting") return "Not deployed yet";
  return status === "error" ? "Read unavailable · retrying" : "Reading chain…";
}
