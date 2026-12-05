import Link from "next/link";
import { notFound } from "next/navigation";
import { L1_RPC_URL, curlReceipt, decodeL1Log, formatUtc, isTxHash, loadTx, type L1TxView } from "@/lib/float402/l1-rpc";
import { Tr } from "../../../_components/i18n";
import s from "../../../float402.module.css";
import { Card, L1Page, LogView, Mono, Problem, Rows, Search, serverFetch } from "../../_view";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ hash: string }> };

export async function generateMetadata({ params }: Props) {
  const { hash } = await params;
  return { title: `L1 transaction ${hash.slice(0, 12)}… · Float402` };
}

export default async function Page({ params }: Props) {
  const { hash } = await params;
  if (!isTxHash(hash)) notFound();

  let view: L1TxView | null = null;
  let error: string | null = null;
  try {
    view = await loadTx(hash, serverFetch);
  } catch (e) {
    error = e instanceof Error ? e.message : "L1 RPC failed";
  }

  return (
    <L1Page title={<Tr k="l1.txTitle" />}>
      <Search />
      {error ? <Problem title={<Tr k="l1.rpcDown" />}>{error}. <Tr k="l1.reloadCurl" /></Problem> : null}
      {!error && !view ? <Problem title={<Tr k="l1.noTx" />}><Tr k="l1.noTxBody" /></Problem> : null}
      {view ? (
        <>
          <Card>
            <Rows rows={[
              ["l1.hash", <Mono key="h">{view.hash}</Mono>],
              ["l1.status", <span key="s" style={{ color: view.status === "success" ? "var(--ink)" : view.status === "failed" ? "var(--brake)" : "var(--warn)" }}>
                <Tr k={view.status === "success" ? "l1.success" : view.status === "failed" ? "l1.failed" : "l1.pending"} /></span>],
              ["l1.block", view.blockNumber !== null ? <Link key="b" href={`/l1/block/${view.blockNumber}`}>{view.blockNumber.toString()}</Link> : <Tr key="u0" k="l1.notMined" />],
              ["l1.blockTime", view.timestamp !== null ? formatUtc(view.timestamp) : <Tr key="u1" k="l1.unavailable" />],
              ["l1.from", view.from ? <Mono key="f">{view.from}</Mono> : <Tr key="u2" k="l1.unknown" />],
              ["l1.to", view.to ? <Mono key="t">{view.to}</Mono> : <Tr key="u3" k="l1.creation" />],
              ["l1.gasUsed", view.gasUsed !== null ? view.gasUsed.toLocaleString("en-US") : <Tr key="u4" k="l1.unavailable" />],
              ["l1.selector", view.selector ? <Mono key="i">{view.selector}</Mono> : <Tr key="u5" k="l1.none" />],
            ]} />
          </Card>
          <Card title={<Tr k="l1.logs" p={{ n: view.logs.length }} />}>
            {view.logs.length === 0 ? <p className={s.k} style={{ margin: 0 }}><Tr k="l1.noLogs" /></p> : (
              <ul style={{ margin: 0, padding: 0 }}>
                {view.logs.map((l) => <LogView key={l.logIndex} index={l.logIndex} address={l.address} topics={l.topics} data={l.data} decoded={decodeL1Log(l)} />)}
              </ul>
            )}
          </Card>
        </>
      ) : null}
      <Card title={<Tr k="l1.verify" />}>
        <p className={s.k} style={{ margin: "0 0 .6rem" }}><Tr k="l1.verifyBody" p={{ rpc: L1_RPC_URL.replace(/\/ext\/.*/, "") }} /></p>
        <pre className={s.mono} style={{ margin: 0, padding: ".9rem 1rem", borderRadius: "var(--r-md)", background: "var(--well)", whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: ".85rem" }}>{curlReceipt(hash)}</pre>
      </Card>
    </L1Page>
  );
}
