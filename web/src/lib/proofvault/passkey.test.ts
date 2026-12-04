// Card G2-11 (shef test, test-first). Pure helpers that turn a browser passkey (WebAuthn) into exactly what the L1
// PasskeyPolicyGovernor.submit() verifies (contracts card G2-09): actionHash, challenge, DER signature -> low-s (r, s),
// SPKI public key -> (qx, qy), and the clientDataJSON indices. No network, no browser: node:crypto plays the authenticator.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import test from "node:test";
import { actionHash, challengeB64url, challengeBytes, derToRS, spkiToXY, toWebAuthnAuth } from "./passkey.ts";

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const REGISTRY = "0x9b68e2F8E40fFF623B8e3d44C67ab9B527100690";
const GOV = "0x2222222222222222222222222222222222222222";
// setMarketCap(markets.low.id on Fuji v2, 4500)
const DATA =
  "0x128d92fe8727a7045acc1557082fa6951c81721bdd1f0d0f8da6f299c3510109887138ba0000000000000000000000000000000000000000000000000000000000001194";
// cast keccak $(cast abi-encode "f(uint256,address,uint256,address,bytes)" 161901 GOV 7 REGISTRY DATA)  (4 Dec 22:40)
const PINNED_HASH = "0x43432e3cbfc221a6024930c189d82ae1699a03894028875697564e70deba90a0";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const enc = new TextEncoder();

function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const assert_ = (challenge: string, flags = 0x05, json?: string) => {
    const authenticatorData = new Uint8Array([...sha256(enc.encode("proofvault.app")), flags, 0, 0, 0, 1]);
    const cdj =
      json ?? `{"type":"webauthn.get","challenge":"${challenge}","origin":"https://proofvault.vercel.app","crossOrigin":false}`;
    const clientDataJSON = enc.encode(cdj);
    const msg = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    const signature = new Uint8Array(sign("sha256", msg, { key: privateKey, dsaEncoding: "der" }));
    return { authenticatorData, clientDataJSON, signature, msg };
  };
  return { publicKey, spki, jwk, assert: assert_ };
}

test("actionHash = keccak256(abi.encode(chainId, governor, nonce, target, data)) — same as the contract (pinned with cast)", () => {
  assert.equal(actionHash(161901n, GOV, 7n, REGISTRY, DATA), PINNED_HASH);
});

test("challenge: the 32 hash bytes; clientDataJSON carries them base64url without padding", () => {
  assert.equal(challengeB64url(PINNED_HASH), "Q0MuPL_CIaYCSTDBidgq4WmaA4lAKIdWl1ZOcN66kKA");
  const b = challengeBytes(PINNED_HASH);
  assert.equal(b.length, 32);
  assert.equal("0x" + hex(b), PINNED_HASH);
});

test("SPKI (response.getPublicKey()) -> qx, qy as 32-byte hex, equal to the JWK x/y", () => {
  const a = authenticator();
  const { qx, qy } = spkiToXY(a.spki);
  assert.equal(qx, "0x" + Buffer.from(a.jwk.x, "base64url").toString("hex"));
  assert.equal(qy, "0x" + Buffer.from(a.jwk.y, "base64url").toString("hex"));
  assert.equal(qx.length, 66);
  assert.equal(qy.length, 66);
  assert.throws(() => spkiToXY(a.spki.slice(0, 60)), "a truncated key is refused");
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
  assert.throws(() => derToRS(new Uint8Array([0x31, 6, 2, 1, 1, 2, 1, 2])), "not a DER sequence");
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

test("toWebAuthnAuth: the struct the governor checks, with byte indices of type and challenge", () => {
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
});

test("toWebAuthnAuth: extra keys and another key order still give the right indices", () => {
  const a = authenticator();
  const ch = challengeB64url(PINNED_HASH);
  const json = `{"origin":"http://localhost:3000","type":"webauthn.get","challenge":"${ch}","crossOrigin":false,"other_keys_can_be_added_here":"x"}`;
  const x = a.assert(ch, 0x05, json);
  const w = toWebAuthnAuth(x, PINNED_HASH);
  assert.equal(w.typeIndex, BigInt(json.indexOf('"type":"webauthn.get"')));
  assert.equal(w.challengeIndex, BigInt(json.indexOf('"challenge":"')));
});

test("toWebAuthnAuth refuses what the contract would refuse (fail early, before paying gas)", () => {
  const a = authenticator();
  const ch = challengeB64url(PINNED_HASH);
  const other = challengeB64url("0x" + "11".repeat(32));
  assert.throws(() => toWebAuthnAuth(a.assert(other), PINNED_HASH), /challenge/i);
  assert.throws(() => toWebAuthnAuth(a.assert(ch, 0x04), PINNED_HASH), /user presence|present/i);
  const create = `{"type":"webauthn.create","challenge":"${ch}","origin":"https://proofvault.vercel.app"}`;
  assert.throws(() => toWebAuthnAuth(a.assert(ch, 0x05, create), PINNED_HASH), /type/i);
});
