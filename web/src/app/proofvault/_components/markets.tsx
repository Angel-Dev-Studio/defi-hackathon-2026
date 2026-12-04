"use client";

import type { Address } from "viem";
import type { ReadState } from "@/lib/use-polling";
import { address } from "@/lib/proofvault/config";
import { breakerAbi, type MarketView, type VaultSnapshot } from "@/lib/proofvault/chain";
import { TRIP_CAUSES, barWidth, capText, dropBps, label, pct, usdc } from "@/lib/proofvault/labels";
import { useTx } from "@/lib/proofvault/wallet";
import { NotDeployed, TxLine, marketName, readFailed } from "./ui";
import s from "../proofvault.module.css";

type Wallet = { account: Address | null; connect: () => void };

function MarketRow({ m, totalAssets, wallet }: { m: MarketView; totalAssets: bigint; wallet: Wallet }) {
  const tx = useTx();
  const breaker = address("CircuitBreaker");
  const shareBps = totalAssets > 0n ? m.allocated * 10_000n / totalAssets : 0n;
  const over = totalAssets > 0n && shareBps > m.effectiveCapBps;
  const drop = dropBps(m.price, m.refPrice);
  const trip = label(TRIP_CAUSES, m.wouldTrip);

  function poke() {
    if (!wallet.account) return wallet.connect();
    if (!breaker) return;
    void tx.run(wallet.account, [{ label: "Poke circuit breaker", request: { address: breaker, abi: breakerAbi, functionName: "poke", args: [m.marketId] } }]);
  }

  return <div className={s.market}>
    <div>
      <div className={s.marketName}>{marketName(m.marketId)}</div>
      <div className={s.marketId} title={m.marketId}>{m.marketId.slice(0, 18)}…</div>
      <div className={s.badges}>
        {!m.approved && <span className={`${s.badge} ${s.badgeWarn}`}>Revoked</span>}
        {m.paused ? <span className={`${s.badge} ${s.badgeBad}`}>Paused</span> : <span className={`${s.badge} ${s.badgeOk}`}>Active</span>}
        {m.wouldTrip !== 0 && !m.paused && <span className={`${s.badge} ${s.badgeBad}`}>Trip condition: {trip.en}</span>}
      </div>
    </div>

    <div>
      <div className={s.capTrack} role="img" aria-label={`Allocated ${pct(shareBps)} of total assets. Policy cap ${capText(m.policyCapBps)}, stress cap ${capText(m.stressCapBps)}.`}>
        <div className={`${s.capAlloc} ${over ? s.capAllocOver : ""}`} style={{ width: barWidth(shareBps) }} />
        <div className={`${s.capLine} ${s.capPolicy}`} style={{ left: barWidth(m.policyCapBps) }} title={`Policy cap ${capText(m.policyCapBps)}`} />
        <div className={`${s.capLine} ${s.capStress}`} style={{ left: barWidth(m.stressCapBps) }} title={`Stress cap ${capText(m.stressCapBps)}`} />
      </div>
      <div className={s.capScale}><span>0%</span><span>share of vault assets</span><span>100%</span></div>
      <div className={s.capFacts}>
        <span>Allocated<b>{usdc(m.allocated)} USDC</b></span>
        <span>Effective cap<b>{capText(m.effectiveCapBps)}</b></span>
        <span>Policy · Stress cap<b>{capText(m.policyCapBps)} · {capText(m.stressCapBps)}</b></span>
        <span>Stress loss<b>{pct(m.stressLossBps)}</b></span>
      </div>
    </div>

    <div className={s.marketSide}>
      <span>Utilization <b>{pct(m.utilizationBps)}</b> · Liquidity <b>{usdc(m.availableLiquidity, 0)} USDC</b></span>
      <span>{drop === null ? "Price reference not armed" : <>Collateral price <b>{drop === 0n ? "at or above reference" : `−${pct(drop)} vs reference`}</b></>}</span>
      <span>Breaker check: <b>{trip.en}</b> · {trip.tr}</span>
      {breaker
        ? <button type="button" className={`${s.button} ${m.wouldTrip !== 0 && !m.paused ? s.buttonDanger : ""}`} onClick={poke} disabled={tx.state.status === "pending"}
          title="Anyone can call poke: if the trip condition holds, the breaker pauses the market and pulls liquidity back to the reserve. On a paused market it pulls again whatever has become withdrawable.">
          {!wallet.account ? "Connect wallet to poke"
            : m.paused ? m.allocated > 0n ? "Poke · pull remaining funds" : "Poke breaker"
              : m.wouldTrip !== 0 ? "Poke · trip breaker" : "Poke breaker"}
        </button>
        : <span>Breaker not deployed yet</span>}
      <TxLine state={tx.state} />
    </div>
  </div>;
}

/** Markets screen (K08): allocation vs policy cap vs stress cap per market, breaker state and a public Poke. */
export function Markets({ markets, vault, wallet }: { markets: ReadState<readonly MarketView[]>; vault: ReadState<VaultSnapshot>; wallet: Wallet }) {
  if (!address("ProofVaultLens")) return <div className={s.card}><NotDeployed names={["ProofVaultLens"]} /></div>;
  const list = markets.data;
  return <div className={s.card}>
    <div className={s.legend} style={{ marginBottom: 14 }}>
      <span><i className={s.swAlloc} />Allocated share</span>
      <span><i className={s.swPolicy} />Policy cap (admin-set)</span>
      <span><i className={s.swStress} />Stress cap (budget ÷ stress loss, moves with utilization)</span>
    </div>
    {!list ? <p className={s.empty}>{readFailed(markets.status)}</p>
      : list.length === 0 ? <p className={s.empty}>No market approved in the policy registry yet.</p>
        : list.map((m) => <MarketRow key={m.marketId} m={m} totalAssets={vault.data?.totalAssets ?? 0n} wallet={wallet} />)}
  </div>;
}
