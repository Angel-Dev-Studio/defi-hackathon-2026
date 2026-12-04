#!/usr/bin/env bash
# Local fork rehearsal of the whole Float402 demo on a fresh anvil node (nothing leaves this machine):
#   deploy (DeployFloat402.s.sol) -> verify on chain -> demo driver, all phases -> transcript.
# Needs forge, anvil, cast, python, node on PATH (Foundry: ~/.foundry/bin). Usage: bash scripts/f402-rehearse-local.sh [driver args]
set -euo pipefail
cd "$(dirname "$0")/.."
RPC=http://127.0.0.1:8545
OUT=plan/raporlar/F-08-prova-output.txt
mkdir -p plan/raporlar

anvil --silent >/dev/null 2>&1 &
ANVIL_PID=$!
trap 'kill $ANVIL_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do cast block-number --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done

echo "== 1. deploy (local anvil, chain 31337)"
(cd contracts && forge script script/DeployFloat402.s.sol --rpc-url "$RPC" --broadcast 2>&1 | grep -E "^  (USDC|ProofVault|Float402|VendorTreasury|PasskeyApprover|TimelockController|WARNING)|ONCHAIN EXECUTION|Error|revert")

echo "== 2. deploy tx hashes + on-chain end-state checks"
node scripts/float402-deployments.mjs 31337 --rpc "$RPC"

echo "== 3. demo driver"
(cd x402 && node --experimental-strip-types demo/driver.ts \
  --deployment ../contracts/deployments/31337-float402.json --rpc "$RPC" \
  --log ../plan/raporlar/F-08-prova-txs.json "$@") | tee "$OUT"
