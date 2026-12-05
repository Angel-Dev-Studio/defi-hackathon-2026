// POST /api/relay/l1 {to, data}: relays one passkey-signed PasskeyPolicyGovernor.submit (a BRAKE order to the Float402
// control receiver) to our L1, gas paid by the L1 relayer (L1_RELAYER_PRIVATE_KEY, enabled on the L1 tx allow-list), waits for
// the receipt and returns the PolicyOrderSent event. GET: governor status (nonce, key, peer, relayer readiness).
// The governor verifies the passkey signature on chain, so the relayer cannot forge or change an order.
import { l1Relay, l1Status } from "@/lib/float402/relay-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 40;

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function GET() {
  const r = await l1Status();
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
    const r = await l1Relay(body, req.headers);
    return json(r.status, r.body);
  } catch {
    return json(502, { error: "the L1 relay could not send the order; retry later" });
  }
}
