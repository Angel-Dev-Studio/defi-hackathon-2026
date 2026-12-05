"""Card K-07 (coordinator add-on): the keeper's log scan must fit the public Fuji RPC limit and show cast's real error.

Measured on 5 Dec: `cast logs --query-size 2000` against the public Fuji RPC -> -32602 "block range too large: ... exceeds the
maximum of 100 blocks"; with --json cast prints that error as a JSON envelope on STDOUT, stderr empty, exit 1, so the keeper
only said "çıkış kodu 1". A local proxy with the same 100-block cap showed `--query-size 100` asks for inclusive 100-block
ranges (0-99, 100-199, ...) and passes.
"""

import json
from pathlib import Path
import re
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

KEEPER_DIR = Path(__file__).resolve().parents[1]
T = "0x" + "f4" * 20
CFG = {"RPC_URL": "http://rpc.invalid", "FLOAT402_TREASURY": T, "FLOAT402_FROM_BLOCK": "62121996"}
FUJI_ERROR = json.dumps({
    "schema_version": 1, "success": False, "data": None,
    "errors": [{"level": "error", "code": "cast.error",
                "message": "server returned an error response: error code -32602: block range too large: "
                           "2000 blocks exceeds the maximum of 100 blocks"}],
    "warnings": [],
})


def _f():
    import float402_keeper  # noqa: PLC0415
    return float402_keeper


def _j():
    import jev_keeper  # noqa: PLC0415
    return jev_keeper


def _opt(args, name):
    return args[args.index(name) + 1] if name in args else None


class RecordingRun:
    def __init__(self):
        self.calls = []

    def __call__(self, args, *, timeout, env=None):
        self.calls.append((list(args), timeout))
        if list(args[:2]) == ["cast", "logs"]:
            return "[]"
        raise AssertionError(f"unexpected command {args[:3]}")


class LogScan(unittest.TestCase):
    def _scan(self, extra=None):
        run = RecordingRun()
        chain = _f().CastChain({**CFG, **(extra or {})}, run)
        self.assertEqual(chain.agents(), [])
        logs = [c for c in run.calls if c[0][:2] == ["cast", "logs"]]
        self.assertEqual(len(logs), 1)
        return logs[0]

    def test_default_chunk_is_100_blocks_the_public_fuji_cap(self):
        args, timeout = self._scan()
        self.assertEqual(_f().DEFAULT_LOG_CHUNK, 100)
        self.assertEqual(_opt(args, "--query-size"), "100")
        self.assertEqual(_opt(args, "--from-block"), "62121996")
        self.assertEqual(timeout, 600, "a chunked scan makes one request per 100 blocks: 60 s was too short")

    def test_chunk_and_timeout_env_override(self):
        args, timeout = self._scan({"FLOAT402_LOG_CHUNK": "50", "FLOAT402_LOG_TIMEOUT": "120"})
        self.assertEqual(_opt(args, "--query-size"), "50")
        self.assertEqual(timeout, 120)

    def test_bad_chunk_or_timeout_is_a_configuration_error_before_any_call(self):
        for name, value in (("FLOAT402_LOG_CHUNK", "0"), ("FLOAT402_LOG_CHUNK", "abc"),
                            ("FLOAT402_LOG_TIMEOUT", "0"), ("FLOAT402_LOG_TIMEOUT", "-5")):
            run = RecordingRun()
            with self.assertRaisesRegex(ValueError, name):
                _f().CastChain({**CFG, name: value}, run)
            self.assertEqual(run.calls, [])

    def test_every_log_scan_in_keeper_is_chunked(self):
        """Static guard: no raw eth_getLogs, and every `cast logs` call in keeper/ passes --query-size."""
        sources = {p.name: p.read_text(encoding="utf-8") for p in KEEPER_DIR.glob("*.py")}
        self.assertIn("float402_keeper.py", sources)
        self.assertIn("jev_keeper.py", sources)
        for name, text in sources.items():
            self.assertIsNone(re.search(r"[\"']eth_getLogs[\"']", text), f"{name}: raw eth_getLogs bypasses the chunking")
            for match in re.finditer(r'"cast",\s*"logs"', text):
                window = text[match.start():match.start() + 600]
                self.assertIn('"--query-size"', window, f"{name}: cast logs without --query-size")
        scans = sum(len(re.findall(r'"cast",\s*"logs"', t)) for t in sources.values())
        self.assertEqual(scans, 1, "one log scan in the keeper (float402); jev_keeper reads views only")


class CastErrorText(unittest.TestCase):
    def _fail(self, code):
        with self.assertRaises(RuntimeError) as ctx:
            _j().run_command([sys.executable, "-I", "-c", code], timeout=30)
        return str(ctx.exception)

    def test_cast_json_error_on_stdout_is_surfaced(self):
        message = self._fail(f"import sys; print({FUJI_ERROR!r}); sys.exit(1)")
        self.assertIn("çıkış kodu 1", message)
        self.assertIn("block range too large", message)
        self.assertIn("maximum of 100 blocks", message)

    def test_plain_stdout_without_stderr_is_surfaced(self):
        message = self._fail("import sys; print('plain failure text'); sys.exit(3)")
        self.assertEqual(message, "çıkış kodu 3: plain failure text")

    def test_stderr_still_wins_and_silent_failure_keeps_the_exit_code(self):
        self.assertEqual(self._fail("import sys; sys.stderr.write('boom'); print('{}'); sys.exit(2)"), "boom")
        self.assertEqual(self._fail("import sys; sys.exit(4)"), "çıkış kodu 4")

    def test_error_text_helper(self):
        j = _j()
        self.assertEqual(j.cast_error_text(""), "")
        self.assertEqual(j.cast_error_text('{"errors": [{"message": "a"}, {"message": "b"}]}'), "a | b")
        self.assertEqual(j.cast_error_text("[1, 2]"), "[1, 2]")
        self.assertEqual(len(j.cast_error_text("x" * 5000)), 1000)


if __name__ == "__main__":
    unittest.main()
