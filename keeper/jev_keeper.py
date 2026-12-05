"""Run one ProofVault risk scan with Jev and Foundry cast."""

import argparse
from datetime import datetime, timezone
from decimal import Decimal, ROUND_DOWN
from http.client import HTTPException
from itertools import count
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib import request as urllib_request


ACTIONS = {"Hold": 0, "Reduce": 1, "Exit": 2}
BOUNDLESS_DEFAULT_BASE_URL = "https://api.boundlessapi.com/v1"
RECORD_DIR = Path(__file__).resolve().parent / "kararlar"
ADDRESS = re.compile(r"0x[0-9a-fA-F]{40}")
BYTES32 = re.compile(r"0x[0-9a-fA-F]{64}")
MARKET_NUMBERS = (
    "allocated", "policyCapBps", "stressLossBps", "stressCapBps",
    "effectiveCapBps", "utilizationBps", "availableLiquidity", "price", "refPrice",
)

# Keccak-f[1600] round constants and rotation offsets, indexed by x + 5*y.
ROUND_CONSTANTS = (
    0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000,
    0x000000000000808B, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
    0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
    0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x000000000000800A, 0x800000008000000A,
    0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
)
ROTATION = (
    0, 1, 62, 28, 27,
    36, 44, 6, 55, 20,
    3, 10, 43, 25, 39,
    41, 45, 15, 21, 8,
    18, 2, 61, 56, 14,
)
WORD_MASK = (1 << 64) - 1


def _rotate(word, shift):
    return ((word << shift) | (word >> (64 - shift))) & WORD_MASK


def _permute(state):
    for rc in ROUND_CONSTANTS:
        parity = [
            state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20]
            for x in range(5)
        ]
        mixed = [0] * 25
        for x in range(5):
            theta = parity[(x - 1) % 5] ^ _rotate(parity[(x + 1) % 5], 1)
            for y in range(5):
                lane = x + 5 * y
                mixed[y + 5 * ((2 * x + 3 * y) % 5)] = _rotate(
                    state[lane] ^ theta, ROTATION[lane]
                )
        for row in range(0, 25, 5):
            for x in range(5):
                state[row + x] = mixed[row + x] ^ (
                    ~mixed[row + (x + 1) % 5] & mixed[row + (x + 2) % 5]
                )
        state[0] ^= rc


def keccak256(data):
    """Return the Ethereum Keccak-256 digest as bytes."""
    rate = 136
    padded = bytearray(data)
    padded.append(0x01)  # Ethereum's Keccak domain byte.
    padded.extend(bytes(-len(padded) % rate))
    padded[-1] |= 0x80
    state = [0] * 25
    for block in range(0, len(padded), rate):
        for lane in range(rate // 8):
            offset = block + 8 * lane
            state[lane] ^= int.from_bytes(padded[offset:offset + 8], "little")
        _permute(state)
    return b"".join(word.to_bytes(8, "little") for word in state[:4])


def summary_hash(text):
    return "0x" + keccak256(text.encode("utf-8")).hex()


def bytes32_text(text):
    encoded = text.encode("utf-8")
    if not 1 <= len(encoded) <= 32:
        raise ValueError("bytes32 metni UTF-8 olarak 1 ile 32 bayt arasında olmalı.")
    return "0x" + encoded.ljust(32, b"\0").hex()


def build_request(market_id, view):
    return {
        "state": json.dumps(
            {"marketId": market_id, "marketView": view}, sort_keys=True, ensure_ascii=False
        ),
        "questions": {
            "risk": {
                "type": "choice",
                "instructions": (
                    "Assess ProofVault's current exposure to this market. Consider utilization, "
                    "available liquidity, collateral price relative to its reference price, "
                    "and stress loss. Bps are parts per 10,000. A zero reference price means "
                    "the price comparison is unavailable. Choose one risk action."
                ),
                "criteria": {
                    "Hold": "Maintain exposure when the current risk is acceptable.",
                    "Reduce": "Recommend lowering exposure when risk has risen but can be managed.",
                    "Exit": "Recommend returning all exposure to reserve when the risk is severe.",
                },
            }
        },
    }


def parse_jev(response):
    if not isinstance(response, dict) or response.get("ok") is not True:
        return None
    if response.get("source") != "jev":
        return None
    model = response.get("model")
    if not isinstance(model, str) or not model.strip() or "\0" in model:
        return None
    answers = response.get("answers")
    risk = answers.get("risk") if isinstance(answers, dict) else None
    if not isinstance(risk, dict):
        return None
    choice, confidence = risk.get("choice"), risk.get("confidence")
    if not isinstance(choice, str) or choice not in ACTIONS:
        return None
    if isinstance(confidence, bool) or not isinstance(confidence, (int, float, Decimal)):
        return None
    confidence = Decimal(str(confidence))
    if not confidence.is_finite() or not 0 <= confidence <= 1:
        return None
    try:
        bytes32_text(model)
    except ValueError:
        return None
    bps = int(confidence.quantize(Decimal("0.0001"), rounding=ROUND_DOWN) * 10_000)
    return {"action": ACTIONS[choice], "confidence_bps": bps, "model": model}


def plan(jev, would_trip):
    operations = [{"kind": "poke"}] if would_trip else []
    if jev is not None:
        operations.append({"kind": "submit", **jev})
    return operations


def write_record(directory, record, now=None):
    market_id = record["marketId"]
    if not BYTES32.fullmatch(market_id):
        raise ValueError("Karar kaydı için geçersiz piyasa kimliği.")
    now = now if now is not None else datetime.now(timezone.utc)
    stamp = now.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    stem = f"{stamp}-{market_id}"
    payload = json.dumps(
        {**record, "summaryHash": summary_hash(record["summary"])}, ensure_ascii=False, indent=2
    ) + "\n"
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    for index in count():
        name = stem if index == 0 else f"{stem}-{index}"
        path = directory / f"{name}.json"
        try:
            output = path.open("x", encoding="utf-8")
        except FileExistsError:
            continue
        with output:
            output.write(payload)
        return path


def load_env(path):
    """Read simple dotenv assignments without changing the process environment."""
    values = {}
    for line_no, line in enumerate(Path(path).read_text(encoding="utf-8-sig").splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        assignment = re.fullmatch(
            r"""(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^"']*?))(?:\s+#.*)?\s*""",
            line,
        )
        if assignment is None:
            raise ValueError(f".env dosyasında geçersiz atama (satır {line_no}).")
        name, double_quoted, single_quoted, unquoted = assignment.groups()
        values[name] = next(
            value for value in (double_quoted, single_quoted, unquoted) if value is not None
        )
    return values


def redact(message, secrets):
    values = {secret for secret in secrets if secret}
    for secret in tuple(values):
        if re.fullmatch(r"(?:0x)?[0-9a-f]{64}", secret, re.IGNORECASE):
            key = re.sub(r"^0x", "", secret, flags=re.IGNORECASE)
            values.update((key, "0x" + key))
    if not values:
        return str(message)
    pattern = "|".join(re.escape(value) for value in sorted(values, key=len, reverse=True))
    return re.sub(pattern, "***", str(message), flags=re.IGNORECASE)


def decode_markets(result):
    """Decode the ABI return value of IProofVaultLens.allMarkets()."""
    result = result.strip()
    if not re.fullmatch(r"0x(?:[0-9a-fA-F]{64}){2,}", result):
        raise ValueError("allMarkets yanıtı geçerli ABI verisi değil.")
    data = bytes.fromhex(result[2:])
    offset = int.from_bytes(data[:32], "big")
    size = int.from_bytes(data[32:64], "big")
    stride = 32 * (4 + len(MARKET_NUMBERS))
    if offset != 32 or len(data) != 64 + size * stride:
        raise ValueError("allMarkets yanıtı beklenen MarketView dizisiyle uyuşmuyor.")
    markets = []
    for start in range(64, len(data), stride):
        row = data[start:start + stride]
        words = [int.from_bytes(row[i:i + 32], "big") for i in range(32, stride, 32)]
        approved, paused, *numbers, cause = words
        if approved not in (0, 1) or paused not in (0, 1) or cause > 255:
            raise ValueError("MarketView içinde geçersiz bayrak veya TripCause değeri.")
        markets.append({
            "marketId": "0x" + row[:32].hex(),
            "approved": bool(approved),
            "paused": bool(paused),
            **dict(zip(MARKET_NUMBERS, numbers)),
            "wouldTrip": cause != 0,  # TripCause.None is zero in the Solidity ABI.
        })
    return markets


def run_command(args, *, timeout, env=None):
    try:
        result = subprocess.run(
            args, env=env, stdin=subprocess.DEVNULL, capture_output=True,
            encoding="utf-8", errors="replace", timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"Komut {timeout} saniyede tamamlanmadı.") from exc
    if result.returncode:
        detail = result.stderr.strip()
        if not detail:
            # K-07: cast --json prints its failure as a JSON envelope on STDOUT and leaves stderr empty
            # ({"success": false, "errors": [{"message": ...}]}); without this the operator only saw the exit code.
            reason = cast_error_text(result.stdout)
            detail = f"çıkış kodu {result.returncode}" + (f": {reason}" if reason else "")
        raise RuntimeError(detail)
    return result.stdout


def cast_error_text(stdout, limit=1000):
    """The readable error of a failed command's stdout: the messages of cast's --json error envelope, else the raw text."""
    text = (stdout or "").strip()
    if not text:
        return ""
    try:
        payload = json.loads(text)
    except ValueError:
        return text[:limit]
    if isinstance(payload, dict) and isinstance(payload.get("errors"), list):
        messages = [str(e.get("message", "")).strip() for e in payload["errors"] if isinstance(e, dict)]
        messages = [m for m in messages if m]
        if messages:
            return " | ".join(messages)[:limit]
    return text[:limit]


def read_markets(config, run):
    lens = contract_address(config, "LENS")
    selector = summary_hash("allMarkets()")[:10]
    return decode_markets(run(
        ["cast", "call", lens, "--data", selector, "--rpc-url=" + config["RPC_URL"]],
        timeout=30,
    ))


def ask_jev(config, request, run):
    jev_path = config.get("JEV_PY")
    if not jev_path:
        return None
    with TemporaryDirectory(prefix="proofvault-jev-") as directory:
        request_path = Path(directory) / "request.json"
        request_path.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
        env = os.environ.copy()
        env.pop("PRIVATE_KEY", None)
        env["AI_MERKEZ"] = directory  # Keep jev.py from writing to the shared AI-Merkez log.
        if "TYPESAFE_API_KEY" in config:
            env["TYPESAFE_API_KEY"] = config["TYPESAFE_API_KEY"]
        result = run(
            [sys.executable, "-I", "-B", str(Path(jev_path).resolve()), "raw",
             "--request", str(request_path)],
            timeout=25, env=env,
        )
    return json.loads(result, parse_float=Decimal)


def http_post(url, headers, body, timeout):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    try:
        request = urllib_request.Request(url, data=data, method="POST")
        for name, value in headers.items():
            # urllib may follow redirects. Keep credentials on the original request.
            request.add_unredirected_header(name, value)
        with urllib_request.urlopen(request, timeout=timeout) as response:
            payload = response.read()
    except (OSError, HTTPException, ValueError):
        raise OSError("Boundless HTTP isteği başarısız.") from None
    try:
        result = json.loads(payload)
    except (ValueError, RecursionError):
        raise ValueError("Boundless yanıtı geçerli JSON değil.") from None
    if not isinstance(result, dict):
        raise ValueError("Boundless yanıtı bir JSON nesnesi olmalı.")
    return result


def ask_boundless(config, request, post):
    key = config.get("BOUNDLESS_API_KEY")
    if not key:
        return None
    model = config.get("BOUNDLESS_MODEL")
    if not isinstance(model, str) or not model.strip():
        raise ValueError("Boundless için BOUNDLESS_MODEL gerekli.")
    if redact(model, (key, os.environ.get("BOUNDLESS_API_KEY"))) != model:
        return None

    base = config.get("BOUNDLESS_BASE_URL") or BOUNDLESS_DEFAULT_BASE_URL
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    body = {
        "model": model,
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [
            {
                "role": "system",
                "content": (
                    "You are Jev, a conservative risk analyst for an institutional USDC vault. "
                    'Answer only with JSON containing "choice" ("Hold", "Reduce", or "Exit") '
                    'and "confidence" (a number from 0 to 1).'
                ),
            },
            {
                "role": "user",
                "content": json.dumps({
                    "state": json.loads(request["state"]),
                    "risk": request["questions"]["risk"],
                }, ensure_ascii=False),
            },
        ],
    }

    try:
        result = post(base.rstrip("/") + "/chat/completions", headers, body, 25)
        content = result["choices"][0]["message"]["content"]
        if not isinstance(content, str):
            return None
        content = content.strip()
        fence = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", content, re.IGNORECASE | re.DOTALL)
        risk = json.loads(fence.group(1) if fence else content, parse_float=Decimal)
        answer = {
            "ok": True,
            "source": "jev",
            "model": model.encode("utf-8")[:32].decode("utf-8", errors="ignore"),
            "answers": {"risk": {"choice": risk["choice"], "confidence": risk["confidence"]}},
        }
        return answer if parse_jev(answer) is not None else None
    except (KeyError, IndexError, TypeError, ValueError, ArithmeticError, RecursionError):
        return None


def ask_model(config, request, run, post):
    if config.get("BOUNDLESS_API_KEY"):
        return ask_boundless(config, request, post)
    return ask_jev(config, request, run)


def contract_address(config, name):
    address = config.get(name, "")
    if not ADDRESS.fullmatch(address) or int(address, 16) == 0:
        raise ValueError(f"{name} için geçerli bir sözleşme adresi gerekli.")
    return address


def send_transaction(config, address, signature, arguments, run):
    receipt = json.loads(run(
        ["cast", "send", address, signature, *arguments, "--rpc-url=" + config["RPC_URL"],
         "--private-key", config["PRIVATE_KEY"], "--value", "0", "--timeout", "60", "--json"],
        timeout=90,
    ))
    if not isinstance(receipt, dict):
        raise RuntimeError("Cast işlem makbuzu alınamadı.")
    tx_hash = receipt.get("transactionHash", "")
    if not isinstance(tx_hash, str) or not BYTES32.fullmatch(tx_hash):
        raise RuntimeError("Cast işlem makbuzunda geçerli işlem kimliği yok.")
    if receipt.get("status") not in ("0x1", 1):
        raise RuntimeError(f"İşlem başarılı olarak doğrulanamadı ({tx_hash}).")
    return tx_hash


def run_keeper(config, *, send=False, run=run_command, post=http_post, record_dir=RECORD_DIR):
    secrets = (
        config.get("PRIVATE_KEY"), config.get("RPC_URL"),
        config.get("TYPESAFE_API_KEY"), os.environ.get("TYPESAFE_API_KEY"),
        config.get("BOUNDLESS_API_KEY"), os.environ.get("BOUNDLESS_API_KEY"),
    )

    def error(message):
        print(redact(message, secrets)[:2000], file=sys.stderr)

    try:
        if not config.get("RPC_URL"):
            raise ValueError("RPC_URL gerekli.")
        if send and not re.fullmatch(r"(?:0x)?[0-9a-fA-F]{64}", config.get("PRIVATE_KEY", "")):
            raise ValueError("--send için .env dosyasında PRIVATE_KEY gerekli.")
        markets = read_markets(config, run)
    except (OSError, ValueError, RuntimeError) as exc:
        error(exc)
        return 1

    failed = False
    mode = "Gönderim" if send else "Kuru koşu"
    for view in markets:
        market_id = view["marketId"]
        request = build_request(market_id, view)
        try:
            response = ask_model(config, request, run, post)
        except (OSError, ValueError, RuntimeError, ArithmeticError):
            response = None
        decision = parse_jev(response)
        if decision and redact(decision["model"], secrets) != decision["model"]:
            decision = None
        if decision is None:
            error(f"{market_id} Jev yanıtı kullanılamadı. Devre kesici kuralı geçerli.")

        operations = plan(decision, view["wouldTrip"])
        if not operations:
            print(f"{mode} {market_id} işlem gerekmiyor")
        for operation in operations:
            kind = operation["kind"]
            try:
                if kind == "poke":
                    print(f"{mode} {market_id} poke")
                    if send:
                        tx_hash = send_transaction(
                            config, contract_address(config, "BREAKER"),
                            "poke(bytes32)", [market_id], run
                        )
                        print(tx_hash)
                    continue
                choice = response["answers"]["risk"]["choice"]
                model = operation["model"]
                confidence_bps = operation["confidence_bps"]
                summary = json.dumps({
                    "state": json.loads(request["state"]),
                    "answer": {
                        "choice": choice,
                        "confidence": str(response["answers"]["risk"]["confidence"]),
                        "confidenceBps": confidence_bps,
                        "model": model,
                    },
                }, sort_keys=True, ensure_ascii=False)
                digest = summary_hash(summary)
                print(f"{mode} {market_id} submitDecision {choice} {confidence_bps} bps "
                      f"{json.dumps(model)} {digest}")
                if send:
                    sentinel = contract_address(config, "JEV_SENTINEL")
                    write_record(record_dir, {"marketId": market_id, "summary": summary, "action": choice})
                    tx_hash = send_transaction(
                        config, sentinel, "submitDecision(bytes32,uint8,uint16,bytes32,bytes32)",
                        [market_id, str(operation["action"]), str(confidence_bps), bytes32_text(model), digest],
                        run,
                    )
                    print(tx_hash)
            except (OSError, ValueError, RuntimeError) as exc:
                error(f"{market_id} {kind}: {exc}")
                failed = True
                break
    if not markets:
        print(f"{mode} piyasa listesi boş")
    return int(failed)


class KeeperParser(argparse.ArgumentParser):
    def error(self, message):
        super().error(redact("Geçersiz argüman. Seçenekler için --help kullanın.", ()))


def main(argv=None):
    parser = KeeperParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--send", action="store_true", help="Planlanan zincir işlemlerini gönder.")
    args = parser.parse_args(argv)
    try:
        config = load_env(Path(".env"))
    except (OSError, ValueError) as exc:
        print(redact(exc, ()), file=sys.stderr)
        return 1
    return run_keeper(config, send=args.send)


if __name__ == "__main__":
    sys.exit(main())
