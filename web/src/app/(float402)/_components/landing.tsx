"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MEASURED, redeemCostE8, usdSig } from "@/lib/float402/cost";
import type { Activity } from "@/lib/float402/events";
import { usdc } from "@/lib/float402/format";
import { COMPANY, REPO_URL, VIDEO_URL } from "@/lib/float402/site";
import { readNote, useF402 } from "./data";
import { MockBadge } from "./shell";
import { c, Ext, Mark, Roll, utcTime } from "./ui";

const PER_REDEEM = redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8);
type Line = { id: string; time: bigint | null; label: string; amount: bigint };

export function Landing() {
  const f = useF402();
  const mock = f.mode === "mock" ? f.mock : null;
  const note = readNote(f);
  const snap = mock ? mock.snapshot() : f.snap.data;
  const agent = snap?.agents.find((a) => a.allowedVendors.length) ?? snap?.agents[0];
  const vendor = agent ? snap?.vendors.find((v) => agent.allowedVendors.includes(v.address)) : undefined;

  // mock: the receipt prints one line about every 2 s and the total rolls (TASARIM-v2 §5.1)
  const [tick, setTick] = useState<{ cum: bigint; no: number; lines: Line[]; fresh: string | null } | null>(null);
  useEffect(() => {
    if (!mock) return;
    const ch = mock.channel;
    let s = { cum: ch.startCumulative, no: ch.startNo, lines: ch.rows.slice(0, 7).map((r, i) => ({ id: `h${i}`, time: r.time, label: r.label, amount: r.amount })), fresh: null as string | null };
    setTick(s);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let i = 0;
    let sec = ch.rows[0].time + 2n;
    const id = setInterval(() => {
      const step = ch.landingSeq[i % ch.landingSeq.length];
      sec += 2n + BigInt(i % 2);
      i++;
      const line = { id: `t${i}`, time: sec, label: step.label, amount: step.amount };
      s = { cum: s.cum + step.amount, no: s.no + 1, lines: [line, ...s.lines].slice(0, 9), fresh: line.id };
      setTick(s);
    }, 2000);
    return () => clearInterval(id);
  }, [mock]);

  const redeems = (f.live ? f.activity.items : []).filter((x): x is Extract<Activity, { kind: "redeemed" }> => x.kind === "redeemed" && !!agent && x.agent === agent.address);
  const cum = tick ? tick.cum : redeems[0]?.cumulative ?? null;
  const lines: Line[] = tick ? tick.lines : redeems.slice(0, 8).map((x) => ({ id: x.id, time: x.time, label: "redeem", amount: x.amount }));
  const meta = tick ? `#${tick.no.toLocaleString("en-US")}` : redeems.length ? "on-chain" : note ?? "";

  return (
    <div data-screen="landing">
      <div className={c("hero")}>
        <header className={c("nav")}>
          <Link className={c("brand")} href="/" aria-label="Float402 home"><Mark />Float402</Link>
          <nav className={c("nav-links")} aria-label="Main">
            <Link href="/panel/cost">Why Avalanche</Link>
            <Ext href={REPO_URL}>GitHub</Ext>
            {VIDEO_URL ? <Ext href={VIDEO_URL}>Video</Ext> : null}
            <MockBadge />
            <Link className={c("btn", "btn-ink", "btn-sm")} href="/panel">Open panel</Link>
          </nav>
        </header>

        <main className={c("hero-main")} data-beat-key="hero">
          <div>
            <p className={c("kicker")}>The financial network for the agent economy</p>
            <h1 className={c("display")}>Give your agent a corporate card.</h1>
            <p className={c("lede")}>Collateral-backed credit for AI agents. Your treasury keeps earning, your agents spend under rules a contract enforces.</p>
            <div className={c("cta")}>
              <Link className={c("btn", "btn-ink")} href="/panel">Open the panel</Link>
              {VIDEO_URL ? <Ext className={c("btn", "btn-line")} href={VIDEO_URL}>Watch the 2-minute video</Ext> : <Ext className={c("btn", "btn-line")} href={REPO_URL}>Read the code</Ext>}
            </div>
          </div>

          <div className={c("stage")} aria-label={`${COMPANY}'s agent card and its receipt, one line per paid API call`}>
            <div className={c("card-obj")} aria-hidden="true">
              <div className={c("top")}><span><Mark />{COMPANY}</span></div>
              <span className={c("chipm")} />
              <div>
                <div className={c("name")}>{agent?.label ?? "your agent"}</div>
                <div className={c("lim")}>
                  {agent ? <>{usdc(agent.dailyLimit)} USDC <span>a day</span><br />{usdc(agent.hourlyLimit)} USDC <span>an hour</span></> : <span>{note ?? "Not deployed yet"}</span>}
                </div>
              </div>
            </div>
            <span className={c("stamp", "hero-stamp")} aria-hidden="true"><span><b>402</b>paid per call</span></span>
            <div className={c("rcpt", "hero-rc")}>
              <div className={c("slot")} />
              <div className={c("paper")}>
                <div className={c("rc-route")}><span><b>{agent?.label ?? "agent"}</b> to <b>{vendor?.label ?? "vendor"}</b></span></div>
                <div className={c("rc-label")}>Cumulative receipt</div>
                <div className={c("rc-total")}>{cum !== null ? <Roll text={usdc(cum)} /> : <span className={c("dash")}>–</span>}<span className={c("unit")}>USDC</span></div>
                <div className={c("rc-meta")}><span>{meta}</span><span>{mock ? `sig ${mock.channel.sig}` : ""}</span></div>
                <hr className={c("rc-rule")} />
                <div className={c("rc-lines")}>
                  {lines.map((l) => (
                    <div key={l.id} className={c("rc-line", tick?.fresh === l.id && "fresh")}><span>{utcTime(l.time)}</span><span>{l.label}</span><span className={c("amt")}>+{usdc(l.amount)}</span></div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </main>

        <div className={c("slogan")}>
          <p>
            <Link href="/panel/payments">AI agents spend.</Link> <Link href="/panel/passkey">Businesses stay in control.</Link>{" "}
            <Link href="/panel/vendor">Merchants get paid.</Link> <Link href="/panel/vendor">Liquidity earns.</Link>
          </p>
          <div className={c("fact")}>
            <b>${usdSig(PER_REDEEM / 100n)}</b>per paid call, 100 calls settled in one C-Chain transaction<br />measured {MEASURED.measuredAt}
          </div>
        </div>
      </div>

      <footer className={c("foot")}>
        <p>Float402 runs on Avalanche Fuji testnet with test USDC. {COMPANY} is the example company. Built for the Avalanche x 4Vision DeFi hackathon.</p>
        <nav aria-label="Links">
          <Ext className={c("btn", "btn-line", "btn-sm")} href={REPO_URL}>GitHub</Ext>
          <Link className={c("btn", "btn-line", "btn-sm")} href="/proofvault">ProofVault</Link>
          <Link className={c("btn", "btn-ink", "btn-sm")} href="/panel">Open panel</Link>
        </nav>
      </footer>
    </div>
  );
}
