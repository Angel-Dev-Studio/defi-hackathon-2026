"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { isDeployed, network, poolAddress, treasuryAddress, vendorTreasuryAddress } from "@/lib/float402/config";
import { COMPANY, REPO_URL } from "@/lib/float402/site";
import { addressSlot } from "@/lib/float402/read-state";
import { useF402 } from "./data";
import { LangToggle, useI18n, useT } from "./i18n";
import { usePendingApprovals } from "./passkey";
import { Addr, c, Ext, KeyIcon, Mark } from "./ui";

const TABS = [
  { href: "/panel", label: "nav.treasury" },
  { href: "/panel/payments", label: "nav.payments" },
  { href: "/panel/vendor", label: "nav.vendor" },
  { href: "/panel/cost", label: "nav.cost" },
  { href: "/panel/passkey", label: "nav.approvals" },
] as const;

/** Fixed, readable mock badge: in every frame of a mock screen (card F-07 §2). */
export function MockBadge() {
  const f = useF402();
  const t = useT();
  if (f.mode !== "mock") return null;
  return <span className={c("mockBadge")} data-mock="true" role="status"><i />{t("shell.mock")}<span className={c("long")}>{t("shell.notOnChain")}</span></span>;
}

export function NetChip() {
  const f = useF402();
  const t = useT();
  if (f.status === "mock") return <MockBadge />;
  if (f.status === "live") return <span className={c("net")}><i />{t("shell.live")}</span>;
  if (f.status === "local") return <span className={c("net", "warn")}><i />{t("shell.local")}</span>;
  if (f.status === "not-deployed") return <span className={c("net", "off")}><i />{t("common.notDeployed")}</span>;
  return <span className={c("net", "off")}><i />{network.name}</span>;
}

function useApprovalCount(): number {
  const f = useF402();
  const snap = f.snap.data;
  const pending = usePendingApprovals(f.live ? snap : undefined, f.live ? f.activity.items : []);
  if (f.mode === "mock" && f.mock) return f.mock.approvals.items.length;
  if (!f.live || !snap) return 0;
  return pending.length + snap.agents.filter((a) => a.brakeCause !== 0).length;
}

const CHAIN_DERIVED = new Set(["PasskeyApprover", "Pool timelock"]);

export function PanelShell({ children }: { children: ReactNode }) {
  const { t, lang } = useI18n();
  const path = usePathname() ?? "/panel";
  const count = useApprovalCount();
  const tabs = useRef<HTMLElement>(null);
  const f = useF402();
  const snap = f.snap.data;

  useEffect(() => {
    // phone: the active tab scrolls into view (TASARIM-v2 §3)
    const nav = tabs.current;
    const cur = nav?.querySelector('[aria-current="page"]') as HTMLElement | null;
    if (nav && cur) nav.scrollLeft += cur.getBoundingClientRect().left - nav.getBoundingClientRect().left - 20;
  }, [path]);

  const contracts: [string, string | null][] = [
    ["Float402Treasury", treasuryAddress],
    ["PasskeyApprover", snap?.approver?.address ?? null],
    [t("shell.pool"), poolAddress],
    ["Pool timelock", snap?.pool?.timelock?.address ?? null],
    [t("shell.vendorTreasury"), vendorTreasuryAddress],
  ];

  return (
    <>
      <div className={c("app")}>
        <header className={c("bar")}>
          <Link className={c("brand")} href="/" aria-label={t("shell.overview")}><Mark />Float402</Link>
          <div className={c("org")}><b>{COMPANY}</b><span>{t("shell.org")}</span></div>
          <nav className={c("tabs")} aria-label={t("shell.panel")} ref={tabs}>
            {TABS.map((tab) => (
              <Link key={tab.href} href={tab.href} aria-current={path === tab.href ? "page" : undefined}>
                {t(tab.label)}{tab.href === "/panel/passkey" && count > 0 ? <span className={c("cnt")} aria-label={t("shell.waiting", { n: count })}>{count}</span> : null}
              </Link>
            ))}
          </nav>
          <div className={c("who")}>
            <LangToggle />
            <NetChip />
            <Link className={c("cfo")} href="/panel/passkey"><KeyIcon />CFO</Link>
          </div>
        </header>
        {children}
      </div>
      <footer className={c("pfoot")}>
        <div>
          <p>{t("shell.footer", { company: COMPANY })}</p>
          <ul aria-label={t("shell.contracts")}>
            {contracts.map(([name, a]) => (
              <li key={name}><span>{name === "Pool timelock" ? t("shell.poolDelay") : name}</span>{a ? <Addr value={a} live={f.live} /> : <span className={c("dash")}>{addressSlot(a, { fromConfig: !CHAIN_DERIVED.has(name), deployed: isDeployed, snapLoaded: snap !== undefined }) === "loading" ? t("common.loadingChain") : t("common.notDeployed")}</span>}</li>
            ))}
          </ul>
        </div>
        <nav aria-label={t("shell.links")}>
          <Ext className={c("btn", "btn-line", "btn-sm")} href={REPO_URL}>GitHub</Ext>
          <Link className={c("btn", "btn-line", "btn-sm")} href={lang === "tr" ? "/proofvault?lang=tr" : "/proofvault"}>ProofVault</Link>
          <Link className={c("btn", "btn-line", "btn-sm")} href="/l1">{t("shell.l1viewer")}</Link>
        </nav>
      </footer>
    </>
  );
}
