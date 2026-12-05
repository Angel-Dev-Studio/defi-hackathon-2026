// The L1 control-plane plate's honest states (card F-10). Pure: no network, no JSON import, so node --test can run it.
// A claim is only made when its evidence exists: "recorded" needs the L1 order tx, "delivered" needs the C-Chain delivery tx.

export type L1Input = {
  orderTx: string | null;
  /** explorer link of the order tx from deployment.json (l1.orderTxUrl) */
  orderTxUrl: string | null;
  deliveryTx: string | null;
  /** site.ts L1_CONTROL_PLANE.txUrl, used only when deployment.json has no order link */
  fallbackUrl: string | null;
};

export type L1State =
  | { state: "preview"; orderUrl: null; deliveryTx: null }
  | { state: "ordered"; orderUrl: string | null; deliveryTx: null }
  | { state: "delivered"; orderUrl: string | null; deliveryTx: string };

const TX = /^0x[0-9a-fA-F]{64}$/;
const URL_OK = /^https?:\/\/\S+$/;

export function cleanTx(value: unknown): string | null {
  return typeof value === "string" && TX.test(value) ? value : null;
}

export function cleanUrl(value: unknown): string | null {
  return typeof value === "string" && URL_OK.test(value) ? value : null;
}

export function l1State(input: L1Input): L1State {
  const orderTx = cleanTx(input.orderTx);
  const deliveryTx = cleanTx(input.deliveryTx);
  const orderUrl = cleanUrl(input.orderTxUrl) ?? cleanUrl(input.fallbackUrl);
  // The site.ts constant alone (a hand-set link, no order tx in deployment.json) still counts as "ordered": it is the
  // pre-F-10 way to say "a real L1 transaction exists".
  if (deliveryTx) return { state: "delivered", orderUrl, deliveryTx };
  if (!orderTx && !orderUrl) return { state: "preview", orderUrl: null, deliveryTx: null };
  return { state: "ordered", orderUrl, deliveryTx: null };
}

/** Plate text per state. */
export const L1_NOTE = {
  ordered: "Freeze order signed and recorded on our L1",
  orderedTail: "On C-Chain the same freeze is applied by passkey.",
  delivered: "Delivered to C-Chain over ICM",
} as const;
