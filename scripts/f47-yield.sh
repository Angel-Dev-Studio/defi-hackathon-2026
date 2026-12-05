#!/usr/bin/env bash
# Rehearse F-47 on two local Anvil forks. Upstream endpoints are read only.
set -euo pipefail

if [[ ${1:-} == --go ]]; then
  echo 'NO-GO: F-47 rehearses locally only. Live commands require owner approval.' >&2
  exit 2
fi
if (( $# )); then
  echo 'Usage: bash scripts/f47-yield.sh' >&2
  exit 2
fi

foundry=${FOUNDRY_BIN:-$HOME/.foundry/bin}
fuji_upstream=${FUJI_RPC_URL:-https://api.avax-test.network/ext/bc/C/rpc}
l1_upstream=${L1_RPC_URL:-https://managed-nodes.avax.network/ext/bc/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5/rpc}
fuji_port=${F47_FUJI_PORT:-8647}
l1_port=${F47_L1_PORT:-8648}
for port in "$fuji_port" "$l1_port"; do
  if [[ ! $port =~ ^[1-9][0-9]{0,4}$ ]] || (( port > 65535 )); then
    echo 'Invalid F-47 port.' >&2
    exit 2
  fi
done
if [[ $fuji_port == "$l1_port" ]]; then
  echo 'F-47 needs two distinct local ports.' >&2
  exit 2
fi
fuji=http://127.0.0.1:$fuji_port
l1=http://127.0.0.1:$l1_port
governor=0x04B4B6A230D83fD914859b00BC3d0DB53D31064b
teleporter=0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf
fuji_block=$("$foundry/cast" block-number --rpc-url "$fuji_upstream")
l1_block=$("$foundry/cast" block-number --rpc-url "$l1_upstream")

# Match every governor event at the pinned block to its Teleporter event in the same transaction.
orders=$("$foundry/cast" logs --rpc-url "$l1_upstream" --address "$governor" --from-block 0 --to-block "$l1_block" \
  'PolicyOrderSent(uint256,address,bytes4,bytes32,bytes32)' --json)
sends=$("$foundry/cast" logs --rpc-url "$l1_upstream" --address "$teleporter" --from-block 0 --to-block "$l1_block" \
  'SendCrossChainMessage(bytes32,bytes32,(uint256,address,bytes32,address,uint256,address[],(uint256,address)[],bytes),(address,uint256))' --json)
history=$(node -e '
  const orders = JSON.parse(process.argv[1]);
  const sends = JSON.parse(process.argv[2]);
  orders.sort((a, b) => Number(BigInt(a.topics[1]) - BigInt(b.topics[1])));
  const data = orders.map((order, index) => {
    if (BigInt(order.topics[1]) !== BigInt(index)) throw new Error(`Missing history at nonce ${index}`);
    const messageId = `0x${order.data.slice(-64)}`;
    const matches = sends.filter(send => send.transactionHash === order.transactionHash && send.topics[1] === messageId);
    if (matches.length !== 1) throw new Error(`Missing or duplicate Teleporter send for nonce ${index}`);
    return matches[0].data;
  });
  console.log(`[${data.join(",")}]`);
' "$orders" "$sends")

for url in "$fuji" "$l1"; do
  if "$foundry/cast" chain-id --rpc-url "$url" >/dev/null 2>&1; then
    echo "F-47 local RPC already active at $url." >&2
    exit 2
  fi
done

pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

"$foundry/anvil" --fork-url "$fuji_upstream" --fork-block-number "$fuji_block" --host 127.0.0.1 \
  --port "$fuji_port" --no-storage-caching --silent &
pids+=("$!")
"$foundry/anvil" --fork-url "$l1_upstream" --fork-block-number "$l1_block" --host 127.0.0.1 \
  --port "$l1_port" --compute-units-per-second 60 --fork-retry-backoff 1500 --no-storage-caching --silent &
pids+=("$!")

wait_for_fork() {
  local pid=$1 url=$2 expected_chain=$3 expected_block=$4
  for (( attempt=0; attempt<60; attempt++ )); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if [[ $("$foundry/cast" chain-id --rpc-url "$url" 2>/dev/null) == "$expected_chain" ]] &&
       [[ $("$foundry/cast" block-number --rpc-url "$url" 2>/dev/null) == "$expected_block" ]]; then
      return 0
    fi
    sleep 1
  done
  echo "F-47 fork failed to start at $url (chain $expected_chain, block $expected_block)." >&2
  return 1
}
wait_for_fork "${pids[0]}" "$fuji" 43113 "$fuji_block"
wait_for_fork "${pids[1]}" "$l1" 161901 "$l1_block"

cd "$(dirname "$0")/../contracts"
"$foundry/forge" script script/F47YieldLive.s.sol:F47YieldRehearsal \
  --sig 'rehearse(string,bytes[])' "$l1" "$history" --rpc-url "$fuji" --no-storage-caching -vv
