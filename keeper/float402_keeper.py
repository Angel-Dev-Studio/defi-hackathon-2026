"""Run Float402 treasury keeper tasks: Jev-advised velocity brakes, expired reservations, due receivables, and cash band."""

from decimal import Decimal, ROUND_DOWN
import json
import os
from pathlib import Path
import re
import sys

try:
    import jev_keeper
except ImportError:  # pragma: no cover
    from keeper import jev_keeper


NEAR_LIMIT_BPS = 8_000
SPIKE_MIN_BPS = 2_000
SPIKE_RECENT_BPS = 8_000  # K-05b: hourly-bucket drain must be >= 80% of the daily-bucket drain (a fresh burst)
ADVICE_MIN_BPS = 7_000
DEFAULT_SWEEP_BUFFER_BPS = 1_000
# K-07: the public Fuji RPC caps eth_getLogs at 100 blocks (-32602 "block range too large", measured 5 Dec);
# cast --query-size N asks for inclusive N-block ranges (measured: 0-99, 100-199, ...), so 100 fits the cap.
DEFAULT_LOG_CHUNK = 100
DEFAULT_LOG_TIMEOUT = 600  # seconds for the whole chunked scan (one request per 100 blocks since FLOAT402_FROM_BLOCK)
BPS = 10_000
MIN_VAULT_COVERAGE_BPS = 11_000  # IFloat402Collateral.MIN_VAULT_COVERAGE_BPS (K-02): vault-held collateral must be 110% covered

VELOCITY_CHOICES = ("Normal", "Brake")
RECEIVABLE_CREATED_TOPIC = jev_keeper.summary_hash("ReceivableCreated(uint256,address,address,uint256,uint64)")
RECEIVABLE_SETTLED_TOPIC = jev_keeper.summary_hash("ReceivableSettled(uint256,address,uint256)")
AGENT_SET_TOPIC = jev_keeper.summary_hash("AgentSet(address,uint128,uint128,uint128,uint256)")
AGENT_BRAKED_TOPIC = jev_keeper.summary_hash("AgentBraked(address,uint8,address,uint256)")
# F-27: treasury v3 session reservations (IFloat402Reservation)
RESERVED_TOPIC = jev_keeper.summary_hash("Reserved(address,address,uint256,uint64,uint256,bool)")

# IFloat402Treasury.BrakeCause (append-only; K-06 added ControlPlane = 4: a tighten-only freeze ordered from the L1).
BRAKE_CAUSES = {
    0: "none",
    1: "velocity rule",
    2: "sentinel",
    3: "owner",
    4: "frozen by the L1 control plane",
}


def brake_cause_text(cause):
    """Human text for a BrakeCause value; unknown values are named, never hidden (the enum is append-only)."""
    if isinstance(cause, int) and not isinstance(cause, bool) and cause in BRAKE_CAUSES:
        return BRAKE_CAUSES[cause]
    return f"unknown cause {cause}"


def _covered(encumbered, cash, vault_value):
    """The treasury's coverage rule (K-02), integer math: CV == 0 or V * 10_000 >= CV * 11_000."""
    cv = max(0, encumbered - cash)
    return cv == 0 or vault_value * BPS >= cv * MIN_VAULT_COVERAGE_BPS


def safe_sweep_cap(encumbered, cash, vault_value):
    """Largest sweep s (0 <= s <= cash) that leaves the coverage rule intact; 0 if the rule is already broken.

    After a sweep of s: C' = C - s, V' = V + s (1:1 deposit estimate), CV' = max(0, E - C').
    With D = C - E: s <= D keeps CV' == 0; beyond that V' * 10_000 >= (s - D) * 11_000 gives
    s <= floor((10_000 * V + 11_000 * D) / 1_000), the same inclusive comparison and floor direction as the contract.
    """
    if not _covered(encumbered, cash, vault_value):
        return 0
    d = cash - encumbered
    bound = (BPS * vault_value + MIN_VAULT_COVERAGE_BPS * d) // (MIN_VAULT_COVERAGE_BPS - BPS)
    return max(0, min(cash, max(d, bound)))


def float_plan(cash, target, withdrawable, buffer_bps=DEFAULT_SWEEP_BUFFER_BPS, encumbered=0, vault_assets=0):
    if cash < target:
        assets = min(target - cash, withdrawable)
        return {"kind": "refill", "assets": assets} if assets > 0 else None
    if (cash - target) * 10_000 > target * buffer_bps:
        wanted = cash - target
        assets = min(wanted, safe_sweep_cap(encumbered, cash, vault_assets))
        if assets > 0:
            return {"kind": "sweep", "assets": assets}
        return {
            "kind": "sweep_skipped",
            "assets": 0,
            "wanted": wanted,
            "reason": "collateral buffer: a sweep would push the vault-held collateral under 110% coverage",
        }
    return None


def due_receivables(created, settled, now):
    settled_ids = {item["id"] for item in settled}
    due_by_id = {}
    for item in created:
        rid = item["id"]
        due_at = item["dueAt"]
        if rid not in settled_ids and due_at <= now and rid not in due_by_id:
            due_by_id[rid] = due_at
    return [rid for rid, _ in sorted(due_by_id.items(), key=lambda pair: (pair[1], pair[0]))]


def expired_holds(holds, now):
    """F-27: holds with a remainder whose expiry has passed (anyone may release them), oldest expiry first.

    A hold is live while block.timestamp <= expiry (IFloat402Reservation); an expired remainder still counts in
    reservedTotal (and reservedPayNow): it keeps money out of freeAssets and, for a pay-now vendor, cash out of the sweep
    until someone calls release(agent, vendor).
    """
    due = [h for h in holds if h["amount"] > 0 and now > h["expiry"]]
    return sorted(due, key=lambda h: (h["expiry"], h["agent"], h["vendor"]))


def velocity_check(stats, now):
    """Token-bucket rule (K-05b), one reading, no keeper state, no clock: used = limit - available."""
    daily_limit = stats["dailyLimit"]
    hourly_limit = stats["hourlyLimit"]
    if daily_limit <= 0 or hourly_limit <= 0:
        return None
    used_hour = max(0, hourly_limit - stats["hourlyAvailable"])
    used_day = max(0, daily_limit - stats["dailyAvailable"])
    if used_hour * BPS >= hourly_limit * NEAR_LIMIT_BPS:
        return "near_limit"
    if used_hour * BPS >= hourly_limit * SPIKE_MIN_BPS and used_hour * BPS >= used_day * SPIKE_RECENT_BPS:
        return "spike"
    return None


def plan_brakes(stats_by_agent, now, advisor):
    if advisor is None:
        return []
    planned = []
    for agent, agent_stats in stats_by_agent.items():
        if agent_stats.get("brakeCause", 0) != 0:
            continue
        reason = velocity_check(agent_stats, now)
        if reason is None:
            continue
        if advisor(agent, agent_stats, reason) is True:
            planned.append({"kind": "brake", "agent": agent, "reason": reason})
    return planned


def build_velocity_request(agent, stats, reason):
    return {
        "state": json.dumps(
            {"agent": agent, "reason": reason, "stats": stats},
            sort_keys=True,
            ensure_ascii=False,
        ),
        "questions": {
            "velocity": {
                "type": "choice",
                "instructions": (
                    "An on-chain velocity rule fired for this Float402 agent. "
                    "Assess whether spending is expected bursty traffic or runaway/compromised behaviour. "
                    "Choose Normal or Brake with a confidence from 0 to 1."
                ),
                "criteria": {
                    "Normal": "Keep the agent active; the on-chain hourly spend gate remains the hard cap.",
                    "Brake": "Pull the sentinel brake immediately so the owner reviews the agent.",
                },
            }
        },
    }


def _evaluate_choice(choice, confidence):
    if not isinstance(choice, str) or choice not in VELOCITY_CHOICES:
        return None
    if isinstance(confidence, bool) or not isinstance(confidence, (int, float, Decimal)):
        return None
    try:
        dec = Decimal(str(confidence))
    except ArithmeticError:
        return None
    if not dec.is_finite() or not 0 <= dec <= 1:
        return None
    bps = int(dec.quantize(Decimal("0.0001"), rounding=ROUND_DOWN) * 10_000)
    return choice == "Brake" and bps >= ADVICE_MIN_BPS


def make_advisor(config, run=jev_keeper.run_command, post=jev_keeper.http_post):
    def advisor(agent, stats, reason):
        key = config.get("BOUNDLESS_API_KEY")
        if key:
            model = config.get("BOUNDLESS_MODEL")
            if not isinstance(model, str) or not model.strip():
                return None
            secrets = (
                key,
                os.environ.get("BOUNDLESS_API_KEY"),
                config.get("PRIVATE_KEY"),
                config.get("TYPESAFE_API_KEY"),
            )
            if jev_keeper.redact(model, secrets) != model:
                return None
            request = build_velocity_request(agent, stats, reason)
            user_content = json.dumps(
                {
                    "state": json.loads(request["state"]),
                    "velocity": request["questions"]["velocity"],
                },
                ensure_ascii=False,
            )
            if jev_keeper.redact(user_content, secrets) != user_content:
                return None
            base = config.get("BOUNDLESS_BASE_URL") or jev_keeper.BOUNDLESS_DEFAULT_BASE_URL
            headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
            body = {
                "model": model,
                "temperature": 0,
                "response_format": {"type": "json_object"},
                "messages": [
                    {
                        "role": "system",
                        "content": (
                            "You are Jev, a conservative velocity advisor for a Float402 treasury. "
                            'Answer only with JSON containing "choice" ("Normal" or "Brake") '
                            'and "confidence" (a number from 0 to 1).'
                        ),
                    },
                    {"role": "user", "content": user_content},
                ],
            }
            try:
                result = post(base.rstrip("/") + "/chat/completions", headers, body, 25)
                if not isinstance(result, dict):
                    return None
                content = result["choices"][0]["message"]["content"]
                if not isinstance(content, str):
                    return None
                content = content.strip()
                fence = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", content, re.IGNORECASE | re.DOTALL)
                parsed = json.loads(fence.group(1) if fence else content, parse_float=Decimal)
                if not isinstance(parsed, dict):
                    return None
                return _evaluate_choice(parsed.get("choice"), parsed.get("confidence"))
            except (OSError, RuntimeError, KeyError, IndexError, TypeError, ValueError, ArithmeticError, RecursionError):
                return None

        if config.get("JEV_PY"):
            request = build_velocity_request(agent, stats, reason)
            try:
                response = jev_keeper.ask_jev(config, request, run)
                if not isinstance(response, dict) or response.get("ok") is not True:
                    return None
                if response.get("source") != "jev":
                    return None
                answers = response.get("answers")
                vel = answers.get("velocity") if isinstance(answers, dict) else None
                if not isinstance(vel, dict):
                    return None
                return _evaluate_choice(vel.get("choice"), vel.get("confidence"))
            except (OSError, RuntimeError, KeyError, IndexError, TypeError, ValueError, ArithmeticError, RecursionError):
                return None

        return None

    return advisor


def _topic_uint(topic):
    if not isinstance(topic, str) or not re.fullmatch(r"0x[0-9a-fA-F]{64}", topic):
        raise ValueError("Geçersiz log topic uint256 verisi.")
    return int(topic[2:], 16)


def _topic_address(topic):
    if not isinstance(topic, str) or not re.fullmatch(r"0x0{24}[0-9a-fA-F]{40}", topic):
        raise ValueError("Geçersiz log topic adres verisi.")
    return "0x" + topic[-40:].lower()


def _data_words(data, count):
    if not isinstance(data, str) or not re.fullmatch(rf"0x[0-9a-fA-F]{{{64 * count}}}", data):
        raise ValueError("Geçersiz log data ABI verisi.")
    return [int(data[2 + 64 * i : 2 + 64 * (i + 1)], 16) for i in range(count)]


def decode_log(log):
    if not isinstance(log, dict) or log.get("removed") is True:
        return None
    topics = log.get("topics")
    if not isinstance(topics, list) or not topics or not isinstance(topics[0], str):
        return None
    topic0 = topics[0].lower()

    if topic0 == RECEIVABLE_CREATED_TOPIC:
        if len(topics) != 4:
            raise ValueError("ReceivableCreated topic sayısı geçersiz.")
        amount, due_at = _data_words(log.get("data"), 2)
        return {
            "event": "ReceivableCreated",
            "id": _topic_uint(topics[1]),
            "agent": _topic_address(topics[2]),
            "vendor": _topic_address(topics[3]),
            "amount": amount,
            "dueAt": due_at,
        }

    if topic0 == RECEIVABLE_SETTLED_TOPIC:
        if len(topics) != 3:
            raise ValueError("ReceivableSettled topic sayısı geçersiz.")
        (paid,) = _data_words(log.get("data"), 1)
        return {
            "event": "ReceivableSettled",
            "id": _topic_uint(topics[1]),
            "holder": _topic_address(topics[2]),
            "paid": paid,
        }

    if topic0 == AGENT_SET_TOPIC:
        if len(topics) != 2:
            raise ValueError("AgentSet topic sayısı geçersiz.")
        daily_limit, hourly_limit, per_receipt_max, agent_id = _data_words(log.get("data"), 4)
        return {
            "event": "AgentSet",
            "agent": _topic_address(topics[1]),
            "dailyLimit": daily_limit,
            "hourlyLimit": hourly_limit,
            "perReceiptMax": per_receipt_max,
            "agentId": agent_id,
        }

    if topic0 == RESERVED_TOPIC:
        if len(topics) != 3:
            raise ValueError("Reserved topic sayısı geçersiz.")
        amount, expiry, nonce, pay_now = _data_words(log.get("data"), 4)
        return {
            "event": "Reserved",
            "agent": _topic_address(topics[1]),
            "vendor": _topic_address(topics[2]),
            "amount": amount,
            "expiry": expiry,
            "nonce": nonce,
            "payNow": pay_now == 1,
        }

    if topic0 == AGENT_BRAKED_TOPIC:
        if len(topics) != 3:
            raise ValueError("AgentBraked topic sayısı geçersiz.")
        cause, attempted = _data_words(log.get("data"), 2)
        return {
            "event": "AgentBraked",
            "agent": _topic_address(topics[1]),
            "by": _topic_address(topics[2]),
            "cause": cause,
            "causeText": brake_cause_text(cause),
            "attempted": attempted,
        }

    return None


def _encode_calldata(signature, *addresses):
    selector = jev_keeper.summary_hash(signature)[:10]
    encoded_args = []
    for address in addresses:
        if not jev_keeper.ADDRESS.fullmatch(address):
            raise ValueError("Çağrı argümanı geçerli bir adres değil.")
        encoded_args.append(address[2:].lower().rjust(64, "0"))
    return selector + "".join(encoded_args)


class CastChain:
    def __init__(self, config, run=jev_keeper.run_command):
        rpc_url = config.get("RPC_URL", "")
        if not isinstance(rpc_url, str) or not rpc_url.strip():
            raise ValueError("RPC_URL gerekli.")
        treasury = jev_keeper.contract_address(config, "FLOAT402_TREASURY")
        from_block = str(config.get("FLOAT402_FROM_BLOCK", "")).strip()
        if not re.fullmatch(r"\d+", from_block):
            raise ValueError("FLOAT402_FROM_BLOCK için geçerli bir blok numarası gerekli.")
        chunk_raw = str(config.get("FLOAT402_LOG_CHUNK", DEFAULT_LOG_CHUNK)).strip()
        if not re.fullmatch(r"[1-9]\d*", chunk_raw):
            raise ValueError("FLOAT402_LOG_CHUNK pozitif tam sayı olmalı.")
        timeout_raw = str(config.get("FLOAT402_LOG_TIMEOUT", DEFAULT_LOG_TIMEOUT)).strip()
        if not re.fullmatch(r"[1-9]\d*", timeout_raw):
            raise ValueError("FLOAT402_LOG_TIMEOUT pozitif tam sayı (saniye) olmalı.")

        self.config = config
        self.run = run
        self.rpc_url = rpc_url
        self.treasury = treasury
        self.from_block = from_block
        self.log_chunk = int(chunk_raw)
        self.log_timeout = int(timeout_raw)
        self._decoded_logs = None

    def _call_words(self, to, signature, count, *addresses):
        data = _encode_calldata(signature, *addresses)
        raw = self.run(
            ["cast", "call", to, "--data", data, "--rpc-url=" + self.rpc_url],
            timeout=30,
        ).strip()
        return _data_words(raw, count)

    def _call_address(self, to, signature, *addresses):
        data = _encode_calldata(signature, *addresses)
        raw = self.run(
            ["cast", "call", to, "--data", data, "--rpc-url=" + self.rpc_url],
            timeout=30,
        ).strip()
        address = _topic_address(raw)
        if int(address, 16) == 0:
            raise ValueError(f"{signature} sıfır adres döndürdü.")
        return address

    def _logs(self):
        if self._decoded_logs is None:
            raw = self.run(
                [
                    "cast",
                    "logs",
                    "--json",
                    "--address",
                    self.treasury,
                    "--from-block",
                    self.from_block,
                    "--to-block",
                    "latest",
                    "--query-size",
                    str(self.log_chunk),
                    "--rpc-url=" + self.rpc_url,
                ],
                timeout=self.log_timeout,
            )
            entries = json.loads(raw)
            if not isinstance(entries, list):
                raise ValueError("cast logs çıktısı JSON dizisi değil.")
            decoded = []
            for entry in entries:
                parsed = decode_log(entry)
                if parsed is not None:
                    decoded.append(parsed)
            self._decoded_logs = decoded
        return self._decoded_logs

    def block_time(self):
        raw = self.run(
            ["cast", "block", "latest", "--field", "timestamp", "--rpc-url=" + self.rpc_url],
            timeout=30,
        ).strip()
        if re.fullmatch(r"0x[0-9a-fA-F]+", raw):
            return int(raw, 16)
        if re.fullmatch(r"\d+", raw):
            return int(raw, 10)
        raise ValueError("cast block timestamp yanıtı geçersiz.")

    def float_balance(self):
        return self._call_words(self.treasury, "floatBalance()", 1)[0]

    def float_target(self):
        return self._call_words(self.treasury, "floatTarget()", 1)[0]

    def encumbered(self):
        return self._call_words(self.treasury, "encumbered()", 1)[0]

    def vault_assets(self):
        return self._call_words(self.treasury, "vaultAssets()", 1)[0]

    def rebalance_needed(self):
        return self._call_words(self.treasury, "rebalanceNeeded()", 1)[0]

    def vault_withdrawable(self):
        vault = self._call_address(self.treasury, "vault()")
        return self._call_words(vault, "maxWithdraw(address)", 1, self.treasury)[0]

    def agents(self):
        seen = set()
        ordered = []
        for item in self._logs():
            if item["event"] == "AgentSet":
                agent = item["agent"]
                if agent not in seen:
                    seen.add(agent)
                    ordered.append(agent)
        return ordered

    def agent_stats(self, agent):
        daily_limit, hourly_limit, _per_receipt_max, _agent_id = self._call_words(
            self.treasury, "agentConfig(address)", 4, agent
        )
        hourly_available = self._call_words(self.treasury, "hourlyAvailable(address)", 1, agent)[0]
        daily_available = self._call_words(self.treasury, "dailyAvailable(address)", 1, agent)[0]
        brake_cause = self._call_words(self.treasury, "brakeCause(address)", 1, agent)[0]
        return {
            "dailyLimit": daily_limit,
            "hourlyLimit": hourly_limit,
            "hourlyAvailable": hourly_available,
            "dailyAvailable": daily_available,
            "brakeCause": brake_cause,
        }

    def receivable_events(self):
        created = []
        settled = []
        for item in self._logs():
            if item["event"] == "ReceivableCreated":
                created.append(
                    {
                        "id": item["id"],
                        "agent": item["agent"],
                        "vendor": item["vendor"],
                        "amount": item["amount"],
                        "dueAt": item["dueAt"],
                    }
                )
            elif item["event"] == "ReceivableSettled":
                settled.append(
                    {
                        "id": item["id"],
                        "holder": item["holder"],
                        "paid": item["paid"],
                    }
                )
        return created, settled

    def reserved_totals(self):
        """F-27: (reservedTotal, reservedPayNow) of the treasury (v3); (0, 0) on a v1/v2 treasury without reservations."""
        try:
            total = self._call_words(self.treasury, "reservedTotal()", 1)[0]
        except (RuntimeError, ValueError):
            return 0, 0  # the call reverts on a treasury without the F-23 reservation interface
        pay_now = self._call_words(self.treasury, "reservedPayNow()", 1)[0]
        return total, pay_now

    def holds(self):
        """F-27: the current hold of every (agent, vendor) pair that ever reserved (from Reserved logs)."""
        seen = []
        for item in self._logs():
            if item["event"] == "Reserved":
                pair = (item["agent"], item["vendor"])
                if pair not in seen:
                    seen.append(pair)
        out = []
        for agent, vendor in seen:
            amount, expiry, pay_now = self._call_words(
                self.treasury, "reservation(address,address)", 3, agent, vendor
            )
            out.append({"agent": agent, "vendor": vendor, "amount": amount, "expiry": expiry, "payNow": pay_now == 1})
        return out

    def release(self, agent, vendor):
        return jev_keeper.send_transaction(
            self.config, self.treasury, "release(address,address)", [agent, vendor], self.run
        )

    def settle(self, receivable_id):
        return jev_keeper.send_transaction(
            self.config, self.treasury, "settle(uint256)", [str(receivable_id)], self.run
        )

    def refill(self, assets):
        return jev_keeper.send_transaction(
            self.config, self.treasury, "refill(uint256)", [str(assets)], self.run
        )

    def sweep(self, assets):
        return jev_keeper.send_transaction(
            self.config, self.treasury, "sweep(uint256)", [str(assets)], self.run
        )

    def rebalance(self):
        return jev_keeper.send_transaction(self.config, self.treasury, "rebalance()", [], self.run)

    def brake(self, agent):
        return jev_keeper.send_transaction(
            self.config, self.treasury, "brake(address)", [agent], self.run
        )


def run_float402(chain, *, send=False, advisor=None, buffer_bps=DEFAULT_SWEEP_BUFFER_BPS):
    mode = "Gönderim" if send else "Kuru koşu"
    actions = []
    now = chain.block_time()

    stats_by_agent = {agent: chain.agent_stats(agent) for agent in chain.agents()} if advisor is not None else {}
    for agent, agent_stats in stats_by_agent.items():
        cause = agent_stats.get("brakeCause", 0)
        if cause != 0:
            print(f"{mode} already braked {agent}: {brake_cause_text(cause)}")
    for item in plan_brakes(stats_by_agent, now, advisor):
        agent = item["agent"]
        reason = item["reason"]
        print(f"{mode} brake {agent} {reason}")
        if not send:
            actions.append({"kind": "brake", "agent": agent, "reason": reason, "status": "planned"})
            continue
        try:
            tx = chain.brake(agent)
            actions.append({"kind": "brake", "agent": agent, "reason": reason, "status": "sent", "tx": tx})
        except (OSError, ValueError, RuntimeError) as exc:
            actions.append({"kind": "brake", "agent": agent, "reason": reason, "status": "failed", "error": str(exc)})

    # F-27: release expired holds first (anyone may, after expiry): it frees reservedTotal before rebalance and sweep.
    # A chain object without reservations (treasury v1/v2) has no holds().
    planned_release, planned_release_pay_now = 0, 0
    for hold in expired_holds(chain.holds() if hasattr(chain, "holds") else [], now):
        agent, vendor, amount = hold["agent"], hold["vendor"], hold["amount"]
        print(f"{mode} release {agent} {vendor} {amount}")
        item = {"kind": "release", "agent": agent, "vendor": vendor, "assets": amount}
        if not send:
            actions.append({**item, "status": "planned"})
            planned_release += amount
            planned_release_pay_now += amount if hold.get("payNow") else 0
            continue
        try:
            tx = chain.release(agent, vendor)
            actions.append({**item, "status": "sent", "tx": tx})
        except (OSError, ValueError, RuntimeError) as exc:
            actions.append({**item, "status": "failed", "error": str(exc)})

    needed = chain.rebalance_needed()
    pulled_estimate = 0
    if needed > 0:
        print(f"{mode} rebalance {needed}")
        if not send:
            actions.append({"kind": "rebalance", "assets": needed, "status": "planned"})
            pulled_estimate = min(needed, chain.vault_withdrawable())
        else:
            try:
                tx = chain.rebalance()
                actions.append({"kind": "rebalance", "assets": needed, "status": "sent", "tx": tx})
            except (OSError, ValueError, RuntimeError) as exc:
                actions.append({"kind": "rebalance", "assets": needed, "status": "failed", "error": str(exc)})

    created, settled = chain.receivable_events()
    for rid in due_receivables(created, settled, now):
        print(f"{mode} settle {rid}")
        if not send:
            actions.append({"kind": "settle", "id": rid, "status": "planned"})
            continue
        try:
            tx = chain.settle(rid)
            actions.append({"kind": "settle", "id": rid, "status": "sent", "tx": tx})
        except (OSError, ValueError, RuntimeError) as exc:
            actions.append({"kind": "settle", "id": rid, "status": "failed", "error": str(exc)})

    cash = chain.float_balance()
    vault_value = chain.vault_assets()
    # F-27: holds count like receivables in the coverage rule (E = encumbered + reservedTotal) and the treasury keeps
    # max(floatTarget, reservedPayNow) in cash on a sweep
    reserved_total, reserved_pay_now = chain.reserved_totals() if hasattr(chain, "reserved_totals") else (0, 0)
    if not send:  # nothing was really moved: apply the planned rebalance and releases to the numbers
        cash += pulled_estimate
        vault_value -= pulled_estimate
        reserved_total = max(0, reserved_total - planned_release)
        reserved_pay_now = max(0, reserved_pay_now - planned_release_pay_now)
    cash_op = float_plan(
        cash,
        max(chain.float_target(), reserved_pay_now),
        chain.vault_withdrawable(),
        buffer_bps=buffer_bps,
        encumbered=chain.encumbered() + reserved_total,
        vault_assets=vault_value,
    )
    if cash_op is not None:
        kind = cash_op["kind"]
        assets = cash_op["assets"]
        if kind == "sweep_skipped":
            print(f"{mode} sweep skipped (wanted {cash_op['wanted']}): {cash_op['reason']}")
            actions.append(
                {
                    "kind": kind,
                    "assets": 0,
                    "wanted": cash_op["wanted"],
                    "reason": cash_op["reason"],
                    "status": "skipped",
                }
            )
            return actions
        print(f"{mode} {kind} {assets}")
        if not send:
            actions.append({"kind": kind, "assets": assets, "status": "planned"})
        else:
            try:
                tx = getattr(chain, kind)(assets)
                actions.append({"kind": kind, "assets": assets, "status": "sent", "tx": tx})
            except (OSError, ValueError, RuntimeError) as exc:
                actions.append({"kind": kind, "assets": assets, "status": "failed", "error": str(exc)})

    return actions


def main(argv=None):
    parser = jev_keeper.KeeperParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--send", action="store_true", help="Planlanan zincir işlemlerini gönder.")
    args = parser.parse_args(argv)

    try:
        config = jev_keeper.load_env(Path(".env"))
    except (OSError, ValueError) as exc:
        print(jev_keeper.redact(exc, ()), file=sys.stderr)
        return 1

    secrets = (
        config.get("PRIVATE_KEY"),
        os.environ.get("PRIVATE_KEY"),
        config.get("RPC_URL"),
        os.environ.get("RPC_URL"),
        config.get("BOUNDLESS_API_KEY"),
        os.environ.get("BOUNDLESS_API_KEY"),
        config.get("TYPESAFE_API_KEY"),
        os.environ.get("TYPESAFE_API_KEY"),
    )

    def error(message):
        print(jev_keeper.redact(message, secrets)[:2000], file=sys.stderr)

    try:
        if args.send and not re.fullmatch(r"(?:0x)?[0-9a-fA-F]{64}", config.get("PRIVATE_KEY", "")):
            raise ValueError("--send için .env dosyasında PRIVATE_KEY gerekli.")
        buffer_raw = str(config.get("FLOAT402_SWEEP_BUFFER_BPS", DEFAULT_SWEEP_BUFFER_BPS)).strip()
        if not re.fullmatch(r"\d+", buffer_raw):
            raise ValueError("FLOAT402_SWEEP_BUFFER_BPS negatif olmayan tam sayı olmalı.")
        buffer_bps = int(buffer_raw)
        chain = CastChain(config)
        actions = run_float402(chain, send=args.send, advisor=make_advisor(config), buffer_bps=buffer_bps)
    except (OSError, ValueError, RuntimeError) as exc:
        error(exc)
        return 1

    failed = False
    for action in actions:
        if action.get("status") == "failed":
            failed = True
            target = action.get("agent", action.get("id", action.get("assets")))
            if action["kind"] == "release":
                target = f"{action['agent']} {action['vendor']}"
            error(f"{action['kind']} {target}: {action.get('error', '')}")
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
