import Link from "next/link";
import { notFound } from "next/navigation";
import { formatUtc, loadBlock, type L1BlockView } from "@/lib/float402/l1-rpc";
import { Tr } from "../../../_components/i18n";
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
    <L1Page title={<Tr k="l1.blockTitle" p={{ n }} />}>
      <Search />
      {error ? <Problem title={<Tr k="l1.rpcDown" />}>{error}. <Tr k="l1.reload" /></Problem> : null}
      {!error && !block ? <Problem title={<Tr k="l1.noBlock" />}><Tr k="l1.noBlockBody" p={{ n }} /></Problem> : null}
      {block ? (
        <Card>
          <Rows rows={[
            ["l1.number", block.number.toString()],
            ["l1.hash", block.hash ? <Mono key="h">{block.hash}</Mono> : <Tr key="u1" k="l1.unknown" />],
            ["l1.time", block.timestamp !== null ? formatUtc(block.timestamp) : <Tr key="u2" k="l1.unavailable" />],
            ["l1.gasUsed", block.gasUsed !== null ? block.gasUsed.toLocaleString("en-US") : <Tr key="u3" k="l1.unavailable" />],
            ["l1.transactions", block.transactions.length === 0 ? <span key="t" className={s.k}><Tr k="l1.none" /></span> : (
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
