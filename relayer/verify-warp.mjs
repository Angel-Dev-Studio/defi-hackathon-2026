// Offline proof that a Warp message signed by the Glacier aggregator carries a valid BLS aggregate signature
// from the signing subnet's validators (no transaction, no funds needed).
//
// Usage: node verify-warp.mjs <srcRpc> <dstRpc> <sourceTxHash> <signingSubnetId> [--corrupt]
// Steps: read the SendWarpMessage log -> aggregate signatures (Glacier) -> parse the signed message ->
// fetch the subnet's validator set (P-Chain getValidatorsAt) -> canonical order -> aggregate the signers'
// public keys (G1) -> verify the G2 signature over the unsigned message bytes (Avalanche PoP ciphersuite).
import { bls12_381 as bls } from "@noble/curves/bls12-381";
import { decodeEventLog } from "viem";
import { makeChain, warpLogsFor, aggregate, warpAbi } from "./lib.mjs";

const PCHAIN = "https://api.avax-test.network/ext/bc/P";
const DST = "BLS_SIG_BLS12381G2_XMD:SHA-256_SSWU_RO_POP_";

async function pcall(method, params) {
  const r = await fetch(PCHAIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}

const hex = (b) => Buffer.from(b).toString("hex");

function parseSigned(signedHex) {
  const b = Buffer.from(signedHex.replace(/^0x/, ""), "hex");
  let o = 0;
  const codec = b.readUInt16BE(o); o += 2;
  const networkId = b.readUInt32BE(o); o += 4;
  const sourceChain = b.subarray(o, o + 32); o += 32;
  const plen = b.readUInt32BE(o); o += 4;
  o += plen;
  const unsigned = b.subarray(0, o);
  const sigType = b.readUInt32BE(o); o += 4;
  const slen = b.readUInt32BE(o); o += 4;
  const signers = b.subarray(o, o + slen); o += slen;
  const sig = b.subarray(o, o + 96); o += 96;
  if (o !== b.length) throw new Error(`trailing bytes: parsed ${o} of ${b.length}`);
  return { codec, networkId, sourceChain: hex(sourceChain), unsigned, sigType, signers, sig };
}

function bitIndices(bytes) {
  // big.Int big-endian bytes; bit i of the integer = validator i
  let n = 0n;
  for (const x of bytes) n = (n << 8n) | BigInt(x);
  const out = [];
  for (let i = 0; n > 0n; i++, n >>= 1n) if (n & 1n) out.push(i);
  return out;
}

async function main() {
  const [srcRpc, dstRpc, txHash, subnetId] = process.argv.slice(2);
  const corrupt = process.argv.includes("--corrupt");
  const src = await makeChain(srcRpc);
  const dst = await makeChain(dstRpc);
  const receipt = await src.client.getTransactionReceipt({ hash: txHash });
  const [log] = warpLogsFor(receipt, dst);
  if (!log) throw new Error("no Teleporter warp log to that destination");
  const { args } = decodeEventLog({ abi: warpAbi, data: log.data, topics: log.topics });

  const t0 = Date.now();
  const signedHex = await aggregate(args.message, subnetId);
  const aggMs = Date.now() - t0;
  const m = parseSigned(signedHex);
  if (hex(m.unsigned) !== args.message.slice(2).toLowerCase()) throw new Error("unsigned part differs from the logged message");

  const { height } = await pcall("platform.getHeight", {});
  const vs = await pcall("platform.getValidatorsAt", { height: "proposed", subnetID: subnetId });
  const validators = vs.validators ?? vs;
  // Canonical set: validators with a BLS key, merged by key, sorted by uncompressed public key bytes.
  const byKey = new Map();
  for (const [, v] of Object.entries(validators)) {
    const pkHex = typeof v === "object" ? v.publicKey : null;
    if (!pkHex) continue;
    const point = bls.G1.ProjectivePoint.fromHex(pkHex.replace(/^0x/, ""));
    const unc = hex(point.toRawBytes(false));
    const cur = byKey.get(unc) || { point, weight: 0n };
    cur.weight += BigInt(v.weight);
    byKey.set(unc, cur);
  }
  const canonical = [...byKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
  const total = canonical.reduce((s, v) => s + v.weight, 0n);
  const idx = bitIndices(m.signers);
  if (idx.some((i) => i >= canonical.length)) throw new Error(`signer index out of range (${canonical.length} validators)`);
  const signedWeight = idx.reduce((s, i) => s + canonical[i].weight, 0n);
  const aggPk = idx.map((i) => canonical[i].point).reduce((a, p) => a.add(p));

  const sig = Buffer.from(m.sig);
  if (corrupt) sig[95] ^= 0xff;
  let ok;
  try {
    const msgPoint = bls.G2.hashToCurve(m.unsigned, { DST });
    const sigPoint = bls.G2.ProjectivePoint.fromHex(hex(sig));
    ok = bls.verify(sigPoint, msgPoint, aggPk);
  } catch (e) {
    ok = false;
  }
  console.log(JSON.stringify({
    direction: `${src.chain.id} -> ${dst.chain.id}`,
    sourceTx: txHash,
    aggregatorMs: aggMs,
    pChainHeight: height,
    validators: canonical.length,
    signers: idx.length,
    signedWeightPct: Number((signedWeight * 10000n) / total) / 100,
    corrupted: corrupt,
    blsSignatureValid: ok,
  }));
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
