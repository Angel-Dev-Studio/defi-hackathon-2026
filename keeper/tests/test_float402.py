"""Card F-06 part (b), shef test (test-first): Float402 keeper tasks. Stdlib only; no network, no cast, no Jev call.

Run from the repo root:  python -I -B -m unittest discover -s keeper/tests
keeper/float402_keeper.py does not exist yet: every test here fails with ImportError until F-06 is done.

Pure decisions (cash band, due receivables, velocity rule) + an adapter that executes them against a chain object.
Order of one run: brakes -> settle due receivables (oldest first) -> refill or sweep (balances re-read after settles).
Jev is advisory: it is asked only when the velocity rule fires; a brake needs BOTH the rule AND Jev's "Brake" with
confidence >= 0.70. The treasury's on-chain spend gate (hourly limit) stays the hard stop.
Receivable events use card F-02's names: ReceivableCreated(uint256 indexed id, address indexed agent,
address indexed vendor, uint256 amount, uint64 dueAt), ReceivableSettled(uint256 indexed id, address indexed holder,
uint256 paid); settle(uint256 id) is callable by anyone after the due date.
"""
import contextlib
import io
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

DAY0 = 1_799_971_200  # a UTC midnight
NOW = DAY0 + 5 * 3600 + 1800  # 05:30 UTC: 5 completed hours today
T = "0x" + "f4" * 20  # treasury
VAULT = "0x" + "5a" * 20
V = "0x" + "be" * 20  # vendor
A, B, C, D, E = ("0x" + h * 20 for h in ("a1", "b2", "c3", "d4", "e5"))
TXH = "0x" + "cd" * 32
KEY = "bl-SECRET-KEY-123456"
CFG = {"BOUNDLESS_API_KEY": KEY, "BOUNDLESS_MODEL": "test-model"}


def _f():
    import float402_keeper  # noqa: PLC0415  (import inside: a missing module fails each test, not collection)
    return float402_keeper


def _keccak_hex(text):
    import jev_keeper  # noqa: PLC0415  (reference keccak, already pinned by test_jev_keeper vectors)
    return "0x" + jev_keeper.keccak256(text.encode("utf-8")).hex()


def word(n):
    return f"{n:064x}"


def aword(address):
    return address[2:].lower().rjust(64, "0")


def stats(hourly=1_000, spent_hour=0, spent_day=0, daily=10_000, brake=0):
    """Token-bucket reading (K-05): spent_* is the used capacity, the keeper sees limit - available."""
    return {"dailyLimit": daily, "hourlyLimit": hourly, "hourlyAvailable": hourly - spent_hour,
            "dailyAvailable": daily - spent_day, "brakeCause": brake}


def rc(rid, due, amount=100, agent=A, vendor=V):
    return {"id": rid, "agent": agent, "vendor": vendor, "amount": amount, "dueAt": due}


class FloatPlan(unittest.TestCase):
    def test_refill_the_shortfall_capped_by_what_the_vault_can_pay(self):
        f = _f()
        self.assertEqual(f.float_plan(cash=600, target=1_000, withdrawable=10_000), {"kind": "refill", "assets": 400})
        self.assertEqual(f.float_plan(cash=600, target=1_000, withdrawable=250), {"kind": "refill", "assets": 250})
        self.assertIsNone(f.float_plan(cash=600, target=1_000, withdrawable=0), "vault cannot pay: no action")

    def test_sweep_only_above_the_band_and_down_to_the_target(self):
        f = _f()
        self.assertEqual(f.DEFAULT_SWEEP_BUFFER_BPS, 1_000)  # band = [target, target + 10%]
        self.assertIsNone(f.float_plan(cash=1_000, target=1_000, withdrawable=0))
        self.assertIsNone(f.float_plan(cash=1_100, target=1_000, withdrawable=0), "top of the band is still inside")
        self.assertEqual(f.float_plan(cash=1_101, target=1_000, withdrawable=0), {"kind": "sweep", "assets": 101})
        self.assertEqual(f.float_plan(cash=5_000, target=1_000, withdrawable=0, buffer_bps=0),
                         {"kind": "sweep", "assets": 4_000})
        self.assertEqual(f.float_plan(cash=300, target=0, withdrawable=0), {"kind": "sweep", "assets": 300},
                         "no active agents: nothing has to stay in cash")
        self.assertIsNone(f.float_plan(cash=0, target=0, withdrawable=0))


class DueReceivables(unittest.TestCase):
    def test_due_and_unsettled_oldest_first(self):
        f = _f()
        created = [
            rc(1, NOW - 10), rc(6, NOW - 500), rc(3, NOW + 1), rc(4, NOW - 900), rc(5, NOW), rc(2, NOW - 500),
            rc(2, NOW - 500),  # the same log read twice (overlapping scans)
        ]
        settled = [{"id": 4, "holder": V, "paid": 100}]
        # dueAt <= now is due; order by (dueAt, id); settled and future ones are left out; no duplicates
        self.assertEqual(f.due_receivables(created, settled, NOW), [2, 6, 1, 5])

    def test_nothing_due(self):
        f = _f()
        self.assertEqual(f.due_receivables([], [], NOW), [])
        self.assertEqual(f.due_receivables([rc(1, NOW + 60)], [], NOW), [])
        self.assertEqual(f.due_receivables([rc(1, NOW - 60)], [{"id": 1, "holder": V, "paid": 100}], NOW), [])


class VelocityRule(unittest.TestCase):
    def test_constants_of_the_rule(self):
        f = _f()
        self.assertEqual((f.NEAR_LIMIT_BPS, f.SPIKE_MIN_BPS, f.SPIKE_RECENT_BPS, f.ADVICE_MIN_BPS),
                         (8_000, 2_000, 8_000, 7_000))
        for gone in ("SPIKE_MULTIPLE", "MIN_BASELINE_HOURS"):
            self.assertFalse(hasattr(f, gone), gone + " belonged to the fixed UTC-hour rule")

    def test_near_limit_is_80_percent_of_the_hourly_limit(self):
        f = _f()
        self.assertIsNone(f.velocity_check(stats(spent_hour=799, spent_day=5_000), NOW))
        self.assertEqual(f.velocity_check(stats(spent_hour=800, spent_day=800), NOW), "near_limit")
        self.assertEqual(f.velocity_check(stats(spent_hour=1_000, spent_day=1_000), NOW), "near_limit")
        self.assertEqual(f.velocity_check(stats(spent_hour=900, spent_day=950), NOW), "near_limit",
                         "near_limit wins when the spike rule also holds")

    def test_spike_is_a_burst_the_hourly_bucket_holds_most_of_the_daily_drain_in(self):
        f = _f()
        # used = limit - available. spike: hourly used >= 20% of hourlyLimit AND hourly used >= 80% of daily used
        self.assertEqual(f.velocity_check(stats(spent_hour=200, spent_day=250), NOW), "spike")  # 200/250 = 80%
        self.assertIsNone(f.velocity_check(stats(spent_hour=200, spent_day=251), NOW), "just under 80% of the daily drain")
        self.assertIsNone(f.velocity_check(stats(spent_hour=199, spent_day=199), NOW), "just under 20% of the hourly limit")
        self.assertEqual(f.velocity_check(stats(spent_hour=200, spent_day=200), NOW), "spike")
        self.assertIsNone(f.velocity_check(stats(spent_hour=200, spent_day=1_000), NOW), "steady use: most of the drain is older")
        self.assertEqual(f.velocity_check(stats(spent_hour=700, spent_day=700), NOW), "spike",
                         "all of the day's drain inside the last hour, no history needed")

    def test_spike_does_not_depend_on_the_utc_hour(self):
        f = _f()
        for now in (DAY0, DAY0 + 2 * 3600 + 1800, NOW, DAY0 + 23 * 3600 + 3599):
            self.assertEqual(f.velocity_check(stats(spent_hour=200, spent_day=250), now), "spike", now)
            self.assertIsNone(f.velocity_check(stats(spent_hour=200, spent_day=251), now), now)

    def test_a_drained_daily_bucket_with_a_cool_hourly_bucket_is_not_a_spike(self):
        f = _f()
        self.assertIsNone(f.velocity_check(stats(spent_hour=100, spent_day=9_000), NOW))

    def test_inactive_agents_are_ignored(self):
        f = _f()
        self.assertIsNone(f.velocity_check(stats(daily=0, spent_hour=1_000, spent_day=1_000), NOW))
        self.assertIsNone(f.velocity_check(stats(hourly=0, spent_hour=1_000, spent_day=1_000), NOW))


class Brakes(unittest.TestCase):
    def test_jev_is_asked_only_when_the_rule_fires_and_a_brake_needs_both(self):
        f = _f()
        agents = {
            A: stats(spent_hour=900, spent_day=900),  # rule fires, Jev says brake -> brake
            B: stats(spent_hour=100, spent_day=300),  # rule quiet -> Jev not asked
            C: stats(spent_hour=1_000, spent_day=1_000, brake=1),  # already braked -> not asked
            D: stats(spent_hour=850, spent_day=850),  # rule fires, Jev says normal -> no brake
            E: stats(spent_hour=850, spent_day=850),  # rule fires, Jev unavailable -> no brake
        }
        asked = []

        def advisor(agent, agent_stats, reason):
            asked.append((agent, reason, agent_stats["hourlyLimit"] - agent_stats["hourlyAvailable"]))
            return {A: True, D: False, E: None}[agent]

        self.assertEqual(f.plan_brakes(agents, NOW, advisor), [{"kind": "brake", "agent": A, "reason": "near_limit"}])
        self.assertEqual(asked, [(A, "near_limit", 900), (D, "near_limit", 850), (E, "near_limit", 850)])

    def test_without_jev_there_is_no_keeper_brake(self):
        f = _f()
        loud = {A: stats(spent_hour=1_000, spent_day=1_000)}
        self.assertEqual(f.plan_brakes(loud, NOW, None), [])
        self.assertEqual(f.plan_brakes(loud, NOW, lambda *a: "yes"), [], "only an exact True counts")


def _answer(content):
    return {"id": "x", "choices": [{"index": 0, "message": {"role": "assistant", "content": content}}]}


class FakePost:
    def __init__(self, reply=None, exc=None):
        self.calls, self.reply, self.exc = [], reply, exc

    def __call__(self, url, headers, body, timeout):
        self.calls.append({"url": url, "headers": headers, "body": body, "timeout": timeout})
        if self.exc:
            raise self.exc
        return self.reply


class NoRun:
    def __init__(self):
        self.calls = []

    def __call__(self, args, *, timeout, env=None):
        self.calls.append(args)
        raise AssertionError("no subprocess expected")


class Advice(unittest.TestCase):
    def test_boundless_advice_counts_only_brake_at_70_percent_or_more(self):
        f = _f()
        cases = (
            ('{"choice":"Brake","confidence":0.9}', True),
            ('{"choice":"Brake","confidence":0.7}', True),
            ('{"choice":"Brake","confidence":0.69}', False),
            ('{"choice":"Normal","confidence":0.99}', False),
        )
        for content, expected in cases:
            with self.subTest(content=content):
                post = FakePost(_answer(content))
                advisor = f.make_advisor(CFG, run=NoRun(), post=post)
                self.assertIs(advisor(A, stats(spent_hour=900, spent_day=900), "near_limit"), expected)
        c = post.calls[0]
        self.assertEqual(c["url"], "https://api.boundlessapi.com/v1/chat/completions")
        self.assertEqual(c["headers"]["Authorization"], "Bearer " + KEY)
        self.assertEqual(c["body"]["model"], "test-model")
        self.assertEqual(c["body"]["temperature"], 0)
        self.assertLessEqual(c["timeout"], 25)
        text = json.dumps(c["body"]["messages"], ensure_ascii=False)
        for needle in (A, "near_limit", "Brake", "Normal", "confidence"):
            self.assertIn(needle, text)
        self.assertNotIn(KEY, text, "the key never goes into the prompt")

    def test_unusable_or_missing_advice_is_none(self):
        f = _f()
        bad = (
            {"choices": []},
            _answer("not json"),
            _answer('{"choice":"Panic","confidence":0.9}'),
            _answer('{"choice":"Brake","confidence":1.5}'),
            _answer('{"choice":"Brake"}'),
            "not a dict",
        )
        for reply in bad:
            with self.subTest(reply=reply):
                advisor = f.make_advisor(CFG, run=NoRun(), post=FakePost(reply))
                self.assertIsNone(advisor(A, stats(spent_hour=900, spent_day=900), "near_limit"))
        advisor = f.make_advisor(CFG, run=NoRun(), post=FakePost(exc=OSError(f"Bearer {KEY} refused")))
        self.assertIsNone(advisor(A, stats(spent_hour=900, spent_day=900), "near_limit"))
        post, run = FakePost(_answer('{"choice":"Brake","confidence":0.9}')), NoRun()
        self.assertIsNone(f.make_advisor({}, run=run, post=post)(A, stats(), "near_limit"), "no Boundless key, no JEV_PY")
        self.assertEqual((post.calls, run.calls), ([], []))


class FakeChain:
    """Chain object the adapter talks to. Writes change the state like the treasury would."""

    def __init__(self, *, now=NOW, cash=1_000, target=1_000, withdrawable=10_000, created=(), settled=(),
                 agents=None, fail=(), encumbered=0, vault_value=0):
        self.now, self.cash, self.target, self.withdrawable = now, cash, target, withdrawable
        self.enc, self.vault_value = encumbered, vault_value  # K-02b: E and V of the collateral rule
        self.created, self.settled = list(created), list(settled)
        self.agent_map = {k: dict(v) for k, v in (agents or {}).items()}
        self.fail, self.writes = set(fail), []

    def block_time(self):
        return self.now

    def float_balance(self):
        return self.cash

    def float_target(self):
        return self.target

    def vault_withdrawable(self):
        return self.withdrawable

    def encumbered(self):
        return self.enc

    def vault_assets(self):
        return self.vault_value

    def rebalance_needed(self):
        cv = max(0, self.enc - self.cash)
        if cv == 0 or self.vault_value * 10_000 >= cv * 11_000:
            return 0
        x = -(-(cv * 11_000 - self.vault_value * 10_000) // 1_000)  # ceil
        return min(x, cv, self.vault_value)

    def rebalance(self):
        tx = self._write("rebalance", None)
        pulled = min(self.rebalance_needed(), self.withdrawable)
        self.cash, self.vault_value, self.withdrawable = (
            self.cash + pulled, self.vault_value - pulled, self.withdrawable - pulled)
        return tx

    def receivable_events(self):
        return list(self.created), list(self.settled)

    def agents(self):
        return list(self.agent_map)

    def agent_stats(self, agent):
        return dict(self.agent_map[agent])

    def _write(self, kind, arg):
        self.writes.append((kind, arg))
        if (kind, arg) in self.fail:
            raise RuntimeError(f"{kind} reverted")
        return "0x" + f"{len(self.writes):064x}"

    def settle(self, receivable_id):
        tx = self._write("settle", receivable_id)
        item = next(c for c in self.created if c["id"] == receivable_id)
        self.cash -= item["amount"]
        self.settled.append({"id": receivable_id, "holder": item["vendor"], "paid": item["amount"]})
        return tx

    def refill(self, assets):
        tx = self._write("refill", assets)
        self.cash, self.withdrawable = self.cash + assets, self.withdrawable - assets
        return tx

    def sweep(self, assets):
        tx = self._write("sweep", assets)
        cash, vault = self.cash - assets, self.vault_value + assets
        cv = max(0, self.enc - cash)
        if cv != 0 and vault * 10_000 < cv * 11_000:
            raise RuntimeError("CollateralBuffer")  # what the treasury does (K-02)
        self.cash, self.vault_value, self.withdrawable = cash, vault, self.withdrawable + assets
        return tx

    def brake(self, agent):
        tx = self._write("brake", agent)
        self.agent_map[agent]["brakeCause"] = 2
        return tx


def _quiet(fn, *args, **kwargs):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        result = fn(*args, **kwargs)
    return result, out.getvalue()


def _brief(actions):
    return [(a["kind"], a.get("agent", a.get("id", a.get("assets"))), a["status"]) for a in actions]


class Adapter(unittest.TestCase):
    def _busy_chain(self, **overrides):
        kwargs = dict(
            cash=1_000, target=1_000, withdrawable=10_000,
            created=[rc(1, NOW - 100, amount=50), rc(2, NOW - 500, amount=70), rc(3, NOW + 100, amount=999)],
            agents={A: stats(spent_hour=900, spent_day=900), B: stats(spent_hour=100, spent_day=300)},
        )
        kwargs.update(overrides)
        return FakeChain(**kwargs)

    def test_order_brakes_then_settles_oldest_first_then_refill_after_settles(self):
        f = _f()
        chain, asked = self._busy_chain(), []
        actions, _ = _quiet(f.run_float402, chain, send=True,
                            advisor=lambda agent, s, reason: asked.append(agent) or True)
        # settles pay 120 out of the float, so the refill is computed from balances re-read after them
        self.assertEqual(chain.writes, [("brake", A), ("settle", 2), ("settle", 1), ("refill", 120)])
        self.assertEqual(_brief(actions), [("brake", A, "sent"), ("settle", 2, "sent"), ("settle", 1, "sent"),
                                           ("refill", 120, "sent")])
        self.assertTrue(all(a["tx"].startswith("0x") for a in actions))
        self.assertEqual(actions[0]["reason"], "near_limit")
        self.assertEqual(asked, [A])

    def test_agents_braked_by_the_control_plane_are_named_in_the_plan_and_never_braked_again(self):
        f = _f()
        chain = self._busy_chain(agents={A: stats(spent_hour=900, spent_day=900, brake=4), B: stats(spent_hour=100, spent_day=300)})
        asked = []
        actions, out = _quiet(f.run_float402, chain, send=True, advisor=lambda agent, s, reason: asked.append(agent) or True)
        self.assertIn(f"already braked {A}: frozen by the L1 control plane", out)
        self.assertEqual(asked, [], "a braked agent is not asked about again")
        self.assertNotIn(("brake", A), chain.writes)

    def test_second_run_is_a_no_op(self):
        f = _f()
        for chain in (self._busy_chain(), FakeChain(cash=5_000, target=1_000)):
            with self.subTest(cash=chain.cash):
                _quiet(f.run_float402, chain, send=True, advisor=lambda *a: True)
                writes = list(chain.writes)
                self.assertTrue(writes)
                again, _ = _quiet(f.run_float402, chain, send=True, advisor=lambda *a: True)
                self.assertEqual(again, [])
                self.assertEqual(chain.writes, writes)

    def test_dry_run_plans_but_never_writes(self):
        f = _f()
        chain = FakeChain(cash=5_000, target=1_000, agents={A: stats(spent_hour=900, spent_day=900)})
        actions, out = _quiet(f.run_float402, chain, send=False, advisor=lambda *a: True)
        self.assertEqual(chain.writes, [])
        self.assertEqual(_brief(actions), [("brake", A, "planned"), ("sweep", 4_000, "planned")])
        self.assertIn("sweep 4000", out)
        self.assertIn(A, out)

    def test_a_failed_action_does_not_stop_the_others(self):
        f = _f()
        chain = FakeChain(cash=1_000, target=1_000,
                          created=[rc(1, NOW - 100, amount=50), rc(2, NOW - 500, amount=70)], fail=[("settle", 2)])
        actions, _ = _quiet(f.run_float402, chain, send=True, advisor=None)
        self.assertEqual(chain.writes, [("settle", 2), ("settle", 1), ("refill", 50)])
        self.assertEqual(_brief(actions), [("settle", 2, "failed"), ("settle", 1, "sent"), ("refill", 50, "sent")])
        self.assertIn("reverted", actions[0]["error"])


def _healthy(enc, cash, vault):
    """The K-02 coverage rule, written out independently of the keeper."""
    cv = max(0, enc - cash)
    return cv == 0 or vault * 10_000 >= cv * 11_000


class CollateralRule(unittest.TestCase):
    """Card K-02b: the keeper respects the 110% vault coverage rule (IFloat402Collateral)."""

    def test_cap_is_the_largest_sweep_that_keeps_the_rule_brute_force(self):
        f = _f()
        for enc in range(0, 13):
            for cash in range(0, 13):
                for vault in range(0, 30):
                    want = max((s for s in range(0, cash + 1) if _healthy(enc, cash - s, vault + s)), default=0)
                    if not _healthy(enc, cash, vault):
                        want = 0  # a broken rule allows no sweep at all (rebalance comes first)
                    self.assertEqual(f.safe_sweep_cap(enc, cash, vault), want, (enc, cash, vault))

    def test_rounding_edge_exactly_110_percent(self):
        f = _f()
        # E=2000, C=1500, V=600: CV=500, healthy. Sweeping 500 leaves C=1000, V=1100, CV=1000: 11,000,000 >= 11,000,000.
        self.assertEqual(f.safe_sweep_cap(2_000, 1_500, 600), 500)
        self.assertTrue(_healthy(2_000, 1_000, 1_100))
        self.assertFalse(_healthy(2_000, 999, 1_101), "one more unit breaks the rule")
        # V=550 sits exactly on 110% already: nothing more may go in.
        self.assertEqual(f.safe_sweep_cap(2_000, 1_500, 550), 0)
        self.assertEqual(f.safe_sweep_cap(2_000, 1_500, 549), 0, "broken rule: no sweep")

    def test_no_encumbrance_means_no_limit(self):
        f = _f()
        self.assertEqual(f.safe_sweep_cap(0, 5_000, 0), 5_000)
        self.assertEqual(f.safe_sweep_cap(4_000, 5_000, 0), 5_000, "E < C: the part above E is free, the rest still passes the 110% check")
        self.assertEqual(f.float_plan(cash=5_000, target=1_000, withdrawable=0, encumbered=0, vault_assets=777),
                         {"kind": "sweep", "assets": 4_000}, "E == 0 behaves exactly as before")

    def test_float_plan_sizes_the_sweep_under_the_rule_or_skips(self):
        f = _f()
        sized = f.float_plan(cash=1_500, target=500, withdrawable=0, encumbered=2_000, vault_assets=600)
        self.assertEqual(sized, {"kind": "sweep", "assets": 500})
        skipped = f.float_plan(cash=1_500, target=500, withdrawable=0, encumbered=2_000, vault_assets=550)
        self.assertEqual(skipped["kind"], "sweep_skipped")
        self.assertEqual(skipped["assets"], 0)
        self.assertEqual(skipped["wanted"], 1_000)
        self.assertIn("collateral", skipped["reason"])
        self.assertEqual(f.float_plan(cash=600, target=1_000, withdrawable=250, encumbered=2_000, vault_assets=10),
                         {"kind": "refill", "assets": 250}, "refill is never limited by the rule")
        self.assertIsNone(f.float_plan(cash=1_100, target=1_000, withdrawable=0, encumbered=2_000, vault_assets=0),
                          "inside the band: nothing to do, nothing to skip")

    def test_rebalance_is_called_when_needed_and_before_the_sweep(self):
        f = _f()
        # E=1000, C=100, V=900: CV=900 needs V >= 990 -> rebalanceNeeded = 900 (capped by V); all of it comes back.
        chain = FakeChain(cash=100, target=100, encumbered=1_000, vault_value=900)
        self.assertEqual(chain.rebalance_needed(), 900)
        actions, out = _quiet(f.run_float402, chain, send=True, advisor=None)
        self.assertEqual(chain.writes, [("rebalance", None)])
        self.assertEqual((chain.cash, chain.vault_value), (1_000, 0))
        # After a rebalance the state sits on the 110% boundary, so the safe sweep cap is 0 in the same run.
        self.assertEqual([(a["kind"], a["status"]) for a in actions],
                         [("rebalance", "sent"), ("sweep_skipped", "skipped")])
        self.assertIn("collateral", actions[1]["reason"])
        self.assertEqual(actions[0]["assets"], 900)
        self.assertIn("rebalance", out)

    def test_rebalance_runs_after_brakes_and_before_settles_and_cash_ops(self):
        f = _f()
        chain = FakeChain(cash=100, target=100, encumbered=1_000, vault_value=900, created=[rc(1, NOW - 100, amount=50)],
                          agents={A: stats(spent_hour=900, spent_day=900)})
        _quiet(f.run_float402, chain, send=True, advisor=lambda *a: True)
        self.assertEqual([w[0] for w in chain.writes][:3], ["brake", "rebalance", "settle"])

    def test_rebalance_is_not_called_when_nothing_is_needed(self):
        f = _f()
        chain = FakeChain(cash=100, target=100, encumbered=1_000, vault_value=1_500)  # 15M >= 9.9M: healthy
        self.assertEqual(chain.rebalance_needed(), 0)
        actions, _ = _quiet(f.run_float402, chain, send=True, advisor=None)
        self.assertEqual((chain.writes, actions), ([], []))

    def test_sweep_amount_is_sized_so_the_post_sweep_state_is_healthy(self):
        f = _f()
        chain = FakeChain(cash=1_500, target=500, encumbered=2_000, vault_value=600)
        actions, _ = _quiet(f.run_float402, chain, send=True, advisor=None)
        self.assertEqual(chain.writes, [("sweep", 500)], "wanted 1,000, the rule allows 500; no reverting tx")
        self.assertEqual(_brief(actions), [("sweep", 500, "sent")])
        self.assertTrue(_healthy(chain.enc, chain.cash, chain.vault_value))

    def test_sweep_is_skipped_with_a_reason_when_no_amount_is_safe(self):
        f = _f()
        chain = FakeChain(cash=1_500, target=500, encumbered=2_000, vault_value=550)
        actions, out = _quiet(f.run_float402, chain, send=True, advisor=None)
        self.assertEqual(chain.writes, [], "no transaction that would revert CollateralBuffer")
        self.assertEqual(len(actions), 1)
        self.assertEqual((actions[0]["kind"], actions[0]["status"]), ("sweep_skipped", "skipped"))
        self.assertIn("collateral", actions[0]["reason"])
        self.assertIn("skip", out.lower())
        self.assertIn("collateral", out.lower())

    def test_sweep_is_sized_after_the_rebalance_has_moved_the_state(self):
        f = _f()
        # E=2000, C=300, V=1500 (CV=1700 needs 1870 -> broken): rebalance pulls ceil((18.7M-15M)/1000)=1700 capped by V=1500.
        chain = FakeChain(cash=300, target=300, encumbered=2_000, vault_value=1_500)
        actions, _ = _quiet(f.run_float402, chain, send=True, advisor=None)
        self.assertEqual(chain.writes, [("rebalance", None)])
        self.assertEqual(chain.cash, 1_800)
        self.assertEqual([a["kind"] for a in actions], ["rebalance", "sweep_skipped"])

    def test_dry_run_plans_rebalance_and_a_sized_sweep_without_writing(self):
        f = _f()
        chain = FakeChain(cash=1_500, target=500, encumbered=2_000, vault_value=600)
        actions, out = _quiet(f.run_float402, chain, send=False, advisor=None)
        self.assertEqual(chain.writes, [])
        self.assertEqual(_brief(actions), [("sweep", 500, "planned")])
        self.assertIn("sweep 500", out)

    def test_failed_rebalance_does_not_stop_the_run(self):
        f = _f()
        chain = FakeChain(cash=100, target=100, encumbered=1_000, vault_value=900, fail=[("rebalance", None)],
                          created=[rc(1, NOW - 100, amount=50)])
        actions, _ = _quiet(f.run_float402, chain, send=True, advisor=None)
        self.assertEqual([w[0] for w in chain.writes][:2], ["rebalance", "settle"])
        self.assertEqual(actions[0]["status"], "failed")
        self.assertIn("reverted", actions[0]["error"])


def _log(signature, topics, data_words, block=0x64):
    return {
        "address": T, "topics": [_keccak_hex(signature), *topics], "data": "0x" + "".join(data_words),
        "blockNumber": hex(block), "transactionHash": TXH, "logIndex": "0x0", "removed": False,
    }


CREATED_SIG = "ReceivableCreated(uint256,address,address,uint256,uint64)"
SETTLED_SIG = "ReceivableSettled(uint256,address,uint256)"
AGENT_SET_SIG = "AgentSet(address,uint128,uint128,uint128,uint256)"
BRAKED_SIG = "AgentBraked(address,uint8,address,uint256)"
DUE = NOW - 3_600


class Logs(unittest.TestCase):
    def test_event_layout_matches_the_treasury(self):
        f = _f()
        mixed_case = "0x" + aword(A).upper()  # topics may come in any hex case
        created = _log(CREATED_SIG, ["0x" + word(7), mixed_case, "0x" + aword(V)], [word(1_500), word(DUE)])
        self.assertEqual(f.decode_log(created), {"event": "ReceivableCreated", "id": 7, "agent": A, "vendor": V,
                                                 "amount": 1_500, "dueAt": DUE})
        settled = _log(SETTLED_SIG, ["0x" + word(7), "0x" + aword(V)], [word(1_500)])
        self.assertEqual(f.decode_log(settled), {"event": "ReceivableSettled", "id": 7, "holder": V, "paid": 1_500})
        agent_set = _log(AGENT_SET_SIG, ["0x" + aword(A)], [word(10_000), word(1_000), word(500), word(42)])
        self.assertEqual(f.decode_log(agent_set), {"event": "AgentSet", "agent": A, "dailyLimit": 10_000,
                                                   "hourlyLimit": 1_000, "perReceiptMax": 500, "agentId": 42})
        redeemed = _log("Redeemed(address,address,uint256,uint256,bytes32)", ["0x" + aword(A), "0x" + aword(V)],
                        [word(1), word(1), word(0)])
        self.assertIsNone(f.decode_log(redeemed), "other treasury events are ignored")

    def test_agent_braked_decodes_every_cause_including_the_l1_control_plane(self):
        f = _f()
        self.assertEqual(f.AGENT_BRAKED_TOPIC, _keccak_hex(BRAKED_SIG))
        receiver = "0x" + "c4" * 20
        braked = _log(BRAKED_SIG, ["0x" + aword(A), "0x" + aword(receiver)], [word(4), word(0)])
        self.assertEqual(f.decode_log(braked), {"event": "AgentBraked", "agent": A, "by": receiver, "cause": 4,
                                                "causeText": "frozen by the L1 control plane", "attempted": 0})
        texts = [f.decode_log(_log(BRAKED_SIG, ["0x" + aword(A), "0x" + aword(B)], [word(n), word(7)]))["causeText"]
                 for n in range(5)]
        self.assertEqual(texts, ["none", "velocity rule", "sentinel", "owner", "frozen by the L1 control plane"])
        self.assertEqual(f.brake_cause_text(5), "unknown cause 5", "the enum is append-only: a new value is named, not hidden")


def _opt(args, name):
    """Value of a CLI option given as `--name value` or `--name=value`."""
    for i, arg in enumerate(args):
        if arg == name:
            return args[i + 1]
        if arg.startswith(name + "="):
            return arg.split("=", 1)[1]
    return None


def _calldata(signature, *addresses):
    return (_keccak_hex(signature)[:10] + "".join(aword(a) for a in addresses)).lower()


class FakeCast:
    def __init__(self):
        self.calls = []
        self.reads = {
            (T, _calldata("floatBalance()")): word(1_234),
            (T, _calldata("floatTarget()")): word(1_000),
            (T, _calldata("encumbered()")): word(2_000),
            (T, _calldata("vaultAssets()")): word(600),
            (T, _calldata("rebalanceNeeded()")): word(321),
            (T, _calldata("vault()")): aword(VAULT),
            (VAULT, _calldata("maxWithdraw(address)", T)): word(777),
            (T, _calldata("agentConfig(address)", A)): word(10_000) + word(1_000) + word(500) + word(42),
            (T, _calldata("hourlyAvailable(address)", A)): word(100),
            (T, _calldata("dailyAvailable(address)", A)): word(9_050),
            (T, _calldata("brakeCause(address)", A)): word(0),
        }
        self.logs = [
            _log(AGENT_SET_SIG, ["0x" + aword(A)], [word(10_000), word(1_000), word(500), word(0)], block=150),
            _log(CREATED_SIG, ["0x" + word(7), "0x" + aword(A), "0x" + aword(V)], [word(1_500), word(DUE)], block=160),
            _log(AGENT_SET_SIG, ["0x" + aword(A)], [word(20_000), word(1_000), word(500), word(0)], block=170),
            _log(SETTLED_SIG, ["0x" + word(9), "0x" + aword(V)], [word(300)], block=180),
        ]

    def __call__(self, args, *, timeout, env=None):
        args = list(args)
        self.calls.append(args)
        if args[:2] == ["cast", "block"]:
            return f"{NOW}\n"
        if args[:2] == ["cast", "call"]:
            return "0x" + self.reads[(args[2].lower(), _opt(args, "--data").lower())] + "\n"
        if args[:2] == ["cast", "logs"]:
            return json.dumps(self.logs)
        if args[:2] == ["cast", "send"]:
            return json.dumps({"transactionHash": TXH, "status": "0x1"})
        raise AssertionError(f"unexpected command {args[:3]}")


CAST_CFG = {"RPC_URL": "http://rpc.invalid", "FLOAT402_TREASURY": T, "FLOAT402_FROM_BLOCK": "100",
            "PRIVATE_KEY": "0x" + "1f" * 32}


class Cast(unittest.TestCase):
    def test_reads_logs_and_writes_through_cast(self):
        f = _f()
        run = FakeCast()
        chain = f.CastChain(CAST_CFG, run)
        self.assertEqual(chain.block_time(), NOW)
        self.assertEqual(chain.float_balance(), 1_234)
        self.assertEqual(chain.float_target(), 1_000)
        self.assertEqual(chain.encumbered(), 2_000)
        self.assertEqual(chain.vault_assets(), 600)
        self.assertEqual(chain.rebalance_needed(), 321)
        self.assertEqual(chain.vault_withdrawable(), 777, "vault.maxWithdraw(treasury): what refill can really pull")
        self.assertEqual(chain.agent_stats(A), {"dailyLimit": 10_000, "hourlyLimit": 1_000,
                                                "hourlyAvailable": 100, "dailyAvailable": 9_050, "brakeCause": 0})
        self.assertEqual(chain.agents(), [A], "AgentSet logs, one entry per agent")
        created, settled = chain.receivable_events()
        self.assertEqual([(c["id"], c["dueAt"], c["amount"]) for c in created], [(7, DUE, 1_500)])
        self.assertEqual([s["id"] for s in settled], [9])

        logs = [c for c in run.calls if c[:2] == ["cast", "logs"]]
        self.assertEqual(len(logs), 1, "one log scan per run, shared by agents() and receivable_events()")
        self.assertIn("--json", logs[0])
        self.assertEqual(_opt(logs[0], "--address").lower(), T)
        self.assertEqual(_opt(logs[0], "--from-block"), "100")
        self.assertIsNotNone(_opt(logs[0], "--query-size"), "chunked scan for RPC range limits")

        self.assertEqual(chain.brake(A), TXH)
        self.assertEqual(chain.settle(7), TXH)
        self.assertEqual(chain.refill(55), TXH)
        self.assertEqual(chain.sweep(66), TXH)
        self.assertEqual(chain.rebalance(), TXH)
        sends = [c for c in run.calls if c[:2] == ["cast", "send"]]
        self.assertEqual([c[2:5] for c in sends], [[T, "brake(address)", A], [T, "settle(uint256)", "7"],
                                                   [T, "refill(uint256)", "55"], [T, "sweep(uint256)", "66"],
                                                   [T, "rebalance()", "--rpc-url=http://rpc.invalid"]])
        self.assertTrue(all("--private-key" in c for c in sends))

    def test_configuration_errors_name_the_variable_before_any_call(self):
        f = _f()
        run = FakeCast()
        with self.assertRaisesRegex(ValueError, "FLOAT402_TREASURY"):
            f.CastChain({"RPC_URL": "http://rpc.invalid", "FLOAT402_FROM_BLOCK": "1"}, run)
        with self.assertRaisesRegex(ValueError, "FLOAT402_FROM_BLOCK"):
            f.CastChain({"RPC_URL": "http://rpc.invalid", "FLOAT402_TREASURY": T}, run)
        with self.assertRaisesRegex(ValueError, "RPC_URL"):
            f.CastChain({"FLOAT402_TREASURY": T, "FLOAT402_FROM_BLOCK": "1"}, run)
        self.assertEqual(run.calls, [])


if __name__ == "__main__":
    unittest.main()
