import Link from "next/link";
import { notFound } from "next/navigation";
import { L1_RPC_URL, curlReceipt, decodeL1Log, formatUtc, isTxHash, loadTx, type L1TxView } from "@/lib/float402/l1-rpc";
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
    <L1Page title="L1 transaction">
      <Search />
      {error ? <Problem title="The L1 RPC did not answer.">{error}. Reload in a few seconds, or use the curl command below.</Problem> : null}
      {!error && !view ? <Problem title="This transaction is not on the L1.">The RPC knows no transaction with this hash. Check that it is an L1 hash (chain 161901) and not a Fuji C-Chain hash.</Problem> : null}
      {view ? (
        <>
          <Card>
            <Rows rows={[
              ["Hash", <Mono key="h">{view.hash}</Mono>],
              ["Status", <span key="s" style={{ color: view.status === "success" ? "var(--ink)" : view.status === "failed" ? "var(--brake)" : "var(--warn)" }}>
                {view.status === "success" ? "Success" : view.status === "failed" ? "Failed" : "Pending"}</span>],
              ["Block", view.blockNumber !== null ? <Link key="b" href={`/l1/block/${view.blockNumber}`}>{view.blockNumber.toString()}</Link> : "not mined yet"],
              ["Block time", view.timestamp !== null ? formatUtc(view.timestamp) : "unavailable"],
              ["From", view.from ? <Mono key="f">{view.from}</Mono> : "unknown"],
              ["To", view.to ? <Mono key="t">{view.to}</Mono> : "contract creation"],
              ["Gas used", view.gasUsed !== null ? view.gasUsed.toLocaleString("en-US") : "unavailable"],
              ["Input selector", view.selector ? <Mono key="i">{view.selector}</Mono> : "none"],
            ]} />
          </Card>
          <Card title={`Logs (${view.logs.length})`}>
            {view.logs.length === 0 ? <p className={s.k} style={{ margin: 0 }}>This transaction emitted no logs.</p> : (
              <ul style={{ margin: 0, padding: 0 }}>
                {view.logs.map((l) => <LogView key={l.logIndex} index={l.logIndex} address={l.address} topics={l.topics} data={l.data} decoded={decodeL1Log(l)} />)}
              </ul>
            )}
          </Card>
        </>
      ) : null}
      <Card title="Verify without this site">
        <p className={s.k} style={{ margin: "0 0 .6rem" }}>Ask the L1&apos;s public RPC directly ({L1_RPC_URL.replace(/\/ext\/.*/, "")}):</p>
        <pre className={s.mono} style={{ margin: 0, padding: ".9rem 1rem", borderRadius: "var(--r-md)", background: "var(--well)", whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: ".85rem" }}>{curlReceipt(hash)}</pre>
      </Card>
    </L1Page>
  );
}
