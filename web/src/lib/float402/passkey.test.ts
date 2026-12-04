// Card F-07 (shef test, test-first). Pure helpers that turn the CFO's browser passkey (WebAuthn, P-256) into exactly what
// PasskeyApprover.execute() verifies (card F-05, contracts/src/float402/IPasskeyApprover.sol): actionHash WITH the deadline
// and keccak256(data), the challenge, DER signature -> low-s (r, s), SPKI public key -> (qx, qy), clientDataJSON byte
// indices, the user-present AND user-verified flags, and the navigator.credentials options (userVerification "required").
// No network, no browser: node:crypto plays the authenticator.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import test from "node:test";
import {
  actionHash, challengeB64url, challengeBytes, creationOptions, derToRS, requestOptions, spkiToXY, toWebAuthnAuth,
} from "./passkey.ts";

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const APPROVER = "0x2222222222222222222222222222222222222222";
const TREASURY = "0x3333333333333333333333333333333333333333";
const DEADLINE = 1796500000n;
// cast calldata "unbrake(address)" 0x4444444444444444444444444444444444444444
const DATA = "0x61f658b50000000000000000000000004444444444444444444444444444444444444444";
// cast keccak $(cast abi-encode "f(uint256,address,uint256,address,bytes32,uint256)" 43113 APPROVER 7 TREASURY
//   $(cast keccak DATA) 1796500000)   (5 Dec 00:40, cast 1.10.1)
const PINNED_HASH = "0x633ea2fbe5d8c2b02ef8f2c662b4718aca3027e94ce38987c1a9a65eef175099";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const enc = new TextEncoder();

function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const assert_ = (challenge: string, flags = 0x05, json?: string, rpIdHash: Uint8Array = sha256(enc.encode("float402.app"))) => {
    const authenticatorData = new Uint8Array([...rpIdHash, flags, 0, 0, 0, 1]);
    const cdj =
      json ?? `{"type":"webauthn.get","challenge":"${challenge}","origin":"https://float402.vercel.app","crossOrigin":false}`;
    const clientDataJSON = enc.encode(cdj);
    const msg = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    const signature = new Uint8Array(sign("sha256", msg, { key: privateKey, dsaEncoding: "der" }));
    return { authenticatorData, clientDataJSON, signature, msg };
  };
  return { publicKey, spki, jwk, assert: assert_ };
}

test("actionHash = keccak256(abi.encode(chainId, approver, nonce, target, keccak256(data), deadline)), pinned with cast", () => {
  assert.equal(actionHash(43113n, APPROVER, 7n, TREASURY, DATA, DEADLINE), PINNED_HASH);
  assert.notEqual(actionHash(43113n, APPROVER, 7n, TREASURY, DATA, DEADLINE + 1n), PINNED_HASH, "the deadline is signed");
  assert.notEqual(actionHash(43113n, APPROVER, 8n, TREASURY, DATA, DEADLINE), PINNED_HASH, "the nonce is signed");
  assert.notEqual(actionHash(43114n, APPROVER, 7n, TREASURY, DATA, DEADLINE), PINNED_HASH, "the chain id is signed");
});

test("challenge: the 32 hash bytes; clientDataJSON carries them base64url without padding", () => {
  assert.equal(challengeB64url(PINNED_HASH), "Yz6i--XYwrAu-PLGYrRxisowJ-lM44mHwammXu8XUJk");
  const b = challengeBytes(PINNED_HASH);
  assert.equal(b.length, 32);
  assert.equal("0x" + hex(b), PINNED_HASH);
});

test("SPKI (response.getPublicKey()) -> qx, qy as 32-byte hex, equal to the JWK x/y; anything else is refused", () => {
  const a = authenticator();
  const { qx, qy } = spkiToXY(a.spki);
  assert.equal(qx, "0x" + Buffer.from(a.jwk.x, "base64url").toString("hex"));
  assert.equal(qy, "0x" + Buffer.from(a.jwk.y, "base64url").toString("hex"));
  assert.equal(qx.length, 66);
  assert.equal(qy.length, 66);
  assert.throws(() => spkiToXY(a.spki.slice(0, 60)), Error, "a truncated key is refused");
});

test("DER signature -> (r, s): 32-byte padded, leading 0x00 stripped, high s folded to N - s", () => {
  // 30 06 02 01 01 02 01 02 : r = 1, s = 2
  assert.deepEqual(derToRS(new Uint8Array([0x30, 6, 2, 1, 1, 2, 1, 2])), {
    r: "0x" + "00".repeat(31) + "01",
    s: "0x" + "00".repeat(31) + "02",
  });
  // r with its sign byte: 02 21 00 80 01..01 ; s = N - 1 (high) -> 1
  const r = [0x80, ...Array(31).fill(0x01)];
  const sHigh = Buffer.from((N - 1n).toString(16).padStart(64, "0"), "hex");
  const der = new Uint8Array([0x30, 2 + 33 + 2 + 33, 2, 33, 0, ...r, 2, 33, 0, ...sHigh]);
  assert.deepEqual(derToRS(der), { r: "0x" + hex(new Uint8Array(r)), s: "0x" + "00".repeat(31) + "01" });
  assert.throws(() => derToRS(new Uint8Array([0x31, 6, 2, 1, 1, 2, 1, 2])), Error, "not a DER sequence");
});

test("real authenticator signatures: (r, s) is low-s and still verifies", () => {
  const a = authenticator();
  for (let i = 0; i < 24; i++) {
    const x = a.assert(challengeB64url(PINNED_HASH));
    const { r, s } = derToRS(x.signature);
    assert.ok(BigInt(s) <= N / 2n, "low-s, as OpenZeppelin P256 requires");
    const p1363 = Buffer.from(r.slice(2) + s.slice(2), "hex");
    assert.ok(verify("sha256", x.msg, { key: a.publicKey, dsaEncoding: "ieee-p1363" }, p1363));
  }
});

test("toWebAuthnAuth: the IPasskeyApprover.WebAuthnAuth struct, with byte indices of type and challenge", () => {
  const a = authenticator();
  const x = a.assert(challengeB64url(PINNED_HASH));
  const w = toWebAuthnAuth(x, PINNED_HASH);
  const cdj = Buffer.from(x.clientDataJSON).toString("utf8");
  assert.equal(w.authenticatorData, "0x" + hex(x.authenticatorData));
  assert.equal(w.clientDataJSON, cdj);
  assert.equal(w.typeIndex, 1n);
  assert.equal(w.challengeIndex, 23n);
  assert.equal(cdj.slice(Number(w.typeIndex)).startsWith('"type":"webauthn.get"'), true);
  assert.equal(cdj.slice(Number(w.challengeIndex)).startsWith(`"challenge":"${challengeB64url(PINNED_HASH)}"`), true);
  assert.equal(w.r.length, 66);
  assert.equal(w.s.length, 66);
  assert.ok(BigInt(w.s) <= N / 2n);
});

test("toWebAuthnAuth: extra keys, another key order and a non-ASCII origin still give UTF-8 byte indices", () => {
  const a = authenticator();
  const ch = challengeB64url(PINNED_HASH);
  const json = `{"origin":"http://cfo-ödeme.localhost:3000","type":"webauthn.get","challenge":"${ch}","crossOrigin":false,"other_keys_can_be_added_here":"x"}`;
  const x = a.assert(ch, 0x05, json);
  const w = toWebAuthnAuth(x, PINNED_HASH);
  const bytes = enc.encode(json);
  const at = (needle: string) => Buffer.from(bytes).indexOf(Buffer.from(needle, "utf8"));
  assert.equal(w.typeIndex, BigInt(at('"type":"webauthn.get"')));
  assert.equal(w.challengeIndex, BigInt(at('"challenge":"')));
  assert.notEqual(w.typeIndex, BigInt(json.indexOf('"type":"webauthn.get"')), "byte index, not UTF-16 index");
});

test("toWebAuthnAuth refuses what the approver would refuse (fail early, before the wallet pays gas)", () => {
  const a = authenticator();
  const ch = challengeB64url(PINNED_HASH);
  const other = challengeB64url(`0x${"11".repeat(32)}`);
  assert.throws(() => toWebAuthnAuth(a.assert(other), PINNED_HASH), /challenge/i);
  assert.throws(() => toWebAuthnAuth(a.assert(ch, 0x04), PINNED_HASH), /user presence|present/i);
  // F-05: user-verified (0x04) is required too (biometrics or PIN), not only user-present (0x01)
  assert.throws(() => toWebAuthnAuth(a.assert(ch, 0x01), PINNED_HASH), /user verification|verified/i);
  const create = `{"type":"webauthn.create","challenge":"${ch}","origin":"https://float402.vercel.app"}`;
  assert.throws(() => toWebAuthnAuth(a.assert(ch, 0x05, create), PINNED_HASH), /type/i);
  assert.throws(() => toWebAuthnAuth(a.assert(ch, 0x05, undefined, new Uint8Array(20)), PINNED_HASH), /authenticator ?data/i);
  // flags with extra bits (attested data 0x40, backup 0x08/0x10) are fine as long as UP and UV are set
  assert.doesNotThrow(() => toWebAuthnAuth(a.assert(ch, 0x1d), PINNED_HASH));
});

test("navigator.credentials.get options: the action challenge, userVerification required, only the CFO credential", () => {
  const id = new Uint8Array(randomBytes(16));
  const o = requestOptions(PINNED_HASH, [id]);
  assert.deepEqual(new Uint8Array(o.challenge as Uint8Array), challengeBytes(PINNED_HASH));
  assert.equal(o.userVerification, "required");
  assert.equal(o.allowCredentials?.length, 1);
  assert.equal(o.allowCredentials?.[0].type, "public-key");
  assert.deepEqual(new Uint8Array(o.allowCredentials?.[0].id as Uint8Array), id);
  assert.equal(requestOptions(PINNED_HASH, []).allowCredentials?.length ?? 0, 0, "no stored id: any passkey of this site");
});

test("navigator.credentials.create options: P-256 (alg -7), userVerification required, no attestation", () => {
  const challenge = new Uint8Array(randomBytes(32));
  const userId = new Uint8Array(randomBytes(16));
  const o = creationOptions({ challenge, userId, userName: "cfo@example-company" });
  assert.deepEqual(new Uint8Array(o.challenge as Uint8Array), challenge);
  assert.deepEqual(new Uint8Array(o.user.id as Uint8Array), userId);
  assert.ok(o.pubKeyCredParams.some((p) => p.type === "public-key" && p.alg === -7), "ES256 = P-256, what 0x100 verifies");
  assert.equal(o.authenticatorSelection?.userVerification, "required");
  assert.equal(o.attestation ?? "none", "none");
});
