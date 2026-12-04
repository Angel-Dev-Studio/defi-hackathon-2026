// Test-only re-exports (one place for the viem helpers the test uses as an independent reference).
export { concat, keccak256, toFunctionSelector, stringToBytes, zeroHash } from "viem";
export { privateKeyToAccount } from "viem/accounts";
