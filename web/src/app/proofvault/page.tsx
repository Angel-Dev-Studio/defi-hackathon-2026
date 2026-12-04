"use client";

import { useMemo } from "react";
import { usePolling } from "@/lib/use-polling";
import { shortAddress } from "@/lib/format";
import { CONTRACT_NAMES, address, isDeployed, jevSentinelAddress, missingContracts, network, rawAddress } from "@/lib/proofvault/config";
import { readAllMarkets, readGovernance, readPosition, readVaultView } from "@/lib/proofvault/chain";
import { useAuditFeed } from "@/lib/proofvault/use-audit-feed";
import { useWallet } from "@/lib/proofvault/wallet";
import { VaultSummary } from "./_components/vault-summary";
import { Markets } from "./_components/markets";
import { JevPanel } from "./_components/jev-panel";
import { VaultActions } from "./_components/vault-actions";
import { PolicyPanel } from "./_components/policy-panel";
import { AuditFeed } from "./_components/audit-feed";
import { Addr } from "./_components/ui";
import s from "./proofvault.module.css";

// Stable read functions: null when the contract they need has no address (usePolling then just waits).
const vaultRead = address("ProofVaultLens") ? readVaultView : null;
const marketsRead = address("ProofVaultLens") ? readAllMarkets : null;
const governanceRead = address("PolicyRegistry") ? readGovernance : null;

export default function ProofVaultPage() {
  const wallet = useWallet();
  const vault = usePolling(vaultRead);
  const markets = usePolling(marketsRead);
  const governance = usePolling(governanceRead);
  const account = wallet.account;
  const positionRead = useMemo(
    () => account && address("ProofVault") && address("USDC") ? () => readPosition(account) : null,
    [account],
  );
  const position = usePolling(positionRead);
  const feed = useAuditFeed();

  return <main className={s.shell}>
    <header className={s.topbar}>
      <div className={s.brand}><span className={s.brandMark} aria-hidden="true" />ProofVault<span className={s.brandSub}>· {network.name}</span></div>
      <nav className={s.nav} aria-label="Sections">
        <a href="#markets">Markets</a><a href="#jev">AI analyst</a><a href="#vault">Vault</a><a href="#policy">Policy</a><a href="#audit">Audit trail</a>
      </nav>
      <div className={s.walletBox}>
        <span className={s.chip}><i className={`${s.dot} ${isDeployed ? s.dotOk : s.dotWarn}`} />{isDeployed ? "Testnet · live contracts" : "Testnet · not deployed yet"}</span>
        {account
          ? <span className={s.chip}><i className={`${s.dot} ${wallet.wrongChain ? s.dotWarn : s.dotOk}`} />{shortAddress(account)}{wallet.wrongChain ? " · wrong network" : ""}</span>
          : <button type="button" className={s.button} onClick={wallet.connect}>{wallet.hasProvider ? "Connect wallet" : "No wallet found"}</button>}
      </div>
    </header>
    {wallet.error && <p className={s.inlineNotice}>{wallet.error}</p>}

    <section className={s.hero}>
      <div>
        <span className={s.eyebrow}>Institutional USDC yield · Avalanche</span>
        <h1 className={s.title}>Yield that <em>proves</em> it followed the investment policy.</h1>
        <p className={s.lede}>The treasury&apos;s rules live on chain: a liquid reserve floor, per-market caps that tighten automatically as stress rises,
          and a circuit breaker anyone can trigger. Every dollar moved is logged with a reason code.</p>
      </div>
      <div className={s.promises}>
        <div><b>01</b>Policy is code: allocations that break it revert.</div>
        <div><b>02</b>Dynamic limit: effective cap = min(policy cap, stress cap).</div>
        <div><b>03</b>Public breaker: anyone can poke a failing market to pull funds back.</div>
        <div><b>04</b>Audit trail: every move and policy change is an on-chain event.</div>
      </div>
    </section>

    {!isDeployed && <div className={s.notice} role="status">
      <b>Not deployed yet · henüz deploy edilmedi.</b> Missing addresses: {missingContracts.join(", ")}. Screens below show live data as soon as
      the addresses from <code>contracts/deployments/43113.json</code> are copied into <code>web/src/lib/proofvault/deployment.json</code>. No figure on this page is simulated.
    </div>}

    <VaultSummary vault={vault} markets={markets} />

    <section className={s.section} id="markets">
      <div className={s.sectionHead}><div><h2>Markets</h2><p>Each Morpho Blue market is held under two ceilings. The tighter one wins.</p></div></div>
      <Markets markets={markets} vault={vault} wallet={wallet} />
    </section>

    <section className={s.section} id="jev">
      <div className={s.sectionHead}><div><h2>AI risk analyst (Jev)</h2><p>One-way safety gate: can only pause and pull funds to the reserve on a high-confidence Exit.</p></div></div>
      <JevPanel markets={markets} />
    </section>

    <div className={`${s.section} ${s.twoCol}`}>
      <section className={s.card} id="vault">
        <div className={s.sectionHead}><div><h2>Vault</h2><p>ERC-4626 deposit and withdraw · USDC, 6 decimals</p></div></div>
        <VaultActions wallet={wallet} position={position} />
      </section>
      <section className={s.card} id="policy">
        <div className={s.sectionHead}><div><h2>Investment policy</h2><p>On-chain rules every allocation is checked against</p></div></div>
        <PolicyPanel governance={governance} markets={markets} account={account} />
      </section>
    </div>

    <section className={`${s.section} ${s.card}`} id="audit">
      <div className={s.sectionHead}><div><h2>Audit trail</h2><p>AuditMove, PolicyChanged, breaker trips and Jev AI decisions, newest first · reason codes in English and Turkish</p></div></div>
      <AuditFeed feed={feed} />
    </section>

    <section className={`${s.section} ${s.card}`}>
      <div className={s.sectionHead}><div><h2>Contracts</h2><p>Chain ID {network.chainId} · verify every number on the explorer</p></div></div>
      <div className={s.addresses}>
        {CONTRACT_NAMES.map((name) => {
          const value = address(name);
          return <span key={name}>{name}<b>{value ? <Addr value={value} /> : rawAddress(name) ? "Invalid address" : "Not deployed yet"}</b></span>;
        })}
        <span>JevSentinel<b>{jevSentinelAddress ? <Addr value={jevSentinelAddress} /> : "Not connected yet"}</b></span>
      </div>
    </section>
  </main>;
}
