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
import { LangSwitch } from "./_components/lang-switch";
import { useT } from "@/app/(float402)/_components/i18n";
import s from "./proofvault.module.css";

// Stable read functions: null when the contract they need has no address (usePolling then just waits).
const vaultRead = address("ProofVaultLens") ? readVaultView : null;
const marketsRead = address("ProofVaultLens") ? readAllMarkets : null;
const governanceRead = address("PolicyRegistry") ? readGovernance : null;

export default function ProofVaultPage() {
  const t = useT();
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
      <nav className={s.nav} aria-label={t("pv.navLabel")}>
        <a href="#markets">{t("pv.nav.markets")}</a><a href="#jev">{t("pv.nav.jev")}</a><a href="#vault">{t("pv.nav.vault")}</a><a href="#policy">{t("pv.nav.policy")}</a><a href="#audit">{t("pv.nav.audit")}</a>
      </nav>
      <div className={s.walletBox}>
        <LangSwitch />
        <span className={s.chip}><i className={`${s.dot} ${isDeployed ? s.dotOk : s.dotWarn}`} />{isDeployed ? t("pv.chip.live") : t("pv.chip.notDeployed")}</span>
        {account
          ? <span className={s.chip}><i className={`${s.dot} ${wallet.wrongChain ? s.dotWarn : s.dotOk}`} />{shortAddress(account)}{wallet.wrongChain ? t("pv.wrongNetwork") : ""}</span>
          : <button type="button" className={s.button} onClick={wallet.connect}>{wallet.hasProvider ? t("pv.connect") : t("pv.noWallet")}</button>}
      </div>
    </header>
    {wallet.error && <p className={s.inlineNotice}>{wallet.error}</p>}

    <section className={s.hero}>
      <div>
        <span className={s.eyebrow}>{t("pv.eyebrow")}</span>
        <h1 className={s.title}>{t("pv.titleA")} <em>{t("pv.titleEm")}</em> {t("pv.titleB")}</h1>
        <p className={s.lede}>{t("pv.lede")}</p>
      </div>
      <div className={s.promises}>
        <div><b>01</b>{t("pv.p1")}</div>
        <div><b>02</b>{t("pv.p2")}</div>
        <div><b>03</b>{t("pv.p3")}</div>
        <div><b>04</b>{t("pv.p4")}</div>
      </div>
    </section>

    {!isDeployed && <div className={s.notice} role="status">
      <b>{t("pv.notDeployedTitle")}</b> {t("pv.notDeployedBody", { list: missingContracts.join(", ") })}
    </div>}

    <VaultSummary vault={vault} markets={markets} />

    <section className={s.section} id="markets">
      <div className={s.sectionHead}><div><h2>{t("pv.markets.h")}</h2><p>{t("pv.markets.p")}</p></div></div>
      <Markets markets={markets} vault={vault} wallet={wallet} />
    </section>

    <section className={s.section} id="jev">
      <div className={s.sectionHead}><div><h2>{t("pv.jev.h")}</h2><p>{t("pv.jev.p")}</p></div></div>
      <JevPanel markets={markets} />
    </section>

    <div className={`${s.section} ${s.twoCol}`}>
      <section className={s.card} id="vault">
        <div className={s.sectionHead}><div><h2>{t("pv.vault.h")}</h2><p>{t("pv.vault.p")}</p></div></div>
        <VaultActions wallet={wallet} position={position} />
      </section>
      <section className={s.card} id="policy">
        <div className={s.sectionHead}><div><h2>{t("pv.policy.h")}</h2><p>{t("pv.policy.p")}</p></div></div>
        <PolicyPanel governance={governance} markets={markets} account={account} />
      </section>
    </div>

    <section className={`${s.section} ${s.card}`} id="audit">
      <div className={s.sectionHead}><div><h2>{t("pv.audit.h")}</h2><p>{t("pv.audit.p")}</p></div></div>
      <AuditFeed feed={feed} />
    </section>

    <section className={`${s.section} ${s.card}`}>
      <div className={s.sectionHead}><div><h2>{t("pv.contracts.h")}</h2><p>{t("pv.contracts.p", { id: network.chainId })}</p></div></div>
      <div className={s.addresses}>
        {CONTRACT_NAMES.map((name) => {
          const value = address(name);
          return <span key={name}>{name}<b>{value ? <Addr value={value} /> : rawAddress(name) ? t("pv.invalidAddress") : t("pv.notDeployed")}</b></span>;
        })}
        <span>JevSentinel<b>{jevSentinelAddress ? <Addr value={jevSentinelAddress} /> : t("pv.notConnected")}</b></span>
      </div>
    </section>
  </main>;
}
