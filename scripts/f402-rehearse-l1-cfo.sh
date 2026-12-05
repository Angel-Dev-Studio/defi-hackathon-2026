#!/usr/bin/env bash
# Card F-12 rehearsal on two local anvils (31338 plays Fuji, 31339 plays our L1; mock Teleporters, no tx allow-list precompile):
# the runner's new steps exactly as the chief runs them live, plus the panel's L1 freeze played by scripts/f402-rehearse-cfo-order.ts
# (the web's own order builder, assertion parser and relay procedure, signed with a software stand-in for the CFO passkey).
#   keys -> fund -> agent-id -> deploy (no CFO key) -> add-cfo -> l1 (governor #2 + its software-key order, not delivered)
#   -> relayers (keys + Fuji relayer gas) -> l1-cfo preview -> l1-cfo --go (governor #3 CFO key, relayer gas, receiver re-point)
#   -> panel order (another key refused, CFO key relayed) -> l1-cfo --record <tx> --deliver (courier) -> brakeCause == 4
#   -> `l1` refuses to re-point back -> web config shows governor #3 and the browser order.
# Usage: bash scripts/f402-rehearse-l1-cfo.sh   (needs anvil/forge/cast, x402/node_modules, web/node_modules)
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:$HOME/.foundry/bin"
C=http://127.0.0.1:8556
L=http://127.0.0.1:8557
OUT=plan/raporlar/F-12-prova-l1-cfo-output.txt
TELE=0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf
WARP=0x0200000000000000000000000000000000000005
pk() { node -e "const {mnemonicToAccount}=require('./x402/node_modules/viem/accounts');console.log('0x'+Buffer.from(mnemonicToAccount('test test test test test test test test test test test junk',{addressIndex:$1}).getHdKey().privateKey).toString('hex'))"; }
addr() { node -e "const {mnemonicToAccount}=require('./x402/node_modules/viem/accounts');console.log(mnemonicToAccount('test test test test test test test test test test test junk',{addressIndex:$1}).address)"; }

anvil --silent --chain-id 31338 --port 8556 >/dev/null 2>&1 &
PID_C=$!
anvil --silent --chain-id 31339 --port 8557 >/dev/null 2>&1 &
PID_L=$!
ENVD=$(mktemp -d)
trap 'kill $PID_C $PID_L 2>/dev/null || true; rm -rf "$ENVD"' EXIT
for _ in $(seq 1 30); do cast block-number --rpc-url "$C" >/dev/null 2>&1 && cast block-number --rpc-url "$L" >/dev/null 2>&1 && break; sleep 1; done
rm -f contracts/deployments/31338-float402*.json contracts/deployments/31339-float402*.json

DPK=$(pk 0)
create() { local rpc=$1; shift; (cd contracts && forge create --rpc-url "$rpc" --private-key "$DPK" --broadcast "$@" 2>&1 | grep "Deployed to" | awk '{print $3}'); }

USDC=$(create "$C" test/proofvault/mocks/MockTokens.sol:MockERC20 --constructor-args "USD Coin" USDC 6)
VAULT=$(create "$C" test/float402/mocks/Float402Mocks.sol:TestVault --constructor-args "$USDC")
REP=$(create "$C" test/float402/mocks/ReputationMocks.sol:MockReputation)
IDR=$(create "$C" script/F402RehearsalMocks.sol:LocalIdentityRegistry)
FAUCET=$(create "$C" script/F402RehearsalMocks.sol:LocalFaucet --constructor-args "$USDC")
cast send --rpc-url "$C" --private-key "$DPK" "$FAUCET" --value 5ether >/dev/null
CID=$(cast keccak "rehearsal C-Chain blockchainID")
LID=$(cast keccak "rehearsal L1 blockchainID")
cast rpc --rpc-url "$C" anvil_setCode "$WARP" "0x7f${CID#0x}60005260206000f3" >/dev/null
cast rpc --rpc-url "$L" anvil_setCode "$WARP" "0x7f${LID#0x}60005260206000f3" >/dev/null
TA=$(create "$L" test/mocks/MockTeleporter.sol:MockTeleporter --constructor-args "$LID")
TB=$(create "$L" test/mocks/MockTeleporter.sol:MockTeleporter --constructor-args "$CID")
cast send --rpc-url "$L" --private-key "$DPK" "$TA" "link(address)" "$TB" >/dev/null
cast rpc --rpc-url "$L" anvil_setCode "$TELE" "$(cast code "$TA" --rpc-url "$L")" >/dev/null
cast rpc --rpc-url "$L" anvil_setStorageAt "$TELE" 0x0 "$(cast abi-encode 'f(address)' "$TB")" >/dev/null

PASSKEY=$(node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log(BigInt('0x'+c.getPrivateKey('hex')).toString())")
printf 'PRIVATE_KEY=%s\nDEPLOYER_ADDRESS=%s\nFUJI_RPC_URL=%s\nL1_RPC_URL=%s\nPASSKEY_TEST_KEY=%s\nUSDC_ADDRESS=%s\nPROOFVAULT_ADDRESS=%s\nREPUTATION_REGISTRY=%s\nIDENTITY_REGISTRY=%s\nFAUCET_ADDRESS=%s\n' \
  "$DPK" "$(addr 0)" "$C" "$L" "$PASSKEY" "$USDC" "$VAULT" "$REP" "$IDR" "$FAUCET" > "$ENVD/.env"
# the rehearsal CFO "passkey": a software P-256 key (scalar kept in this shell only), standing in for the phone's passkey
read -r CFO_D CFO_X CFO_Y < <(node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();const p=c.getPublicKey();console.log(BigInt('0x'+c.getPrivateKey('hex')).toString(),'0x'+p.subarray(1,33).toString('hex'),'0x'+p.subarray(33,65).toString('hex'))")

export F402_REHEARSAL=1 F402_FUJI_CHAIN_ID=31338 F402_L1_CHAIN_ID=31339 F402_ENV_DIR="$ENVD" F402_WEB_CONFIG="$ENVD/web-deployment.json"
export F402_DRIVER_PORTS=8431,8432,8433
R() { echo; echo "################ f402-fuji-run $*"; node scripts/f402-fuji-run.mjs "$@"; }
steps() {
  R keys
  R fund --go
  R agent-id --go
  R deploy --go
  R add-cfo --qx "$CFO_X" --qy "$CFO_Y" --go
  R l1 --go
  R relayers
  R relayers --go
  R l1-cfo --qx "$CFO_X" --qy "$CFO_Y"
  R l1-cfo --qx "$CFO_X" --qy "$CFO_Y" --go
  R l1-cfo --qx "$CFO_X" --qy "$CFO_Y" --go          # idempotent: nothing to do
  echo; echo "################ panel: Freeze agent from our L1 (web builder + relay procedure, rehearsal CFO key)"
  L1_AGENT=$(node -e "console.log(require('./contracts/deployments/31338-float402.json').l1Agent)")
  L1_RELAYER_PRIVATE_KEY=$(grep '^L1_RELAYER_PRIVATE_KEY=' "$ENVD/.env.float402" | cut -d= -f2) CFO_P256_KEY="$CFO_D" \
    node --experimental-strip-types scripts/f402-rehearse-cfo-order.ts "$L" contracts/deployments/31339-float402-cfo.json "$L1_AGENT" 2>&1 | grep -v ExperimentalWarning | tee "$ENVD/order.txt"
  TX=$(grep '^ORDER_TX=' "$ENVD/order.txt" | cut -d= -f2)
  R l1-cfo --record "$TX" --go --deliver
  echo; echo "################ C-Chain: brakeCause(L1-demo agent)"
  T=$(node -e "console.log(require('./contracts/deployments/31338-float402.json').Float402Treasury)")
  CAUSE=$(cast call --rpc-url "$C" "$T" "brakeCause(address)(uint8)" "$L1_AGENT")
  echo "brakeCause = $CAUSE (4 = ControlPlane)"; test "$CAUSE" = "4"
  echo; echo "################ f402-fuji-run l1 (must refuse: the receiver points at governor #3)"
  if node scripts/f402-fuji-run.mjs l1 --go; then echo "FAIL: l1 did not refuse"; exit 1; else echo "ok: refused"; fi
  echo; echo "################ web config written by checks"; cat "$ENVD/web-deployment.json"
  echo; echo "################ L1 governor #3 record"; cat contracts/deployments/31339-float402-cfo.json
  git status --short hackathon.json web/ README.md
  echo; echo "REHEARSAL PASSED"
}
steps 2>&1 | tee "$OUT"
