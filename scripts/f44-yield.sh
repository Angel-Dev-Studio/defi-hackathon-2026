#!/usr/bin/env bash
# F-44: real ProofVault yield, rehearsal on a local anvil fork of Fuji. Never broadcasts.
#   scripts/f44-yield.sh          fork rehearsal: anvil fork + forge simulation (prank/warp), prints share price,
#                                 the 11 live transactions with gas, and Float402 sweep/refill/ownerWithdraw results
#   scripts/f44-yield.sh --go     live run: refused (NO-GO, plan/raporlar/F-44.md). PolicyRegistry's admin is the
#                                 PolicyAdminReceiver; it only acts on passkey orders delivered over ICM, which is not live.
# Knobs (env): F44_APR_BPS (borrow APR, default 2000), F44_ALLOC_BPS (slice, 2000), F44_UTIL_BPS (borrowed, 8000),
#              FUJI_RPC_URL, F44_PORT (8644), FOUNDRY_BIN (~/.foundry/bin).
set -euo pipefail
FOUNDRY="${FOUNDRY_BIN:-$HOME/.foundry/bin}"
RPC="${FUJI_RPC_URL:-https://avalanche-fuji-c-chain-rpc.publicnode.com}"
PORT="${F44_PORT:-8644}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if [ "${1:-}" = "--go" ]; then
  echo "NO-GO: steps 6-7 (setAssetApproval, approveMarket) need PolicyRegistry.policyAdmin =" >&2
  echo "PolicyAdminReceiver 0x1B9e73edF77CCaE2D7514d6252d8Bf9aE28C20b0, reachable only by an ICM-delivered" >&2
  echo "passkey order (receiver nextNonce 0; L1->C-Chain delivery not live). Nothing was sent." >&2
  exit 2
fi

"$FOUNDRY/anvil" --fork-url "$RPC" --port "$PORT" --chain-id 43113 --silent &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do
  "$FOUNDRY/cast" chain-id --rpc-url "http://127.0.0.1:$PORT" >/dev/null 2>&1 && break
  sleep 1
done
cd "$ROOT/contracts"
"$FOUNDRY/forge" script script/F44YieldRehearsal.s.sol --tc F44YieldRehearsal \
  --fork-url "http://127.0.0.1:$PORT" -vv
