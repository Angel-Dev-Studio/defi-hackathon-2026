# Slither triage, commit 2334f05 (5 Dec 2026)

Input: `slither-2334f05.json` (src/float402). Counts: 0 High, 23 Medium (9 uninitialized-local, 7 unused-return, 6 incorrect-equality, 1 divide-before-multiply). Verdict a = false positive / intended, b = real issue. Line numbers as reported by Slither (match the working tree).

| Detector | Contract:line | Verdict | Reason |
|---|---|---|---|
| divide-before-multiply | Treasury._deviationBps:273-277 | a | `scale = BPS/peg` is only reached when decimals < 4, so peg is 1/10/100/1000 and 10_000/peg is exact; no precision loss. Overflow is guarded by the `delta > max/scale` check. |
| incorrect-equality | Treasury.rebalance:608 `needed == 0` | a | Early-return sentinel on a computed amount; no balance-equality griefing possible, `needed` is derived from state, not `balanceOf`. |
| incorrect-equality | Treasury.rebalance:611 `pulled == 0` | a | Same: skips a zero withdraw (vault maxWithdraw may be 0). Nothing depends on exact equality with an attacker-influenced value. |
| incorrect-equality | Treasury.rebalanceNeeded:597 `cv == 0` | a | Sentinel for "no collateral in vault"; `cv = max(encumbered - cash, 0)`; also avoids division by zero. |
| incorrect-equality | Treasury.vaultCoverageBps:595 `cv == 0` | a | Same, avoids division by zero and returns max. View only. |
| incorrect-equality | Pool._cashAndParked:359 `pvShares == 0` | a | Skips `previewRedeem(0)`; donation could make it nonzero but then the normal path runs and is correct. |
| incorrect-equality | Pool._cashAndLiquidParked:365 `pvShares == 0` | a | Same. |
| uninitialized-local | Treasury._autoFeedback.ok:509 | a | `bool ok;` default false is the intended "feedback not written" value; set true only in try-success. |
| uninitialized-local | Pool.totalAssets.pendingRefunds:244 | a | Accumulator, zero start intended. |
| uninitialized-local | Pool.totalAssets.lastTreasury / lastRcv:245 | a | Cache sentinel; first iteration always refreshes (treasury is nonzero: `sell` requires `treasuryAllowed[treasury]`, set by the owner). |
| uninitialized-local | Pool.totalAssets.lastCoverage:247 | a | Always assigned together with lastTreasury before use. |
| uninitialized-local | Pool.liquidAssets.pendingRefunds:277 | a | Accumulator. |
| uninitialized-local | Pool.liquidAssets.lastTreasury / lastRcv:280-281 | a | Same cache pattern as totalAssets. |
| uninitialized-local | ControlReceiver._onPeerMessage.agent:36 | a | Zero is the intended value in the event for the RECORD action (no agent); the other branches assign it. |
| unused-return | Pool.parkIdle:227 `deposit` | a | Share count not needed; operator-only. Minor: no minShares slippage check, accepted for an operator role with a trusted vault. |
| unused-return | Pool.unpark:231 `withdraw` | a | Burned shares irrelevant; ERC4626 reverts if it cannot deliver. Operator-only. |
| unused-return | Pool._ensureCash:374 `withdraw` | a | Same; the later transfer reverts if cash is short, so a short-delivering vault cannot create silent loss. |
| unused-return | Treasury._refill:569 `withdraw` | a | Same; `settle` follows with a transfer of `paid` that reverts if the cash did not arrive. |
| unused-return | Treasury.rebalance:612 `withdraw` | a | Return not used; `pulled` is capped by maxWithdraw. |
| unused-return | Treasury._receiptIncrement:386 `tryRecover` third value | a | The ignored value is the hash/err arg; `err` and `signer` are both checked. |
| unused-return | Treasury.readPriceFeed:253 `latestRoundData` | a | Only `answer` and `updatedAt` are needed and are validated (answer > 0, updatedAt nonzero, not future, staleness) in priceGateStatus. Not checking `answeredInRound` is the legacy pattern; staleness check covers it. |

## Low scan

| Detector | Location | Verdict | Reason |
|---|---|---|---|
| reentrancy-benign | Treasury.dispute:459 | a | `onlyOwner`; state (`setDisputed`, `encumbered`, count) is written before the external reputation call; registry is owner-set. |
| reentrancy-benign | Treasury.settle:480 (x2) | a | `nonReentrant`; vault is owner-configured. |
| reentrancy-benign | Pool._withdraw:314 | a | `nonReentrant`; allowance write after `_ensureCash` is standard OZ ordering. |
| reentrancy-events | Pool._ensureCash, Treasury.rateVendor/_autoFeedback/dispute, ControlReceiver, IcmPeer._sendToPeer, PasskeyApprover.execute | a | Event after external call only (cosmetic ordering). PasskeyApprover updates `nonce`/`isExecuted` before `target.call`, so replay on re-entry is blocked. |
| missing-zero-check | Receivables ctor (treasury_, asset_), IcmPeer.setPeer, Treasury.setRoles/setReputationRegistry/setControlPlane, Pool.setOperator | a (note) | All deployer- or owner-only config. Zero is a valid "disabled" value for roles, registry and control plane. Only the immutable Receivables ctor args would be permanent if mis-deployed; a deploy-script assertion covers it. No exploitable path. |

## Result

**0 real issues (no b items).** Two optional hardening notes, not bugs: (1) `parkIdle` has no minShares slippage guard (operator-only); (2) `answeredInRound` is not checked on the price feed (staleness check covers it).

## Jury summary

1. Slither run on 5 Dec at commit 2334f05 over the Float402 contracts: 0 high, 23 medium, 0 real after manual triage of every finding.
2. The 23 mediums are zero-initialised accumulators/flags (9), ignored ERC-4626 return values where the next transfer reverts on shortfall (7), `== 0` sentinel checks that avoid division by zero (6), and one exact division (`10000/10^d`, d<4).
3. Lows (reentrancy, zero-address) are owner-only config or events after external calls; state-changing paths are `nonReentrant` or write state before the call.
