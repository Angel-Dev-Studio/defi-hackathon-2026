import Link from "next/link";
import type { ReactNode } from "react";
import { L1_CHAIN_ID, L1_NAME, type DecodedLog, type FetchLike } from "@/lib/float402/l1-rpc";
import { LangToggle, Lbl, Tr } from "../_components/i18n";
import { Mark } from "../_components/ui";
export { Search } from "./_search";
import s from "../float402.module.css";

/** Server-side fetch for the L1 RPC (never cached: the page is a live read). */
export const serverFetch: FetchLike = (url, init) => fetch(url, { ...init, cache: "no-store" });

const box = { background: "var(--surface)", borderRadius: "var(--r-lg)", padding: "1.3rem 1.5rem", minWidth: 0 } as const;
const wrap = { overflowWrap: "anywhere" } as const;

export function L1Page({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div style={{ minHeight: "100vh", background: "var(--paper)" }}>
      <header className={s.bar}>
        <Link className={s.brand} href="/" aria-label="Float402"><Mark />Float402</Link>
        <div className={s.org}><b>{L1_NAME}</b><span><Tr k="l1.sub" p={{ chain: L1_CHAIN_ID }} /></span></div>
        <nav className={s.tabs} aria-label={L1_NAME}>
          <Link href="/l1"><Tr k="l1.overview" /></Link>
          <Link href="/panel"><Tr k="l1.panel" /></Link>
        </nav>
        <div className={s.who}><LangToggle /></div>
      </header>
      <main style={{ padding: "1.6rem var(--gut) 3rem", display: "flex", flexDirection: "column", gap: "1.2rem", maxWidth: "70rem" }}>
        <h1 style={{ fontFamily: "var(--display)", fontWeight: 800, fontSize: "2.2rem", letterSpacing: "-.03em", lineHeight: 1.1, margin: 0 }}>{title}</h1>
        {children}
      </main>
    </div>
  );
}

export function Card({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return <section style={box}>{title ? <h2 style={{ fontSize: "1.05rem", fontWeight: 700, margin: "0 0 .8rem" }}>{title}</h2> : null}{children}</section>;
}

export function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className={s.l1rows}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt className={s.k}><Lbl k={k} /></dt>
          <dd style={{ margin: 0, fontWeight: 600, ...wrap }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A long value keeps its last characters together, so a wrapped hash or data blob never ends on a lone character. */
export const Mono = ({ children }: { children: ReactNode }) =>
  typeof children === "string" && children.length > 24 ? (
    <span className={s.mono} style={wrap}>
      {children.slice(0, -8)}
      <span style={{ whiteSpace: "nowrap" }}>{children.slice(-8)}</span>
    </span>
  ) : (
    <span className={s.mono} style={wrap}>{children}</span>
  );

export function Problem({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <Card>
      <p role="alert" style={{ margin: 0, fontWeight: 700, color: "var(--brake)" }}>{title}</p>
      {children ? <p className={s.k} style={{ margin: ".5rem 0 0" }}>{children}</p> : null}
    </Card>
  );
}

export function LogView({ index, address, topics, data, decoded }: { index: number; address: string; topics: string[]; data: string; decoded: DecodedLog | null }) {
  return (
    <li style={{ padding: ".9rem 1rem", borderRadius: "var(--r-md)", background: "var(--well)", marginBottom: ".6rem", listStyle: "none" }}>
      <p style={{ margin: 0, fontWeight: 700 }}><Tr k="l1.log" p={{ n: index }} /> · {decoded ? decoded.name : <Tr k="l1.notDecoded" />}</p>
      <Rows rows={[
        ["l1.address", <Mono key="a">{address}</Mono>],
        ...Object.entries(decoded?.args ?? {}).map(([k, v]): [string, ReactNode] => [k, <Mono key={k}>{v}</Mono>]),
        ...topics.map((t, i): [string, ReactNode] => [`topic ${i}`, <Mono key={`t${i}`}>{t}</Mono>]),
        ["l1.data", <Mono key="d">{data}</Mono>],
      ]} />
    </li>
  );
}

