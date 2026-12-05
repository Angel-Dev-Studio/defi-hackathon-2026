import Link from "next/link";
import { redirect } from "next/navigation";
import deployment from "@/lib/float402/deployment.json";
import { L1_CHAIN_ID, L1_GAS_TOKEN, L1_NAME, L1_RPC_URL, isTxHash, loadLatestBlock, parseL1Query } from "@/lib/float402/l1-rpc";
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
  let error: string | null = null;
  try {
    latest = await loadLatestBlock(serverFetch);
  } catch (e) {
    error = e instanceof Error ? e.message : "L1 RPC failed";
  }

  return (
    <L1Page title="Float402 L1 viewer">
      <p className={s.k} style={{ margin: 0, maxWidth: "46rem" }}>Read live from the L1&apos;s public RPC; this L1 has no public block explorer yet.</p>
      <Search defaultValue={q} />
      {badQuery ? <Problem title="That is not a transaction hash or a block number.">Paste a 0x-prefixed 32-byte hash (66 characters) or a block number such as 5.</Problem> : null}
      {error ? <Problem title="The L1 RPC did not answer.">{error}. Reload in a few seconds.</Problem> : null}
      <Card title="Chain">
        <Rows rows={[
          ["Name", L1_NAME],
          ["Chain ID", String(L1_CHAIN_ID)],
          ["Gas token", L1_GAS_TOKEN],
          ["Latest block", latest !== null ? (
            <Link key="b" href={`/l1/block/${latest}`}>{latest.toString()}</Link>
          ) : "unavailable"],
          ["Governor", l1.governor ? <Mono key="g">{l1.governor}</Mono> : "not recorded yet"],
          ["Public RPC", <Mono key="r">{L1_RPC_URL}</Mono>],
        ]} />
      </Card>
      {orderTx ? (
        <Card title="Order transaction">
          <p className={s.k} style={{ margin: "0 0 .6rem" }}>The control order the L1 governor recorded and sent to Fuji over Avalanche Warp messaging.</p>
          <Link className={`${s.btn} ${s["btn-lime"]}`} href={`/l1/tx/${orderTx}`}>Open the order transaction</Link>
        </Card>
      ) : null}
    </L1Page>
  );
}
