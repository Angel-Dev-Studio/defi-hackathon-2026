# L1-ICM report: own signature aggregator for L1 -> Fuji delivery

Time box 60 min: start 06:44:47, stop 07:07 (+03:00, 5 Dec; ~22 min used). No transaction sent on any chain.

## Result
**No valid aggregate signature for our message.** The official ava-labs aggregator runs and works (controls below),
but it cannot reach our L1's only validator `NodeID-JHnFm1G6pkofV7M1nYe8jdEjBNTheBuRF`: connected stake 0/100,
`{"error":"failed to connect to a threshold of stake"}` HTTP 500. Same failure class as the Glacier 500.

Failure point: **P2P discovery/reachability of the Builder Console managed validator.** No Fuji peer gossips an IP for it,
so no aggregator (ours or Glacier) can open a connection and send the ACP-118 signature request.

## Artifact (official, ava-labs/icm-services GitHub release `signature-aggregator-v0.6.1`)
- No Windows or darwin build is published (only linux amd64/arm64); ran the linux amd64 build in WSL2 Ubuntu.
- `signature-aggregator_0.6.1_linux_amd64.tar.gz`, 17,346,856 bytes,
  sha256 `3fdb435c410a5d6b5bb3a81b061fa1c72206bc63a1e0ded8414a3fb711fef583` = release `checksums.txt` (sha256sum -c: OK).
- URL: https://github.com/ava-labs/icm-services/releases/download/signature-aggregator-v0.6.1/signature-aggregator_0.6.1_linux_amd64.tar.gz
- Location (outside every repo): WSL `~/float402-icm/` (download + `bin/`), run files `~/float402-icm-run/`
  (`sa-config.json`, `sa-run.sh`, `aggregator*.log`). Config: Fuji P-Chain/info API `https://api.avax-test.network`,
  API `:18080`, metrics `:18081`, `tracked-subnet-ids` = our subnet, `allow-private-ips` true.

## Measured
| Check | Result |
|---|---|
| P-Chain `platform.validatedBy` our blockchain | subnet `2ScMoX3e…vskcQh` (the signingSubnetId was right) |
| P-Chain validators of that subnet | 1: JHnFm1G6…, weight 100, balance 0.227 AVAX (active) |
| L1 alive | head block 5 at 03:07:04 UTC today (validator produced blocks) |
| Aggregator start | up in ~1 s, 50 Fuji primary peers connected, validator JHnFm1G6 loaded from P-Chain ("Adding validator") |
| **Our message 0x2887… via local aggregator** | **500 "failed to connect to a threshold of stake", connectedWeight 0 / 100** (3 runs, ~27 s each; ~10 min of gossip waiting) |
| verify-warp on 0x2887… via local aggregator (07:02-07:06) | 6/6 attempts 500 "failed to connect to a threshold of stake" -> "signature aggregation failed", exit 1. No signature to verify. |
| DRY_RUN relay 0x2887… via local aggregator (same window) | src/dst resolved, warp log found (block 5), then 6/6 aggregator 500 -> "signature aggregation failed", exit 1. Simulation never reached. |
| Control 1: Fuji C-Chain warp msg (tx 0x01d58ca3…, primary network signers) | 200 in 1.1 s |
| Control 2: Dispatch L1 -> Fuji, verify-warp via local aggregator (3 msgs) | 2/2 signers, 100 %, `blsSignatureValid: true`, 0.7-0.8 s |
| Control 2 negative (`--corrupt`) | `blsSignatureValid: false` |
| Control 3: DRY_RUN relay Dispatch -> Fuji via local aggregator | reverts "TeleporterMessenger: message already received" (Warp predicate accepted; message was delivered earlier by others) |
| Default path (no AGGREGATOR_URL, Glacier) verify-warp Dispatch msg | unchanged: 2/2, valid |
| Other single-validator Fuji L1s created 4-5 Dec (5 subnets from Glacier l1Validators) | all 5: connectedWeight 0, same 500. Dispatch L1 (Ava Labs hosted): 2 validators connected via gossip |
| Public API `info.peers` (api.avax-test.network, 60 peers, 6 calls) | our NodeID not among peers, no peer tracks our subnet |

Reading: gossip of L1 validator IPs works (Dispatch), so the managed node is not advertised/reachable on the public Fuji P2P
network. This is not an aggregator, API-shape or subnet-ID problem.

## Code (branch gorev/L1-ICM)
- `relayer/lib.mjs`: `AGGREGATOR_URL` (optional). Unset or a Glacier URL = previous behaviour (Glacier, camelCase body
  `signingSubnetId`, response `signedMessage`). Any other URL = icm-services aggregator: bare base URL gets
  `/aggregate-signatures`, body `{message (hex, no 0x), "signing-subnet-id"}`, response `signed-message`.
- `relayer/aggregator.test.mjs` + `npm test` script (node --test, no network): 4/4 pass.
- `relay.mjs` usage comment. `relayer/node_modules` in the worktree is a junction to `app/relayer/node_modules` (gitignored).

## What would unblock it (not done; each needs the chief/Serdar)
1. **Validator IP:port.** If Builder Console (or Ava Labs support) gives the managed node's staking IP:port, add to
   `~/float402-icm-run/sa-config.json`: `"manually-tracked-peers": [{"id": "NodeID-JHnFm1G6pkofV7M1nYe8jdEjBNTheBuRF", "ip": "<ip>:<port>"}]`
   (format checked in icm-services `config/peer_config.go`), restart, rerun. Only works if that port accepts inbound TCP.
2. Ask Ava Labs (hackathon channel) why Builder Console managed validators are not reachable on Fuji P2P; Glacier fails for the same reason.
3. Own validator for the L1 (PoA owner on Fuji `0xf62a…f233`, owner `0xc3deEafb…6ddC`, churn max 20 %/change, period 0):
   needs avalanchego + Fuji P-Chain sync + several C-Chain/P-Chain txs (estimate, not checked against the contract code:
   ~7 register/weight rounds to reach 67 % under 20 % churn) and risks halting the L1
   if the managed node cannot reach ours. Not recommended before the 15:00 freeze.

## Commands
- Start aggregator (PowerShell): `Start-Process wsl.exe -ArgumentList '-d Ubuntu -- /home/serdar_arif/float402-icm-run/sa-run.sh' -WindowStyle Hidden`
- Stop: `wsl.exe -d Ubuntu -- pkill -f float402-icm/bin/signature-aggregator`
- Check: `curl -s localhost:18081/metrics | findstr connected_stake`
- Delivery, only once the aggregate succeeds (from a relayer that has this branch; DRY_RUN first):
  `DRY_RUN=1 AGGREGATOR_URL=http://localhost:18080 L1_RPC_URL=https://managed-nodes.avax.network/ext/bc/2U9zWz8SsyQG4RNnk3j7nCBhr87ovVvR3pcP7mbXpKbKDmtgT5/rpc node relay.mjs tx l1 fuji 0x2887b7dc6bca51abe2fcb783907609daea3edf035840dc7909d41f47739789cb`
  then the same without `DRY_RUN=1`.
- Aggregator state at hand-back: **stopped** (07:06; it does not work for our message). Config left with our subnet only.

## Notes
- Cloudflare blocked (403) two probes of `managed-nodes.avax.network/ext/info`; the L1 RPC path kept answering. Do not probe that host further.
