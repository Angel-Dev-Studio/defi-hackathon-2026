// Card F-12 rehearsal helper (local anvils only): plays the PANEL's "Freeze agent from our L1" without a browser.
// It builds the order with the web's own code (web/src/lib/float402/relay.ts: freezeFromL1 uses exactly these functions), signs a
// WebAuthn-shaped assertion with the rehearsal CFO key (a software P-256 key standing in for the phone's passkey), parses it with
// the web's toWebAuthnAuth, and relays it with the web relay procedure relayCall (allow-list -> eth_call -> estimateGas -> caps ->
// send from the L1 relayer). Also checks that an order signed by ANOTHER key is refused before any gas is spent.
//
//   CFO_P256_KEY=<decimal scalar> L1_RELAYER_PRIVATE_KEY=0x… node --experimental-strip-types scripts/f402-rehearse-cfo-order.ts \
//     <l1 rpc (127.0.0.1 only)> <path to <l1>-float402-cfo.json> <agent address>
// Prints ORDER_TX=<hash> on success.
import { createECDH, createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, defineChain, http, type Address, type Hex } from "../web/node_modules/viem/_esm/index.js"; // the web's viem (this script has no package of its own)
import { privateKeyToAccount } from "../web/node_modules/viem/_esm/accounts/index.js";
import { toWebAuthnAuth, challengeB64url } from "../web/src/lib/float402/passkey.ts";
import { checkGovernorCall, freezeOrderData, governorAbi, governorActionHash, relayCall, submitCalldata } from "../web/src/lib/float402/relay.ts";

const [rpc, cfoPath, agent] = process.argv.slice(2) as [string, string, Address];
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(rpc ?? "")) throw new Error("rehearsal only: a 127.0.0.1 L1 RPC");
const j = JSON.parse(readFileSync(cfoPath, "utf8")) as { PasskeyPolicyGovernor: Address; peer: Address };
const scalar = BigInt(process.env.CFO_P256_KEY ?? "");
const relayerKey = process.env.L1_RELAYER_PRIVATE_KEY as Hex;
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
const chain = defineChain({ id: chainId, name: "L1 rehearsal", nativeCurrency: { name: "PVLT", symbol: "PVLT", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const relayer = privateKeyToAccount(relayerKey);
const governor = j.PasskeyPolicyGovernor;
const receiver = j.peer;

function keyObject(d: bigint) {
  const dBytes = Buffer.from(d.toString(16).padStart(64, "0"), "hex");
  const e = createECDH("prime256v1");
  e.setPrivateKey(dBytes);
  const p = e.getPublicKey();
  return createPrivateKey({ key: { kty: "EC", crv: "P-256", d: dBytes.toString("base64url"), x: p.subarray(1, 33).toString("base64url"), y: p.subarray(33, 65).toString("base64url") }, format: "jwk" });
}

/** What navigator.credentials.get returns for this challenge, signed by key d (DER signature, like a real authenticator). */
function assertion(d: bigint, hash: Hex) {
  const authenticatorData = Buffer.concat([createHash("sha256").update("localhost").digest(), Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])]);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: challengeB64url(hash), origin: "http://localhost:3000", crossOrigin: false }));
  const msg = Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]);
  const signature = sign("sha256", msg, { key: keyObject(d), dsaEncoding: "der" });
  return { authenticatorData, clientDataJSON, signature };
}

async function relayOrder(d: bigint, label: string) {
  const nonce = await pub.readContract({ address: governor, abi: governorAbi, functionName: "nonce" });
  const data = freezeOrderData(agent);
  const hash = governorActionHash(BigInt(chainId), governor, nonce, receiver, data);
  const onchain = await pub.readContract({ address: governor, abi: governorAbi, functionName: "actionHash", args: [receiver, data, nonce] });
  if (onchain !== hash) throw new Error(`actionHash mismatch: web ${hash} vs governor ${onchain}`);
  const auth = toWebAuthnAuth(assertion(d, hash), hash);
  const body = { to: governor, data: submitCalldata(receiver, data, auth) };
  const r = await relayCall(body, "127.0.0.1", {
    configured: true,
    allow: () => true,
    simulate: async (to, cd) => void (await pub.call({ account: relayer.address, to, data: cd })),
    estimateGas: (to, cd) => pub.estimateGas({ account: relayer.address, to, data: cd }),
    gasPrice: () => pub.getGasPrice(),
    send: (to, cd, gas) => createWalletClient({ account: relayer, chain, transport: http(rpc) }).sendTransaction({ to, data: cd, gas, value: 0n }),
    reason: (e) => String((e as { shortMessage?: string }).shortMessage ?? e).split("\n")[0],
    maxGas: 800_000n,
    maxGasPrice: 50_000_000_000n,
  }, (b) => checkGovernorCall(b, { governor, receiver }));
  console.log(`  ${label}: nonce ${nonce}, actionHash ${hash} (== governor.actionHash), relay -> HTTP-equivalent ${r.status} ${JSON.stringify(r.body)}`);
  return r;
}

const wrong = await relayOrder(0x1234567890abcdefn, "order signed by ANOTHER key");
if (wrong.status !== 422) throw new Error("an order signed by another key was not refused before sending");
const ok = await relayOrder(scalar, "order signed by the CFO key");
if (ok.status !== 200) throw new Error("the CFO order was not relayed");
const rc = await pub.waitForTransactionReceipt({ hash: ok.body.hash as Hex });
if (rc.status !== "success") throw new Error("relayed order reverted");
console.log(`  relayed by ${relayer.address} (the L1 relayer, not a signer), gas ${rc.gasUsed}`);
console.log(`ORDER_TX=${ok.body.hash}`);
