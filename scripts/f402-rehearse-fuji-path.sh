#!/usr/bin/env bash
# Dress rehearsal of the NON-LOCAL (Fuji) code path on a throw-away anvil with chain id 31338: real env-var parameters,
# fresh random setup/CEO/backup/CFO keys, pre-existing "USDC", "ProofVault" and "registry" contracts (mocks created here,
# standing in for the Fuji addresses), the same deploy script and the same driver without the local-only shortcuts
# (no time travel, real waiting for the timelock). Nothing leaves this machine. Needs forge, anvil, cast, python, node.
#   bash scripts/f402-rehearse-fuji-path.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:$HOME/.foundry/bin"
RPC=http://127.0.0.1:8546
OUT=plan/raporlar/F-08-prova-fuji-path-output.txt
pk() { node -e "const {mnemonicToAccount}=require('./x402/node_modules/viem/accounts');console.log('0x'+Buffer.from(mnemonicToAccount('test test test test test test test test test test test junk',{addressIndex:$1}).getHdKey().privateKey).toString('hex'))"; }
addr() { node -e "const {mnemonicToAccount}=require('./x402/node_modules/viem/accounts');console.log(mnemonicToAccount('test test test test test test test test test test test junk',{addressIndex:$1}).address)"; }

anvil --silent --chain-id 31338 --port 8546 >/dev/null 2>&1 &
ANVIL_PID=$!
KD=$(mktemp -d)
trap 'kill $ANVIL_PID 2>/dev/null || true; rm -rf "$KD"' EXIT
for _ in $(seq 1 30); do cast block-number --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done

export DEPLOYER_PRIVATE_KEY=$(pk 0) KEEPER_PRIVATE_KEY=$(pk 1) AGENT_PRIVATE_KEY=$(pk 5) TERM_VENDOR_PRIVATE_KEY=$(pk 4)
export KEEPER_ADDRESS=$(addr 1) SENTINEL_ADDRESS=$(addr 2) AGENT_ADDRESS=$(addr 5) TERM_VENDOR_ADDRESS=$(addr 4)
create() { (cd contracts && forge create --rpc-url "$RPC" --private-key "$DEPLOYER_PRIVATE_KEY" --broadcast "$@" 2>&1 | grep "Deployed to" | awk '{print $3}'); }
export USDC_ADDRESS=$(create test/proofvault/mocks/MockTokens.sol:MockERC20 --constructor-args "USD Coin" USDC 6)
export PROOFVAULT_ADDRESS=$(create test/float402/mocks/Float402Mocks.sol:TestVault --constructor-args "$USDC_ADDRESS")
export REPUTATION_REGISTRY=$(create test/float402/mocks/ReputationMocks.sol:MockReputation)
cast send --rpc-url "$RPC" --private-key "$DEPLOYER_PRIVATE_KEY" "$USDC_ADDRESS" "mint(address,uint256)" "$(addr 0)" 1000000000 >/dev/null

# fresh random keys (private scalars stay in this process only); CFO plays the "real passkey" that is only a public key
eval "$(for r in SETUP CEO BACKUP; do node scripts/f402-gen-keys.mjs $r | sed 's/^\$env:\([A-Z0-9_]*\) = "\(.*\)"$/export \1=\2/'; done)"
eval "$(node scripts/f402-gen-keys.mjs CEO | sed 's/^\$env:CEO_\([A-Z0-9_]*\) = "\(.*\)"$/export CFO_\1=\2/' | grep -v P256_KEY)"

echo "== 1. deploy (chain 31338 behaves like Fuji: env-var parameters, 4 approver keys)"
(cd contracts && forge script script/DeployFloat402.s.sol --rpc-url "$RPC" --broadcast 2>&1 | grep -E "^  (USDC|ProofVault|Float402|VendorTreasury|PasskeyApprover|TimelockController|WARNING)|ONCHAIN EXECUTION|^Error|revert")
echo "== 2. deploy tx hashes + on-chain end-state checks"
node scripts/float402-deployments.mjs 31338 --rpc "$RPC"

TREASURY=$(node -p "require('./contracts/deployments/31338-float402.json').Float402Treasury")
FROM=$(node -p "require('./contracts/deployments/31338-float402.json').deployBlock")
printf 'RPC_URL=%s\nFLOAT402_TREASURY=%s\nFLOAT402_FROM_BLOCK=%s\nPRIVATE_KEY=%s\n' "$RPC" "$TREASURY" "$FROM" "$KEEPER_PRIVATE_KEY" > "$KD/.env"

echo "== 3. demo driver (non-local path: no time travel; the timelock delay is really waited)"
(cd x402 && node --experimental-strip-types demo/driver.ts \
  --deployment ../contracts/deployments/31338-float402.json --rpc "$RPC" --keeper-dir "$KD" --force \
  --log ../plan/raporlar/F-08-prova-fuji-path-txs.json "$@") | tee "$OUT"
