# Slither triage, v3 contracts, commit 5f6b18c (5 Dec 2026)

Input: `hazirlik/kayitlar/slither-v3.json`. Slither 0.11.6, solc 0.8.39 (the version forge used), command:
`slither . --compile-force-framework foundry --solc <solc-0.8.39> --filter-paths "lib/|test/|script/|src/mocks|src/external|src/icm|src/l1|src/proofvault|src/LienReceiver|src/NavGuardOracle" --exclude-informational --exclude-optimization --json slither-v3.json` (scope: `src/float402`, same as F-22).

Counts: **0 High, 25 Medium** (11 uninitialized-local, 6 incorrect-equality, 6 unused-return, 1 divide-before-multiply, 1 reentrancy-no-eth). Low: 83 calls-loop, 14 timestamp, 7 missing-zero-check, 6 shadowing-local, 6 reentrancy-events, 4 reentrancy-benign (calls-loop/timestamp/shadowing are noise: view loops over the open positions, due-date logic, interface param names).

Verdict a = false positive / intended, b = real issue. **No b items.**

## Medium table

| Detector | Location (v3 line) | Verdict | Reason |
|---|---|---|---|
| reentrancy-no-eth | Pool.collect:189 (external `settle`/`settledPaid` at 197, then `_removePosition` 201, `exposure -=`, `delete positionShareBps`) | a (NEW, intended, F-23 C12 ordering) | `collect`, `sell`, `parkIdle`, `unpark`, `_withdraw` and now `_deposit` (deposit/mint, :337-343) all take the same `nonReentrant` lock, so no pool entry can run during the call. The only callee that calls out is `Treasury.settle` -> `_autoFeedback` -> owner-set ERC-8004 registry, wrapped in try/catch and after `token.burn(id)` and `_send(holder, paid)` (Treasury:636-642). A read-only re-entry into `totalAssets()` during that call sees the position in the `!exists(id)` branch (:263-270): cash already arrived, `settledPaid` set, so NAV is the same before and after `_removePosition`. Settling first (before removal) was a deliberate fix, the old order would have dropped the position from NAV while its cash was in flight. No state read after the call depends on a value the callee could change. |
| incorrect-equality | Treasury.rebalance:788 `needed == 0` | a | Same as F-22: sentinel on a value computed from state (`rebalanceNeeded`), not on a `balanceOf`. |
| incorrect-equality | Treasury.rebalance:790 `pulled == 0` | a | Skips a zero withdraw; capped by `maxWithdraw`. |
| incorrect-equality | Treasury.rebalanceNeeded:778 `cv == 0` | a | `cv = _remaining(encumbered + reservedTotal, floatBalance())`; zero means no collateral in vault, avoids dividing by zero. Reservations only widen `cv`; a donation can only reduce it, which correctly returns 0 (nothing to rebalance). |
| incorrect-equality | Treasury.vaultCoverageBps:773 `cv == 0` | a | View, same. |
| incorrect-equality | Pool._cashAndParked:378 `pvShares == 0` | a | Skips `previewRedeem(0)`; a donated share just takes the normal path. |
| incorrect-equality | Pool._cashAndLiquidParked:385 `pvShares == 0` | a | Same. |
| divide-before-multiply | Treasury._deviationBps:308-309 | a | Unchanged: `BPS/peg` runs only for decimals < 4, so peg is 1/10/100/1000 and the division is exact. |
| uninitialized-local | Treasury.redeem.covered:471 (NEW to the list) | a | `covered = 0` is the meaning "no live hold"; assigned only when a hold exists and is unexpired (:472-475). |
| uninitialized-local | Treasury.available.cap:415 (NEW to the list) | a | `cap = 0` is the intended answer when payments are closed or the agent is braked; overwritten only inside the open branch. |
| uninitialized-local | Treasury._autoFeedback.ok:658 | a | Default false = "feedback not written"; same as F-22. |
| uninitialized-local | Pool.totalAssets pendingRefunds/lastTreasury/lastRcv/lastCoverage:252-256 | a | Accumulator and cache sentinel; first iteration refreshes (a position implies an allowed, non-zero treasury). |
| uninitialized-local | Pool.liquidAssets pendingRefunds/lastTreasury/lastRcv:288-291 | a | Same. |
| uninitialized-local | ControlReceiver._onPeerMessage.agent:37 | a | Zero is the event value for the RECORD action. |
| unused-return | Treasury._vaultWithdraw:740 `withdraw` (replaces F-22's `_refill` and `rebalance` entries) | a | Callers: `settle` (`_refill`, then `_send(holder, paid)` reverts if the cash did not arrive), `rebalance` (`pulled` capped by `maxWithdraw`), `refill` (operator). See hardening note 1 for the one nuance added by reservations. |
| unused-return | Treasury._checkSigner:445 `tryRecover` third value | a | The ignored value is the hash/err data; `err` and `signer` are both checked. Now also used by `reserve`, same check. |
| unused-return | Treasury.readPriceFeed:281 `latestRoundData` | a | `answer`/`updatedAt` validated in `priceGateStatus`; unchanged from F-22. |
| unused-return | Pool.parkIdle:232 `deposit` | a | Operator-only, trusted vault; share count unused (no minShares guard, unchanged note). |
| unused-return | Pool.unpark:238 `withdraw` | a | Operator-only; ERC-4626 reverts on failure. |
| unused-return | Pool._ensureCash:391 `withdraw` | a | The following transfer reverts if cash is short. |

## Reservation code (new in v3), manual check beyond the detectors

- `reserve` (Treasury:533) has no `nonReentrant`, but it makes no state-changing external call: `_checkSigner` is pure, `_tokens`/`freeAssets`/`floatBalance` are views (`balanceOf`), the nonce, buckets, `reservedTotal`/`reservedPayNow` and the hold are all written before the final `_coveredNow()` revert check. Replay is blocked by `reservationNonceUsed`. No reentrancy-* hit on it.
- `release` (:569) writes `h.amount = 0` before decrementing the totals; no external call. `redeem` and `ownerWithdraw` reread `reservedPayNow` after the checks and are `nonReentrant`.
- `uint128` casts: `uint128(r.amount)` is bounded by `perReceiptMax` (owner-set), `uint128(covered)` by `h.amount`; Slither raised no downcast finding.

## Diff versus F-22 (23 Medium at 2334f05)

- Gone: separate `unused-return` entries for `_refill:569` and `rebalance:612` (merged into the single `_vaultWithdraw`), net 7 -> 6.
- New: `reentrancy-no-eth` on `Pool.collect` (a, from the F-23 reorder: settle first, then remove), `uninitialized-local` `covered` and `cap` (a, reservation code).
- Unchanged in substance: 6 incorrect-equality, 1 divide-before-multiply, the other 9 uninitialized-local, the other 5 unused-return (lines shifted only).
- Total 23 -> 25, High 0 -> 0, real findings 0 -> 0.
- Lows: the `reentrancy-benign` hit on `Pool.collect` is new for the same reason as the Medium; `Pool._withdraw` no longer shows. The new `missing-zero-check` on `setRoles.sentinel_` is owner-only config where zero means "none".

## Hardening notes (not bugs, no redeploy needed to defend the claim)

1. With reservations, `settle` computes `keep = paid + reservedPayNow` and calls `_refill(keep - cash)`, ignoring the vault's return. A vault that delivers less than `assets` (non-compliant ERC-4626) could let `_send(holder, paid)` succeed from cash earmarked for pay-now holds. The vault is owner-configured (Morpho/ProofVault), so this needs a malicious or broken vault. Suggested fix if the contract is ever redeployed: after `_vaultWithdraw`, `require(floatBalance() >= keep)`. Severity: Informational/Low.
2. Unchanged from F-22: no `minShares` on `parkIdle`, no `answeredInRound` check.

## Severity of the new findings and redeploy

No finding needs a fix, so no redeploy is required for these results.

## Suggested README section 11 sentence (static analysis line)

> Slither 0.11.6 over the Float402 contracts at commit 5f6b18c (v3, with vendor reservations): 0 high and 25 medium; all 25 triaged by hand as false positives or intended (zero-initialised accumulators, ignored ERC-4626 return values backed by a reverting transfer, `== 0` division guards, one exact division, and the `collect` settle-first ordering that sits behind the pool-wide `nonReentrant` lock); 0 real findings. Report: `plan/raporlar/F-31-slither-v3.md`.
