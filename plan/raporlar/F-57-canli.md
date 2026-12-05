# F-57 live · ProofVault yield on Fuji, ordered over ICM from Dispatch (5 Dec 2026, 15:06-15:36 Istanbul)

Run by the chief from `plan/raporlar/F-57.md` steps 3-8 (keys from `.env`, never printed; solc 0.8.39 from the svm cache, same SHA-256).
First attempt stopped at 15:06 on HTTP 429 from the public Dispatch RPC (nothing broadcast on Dispatch); resumed 15:33 from another network.

## Fuji C-Chain (43113)
- Borrower gas: 0.000001 AVAX to `0xfdbE6728c1547833233EDbf3c8ff5b01B7AB40a3`, tx `0x4b70602a72c476fde9db6039997da9a14f148acd15555f2c75a1f74a1e56dc0f`.
- Morpho market (deployMarket, 5 tx, all status 1): IRM `0x924DC9bdb6A4803c9b9D39D1E285429959D4eadf`, collateral `0xF0BFcbAAB3c9d53b735867907eA0b9ddBdf0CE3E`,
  oracle `0x404937826CD91C12C1C721cc48AD0e768c0Ec1B6`, marketId `0xdb5b9f1752671793a9414adcb792845decaa25d0c104ea83562ac0c6868c699d`
  (txs `0xacf60f21…7e6b`, `0x1cf04a9f…e13d`, `0xc9743bed…7c48`, `0x4f3282b4…0e1b`, `0xaa2d8166…9025`; `contracts/deployments/43113-f57.json`).
- Receiver `PolicyAdminReceiver` `0x1B9e73edF77CCaE2D7514d6252d8Bf9aE28C20b0` peered to the Dispatch governor: `setPeer` tx
  `0xc3656dad8646e1d08b6407e044d16f8446c701011fc1f16e9043e03de95d1598` (block 62141588, `PeerNonceReset`, nonce 0).
- **ICM delivery on Fuji (Teleporter, delivered by the public Dispatch↔Fuji relayer within seconds; our own relay found "message already received"):**
  - order 0 applied: tx `0xa89b83fd6d407d161a491b2ffe79ffc94106dd2e6633587ad04183874de05f9a` (block 62141599, `PolicyOrderApplied(0, PolicyRegistry)`)
  - order 1 applied: tx `0x062bc3e1a8d6152de6b4ba6041a0789ba32826ac9a20b521a600070420e72338` (block 62141612, `PolicyOrderApplied(1, PolicyRegistry)`)
  - receiver `nextNonce` 0 → 2.
- Fund (4 tx, all status 1): `0x2339cb44…f6df`, `0x2e18cfd8…dea`, `0x76a90738…f52b`, `0xd5e07813…1f5a`. After: market supply 39.139 USDC (from ProofVault),
  borrow 31.3112 USDC (our demo borrower), vault totalAssets 195.695 USDC, share price 1.0 at block time (interest accrues from here).

## Dispatch L1 (779672)
- `PasskeyPolicyGovernor` `0x04b4b6a230d83fd914859b00bc3d0db53d31064b` (tx `0xb589b2aa568d30518dd910521ea466a8300a74c17b2bc3673a91bb2cc4f14bab`) + `setPeer` to the
  Fuji receiver (tx `0xf9b198f7411a9c590b55f3f06a87804b1c1b1c9d2d1b866ee6b7a015d5804b1d`).
- Orders signed with the passkey key and submitted: order 0 tx `0x7d94a4b062feb1fd915e1380cb64994167a0f947144184afcfeaa5b45fe464ac` (block 34986),
  order 1 tx `0x1bf97ff4491cdc372f38f35f41f2d25fb6b00422f9730743d559b5c29c665166` (block 34987).

## Honest notes
- The interest is real Morpho Blue accrual, but the only borrower is our own demo borrower (collateral is our test token).
- Dispatch is Avalanche's public test L1, not our own control-plane L1; our L1 (161901) → Fuji delivery is still blocked by its managed validator.
  The Fuji receiver now listens to the Dispatch governor; rollback command in `F-57.md` step 8 restores the L1 peer.
