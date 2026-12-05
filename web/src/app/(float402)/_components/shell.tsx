"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { network, poolAddress, treasuryAddress, vendorTreasuryAddress } from "@/lib/float402/config";
import { COMPANY, REPO_URL } from "@/lib/float402/site";
import { useF402 } from "./data";
import { usePendingApprovals } from "./passkey";
import { Addr, c, Ext, KeyIcon, Mark } from "./ui";

const TABS = [
  { href: "/panel", label: "Treasury" },
  { href: "/panel/payments", label: "Payments" },
  { href: "/panel/vendor", label: "Vendor" },
  { href: "/panel/cost", label: "Why Avalanche" },
  { href: "/panel/passkey", label: "Approvals" },
];

/** Fixed, readable mock badge: in every frame of a mock screen (card F-07 §2). */
export function MockBadge() {
  const f = useF402();
  if (f.mode !== "mock") return null;
  return <span className={c("mockBadge")} data-mock="true" role="status"><i />Mock data<span className={c("long")}> · not on chain</span></span>;
}

export function NetChip() {
  const f = useF402();
  if (f.status === "mock") return <MockBadge />;
  if (f.status === "live") return <span className={c("net")}><i />Fuji testnet · live contracts</span>;
  if (f.status === "local") return <span className={c("net", "warn")}><i />Local rehearsal</span>;
  if (f.status === "not-deployed") return <span className={c("net", "off")}><i />Not deployed yet</span>;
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

export function PanelShell({ children }: { children: ReactNode }) {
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
    ["Receivable pool", poolAddress],
    ["Pool timelock", snap?.pool?.timelock?.address ?? null],
    ["Vendor treasury", vendorTreasuryAddress],
  ];

  return (
    <>
      <div className={c("app")}>
        <header className={c("bar")}>
          <Link className={c("brand")} href="/" aria-label="Float402 overview"><Mark />Float402</Link>
          <div className={c("org")}><b>{COMPANY}</b><span>Treasury on Avalanche Fuji</span></div>
          <nav className={c("tabs")} aria-label="Panel" ref={tabs}>
            {TABS.map((t) => (
              <Link key={t.href} href={t.href} aria-current={path === t.href ? "page" : undefined}>
                {t.label}{t.href === "/panel/passkey" && count > 0 ? <span className={c("cnt")} aria-label={`${count} waiting`}>{count}</span> : null}
              </Link>
            ))}
          </nav>
          <div className={c("who")}>
            <NetChip />
            <Link className={c("cfo")} href="/panel/passkey"><KeyIcon />CFO</Link>
          </div>
        </header>
        {children}
      </div>
      <footer className={c("pfoot")}>
        <div>
          <p>Float402 runs on Avalanche Fuji testnet; amounts are test USDC. {COMPANY} is the example company. Built for the Avalanche x 4Vision DeFi hackathon.</p>
          <ul aria-label="Contracts">
            {contracts.map(([name, a]) => (
              <li key={name}><span>{name}</span>{a ? <Addr value={a} live={f.live} /> : <span className={c("dash")}>Not deployed yet</span>}</li>
            ))}
          </ul>
        </div>
        <nav aria-label="Links">
          <Ext className={c("btn", "btn-line", "btn-sm")} href={REPO_URL}>GitHub</Ext>
          <Link className={c("btn", "btn-line", "btn-sm")} href="/proofvault">ProofVault</Link>
          <Link className={c("btn", "btn-line", "btn-sm")} href="/l1">L1 viewer</Link>
        </nav>
      </footer>
    </>
  );
}
