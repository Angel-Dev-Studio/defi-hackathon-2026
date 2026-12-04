"use client";

import { useMemo } from "react";
import type { Abi, Address, Hex } from "viem";
import jevSentinelJson from "@/abi/proofvault/JevSentinel.json";
import { usePolling, type ReadState } from "@/lib/use-polling";
import { publicClient, type MarketView } from "@/lib/proofvault/chain";
import { jevSentinelAddress } from "@/lib/proofvault/config";
import { confidenceText, describeJevRecord, type JevDecisionSummary, type JevRecordInput } from "@/lib/proofvault/jev";
import { shortHash, utcTime } from "@/lib/proofvault/labels";
import { Addr, marketName, readFailed } from "./ui";
import s from "../proofvault.module.css";

const jevSentinelAbi = jevSentinelJson as Abi;
const ZERO_ADDR = /^0x0{40}$/i;

type JevSnapshot = {
  analyst: Address;
  minConfidenceBps: number;
  decisionCount: bigint;
  decisions: Record<string, JevDecisionSummary | null>;
};

async function readJevSnapshot(sentinel: Address, marketIds: readonly Hex[]): Promise<JevSnapshot> {
  const [analyst, minConfidenceBps, decisionCount, ...records] = await Promise.all([
    publicClient.readContract({ address: sentinel, abi: jevSentinelAbi, functionName: "analyst" }) as Promise<Address>,
    publicClient.readContract({ address: sentinel, abi: jevSentinelAbi, functionName: "minConfidenceBps" }) as Promise<number | bigint>,
    publicClient.readContract({ address: sentinel, abi: jevSentinelAbi, functionName: "decisionCount" }) as Promise<bigint>,
    ...marketIds.map((marketId) =>
      publicClient.readContract({
        address: sentinel,
        abi: jevSentinelAbi,
        functionName: "lastDecision",
        args: [marketId],
      }) as Promise<JevRecordInput>,
    ),
  ]);

  const decisions: Record<string, JevDecisionSummary | null> = {};
  marketIds.forEach((id, index) => {
    decisions[id] = describeJevRecord(records[index]);
  });

  return {
    analyst,
    minConfidenceBps: Number(minConfidenceBps),
    decisionCount,
    decisions,
  };
}

function actionBadgeClass(action: string): string {
  if (action === "Exit") return `${s.badge} ${s.badgeBad}`;
  if (action === "Reduce") return `${s.badge} ${s.badgeWarn}`;
  if (action === "Hold") return `${s.badge} ${s.badgeOk}`;
  return s.badge;
}

/** Jev AI risk analyst panel (K11): one-way gate status and last on-chain decision per market. */
export function JevPanel({ markets }: { markets: ReadState<readonly MarketView[]> }) {
  const marketIdsKey = markets.data?.map((m) => m.marketId).join(",") ?? "";
  const jevRead = useMemo(() => {
    const sentinel = jevSentinelAddress;
    if (!sentinel || !marketIdsKey) return null;
    const ids = marketIdsKey.split(",") as Hex[];
    return () => readJevSnapshot(sentinel, ids);
  }, [marketIdsKey]);
  const jev = usePolling(jevRead);

  if (!jevSentinelAddress) {
    return <div className={s.card}>
      <p className={s.empty}>AI analyst not connected yet</p>
      <p className={s.hint}>
        JevSentinel is not configured in <code>deployment.json</code> yet. The rule-based circuit breaker (Poke) remains active independently.
      </p>
    </div>;
  }

  const list = markets.data;
  const data = jev.data;

  return <div className={s.card}>
    <div className={s.jevMeta}>
      <span>Sentinel <b><Addr value={jevSentinelAddress} /></b></span>
      <span>Analyst <b>{!data ? "—" : ZERO_ADDR.test(data.analyst) ? "Disabled (0x0)" : <Addr value={data.analyst} />}</b></span>
      <span>Exit threshold <b>{data ? confidenceText(data.minConfidenceBps) : "—"}</b></span>
      <span>Decisions logged <b>{data ? data.decisionCount.toString() : "—"}</b></span>
    </div>

    {!list ? <p className={s.empty}>{readFailed(markets.status)}</p>
      : list.length === 0 ? <p className={s.empty}>No market approved in the policy registry yet.</p>
        : !data ? <p className={s.empty}>{readFailed(jev.status)}</p>
          : <div className={s.jevGrid}>
            {list.map((m) => {
              const rec = data.decisions[m.marketId] ?? null;
              return <article className={s.jevCard} key={m.marketId}>
                <div className={s.jevHead}>
                  <div>
                    <div className={s.marketName}>{marketName(m.marketId)}</div>
                    <div className={s.marketId} title={m.marketId}>{m.marketId.slice(0, 18)}…</div>
                  </div>
                  {rec && <div className={s.badges} style={{ marginTop: 0 }}>
                    <span className={actionBadgeClass(rec.action)}>{rec.action}</span>
                    <span className={`${s.badge} ${rec.executed ? s.badgeBad : ""}`}>{rec.executed ? "Executed" : "Advisory"}</span>
                  </div>}
                </div>

                {!rec ? <p className={s.empty} style={{ padding: "8px 0 0" }}>No decision yet</p> : <>
                  <p className={s.jevReason}>{rec.reason}</p>
                  <div className={s.jevFacts}>
                    <span>Confidence<b>{rec.confidence}</b></span>
                    <span>Model<b>{rec.model || "—"}</b></span>
                    <span>Time<b>{utcTime(rec.timestamp)}</b></span>
                    <span>Summary hash<b className={s.mono} title={rec.summaryHash}>{shortHash(rec.summaryHash)}</b></span>
                  </div>
                </>}
              </article>;
            })}
          </div>}
  </div>;
}
