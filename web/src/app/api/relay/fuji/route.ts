// POST /api/relay/fuji {to, data}: relays one passkey-signed PasskeyApprover.execute to Fuji, gas paid by the relayer
// (RELAYER_PRIVATE_KEY). GET: relay status for the panel. Allow-list, simulation, caps and rate limit: src/lib/float402/relay.ts.
// The approver verifies the passkey signature on chain, so the relayer cannot forge or change an approval.
import { fujiRelay, fujiStatus } from "@/lib/float402/relay-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function GET() {
  const r = await fujiStatus();
  return json(r.status, r.body);
}

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "JSON body {to, data} expected" });
  }
  try {
    const r = await fujiRelay(body, req.headers);
    return json(r.status, r.body);
  } catch {
    // never echo the error object: it could carry RPC details; the relayer key is never in it, but keep the surface small
    return json(502, { error: "the relay could not send the transaction; retry, or use a browser wallet", fallback: "wallet" });
  }
}
