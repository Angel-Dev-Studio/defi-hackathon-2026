"""Card G2-13 (shef test, test-first): Jev's model served by Boundless (OpenAI-compatible chat completions).

No network: every HTTP call goes through an injected fake `post(url, headers, body, timeout) -> dict`.
The Boundless answer is mapped to the same Jev response shape the keeper already parses (parse_jev), so the
on-chain path (JevSentinel.submitDecision) does not change. Base URL default is unverified (third-party list),
hence configurable.
"""
import contextlib
import io
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

KEY = "bl-SECRET-KEY-123456"
M1 = "0x" + "ab" * 32
CFG = {"BOUNDLESS_API_KEY": KEY, "BOUNDLESS_MODEL": "test-model"}
STATE = {"marketId": M1, "marketView": {"utilizationBps": 8400}}
NUMBERS = 9  # MARKET_NUMBERS


def _k():
    import jev_keeper  # noqa: PLC0415
    return jev_keeper


def _request():
    return _k().build_request(M1, STATE["marketView"])


def _answer(content):
    return {"id": "x", "model": "whatever-the-server-says", "choices": [{"index": 0, "message": {"role": "assistant", "content": content}}]}


class FakePost:
    def __init__(self, reply=None, exc=None):
        self.calls, self.reply, self.exc = [], reply, exc

    def __call__(self, url, headers, body, timeout):
        self.calls.append({"url": url, "headers": headers, "body": body, "timeout": timeout})
        if self.exc:
            raise self.exc
        return self.reply


def _markets_hex(would_trip=True):
    words = [M1[2:], "1", "0"] + ["0"] * NUMBERS + ["1" if would_trip else "0"]
    row = "".join(w.rjust(64, "0") for w in words)
    return "0x" + "20".rjust(64, "0") + "1".rjust(64, "0") + row


class FakeRun:
    def __init__(self):
        self.calls = []

    def __call__(self, args, *, timeout, env=None):
        self.calls.append(args)
        if args[:2] == ["cast", "call"]:
            return _markets_hex()
        raise AssertionError(f"unexpected command {args[:3]}")


class RequestShape(unittest.TestCase):
    def test_post_to_chat_completions_with_bearer_and_json_mode(self):
        post = FakePost(_answer('{"choice":"Hold","confidence":0.6}'))
        _k().ask_boundless(CFG, _request(), post)
        self.assertEqual(len(post.calls), 1)
        c = post.calls[0]
        self.assertEqual(c["url"], "https://api.boundlessapi.com/v1/chat/completions")
        self.assertEqual(c["headers"]["Authorization"], "Bearer " + KEY)
        self.assertEqual(c["headers"]["Content-Type"], "application/json")
        self.assertEqual(c["body"]["model"], "test-model")
        self.assertEqual(c["body"]["temperature"], 0)
        self.assertEqual(c["body"]["response_format"], {"type": "json_object"})
        self.assertLessEqual(c["timeout"], 25)
        text = json.dumps(c["body"]["messages"], ensure_ascii=False)
        self.assertIn(M1, text, "market id is sent")
        self.assertIn("8400", text, "market view numbers are sent")
        for word in ("Hold", "Reduce", "Exit", "confidence"):
            self.assertIn(word, text)
        self.assertNotIn(KEY, text, "the key never goes into the prompt")

    def test_base_url_override_without_double_slash(self):
        post = FakePost(_answer('{"choice":"Hold","confidence":0.6}'))
        _k().ask_boundless({**CFG, "BOUNDLESS_BASE_URL": "https://example.test/api/v1/"}, _request(), post)
        self.assertEqual(post.calls[0]["url"], "https://example.test/api/v1/chat/completions")


class AnswerMapping(unittest.TestCase):
    def test_ok_answer_maps_to_the_jev_shape(self):
        k = _k()
        response = k.ask_boundless(CFG, _request(), FakePost(_answer('{"choice":"Exit","confidence":0.83}')))
        self.assertEqual(response["source"], "jev")
        self.assertEqual(k.parse_jev(response), {"action": 2, "confidence_bps": 8300, "model": "test-model"})

    def test_fenced_json_is_accepted(self):
        k = _k()
        content = '```json\n{"choice": "Reduce", "confidence": 0.7}\n```'
        response = k.ask_boundless(CFG, _request(), FakePost(_answer(content)))
        self.assertEqual(k.parse_jev(response), {"action": 1, "confidence_bps": 7000, "model": "test-model"})

    def test_long_model_name_is_cut_to_32_bytes(self):
        k = _k()
        response = k.ask_boundless({**CFG, "BOUNDLESS_MODEL": "m" * 40}, _request(),
                                   FakePost(_answer('{"choice":"Hold","confidence":0.5}')))
        self.assertEqual(k.parse_jev(response)["model"], "m" * 32)

    def test_unusable_answers_give_no_decision(self):
        k = _k()
        bad = [
            {"choices": []},
            {"error": {"message": "rate limited"}},
            _answer("not json at all"),
            _answer('{"choice":"Panic","confidence":0.9}'),
            _answer('{"choice":"Exit","confidence":1.5}'),
            _answer('{"choice":"Exit","confidence":"high"}'),
            _answer('{"choice":"Exit"}'),
            _answer(None),
            "not a dict",
        ]
        for reply in bad:
            with self.subTest(reply=reply):
                try:
                    response = k.ask_boundless(CFG, _request(), FakePost(reply))
                except (OSError, ValueError, RuntimeError, ArithmeticError):
                    response = None
                self.assertIsNone(k.parse_jev(response))

    def test_missing_model_is_refused(self):
        k = _k()
        cfg = {"BOUNDLESS_API_KEY": KEY}
        try:
            response = k.ask_boundless(cfg, _request(), FakePost(_answer('{"choice":"Exit","confidence":0.9}')))
        except ValueError:
            response = None
        self.assertIsNone(k.parse_jev(response))


class Dispatch(unittest.TestCase):
    def test_boundless_wins_over_local_jev(self):
        run, post = FakeRun(), FakePost(_answer('{"choice":"Hold","confidence":0.6}'))
        _k().ask_model({**CFG, "JEV_PY": "C:/nowhere/jev.py"}, _request(), run, post)
        self.assertEqual(len(post.calls), 1)
        self.assertEqual(run.calls, [], "local jev.py not started when Boundless is configured")

    def test_no_key_no_http(self):
        post = FakePost(_answer('{"choice":"Hold","confidence":0.6}'))
        self.assertIsNone(_k().ask_model({}, _request(), FakeRun(), post))
        self.assertEqual(post.calls, [])


class KeeperEndToEnd(unittest.TestCase):
    def _run(self, post):
        out, err = io.StringIO(), io.StringIO()
        cfg = {**CFG, "RPC_URL": "http://rpc.invalid", "LENS": "0x" + "11" * 20}
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = _k().run_keeper(cfg, send=False, run=FakeRun(), post=post)
        return code, out.getvalue(), err.getvalue()

    def test_dry_run_uses_boundless_decision(self):
        code, out, err = self._run(FakePost(_answer('{"choice":"Exit","confidence":0.9}')))
        self.assertEqual(code, 0)
        self.assertIn("submitDecision Exit 9000 bps", out)
        self.assertIn('"test-model"', out)

    def test_transport_error_falls_back_and_never_leaks_the_key(self):
        code, out, err = self._run(FakePost(exc=OSError(f"connect failed (Authorization: Bearer {KEY})")))
        self.assertEqual(code, 0, "dry run continues with the breaker rule")
        self.assertIn("poke", out)
        self.assertNotIn("submitDecision", out)
        self.assertNotIn(KEY, out + err)


if __name__ == "__main__":
    unittest.main()
