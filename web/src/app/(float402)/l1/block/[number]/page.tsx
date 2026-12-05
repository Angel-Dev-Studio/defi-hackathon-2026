import Link from "next/link";
import { notFound } from "next/navigation";
import { formatUtc, loadBlock, type L1BlockView } from "@/lib/float402/l1-rpc";
import s from "../../../float402.module.css";
import { Card, L1Page, Mono, Problem, Rows, Search, serverFetch } from "../../_view";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ number: string }> };

export default async function Page({ params }: Props) {
  const { number } = await params;
  if (!/^\d{1,15}$/.test(number)) notFound();
  const n = Number(number);

  let block: L1BlockView | null = null;
  let error: string | null = null;
  try {
    block = await loadBlock(n, serverFetch);
  } catch (e) {
    error = e instanceof Error ? e.message : "L1 RPC failed";
  }

  return (
    <L1Page title={`L1 block ${n}`}>
      <Search />
      {error ? <Problem title="The L1 RPC did not answer.">{error}. Reload in a few seconds.</Problem> : null}
      {!error && !block ? <Problem title="This block does not exist yet.">The L1 has not produced block {n}.</Problem> : null}
      {block ? (
        <Card>
          <Rows rows={[
            ["Number", block.number.toString()],
            ["Hash", block.hash ? <Mono key="h">{block.hash}</Mono> : "unknown"],
            ["Time", block.timestamp !== null ? formatUtc(block.timestamp) : "unavailable"],
            ["Gas used", block.gasUsed !== null ? block.gasUsed.toLocaleString("en-US") : "unavailable"],
            ["Transactions", block.transactions.length === 0 ? <span key="t" className={s.k}>none</span> : (
              <span key="t" style={{ display: "grid", gap: ".4rem" }}>
                {block.transactions.map((h) => <Link key={h} href={`/l1/tx/${h}`}><Mono>{h}</Mono></Link>)}
              </span>
            )],
          ]} />
        </Card>
      ) : null}
    </L1Page>
  );
}
