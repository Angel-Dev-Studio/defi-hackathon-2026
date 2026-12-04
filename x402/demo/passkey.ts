// Software P-256 "passkey" for the demo driver and rehearsals: produces the same WebAuthn assertion shape a browser passkey
// produces for PasskeyApprover.execute (authenticatorData with UP+UV flags, clientDataJSON carrying the challenge).
// Only for the setup/placeholder keys of the demo; the real CFO passkey signs in the browser and never reaches this code.
import { createECDH, createHash, createPrivateKey, sign } from "node:crypto";
import { bytesToHex, concat, hexToBytes, numberToHex, toHex } from "viem";
import type { Hex } from "viem";

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n; // P-256 group order
const ORIGIN = "https://float402.app";

export type SoftPasskey = { d: bigint; qx: Hex; qy: Hex };
export type Assertion = {
  authenticatorData: Hex;
  clientDataJSON: string;
  challengeIndex: bigint;
  typeIndex: bigint;
  r: Hex;
  s: Hex;
};

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array): Uint8Array => createHash("sha256").update(b).digest();
const pad32 = (n: bigint) => hexToBytes(numberToHex(n, { size: 32 }));

export function softPasskey(d: bigint): SoftPasskey {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(pad32(d)));
  const pub = ecdh.getPublicKey(); // 0x04 || x || y
  return { d, qx: bytesToHex(pub.subarray(1, 33)), qy: bytesToHex(pub.subarray(33, 65)) };
}

export function assertion(key: SoftPasskey, challenge: Hex): Assertion {
  const authenticatorData = concat([toHex(sha256(Buffer.from("float402.app"))), "0x05", "0x00000001"]);
  const clientDataJSON = `{"type":"webauthn.get","challenge":"${b64u(hexToBytes(challenge))}","origin":"${ORIGIN}","crossOrigin":false}`;
  const clientHash = sha256(Buffer.from(clientDataJSON));
  const message = Buffer.concat([Buffer.from(hexToBytes(authenticatorData)), Buffer.from(clientHash)]);
  const privateKey = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: b64u(pad32(key.d)),
      x: b64u(hexToBytes(key.qx)),
      y: b64u(hexToBytes(key.qy)),
    },
    format: "jwk",
  });
  const sig = sign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" });
  const r = BigInt(bytesToHex(sig.subarray(0, 32)));
  let s = BigInt(bytesToHex(sig.subarray(32, 64)));
  if (s > N / 2n) s = N - s; // the contract rejects high-s signatures
  return {
    authenticatorData,
    clientDataJSON,
    challengeIndex: 23n,
    typeIndex: 1n,
    r: numberToHex(r, { size: 32 }),
    s: numberToHex(s, { size: 32 }),
  };
}
