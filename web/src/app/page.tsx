"use client";

import type { ReactNode } from "react";
import { config, useChainData, validAddress, type NetworkConfig, type Snapshot } from "@/lib/use-chain-data";
import { type ReadState, useNow } from "@/lib/use-polling";
import { deviation, fixed, secondsLeft, shortAddress, utilization } from "@/lib/format";

function External({ href, children, title }: { href: string; children: ReactNode; title?: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" title={title}>{children}<span aria-hidden="true"> ↗</span></a>;
}

function emptyText(state: ReadState<unknown>, network: NetworkConfig, address?: string | null) {
  if (state.status === "error") return "Read unavailable · retrying";
  if (!validAddress(address)) return address ? "Invalid contract address" : "Not deployed yet";
  if (!network.rpcUrl) return "RPC not configured";
  return "Reading chain…";
}

function Metric({ label, state, network, address, decimals, symbol, note }: {
  label: string; state: ReadState<bigint>; network: NetworkConfig; address?: string | null;
  decimals: number; symbol: string; note?: string;
}) {
  return <div className="metric"><span className="label">{label}</span>
    <div className={`metric-value ${state.data === undefined ? "empty" : ""}`}>
      {state.data === undefined ? "—" : fixed(state.data, decimals)} <span>{symbol}</span>
    </div>
    <small>{state.data === undefined ? emptyText(state, network, address) : note}</small>
  </div>;
}

function NetworkHead({ network, title, index, block, now }: {
  network: NetworkConfig; title: string; index: string; block: ReadState<bigint>; now: number;
}) {
  const live = block.status === "success" && !!block.receivedAt && now * 1000 - block.receivedAt < 12_000;
  return <div className="network-head"><div className="network-title"><span className="index">{index}</span><div>
    <h2>{title}</h2><p>{network.name}</p></div></div>
    <div className="chain-meta"><span>Chain ID <b>{network.chainId ?? "Pending"}</b></span>
      <span className={live ? "connection live" : "connection"}><i />{live ? "Live" : block.status === "error" ? "Disconnected · retrying" : network.rpcUrl ? "Connecting" : "Awaiting network"}</span>
      <span>Latest block <b>{block.data?.toLocaleString("en-US") ?? "—"}</b></span>
    </div></div>;
}

function Contracts({ network }: { network: NetworkConfig }) {
  return <div className="contracts"><h3>Contracts <span>Explorer</span></h3>
    {Object.entries(network.contracts).map(([name, address]) => <div className="contract-row" key={name}>
      <span>{name}</span>{validAddress(address)
        ? network.explorer ? <External href={`${network.explorer.replace(/\/$/, "")}/address/${address}`} title={address}>{shortAddress(address)}</External> : <span title={address}>{shortAddress(address)}</span>
        : <span className="muted">{address ? "Invalid address" : "Not deployed yet"}</span>}
    </div>)}
  </div>;
}

function Oracle({ state, now }: { state: ReadState<Snapshot>; now: number }) {
  const snapshot = state.data;
  const [reported, nav, asOf, pendingNav, pendingSince, maxAge, threshold, confirmDelay] = snapshot ?? [undefined, 0n, 0n, 0n, 0n, 0n, 0, 0n];
  const staleIn = snapshot && now ? secondsLeft(asOf + maxAge, now) : null;
  // Match onchain precedence: FUSED wins, and NORMAL expires between polls.
  const status = reported === 2 ? 2 : reported === 0 && now && BigInt(now) > asOf + maxAge ? 1 : reported;
  const statusName = status === 0 ? "NORMAL" : status === 1 ? "STALE" : status === 2 ? "FUSED" : "AWAITING DEPLOYMENT";
  const explanation = status === 0
    ? "NAV is current. The oracle is open for borrowing and liquidations."
    : status === 1
      ? "NAV is out of date. Borrowing and liquidations are paused; repayments stay open."
      : status === 2
        ? `A single NAV update moved more than ${fixed(BigInt(threshold), 2)}%. Borrowing and liquidations are paused until the issuer confirms; repayments stay open.`
        : state.status === "error" ? "The oracle read failed. Retrying automatically; no price is assumed."
          : "Oracle status will appear when the contract is available. No price is assumed.";
  return <section className={`card oracle status-${status ?? "none"}`} aria-labelledby="oracle-heading">
    <div className="card-heading"><h3 id="oracle-heading">NAV guard oracle</h3><span className="eyebrow">Issuer price feed</span></div>
    <div className="oracle-main"><div><span className="label">Net asset value / bond</span><div className="nav-value">{snapshot ? `$${fixed(nav, 8, 4)}` : "$—.——"}</div></div>
      <span className="status-badge"><i />{snapshot ? statusName : state.status === "error" ? "READ UNAVAILABLE" : validAddress(config.cChain.contracts.NavGuardOracle) ? "AWAITING DATA" : statusName}</span></div>
    <p className="oracle-explanation">{explanation}</p>
    <div className="oracle-timing"><span>{snapshot && now ? `Updated ${Math.max(0, now - Number(asOf))}s ago` : emptyText(state, config.cChain, config.cChain.contracts.NavGuardOracle)}</span>
      <span>{staleIn !== null ? staleIn === 0 ? "Freshness window expired" : `Stale in ${staleIn}s` : "Freshness window —"}</span></div>
    {snapshot && <div className="oracle-params"><span>Max age <b>{maxAge.toString()}s</b></span><span>Move limit <b>{fixed(BigInt(threshold), 2)}%</b></span><span>Confirm delay <b>{confirmDelay.toString()}s</b></span></div>}
    {status === 2 && <div className="fuse-detail" role="status"><span>Pending NAV <b>${fixed(pendingNav, 8, 4)}</b></span><span>Move <b>{deviation(nav, pendingNav)}</b></span>
      <span>{now ? secondsLeft(pendingSince + confirmDelay, now) > 0 ? `Confirmation possible in ${secondsLeft(pendingSince + confirmDelay, now)}s` : "Issuer can confirm now" : "Checking confirmation time…"}</span></div>}
  </section>;
}

export default function Home() {
  const data = useChainData();
  const now = useNow();
  const market = data.market.data;
  const supply: ReadState<bigint> = { ...data.market, data: market?.[0] };
  const borrowed: ReadState<bigint> = { ...data.market, data: market?.[2] };
  const usage = market ? utilization(market[0], market[2]) : null;
  const marketMissing = !config.cChain.marketId;
  return <main>
    <header className="topbar"><a className="brand" href="/" aria-label="LienLink home"><span className="brand-mark" aria-hidden="true"><i /><i /></span>LienLink<span className="brand-divider" /><span className="console-label">Collateral console</span></a>
      <div className="testnet"><i />Fuji testnet <span>· USDC is the hackathon test token · NAV, KYC and tBOND are test stand-ins</span></div></header>
    <div className="intro"><div><span className="eyebrow">Institutional assets. Connected liquidity.</span><h1>The asset never left its chain.<br /><span>The liquidity came from C-Chain.</span></h1></div>
      <div className="read-only"><span className="small-lock" aria-hidden="true" />Read-only overview<small>No wallet required</small></div></div>
    <div className="dashboard">
      <section className="network l1-panel" aria-label="Permissioned RWA network">
        <NetworkHead network={config.l1} title="RWA L1 (permissioned)" index="01" block={data.l1Block} now={now} />
        <div className="card custody"><div className="card-heading"><h3>Bond custody</h3><span className="asset-tag">tBOND</span></div>
          <Metric label="Locked in escrow" state={data.locked} network={config.l1} address={config.l1.contracts.LienEscrow} decimals={18} symbol="tBOND" note="Held on the issuer’s permissioned L1" />
          <div className="metric-separator" /><Metric label="Total bond supply" state={data.bondSupply} network={config.l1} address={config.l1.contracts.PermissionedRWA} decimals={18} symbol="tBOND" note="Issued by PermissionedRWA" />
        </div>
        <div className="message-route"><span className="route-line" /><div><span className="eyebrow">Avalanche ICM / Teleporter</span><p>Collateral proof crosses chains.<br /><strong>The underlying bond stays here.</strong></p></div><span className="route-arrow" aria-hidden="true">→</span></div>
        <Contracts network={config.l1} />
      </section>
      <section className="network cchain-panel" aria-label="Fuji liquidity network">
        <NetworkHead network={config.cChain} title="Avalanche C-Chain (Fuji)" index="02" block={data.cChainBlock} now={now} />
        <Oracle state={data.oracle} now={now} />
        <section className="card market" aria-labelledby="market-heading"><div className="card-heading"><h3 id="market-heading">Morpho Blue market</h3><span className="asset-tag">USDC / llBOND</span></div>
          {marketMissing && <p className="market-notice">Market not deployed yet</p>}
          <div className="market-metrics"><Metric label="Total supplied" state={supply} network={config.cChain} address={config.cChain.contracts.Morpho} decimals={6} symbol="USDC" />
            <Metric label="Total borrowed" state={borrowed} network={config.cChain} address={config.cChain.contracts.Morpho} decimals={6} symbol="USDC" /></div>
          <div className="utilization"><span>Utilization <b>{usage === null ? "—" : usage === "Unavailable" ? usage : `${usage}%`}</b></span><span>LLTV <b>{fixed(BigInt(config.cChain.lltv), 16, 0)}%</b></span></div>
          <div className="util-track" aria-hidden="true"><span style={{ width: `${usage && usage !== "Unavailable" ? Math.min(100, Number(usage.replaceAll(",", ""))) : 0}%` }} /></div>
          <div className="receipt"><span>Collateral receipts <small>Non-transferable · llBOND</small></span><div>{data.receipts.data === undefined ? "—" : fixed(data.receipts.data, 18)}<small>{data.receipts.data === undefined ? emptyText(data.receipts, config.cChain, config.cChain.contracts.LienReceiver) : "llBOND total supply"}</small></div></div>
        </section>
        <Contracts network={config.cChain} />
      </section>
    </div>
    <footer><span>Angel Dev Studio <span className="footer-separator">/</span> LienLink · Testnet preview</span><nav aria-label="Resources"><span>Reads refresh every 4s</span><External href="https://github.com/Angel-Dev-Studio/defi-hackathon-2026">GitHub</External><External href="https://build.avax.network/docs/cross-chain/avalanche-warp-messaging/overview">ICM docs</External></nav></footer>
  </main>;
}
