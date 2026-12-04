"""Red tests for keeper/jev_keeper.py (card G2-03, catalog K11). Stdlib only, no network, no cast, no Jev call.

Run from the repo root:  python -I -m unittest discover -s keeper/tests -v
The keeper module does not exist yet: every test fails with ImportError until G2-03 is done.
"""
import contextlib
import datetime
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

M1 = "0x" + "ab" * 32
JEV_OK = {
    "ok": True,
    "source": "jev",
    "model": "jev-latest",
    "answers": {"risk": {"choice": "Exit", "confidence": 0.8137, "probabilities": {"Hold": 0.05, "Reduce": 0.14, "Exit": 0.81}}},
    "usage": {"input_tokens": 900},
}
VIEW = {
    "approved": True, "paused": False, "allocated": 400_000_000_000, "utilizationBps": 8400,
    "availableLiquidity": 64_000_000_000, "price": 8 * 10**24, "refPrice": 10 * 10**24, "wouldTrip": True,
}


def _k():
    import jev_keeper  # noqa: PLC0415  (import inside: a missing module fails each test, not collection)
    return jev_keeper


class Keccak(unittest.TestCase):
    def test_known_vectors(self):
        k = _k()
        self.assertEqual(k.keccak256(b"").hex(), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470")
        self.assertEqual(k.keccak256(b"abc").hex(), "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45")
        # exactly one rate block (136 bytes) and a multi-block input
        self.assertEqual(k.keccak256(b"a" * 136).hex(), "a6c4d403279fe3e0af03729caada8374b5ca54d8065329a3ebcaeb4b60aa386e")
        self.assertEqual(k.keccak256(b"a" * 200).hex(), "96ea54061def936c4be90b518992fdc6f12f535068a256229aca54267b4d084d")

    def test_summary_hash_is_keccak_of_utf8_text(self):
        k = _k()
        self.assertEqual(k.summary_hash("M1 Exit 0.81"), "0x4f958849598f5645b2b33467e34da2b27fa6132f0fe8705f107b19fc6ec7b965")
        self.assertEqual(k.summary_hash("ğüş"), "0x" + k.keccak256("ğüş".encode("utf-8")).hex())


class Bytes32(unittest.TestCase):
    def test_model_name_like_solidity_bytes32_literal(self):
        k = _k()
        self.assertEqual(k.bytes32_text("jev-latest"), "0x6a65762d6c617465737400000000000000000000000000000000000000000000")
        self.assertEqual(len(k.bytes32_text("x" * 32)), 66)
        with self.assertRaises(ValueError):
            k.bytes32_text("x" * 33)
        with self.assertRaises(ValueError):
            k.bytes32_text("")


class Request(unittest.TestCase):
    def test_raw_request_is_a_choice_over_hold_reduce_exit(self):
        k = _k()
        body = k.build_request(M1, VIEW)
        self.assertIsInstance(body["state"], str)
        self.assertIn(M1, body["state"])
        q = body["questions"]["risk"]
        self.assertEqual(q["type"], "choice")
        self.assertEqual(set(q["criteria"]), {"Hold", "Reduce", "Exit"})
        json.dumps(body)  # must be serialisable as-is for `jev.py raw --request`


class ParseJev(unittest.TestCase):
    def test_ok_answer(self):
        k = _k()
        self.assertEqual(k.ACTIONS, {"Hold": 0, "Reduce": 1, "Exit": 2})  # same order as Solidity JevAction
        self.assertEqual(k.parse_jev(JEV_OK), {"action": 2, "confidence_bps": 8137, "model": "jev-latest"})

    def test_confidence_rounds_down_and_bounds(self):
        k = _k()
        for conf, bps in ((0.99999, 9999), (1.0, 10_000), (0, 0), (0.7, 7000)):
            out = json.loads(json.dumps(JEV_OK))
            out["answers"]["risk"]["confidence"] = conf
            self.assertEqual(k.parse_jev(out)["confidence_bps"], bps, conf)

    def test_unusable_answers_are_none(self):
        k = _k()
        bad = []
        for mutate in (
            lambda o: o.update(ok=False),
            lambda o: o.update(source="fallback"),
            lambda o: o.pop("answers"),
            lambda o: o.pop("model"),
            lambda o: o["answers"]["risk"].update(choice="Panic"),
            lambda o: o["answers"]["risk"].update(confidence=None),
            lambda o: o["answers"]["risk"].update(confidence=1.7),
            lambda o: o["answers"]["risk"].update(confidence=-0.1),
        ):
            o = json.loads(json.dumps(JEV_OK))
            mutate(o)
            bad.append(k.parse_jev(o))
        self.assertEqual(bad, [None] * len(bad))
        self.assertIsNone(k.parse_jev(None))


class Plan(unittest.TestCase):
    def test_rule_fallback_and_order(self):
        k = _k()
        jev = {"action": 2, "confidence_bps": 8137, "model": "jev-latest"}
        # Jev failed: rule only
        self.assertEqual(k.plan(None, True), [{"kind": "poke"}])
        self.assertEqual(k.plan(None, False), [])
        # Jev answered: its decision is always recorded; the rule still pokes first when wouldTrip (rule is independent)
        self.assertEqual(k.plan(jev, False), [{"kind": "submit", **jev}])
        self.assertEqual(k.plan(jev, True), [{"kind": "poke"}, {"kind": "submit", **jev}])


class Record(unittest.TestCase):
    def test_record_file_holds_text_and_its_hash(self):
        k = _k()
        now = datetime.datetime(2026, 12, 4, 9, 30, 5, tzinfo=datetime.timezone.utc)
        with tempfile.TemporaryDirectory() as d:
            target = Path(d) / "kararlar"  # created on demand
            p = k.write_record(target, {"marketId": M1, "summary": "M1 Exit 0.81", "action": "Exit"}, now)
            self.assertEqual(Path(p).parent, target)
            self.assertTrue(Path(p).name.startswith("20261204T093005Z"))
            self.assertTrue(Path(p).name.endswith(".json"))
            data = json.loads(Path(p).read_text(encoding="utf-8"))
            self.assertEqual(data["summary"], "M1 Exit 0.81")
            self.assertEqual(data["summaryHash"], k.summary_hash("M1 Exit 0.81"))
            # same second, same market: a second record must not overwrite the first
            p2 = k.write_record(target, {"marketId": M1, "summary": "again", "action": "Hold"}, now)
            self.assertNotEqual(Path(p), Path(p2))
            self.assertEqual(len(list(target.glob("*.json"))), 2)


class Secrets(unittest.TestCase):
    def test_load_env_is_silent_and_redact_hides_values(self):
        k = _k()
        fake = "0x" + "1f" * 32
        with tempfile.TemporaryDirectory() as d:
            env = Path(d) / ".env"
            env.write_text(f"# comment\n\nPRIVATE_KEY={fake}\nRPC_URL=\"http://127.0.0.1:8545\"\n", encoding="utf-8")
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                vals = k.load_env(env)
            self.assertEqual(out.getvalue() + err.getvalue(), "")
            self.assertEqual(vals["PRIVATE_KEY"], fake)
            self.assertEqual(vals["RPC_URL"], "http://127.0.0.1:8545")
            self.assertNotEqual(os.environ.get("PRIVATE_KEY"), fake, "load_env must not export into os.environ")
        msg = f"cast send failed: --private-key {fake} rejected"
        red = k.redact(msg, [fake])
        self.assertNotIn(fake, red)
        self.assertIn("***", red)


if __name__ == "__main__":
    unittest.main()
