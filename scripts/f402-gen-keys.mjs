#!/usr/bin/env node
// Prints a fresh random P-256 key pair for a Float402 approver role, as PowerShell lines for YOUR terminal only.
// Nothing is written to disk. Keep the private line (…_P256_KEY) secret; the …_PASSKEY_X / _Y lines are public.
//   node scripts/f402-gen-keys.mjs SETUP     -> SETUP_P256_KEY (+ public X/Y for the record)
//   node scripts/f402-gen-keys.mjs CEO       -> CEO_P256_KEY, CEO_PASSKEY_X, CEO_PASSKEY_Y
//   node scripts/f402-gen-keys.mjs BACKUP    -> BACKUP_P256_KEY, BACKUP_PASSKEY_X, BACKUP_PASSKEY_Y
import { createECDH } from "node:crypto";

const role = (process.argv[2] ?? "").toUpperCase();
if (!["SETUP", "CEO", "BACKUP"].includes(role)) {
  console.error("usage: node scripts/f402-gen-keys.mjs SETUP|CEO|BACKUP");
  process.exit(2);
}
const ecdh = createECDH("prime256v1");
ecdh.generateKeys();
const d = BigInt("0x" + ecdh.getPrivateKey().toString("hex").padStart(64, "0"));
const pub = ecdh.getPublicKey();
console.log(`$env:${role}_P256_KEY = "${d}"`);
console.log(`$env:${role}_PASSKEY_X = "0x${pub.subarray(1, 33).toString("hex")}"`);
console.log(`$env:${role}_PASSKEY_Y = "0x${pub.subarray(33, 65).toString("hex")}"`);
