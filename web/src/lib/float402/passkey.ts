// Float402 CFO passkey helpers (card F-07, IPasskeyApprover). Pure functions: no network, no browser global at import time.
// They turn a WebAuthn assertion (P-256) into exactly what PasskeyApprover.execute() verifies.
import { bytesToHex, encodeAbiParameters, hexToBytes, keccak256 } from "viem";
import type { Address, Hex } from "viem";

/** secp256r1 group order. */
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_N = N / 2n;

/** DER header of a P-256 SubjectPublicKeyInfo (id-ecPublicKey, prime256v1, BIT STRING of 66 bytes). */
const SPKI_P256_HEADER = [
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d,
  0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

type Bytes = Uint8Array | ArrayBuffer;

function bytes(value: Bytes): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

/** A fresh Uint8Array backed by its own ArrayBuffer (what WebAuthn's BufferSource expects). */
function own(value: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(value.length));
  out.set(value);
  return out;
}

function base64url(data: Uint8Array): string {
  let out = "";
  for (let i = 0; i < data.length; i += 3) {
    const n = (data[i] << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0);
    out += B64URL[(n >> 18) & 63] + B64URL[(n >> 12) & 63];
    if (i + 1 < data.length) out += B64URL[(n >> 6) & 63];
    if (i + 2 < data.length) out += B64URL[n & 63];
  }
  return out;
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function pad32(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}` as Hex;
}

/** IPasskeyApprover.actionHash: keccak256(abi.encode(chainId, approver, nonce, target, keccak256(data), deadline)). */
export function actionHash(chainId: bigint, approver: string, nonce: bigint, target: string, data: string, deadline: bigint): Hex {
  return keccak256(encodeAbiParameters(
    [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "uint256" }],
    [chainId, approver as Address, nonce, target as Address, keccak256(data as Hex), deadline],
  ));
}

/** The 32 challenge bytes WebAuthn signs (the action hash itself). */
export function challengeBytes(hash: string): Uint8Array<ArrayBuffer> {
  const b = hexToBytes(hash as Hex);
  if (b.length !== 32) throw new Error("challenge: the action hash must be 32 bytes");
  return own(b);
}

/** base64url without padding, as it appears in clientDataJSON. */
export function challengeB64url(hash: string): string {
  return base64url(challengeBytes(hash));
}

function readInt(der: Uint8Array, at: number): { value: bigint; next: number } {
  if (der[at] !== 0x02) throw new Error("signature: DER INTEGER expected");
  const len = der[at + 1];
  if (len === undefined || len < 1 || len > 33 || at + 2 + len > der.length) throw new Error("signature: bad DER INTEGER length");
  const body = der.subarray(at + 2, at + 2 + len);
  if (body[0] & 0x80) throw new Error("signature: negative DER INTEGER");
  if (len > 1 && body[0] === 0 && !(body[1] & 0x80)) throw new Error("signature: non-minimal DER INTEGER");
  let value = 0n;
  for (const b of body) value = (value << 8n) | BigInt(b);
  return { value, next: at + 2 + len };
}

/** Strict DER ECDSA signature -> 32-byte (r, s), low-s (s > N/2 folded to N - s, as OpenZeppelin P256 requires). */
export function derToRS(signature: Bytes): { r: Hex; s: Hex } {
  const der = bytes(signature);
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2) throw new Error("signature: not a DER sequence");
  const r = readInt(der, 2);
  const s = readInt(der, r.next);
  if (s.next !== der.length) throw new Error("signature: trailing bytes after DER sequence");
  if (r.value === 0n || r.value >= N || s.value === 0n || s.value >= N) throw new Error("signature: r or s out of range");
  const low = s.value > HALF_N ? N - s.value : s.value;
  return { r: pad32(r.value), s: pad32(low) };
}

/** 91-byte P-256 SPKI (response.getPublicKey()) -> (qx, qy). Anything else is refused. */
export function spkiToXY(spki: Bytes): { qx: Hex; qy: Hex } {
  const b = bytes(spki);
  if (b.length !== 91) throw new Error("public key: expected a 91-byte P-256 SPKI");
  for (let i = 0; i < SPKI_P256_HEADER.length; i++) {
    if (b[i] !== SPKI_P256_HEADER[i]) throw new Error("public key: not a P-256 SPKI");
  }
  if (b[26] !== 0x04) throw new Error("public key: not an uncompressed point");
  return { qx: bytesToHex(b.subarray(27, 59)), qy: bytesToHex(b.subarray(59, 91)) };
}

export type WebAuthnAuth = {
  authenticatorData: Hex;
  clientDataJSON: string;
  challengeIndex: bigint;
  typeIndex: bigint;
  r: Hex;
  s: Hex;
};

export type AssertionParts = { authenticatorData: Bytes; clientDataJSON: Bytes; signature: Bytes };

/** The IPasskeyApprover.WebAuthnAuth struct; throws wherever the approver would revert (fail before gas). */
export function toWebAuthnAuth(assertion: AssertionParts, expectedHash: string): WebAuthnAuth {
  const authData = bytes(assertion.authenticatorData);
  if (authData.length < 37) throw new Error("authenticator data shorter than 37 bytes");
  const flags = authData[32];
  if (!(flags & 0x01)) throw new Error("user-present flag (0x01) missing: the passkey was not touched");
  if (!(flags & 0x04)) throw new Error("user-verified flag (0x04) missing: unlock the passkey with biometrics or PIN");
  const cdj = bytes(assertion.clientDataJSON);
  const enc = new TextEncoder();
  const typeIndex = indexOfBytes(cdj, enc.encode('"type":"webauthn.get"'));
  if (typeIndex < 0) throw new Error('clientDataJSON has no "type":"webauthn.get"');
  const challengeIndex = indexOfBytes(cdj, enc.encode(`"challenge":"${challengeB64url(expectedHash)}"`));
  if (challengeIndex < 0) throw new Error("clientDataJSON challenge is not this action's hash");
  const { r, s } = derToRS(assertion.signature);
  return {
    authenticatorData: bytesToHex(authData),
    clientDataJSON: new TextDecoder().decode(cdj),
    challengeIndex: BigInt(challengeIndex),
    typeIndex: BigInt(typeIndex),
    r,
    s,
  };
}

/** navigator.credentials.get options for one action: its hash as challenge, user verification required. */
export function requestOptions(hash: string, credentialIds: Uint8Array[]): PublicKeyCredentialRequestOptions {
  return {
    challenge: challengeBytes(hash),
    userVerification: "required",
    allowCredentials: credentialIds.map((id) => ({ type: "public-key" as const, id: own(id) })),
    timeout: 120_000,
  };
}

/** navigator.credentials.create options for the CFO passkey: P-256 (ES256), user verification required, no attestation. */
export function creationOptions(o: { challenge: Uint8Array; userId: Uint8Array; userName: string }): PublicKeyCredentialCreationOptions {
  return {
    challenge: own(o.challenge),
    rp: { name: "Float402" },
    user: { id: own(o.userId), name: o.userName, displayName: o.userName },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
    attestation: "none",
    timeout: 120_000,
  };
}
