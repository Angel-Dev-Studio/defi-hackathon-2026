import Link from "next/link";
import { redirect } from "next/navigation";
import deployment from "@/lib/float402/deployment.json";
import { L1_CHAIN_ID, L1_GAS_TOKEN, L1_NAME, L1_RPC_URL, isTxHash, loadLatestBlock, parseL1Query } from "@/lib/float402/l1-rpc";
import { Tr } from "../_components/i18n";
import s from "../float402.module.css";
import { Card, L1Page, Mono, Problem, Rows, Search, serverFetch } from "./_view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Float402 L1 · ProofVault Policy (chain 161901)" };

type Props = { searchParams: Promise<{ q?: string | string[] }> };

export default async function Page({ searchParams }: Props) {
  const raw = (await searchParams).q;
  const q = Array.isArray(raw) ? raw[0] : raw;
  let badQuery = false;
  if (q !== undefined && q.trim() !== "") {
    const parsed = parseL1Query(q);
    if (parsed?.kind === "tx") redirect(`/l1/tx/${parsed.hash}`);
    if (parsed?.kind === "block") redirect(`/l1/block/${parsed.number}`);
    badQuery = true;
  }

  const l1 = deployment.l1 as { governor?: string | null; orderTx?: string | null };
  const orderTx = isTxHash(l1.orderTx) ? l1.orderTx : null;

  let latest: bigint | null = null;
  let readFailed = false;
  try {
    latest = await loadLatestBlock(serverFetch);
  } catch {
    readFailed = true;
  }

  return (
    <L1Page title={<Tr k="l1.title" />}>
      <p className={s.k} style={{ margin: 0, maxWidth: "46rem" }}><Tr k="l1.intro" p={{ chain: L1_CHAIN_ID }} /></p>
      <Search defaultValue={q} />
      {badQuery ? <Problem title={<Tr k="l1.badQuery" />}><Tr k="l1.badQueryBody" /></Problem> : null}
      {readFailed ? <Problem title={<Tr k="l1.rpcDown" />}><Tr k="l1.reload" /></Problem> : null}
      <Card title={<Tr k="l1.chain" />}>
        <Rows rows={[
          ["l1.name", L1_NAME],
          ["l1.chainId", String(L1_CHAIN_ID)],
          ["l1.gasToken", L1_GAS_TOKEN],
          ["l1.latest", latest !== null ? (
            <Link key="b" href={`/l1/block/${latest}`}>{latest.toString()}</Link>
          ) : <Tr key="u" k="l1.unavailable" />],
          ["l1.governor", l1.governor ? <Mono key="g">{l1.governor}</Mono> : <Tr key="n" k="l1.notRecorded" />],
          ["l1.publicRpc", <Mono key="r">{L1_RPC_URL}</Mono>],
        ]} />
        <p className={s.k} style={{ margin: ".8rem 0 0" }}><Tr k="l1.sourceNote" /></p>
      </Card>
      {orderTx ? (
        <Card title={<Tr k="l1.orderTx" />}>
          <p className={s.k} style={{ margin: "0 0 .6rem" }}><Tr k="l1.orderTxBody" /></p>
          <Link className={`${s.btn} ${s["btn-lime"]}`} href={`/l1/tx/${orderTx}`}><Tr k="l1.openOrder" /></Link>
        </Card>
      ) : null}
    </L1Page>
  );
}
