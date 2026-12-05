#!/usr/bin/env bash
# F-08b dress rehearsal of the MORNING RUNNER (scripts/f402-fuji-run.mjs) end to end, on two throw-away anvil nodes:
#   chain 31338 plays Fuji C-Chain (non-local code path of the deploy script: env-var parameters, random keys, no time travel)
#   chain 31339 plays our L1 (161901): a TeleporterMessenger stand-in at the real address 0x253b…5fcf (test MockTeleporter
#   code + storage), a Warp-precompile stand-in returning a fixed blockchainID on both nodes; anvil (Foundry 1.10, hardfork
#   Bpo1) has the P-256 precompile at 0x100, so the passkey checks run exactly as on Fuji/L1.
# Pre-existing "Fuji" contracts are created here as mocks: USDC, ProofVault stand-in, ERC-8004 reputation, ERC-8004 identity
# (LocalIdentityRegistry) and the hackathon faucet (LocalFaucet). The deployer starts with 0 USDC, so `fund` claims the faucet.
# ICM delivery: Glacier cannot sign for a local node, so the runner's rehearsal courier delivers the L1 Teleporter's outbox
# envelope to the receiver as the (impersonated) C-Chain Teleporter. Nothing leaves this machine.
#   bash scripts/f402-rehearse-fuji-path.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PATH:$HOME/.foundry/bin"
C=http://127.0.0.1:8546
L=http://127.0.0.1:8547
OUT=plan/raporlar/F-08b-prova-fuji-path-output.txt
TELE=0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf
WARP=0x0200000000000000000000000000000000000005
pk() { node -e "const {mnemonicToAccount}=require('./x402/node_modules/viem/accounts');console.log('0x'+Buffer.from(mnemonicToAccount('test test test test test test test test test test test junk',{addressIndex:$1}).getHdKey().privateKey).toString('hex'))"; }
addr() { node -e "const {mnemonicToAccount}=require('./x402/node_modules/viem/accounts');console.log(mnemonicToAccount('test test test test test test test test test test test junk',{addressIndex:$1}).address)"; }

anvil --silent --chain-id 31338 --port 8546 >/dev/null 2>&1 &
PID_C=$!
anvil --silent --chain-id 31339 --port 8547 >/dev/null 2>&1 &
PID_L=$!
ENVD=$(mktemp -d)
trap 'kill $PID_C $PID_L 2>/dev/null || true; rm -rf "$ENVD"' EXIT
for _ in $(seq 1 30); do cast block-number --rpc-url "$C" >/dev/null 2>&1 && cast block-number --rpc-url "$L" >/dev/null 2>&1 && break; sleep 1; done
rm -f contracts/deployments/31338-float402*.json contracts/deployments/31339-float402.json

DPK=$(pk 0)
create() { local rpc=$1; shift; (cd contracts && forge create --rpc-url "$rpc" --private-key "$DPK" --broadcast "$@" 2>&1 | grep "Deployed to" | awk '{print $3}'); }

# -- "Fuji" (31338): pre-existing contracts the runner meets on the real chain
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
# -- "L1" (31339): Teleporter stand-in at the real address (MockTeleporter(L1 id) linked to a MockTeleporter(C id))
TA=$(create "$L" test/mocks/MockTeleporter.sol:MockTeleporter --constructor-args "$LID")
TB=$(create "$L" test/mocks/MockTeleporter.sol:MockTeleporter --constructor-args "$CID")
cast send --rpc-url "$L" --private-key "$DPK" "$TA" "link(address)" "$TB" >/dev/null
cast rpc --rpc-url "$L" anvil_setCode "$TELE" "$(cast code "$TA" --rpc-url "$L")" >/dev/null
cast rpc --rpc-url "$L" anvil_setStorageAt "$TELE" 0x0 "$(cast abi-encode 'f(address)' "$TB")" >/dev/null

# -- the env dir the runner reads (.env as in app/.env, plus the rehearsal's mock addresses); .env.float402 is created by `keys`
PASSKEY=$(node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log(BigInt('0x'+c.getPrivateKey('hex')).toString())")
printf 'PRIVATE_KEY=%s\nDEPLOYER_ADDRESS=%s\nFUJI_RPC_URL=%s\nL1_RPC_URL=%s\nPASSKEY_TEST_KEY=%s\nUSDC_ADDRESS=%s\nPROOFVAULT_ADDRESS=%s\nREPUTATION_REGISTRY=%s\nIDENTITY_REGISTRY=%s\nFAUCET_ADDRESS=%s\n' \
  "$DPK" "$(addr 0)" "$C" "$L" "$PASSKEY" "$USDC" "$VAULT" "$REP" "$IDR" "$FAUCET" > "$ENVD/.env"
CFO=$(node scripts/f402-gen-keys.mjs CEO)
CFO_X=$(echo "$CFO" | grep PASSKEY_X | sed 's/.*= "\(.*\)"/\1/')
CFO_Y=$(echo "$CFO" | grep PASSKEY_Y | sed 's/.*= "\(.*\)"/\1/')

export F402_REHEARSAL=1 F402_FUJI_CHAIN_ID=31338 F402_L1_CHAIN_ID=31339 F402_ENV_DIR="$ENVD" F402_WEB_CONFIG="$ENVD/web-deployment.json"
# own driver ports, so a live `demo --keep` (8411, 8412, 8402) on the same machine is never disturbed
export F402_DRIVER_PORTS=8421,8422,8403
R() { echo; echo "################ f402-fuji-run $*"; node scripts/f402-fuji-run.mjs "$@"; }
steps() {
  R preflight
  R keys
  R fund                        # without --go: prints the plan, sends nothing
  R fund --go
  R agent-id --go
  R dryrun
  R deploy --go                 # WITHOUT the CFO passkey (the real one only exists after the Vercel deploy)
  R add-cfo --qx "$CFO_X" --qy "$CFO_Y" --go
  R l1 --go --deliver
  R demo --go --phases liquidity,calls,runaway,unbrake,sell,keeper
  R demo --go --phases govern
  R rate --go
  R harden --go
  R preflight
  echo; echo "################ web config written by checks (F-10 contract)"; cat "$ENVD/web-deployment.json"
  echo; echo "################ L1 record"; cat contracts/deployments/31339-float402.json
  echo; echo "################ manifest (rehearsal chains, written to a temp file, hackathon.json untouched)"
  F402_MANIFEST_CHAINS=31338 F402_MANIFEST_L1_CHAIN=31339 F402_MANIFEST_L1_FORCE=1 R manifest --out "$ENVD/hackathon.rehearsal.json"
  node -e "const m=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));const d=m.deployments.filter(x=>[31338,31339].includes(x.chainId));const t=m.demoTransactions.filter(x=>[31338,31339].includes(x.chainId));console.log('rehearsal deployments',d.length,'·',d.map(x=>x.name).join(', '));console.log('rehearsal demoTransactions',t.length);for(const x of t)console.log('  ',x.chainId,x.what)" "$ENVD/hackathon.rehearsal.json"
  git status --short hackathon.json web/
  echo; echo "REHEARSAL PASSED"
}
steps 2>&1 | tee "$OUT"
