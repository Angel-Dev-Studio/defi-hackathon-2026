"use client";

// F-24: the home page sections after the hero (hazirlik/Float402_Landing_Page_Tasarim.html §6). Every number and address
// comes from deployment.json, lib/float402/cost.ts or a live Fuji read; nothing here is example data.
import Link from "next/link";
import type { ReactNode } from "react";
import { configVendors, controlReceiverAddress, l1Deployment, network, poolAddress, treasuryAddress, vendorTreasuryAddress } from "@/lib/float402/config";
import { MEASURED, redeemCostE8, usdSig } from "@/lib/float402/cost";
import { usdc } from "@/lib/float402/format";
import { proofLinks, x402PackageUrl, type ProofId } from "@/lib/float402/landing";
import { REPO_URL, VIDEO_URL } from "@/lib/float402/site";
import { shortAddress } from "@/lib/format";
import { useF402 } from "./data";
import { useI18n } from "./i18n";
import { c, Ext, Tx } from "./ui";

const PER_REDEEM = redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8);
const PER_CALL = PER_REDEEM / 100n;
/** README §9 tech stack, as names only (not translated) */
const TECH = ["Avalanche C-Chain", "P-256 precompile", "x402 v2", "ProofVault · ERC-4626", "Morpho Blue", "ERC-721", "ERC-8004", "Chainlink", "WebAuthn passkeys"];

type Kind = "redeemed" | "braked" | "unbraked";

/** The newest live event of a kind as a tx link; while Fuji is being read, a short note; never an invented hash. */
function LatestTx({ kind }: { kind: Kind }) {
  const f = useF402();
  const { t } = useI18n();
  if (!f.live) return <span className={c("dash")}>–</span>;
  const hit = f.activity.items.find((x) => x.kind === kind);
  if (hit) return <Tx hash={hit.tx} live prefix="" />;
  if (f.activity.status === "success") return <span className={c("muted")}>{t("home.pNone")}</span>;
  if (f.activity.status === "error") return <span className={c("dash")}>–</span>;
  return <span className={c("muted")}>{t("home.pReading")}</span>;
}

function Head({ id, kicker, title, lede }: { id: string; kicker?: ReactNode; title: ReactNode; lede?: ReactNode }) {
  return (
    <div className={c("sec-head")}>
      {kicker ? <p className={c("kicker")}>{kicker}</p> : null}
      <h2 id={id} className={c("sec-title")}>{title}</h2>
      {lede ? <p className={c("sec-lede")}>{lede}</p> : null}
    </div>
  );
}

/* ---------- 02 Technology and proof ---------- */
export function Proof() {
  const f = useF402();
  const { t } = useI18n();
  const links = proofLinks({
    explorer: network.explorer,
    treasury: treasuryAddress,
    pool: poolAddress,
    vendorTreasury: vendorTreasuryAddress,
    controlReceiver: controlReceiverAddress,
    l1OrderTx: l1Deployment.orderTx,
  });
  const label: Record<ProofId, string> = {
    treasury: "Float402Treasury",
    pool: t("shell.pool"),
    vendorTreasury: t("shell.vendorTreasury"),
    controlReceiver: "Float402ControlReceiver",
    l1Order: t("home.pL1", { id: l1Deployment.chainId ?? "–" }),
  };
  const outbound = f.mode !== "mock"; // the mock frame links nothing out (same rule as the panel footer)

  return (
    <section id="proof" className={c("sec", "sec-proof")} aria-labelledby="proof-title">
      <div className={c("proof-top")}>
        <Head id="proof-title" kicker={t("home.proofKicker")} title={t("home.proofTitle")} lede={t("home.proofLede")} />
        <dl className={c("stats")}>
          <div><dt>${usdSig(PER_REDEEM)}</dt><dd>{t("home.statRedeem", { gas: MEASURED.redeemGasMedian.toLocaleString("en-US") })}</dd></div>
          <div><dt>1</dt><dd>{t("home.statBatch")}</dd></div>
          {l1Deployment.chainId !== null ? <div><dt>2</dt><dd>{t("home.statChains", { c: network.chainId, l: l1Deployment.chainId })}</dd></div> : null}
        </dl>
      </div>

      <ul className={c("tech")} aria-label={t("home.techLabel")}>
        {TECH.map((x) => <li key={x}>{x}</li>)}
      </ul>

      <div className={c("proof-list")}>
        <h3>{t("home.proofList")}</h3>
        <ul>
          {links.map((l) => (
            <li key={l.id}>
              <span>{label[l.id]}</span>
              {l.internal && l.href
                ? <Link className={c("xl", "mono")} href={l.href} title={l.value}>{shortAddress(l.value)} ↗</Link>
                : l.href && outbound
                  ? <a className={c("xl", "mono")} href={l.href} target="_blank" rel="noopener noreferrer" title={l.value}>{shortAddress(l.value)} ↗</a>
                  : <span className={c("mono")}>{shortAddress(l.value)}</span>}
            </li>
          ))}
          <li><span>{t("home.pRedeem")}</span><LatestTx kind="redeemed" /></li>
        </ul>
      </div>
    </section>
  );
}

/* ---------- 05 Built for autonomous spending ---------- */
const CONTROLS = [
  { h: "home.ctl1Head", b: "home.ctl1" },
  { h: "home.ctl2Head", b: "home.ctl2" },
  { h: "home.ctl3Head", b: "home.ctl3" },
  { h: "home.ctl4Head", b: "home.ctl4" },
] as const;

export function Controls() {
  const { t } = useI18n();
  return (
    <section id="controls" className={c("sec", "sec-split")} aria-labelledby="ctl-title">
      <div>
        <Head id="ctl-title" kicker={t("home.ctlKicker")} title={t("home.ctlTitle")} lede={t("home.ctlLede")} />
        <ul className={c("live-tx")}>
          <li><span>{t("home.pBrake")}</span><LatestTx kind="braked" /></li>
          <li><span>{t("home.pUnbrake")}</span><LatestTx kind="unbraked" /></li>
        </ul>
        <p className={c("links")}>
          <Link className={c("tlink")} href="/panel/payments">{t("home.ctlLinkPay")} →</Link>
          <Link className={c("tlink")} href="/panel/passkey">{t("home.ctlLinkKey")} →</Link>
        </p>
      </div>
      <ol className={c("points")}>
        {CONTROLS.map((x, i) => (
          <li key={x.h}><span className={c("eng-i")}>0{i + 1}</span><h3>{t(x.h)}</h3><p>{t(x.b)}</p></li>
        ))}
      </ol>
    </section>
  );
}

/* ---------- 06 Why Avalanche ---------- */
export function WhyAvalanche() {
  const { t } = useI18n();
  const l1 = l1Deployment.chainId ?? "–";
  const items = [
    { h: t("home.ava1Head"), b: t("home.ava1") },
    { h: t("home.ava2Head"), b: t("home.ava2") },
    { h: t("home.ava3Head"), b: t("home.ava3", { v: `$${usdSig(PER_CALL)}` }) },
    { h: t("home.ava4Head"), b: t("home.ava4", { id: l1 }) },
  ];
  return (
    <section id="avalanche" className={c("sec")} aria-labelledby="ava-title">
      <Head id="ava-title" kicker="C-Chain · P-256 · L1" title={t("home.avaTitle")} />
      <ul className={c("ava")}>
        {items.map((x) => <li key={x.h}><h3>{x.h}</h3><p>{x.b}</p></li>)}
      </ul>
      <p className={c("links")}>
        <Link className={c("tlink")} href="/panel/cost">{t("home.avaLinkCost")} →</Link>
        <Link className={c("tlink")} href="/l1">{t("shell.l1viewer")} →</Link>
        {l1Deployment.orderTx ? <Link className={c("tlink")} href={`/l1/tx/${l1Deployment.orderTx}`}>{t("home.pL1", { id: l1 })} →</Link> : null}
      </p>
    </section>
  );
}

/* ---------- 07 Developer experience ---------- */
export function Dev() {
  const { t } = useI18n();
  const price = configVendors[0]?.pricePerCall ?? null;
  const code = [
    `import { Float402Client, float402Fetch } from "./x402/src/index.ts";`,
    ``,
    price !== null ? `// ${usdc(price)} USDC: the demo vendors' price per call (deployment.json)` : `// the most the agent signs for one call`,
    `const agent = new Float402Client({ privateKey: AGENT_KEY, maxAmountPerRequest: ${price !== null ? `${price}n` : "PRICE"} });`,
    `const pay = float402Fetch(agent);`,
    ``,
    `// 402 Payment Required -> signed cumulative receipt -> retry -> 200`,
    `const res = await pay(VENDOR_URL + "/v1/chat/completions", { method: "POST", body });`,
  ].join("\n");
  return (
    <section id="dev" className={c("sec", "sec-split", "sec-dev")} aria-labelledby="dev-title">
      <div>
        <Head id="dev-title" kicker={t("home.navDev")} title={t("home.devTitle")} lede={t("home.devLede")} />
        <p className={c("links")}>
          <Ext className={c("tlink")} href={x402PackageUrl(REPO_URL)}>{t("home.devPkg")}</Ext>
          <Ext className={c("tlink")} href={REPO_URL}>{t("home.devRepo")}</Ext>
        </p>
      </div>
      <figure className={c("dev-code")}>
        <figcaption>{t("home.devCodeLabel")}</figcaption>
        <pre tabIndex={0}><code>{code}</code></pre>
      </figure>
    </section>
  );
}

/* ---------- 08 Final call to action ---------- */
export function End() {
  const { t } = useI18n();
  return (
    <section id="start" className={c("sec", "sec-end")} aria-labelledby="end-title">
      <div className={c("end")}>
        <div>
          <h2 id="end-title">{t("home.endTitle")}</h2>
          <p>{t("home.endLede")}</p>
        </div>
        <div className={c("cta")}>
          <Link className={c("btn", "btn-lime")} href="/panel">{t("land.openPanel")}</Link>
          {VIDEO_URL ? <Ext className={c("btn", "btn-on-ink")} href={VIDEO_URL}>{t("land.watch")}</Ext> : <Ext className={c("btn", "btn-on-ink")} href={REPO_URL}>{t("land.code")}</Ext>}
          <Link className={c("btn", "btn-on-ink")} href="/l1">{t("shell.l1viewer")}</Link>
        </div>
      </div>
    </section>
  );
}
