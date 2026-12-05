"""Card F-27: the keeper and treasury v3 session reservations (IFloat402Reservation, card F-23).

- An expired hold with a remainder still counts in reservedTotal (and reservedPayNow for a pay-now vendor) until someone
  calls release(agent, vendor); after expiry anyone may. The keeper releases such holds (oldest expiry first) before the
  rebalance and the cash plan, so the money is free again.
- The cash plan counts holds like receivables (coverage rule E = encumbered + reservedTotal) and keeps
  max(floatTarget, reservedPayNow) in cash, as Float402Treasury.sweep does; a dry run applies the planned releases.
- A chain object without reservations (treasury v1/v2, the older test fakes) behaves exactly as before.
"""

import contextlib
import io
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

NOW = 1_800_000_000
T = "0x" + "f4" * 20
A, B = "0x" + "a1" * 20, "0x" + "b2" * 20
V, W = "0x" + "be" * 20, "0x" + "ce" * 20
CFG = {"RPC_URL": "http://rpc.invalid", "FLOAT402_TREASURY": T, "FLOAT402_FROM_BLOCK": "1"}


def _f():
    import float402_keeper  # noqa: PLC0415
    return float402_keeper


def _keccak_hex(text):
    import jev_keeper  # noqa: PLC0415
    return "0x" + jev_keeper.keccak256(text.encode("utf-8")).hex()


def word(n):
    return f"{n:064x}"


def aword(address):
    return "0x" + address[2:].lower().rjust(64, "0")


def hold(agent, vendor, amount, expiry, pay_now=False):
    return {"agent": agent, "vendor": vendor, "amount": amount, "expiry": expiry, "payNow": pay_now}


class ReservationChain:
    """Minimal chain object (the adapter's interface) with holds; writes change the state like the treasury."""

    def __init__(self, *, holds=(), cash=1_000, target=1_000, encumbered=0, vault_value=0, fail=()):
        self.now, self.cash, self.target, self.enc, self.vault_value = NOW, cash, target, encumbered, vault_value
        self.hold_list = [dict(h) for h in holds]
        self.fail, self.writes = set(fail), []

    def block_time(self):
        return self.now

    def float_balance(self):
        return self.cash

    def float_target(self):
        return self.target

    def vault_withdrawable(self):
        return 10_000

    def encumbered(self):
        return self.enc

    def vault_assets(self):
        return self.vault_value

    def rebalance_needed(self):
        return 0

    def receivable_events(self):
        return [], []

    def agents(self):
        return []

    def holds(self):
        return [dict(h) for h in self.hold_list]

    def reserved_totals(self):
        total = sum(h["amount"] for h in self.hold_list)
        return total, sum(h["amount"] for h in self.hold_list if h["payNow"])

    def release(self, agent, vendor):
        self.writes.append(("release", agent, vendor))
        if (agent, vendor) in self.fail:
            raise RuntimeError("release reverted")
        for h in self.hold_list:
            if (h["agent"], h["vendor"]) == (agent, vendor):
                h["amount"] = 0
        return "0x" + f"{len(self.writes):064x}"

    def sweep(self, assets):
        self.writes.append(("sweep", assets))
        total, pay_now = self.reserved_totals()
        if self.cash - assets < max(self.target, pay_now):
            raise RuntimeError("BelowFloatTarget")
        self.cash -= assets
        self.vault_value += assets
        return "0x" + f"{len(self.writes):064x}"

    def refill(self, assets):
        self.writes.append(("refill", assets))
        self.cash += assets
        return "0x" + f"{len(self.writes):064x}"


def _quiet(fn, *args, **kwargs):
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        return fn(*args, **kwargs)


class ExpiredHolds(unittest.TestCase):
    def test_only_expired_holds_with_a_remainder_oldest_first(self):
        holds = [
            hold(A, V, 500, NOW - 10),
            hold(B, V, 0, NOW - 100),  # used up: nothing to release
            hold(A, W, 300, NOW),  # live at expiry (block.timestamp <= expiry)
            hold(B, W, 200, NOW - 50),
        ]
        due = _f().expired_holds(holds, NOW)
        self.assertEqual([(h["agent"], h["vendor"]) for h in due], [(B, W), (A, V)])

    def test_reserved_log_is_decoded(self):
        f = _f()
        self.assertEqual(f.RESERVED_TOPIC, _keccak_hex("Reserved(address,address,uint256,uint64,uint256,bool)"))
        log = {
            "topics": [f.RESERVED_TOPIC, aword(A), aword(V)],
            "data": "0x" + word(20_000) + word(NOW + 600) + word(42) + word(1),
        }
        self.assertEqual(
            f.decode_log(log),
            {"event": "Reserved", "agent": A, "vendor": V, "amount": 20_000, "expiry": NOW + 600, "nonce": 42, "payNow": True},
        )


class KeeperRun(unittest.TestCase):
    def test_send_releases_expired_holds_and_leaves_live_ones(self):
        chain = ReservationChain(holds=[hold(A, V, 500, NOW - 1), hold(B, V, 400, NOW + 600)])
        actions = _quiet(_f().run_float402, chain, send=True)
        releases = [a for a in actions if a["kind"] == "release"]
        self.assertEqual([(a["agent"], a["vendor"], a["assets"], a["status"]) for a in releases], [(A, V, 500, "sent")])
        self.assertEqual([w for w in chain.writes if w[0] == "release"], [("release", A, V)])
        self.assertEqual(chain.reserved_totals(), (400, 0))

    def test_dry_run_plans_the_release_and_never_writes(self):
        chain = ReservationChain(holds=[hold(A, V, 500, NOW - 1)])
        actions = _quiet(_f().run_float402, chain, send=False)
        self.assertEqual([(a["kind"], a["status"]) for a in actions if a["kind"] == "release"], [("release", "planned")])
        self.assertEqual(chain.writes, [])

    def test_a_failed_release_is_reported_and_the_rest_still_runs(self):
        chain = ReservationChain(holds=[hold(A, V, 500, NOW - 1), hold(B, W, 300, NOW - 2)], fail={(B, W)})
        actions = _quiet(_f().run_float402, chain, send=True)
        status = {(a["agent"], a["vendor"]): a["status"] for a in actions if a["kind"] == "release"}
        self.assertEqual(status, {(B, W): "failed", (A, V): "sent"})

    def test_cash_plan_keeps_pay_now_holds_in_cash(self):
        # cash 2_000, target 1_000, a LIVE pay-now hold of 1_500: the treasury keeps 1_500 in cash, so at most 500 moves
        chain = ReservationChain(cash=2_000, target=1_000, holds=[hold(A, V, 1_500, NOW + 600, pay_now=True)])
        actions = _quiet(_f().run_float402, chain, send=True)
        self.assertEqual([(a["kind"], a["assets"], a["status"]) for a in actions], [("sweep", 500, "sent")])

    def test_cash_plan_counts_holds_in_the_coverage_rule(self):
        # E = encumbered 0 + live term hold 1_500; cash 1_200 -> any sweep leaves vault collateral uncovered (V 0)
        chain = ReservationChain(cash=1_200, target=100, holds=[hold(A, V, 1_500, NOW + 600)])
        actions = _quiet(_f().run_float402, chain, send=True)
        self.assertEqual([a["kind"] for a in actions], ["sweep_skipped"])
        self.assertEqual(chain.writes, [])

    def test_dry_run_sizes_the_sweep_after_the_planned_release(self):
        # an expired pay-now hold of 1_500 blocks the sweep until released; the dry run applies the planned release
        chain = ReservationChain(cash=2_000, target=1_000, holds=[hold(A, V, 1_500, NOW - 1, pay_now=True)])
        actions = _quiet(_f().run_float402, chain, send=False)
        self.assertEqual([(a["kind"], a["assets"]) for a in actions], [("release", 1_500), ("sweep", 1_000)])


class CastAdapter(unittest.TestCase):
    def test_holds_reads_each_reserved_pair_once_and_release_sends_two_addresses(self):
        f = _f()
        calls = []
        log = {"topics": [f.RESERVED_TOPIC, aword(A), aword(V)], "data": "0x" + word(20_000) + word(NOW + 600) + word(1) + word(0)}

        def run(args, *, timeout, env=None):
            calls.append(list(args))
            if args[:2] == ["cast", "logs"]:
                return json.dumps([log, log])
            if args[:2] == ["cast", "call"]:
                return "0x" + word(5_000) + word(NOW + 600) + word(0)
            if args[:2] == ["cast", "send"]:
                return json.dumps({"transactionHash": "0x" + "ab" * 32, "status": "0x1"})
            raise AssertionError(args)

        chain = f.CastChain({**CFG, "PRIVATE_KEY": "0x" + "11" * 32}, run)
        self.assertEqual(chain.holds(), [hold(A, V, 5_000, NOW + 600)])
        reads = [c for c in calls if c[:2] == ["cast", "call"]]
        self.assertEqual(len(reads), 1, "one reservation() read per pair")
        data = reads[0][reads[0].index("--data") + 1]
        self.assertEqual(data[:10], _keccak_hex("reservation(address,address)")[:10])
        self.assertEqual(data[10:], aword(A)[2:] + aword(V)[2:])
        self.assertEqual(chain.release(A, V), "0x" + "ab" * 32)
        send = [c for c in calls if c[:2] == ["cast", "send"]][0]
        self.assertEqual(send[2:6], [T, "release(address,address)", A, V])

    def test_reserved_totals_is_zero_on_a_treasury_without_reservations(self):
        def run(args, *, timeout, env=None):
            raise RuntimeError("execution reverted")

        self.assertEqual(_f().CastChain(CFG, run).reserved_totals(), (0, 0))


if __name__ == "__main__":
    unittest.main()
