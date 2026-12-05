import Link from "next/link";
import type { ReactNode } from "react";
import { L1_CHAIN_ID, L1_NAME, type DecodedLog, type FetchLike } from "@/lib/float402/l1-rpc";
import { Mark } from "../_components/ui";
import s from "../float402.module.css";

/** Server-side fetch for the L1 RPC (never cached: the page is a live read). */
export const serverFetch: FetchLike = (url, init) => fetch(url, { ...init, cache: "no-store" });

const box = { background: "var(--surface)", borderRadius: "var(--r-lg)", padding: "1.3rem 1.5rem", minWidth: 0 } as const;
const wrap = { overflowWrap: "anywhere" } as const;

export function L1Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ minHeight: "100vh", background: "var(--paper)" }}>
      <header className={s.bar}>
        <Link className={s.brand} href="/" aria-label="Float402 overview"><Mark />Float402</Link>
        <div className={s.org}><b>{L1_NAME}</b><span>Avalanche L1 · chain {L1_CHAIN_ID}</span></div>
        <nav className={s.tabs} aria-label="Links">
          <Link href="/l1">L1 overview</Link>
          <Link href="/panel">Treasury panel</Link>
        </nav>
      </header>
      <main style={{ padding: "1.6rem var(--gut) 3rem", display: "flex", flexDirection: "column", gap: "1.2rem", maxWidth: "70rem" }}>
        <h1 style={{ fontFamily: "var(--display)", fontWeight: 800, fontSize: "2.2rem", letterSpacing: "-.03em", margin: 0 }}>{title}</h1>
        {children}
      </main>
    </div>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return <section style={box}>{title ? <h2 style={{ fontSize: "1.05rem", fontWeight: 700, margin: "0 0 .8rem" }}>{title}</h2> : null}{children}</section>;
}

export function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl style={{ display: "grid", gridTemplateColumns: "minmax(7rem,12rem) minmax(0,1fr)", gap: ".6rem 1.2rem", margin: 0 }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt className={s.k}>{k}</dt>
          <dd style={{ margin: 0, fontWeight: 600, ...wrap }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export const Mono = ({ children }: { children: ReactNode }) => <span className={s.mono} style={wrap}>{children}</span>;

export function Problem({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Card>
      <p role="alert" style={{ margin: 0, fontWeight: 700, color: "var(--brake)" }}>{title}</p>
      {children ? <p className={s.k} style={{ margin: ".5rem 0 0" }}>{children}</p> : null}
    </Card>
  );
}

export function Search({ defaultValue }: { defaultValue?: string }) {
  return (
    <form action="/l1" method="get" role="search" style={{ display: "flex", gap: ".6rem", flexWrap: "wrap" }}>
      <label className={s.vhOnly} htmlFor="l1q">Transaction hash or block number</label>
      <input id="l1q" name="q" defaultValue={defaultValue} placeholder="0x… transaction hash or block number" autoComplete="off" spellCheck={false}
        className={s.mono} style={{ flex: "1 1 22rem", height: "3.1rem", padding: "0 1.1rem", borderRadius: "var(--r-pill)", border: "1.5px solid var(--line)", background: "#fff", font: "inherit" }} />
      <button type="submit" className={`${s.btn} ${s["btn-line"]}`}>Look up</button>
    </form>
  );
}

export function LogView({ index, address, topics, data, decoded }: { index: number; address: string; topics: string[]; data: string; decoded: DecodedLog | null }) {
  return (
    <li style={{ padding: ".9rem 1rem", borderRadius: "var(--r-md)", background: "var(--well)", marginBottom: ".6rem", listStyle: "none" }}>
      <p style={{ margin: 0, fontWeight: 700 }}>Log {index} · {decoded ? decoded.name : "not decoded (raw topics below)"}</p>
      <Rows rows={[
        ["Address", <Mono key="a">{address}</Mono>],
        ...Object.entries(decoded?.args ?? {}).map(([k, v]): [string, ReactNode] => [k, <Mono key={k}>{v}</Mono>]),
        ...topics.map((t, i): [string, ReactNode] => [`topic ${i}`, <Mono key={`t${i}`}>{t}</Mono>]),
        ["Data", <Mono key="d">{data}</Mono>],
      ]} />
    </li>
  );
}

