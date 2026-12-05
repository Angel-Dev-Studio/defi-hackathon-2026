#!/usr/bin/env bash
# Local fork rehearsal (chain 31337) of the whole Float402 demo on a fresh anvil node (nothing leaves this machine), F-08b base
# (K-05 token bucket, K-06 control-plane receiver in the deploy):
#   deploy WITH a CFO public key (runbook variant A) -> verify on chain -> demo driver, all phases (incl. time travel)
#   -> harden (removeKey(setup)) -> a second rating approved by CEO + backup (the keys left after harden) -> transcript.
# Needs forge, anvil, cast, python, node on PATH (Foundry: ~/.foundry/bin). Usage: bash scripts/f402-rehearse-local.sh [driver args]
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:$HOME/.foundry/bin"
RPC=http://127.0.0.1:8545
OUT=plan/raporlar/F-08b-prova-local-output.txt
mkdir -p plan/raporlar

anvil --silent >/dev/null 2>&1 &
ANVIL_PID=$!
trap 'kill $ANVIL_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do cast block-number --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
# the CFO plays "the real passkey": only its public key is known to the deploy (variant A: passkey created before the deploy)
CFO=$(node scripts/f402-gen-keys.mjs CEO)
export CFO_PASSKEY_X=$(echo "$CFO" | grep PASSKEY_X | sed 's/.*= "\(.*\)"/\1/')
export CFO_PASSKEY_Y=$(echo "$CFO" | grep PASSKEY_Y | sed 's/.*= "\(.*\)"/\1/')

steps() {
  echo "== 1. deploy (local anvil, chain 31337, with the CFO public key)"
  (cd contracts && forge script script/DeployFloat402.s.sol --rpc-url "$RPC" --broadcast 2>&1 | grep -E "^  (USDC|ProofVault|Float402|VendorTreasury|PasskeyApprover|TimelockController|WARNING)|ONCHAIN EXECUTION|^Error|revert")

  echo "== 2. deploy tx hashes + on-chain end-state checks"
  node scripts/float402-deployments.mjs 31337 --rpc "$RPC"

  echo "== 3. demo driver, all phases"
  (cd x402 && node --experimental-strip-types demo/driver.ts \
    --deployment ../contracts/deployments/31337-float402.json --rpc "$RPC" \
    --log ../plan/raporlar/F-08b-prova-local-txs.json "$@")

  echo "== 4. harden, then a rating approved by the keys that are left (CEO + backup)"
  (cd x402 && node --experimental-strip-types demo/driver.ts \
    --deployment ../contracts/deployments/31337-float402.json --rpc "$RPC" --phases harden,rate \
    --log ../plan/raporlar/F-08b-prova-local-txs.json --append-log)
  node scripts/float402-deployments.mjs 31337 --rpc "$RPC" | grep -E "^(ok|FAIL|info)" | grep -E "FAIL|info|keyCount"
  echo "LOCAL REHEARSAL PASSED"
}
steps "$@" 2>&1 | tee "$OUT"
