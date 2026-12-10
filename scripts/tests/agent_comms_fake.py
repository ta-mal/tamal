"""A fake Slack Web API for the agent_comms tests: no network, records every call."""

from __future__ import annotations

import io
from collections.abc import Mapping
from typing import Any

import agent_comms

TOKEN = "xoxb-1111-2222-SECRETSECRETSECRET"
CHANNEL = "C0123ABCDEF"
NOW = 1_765_400_000.0  # pinned clock
PR = "https://github.com/ta-mal/tamal/pull/540"
ERMO_BOT, ARTURO_BOT = "UBOTERMO01", "UBOTARTU01"
ERMO, ARTURO = "UHUMERMO01", "UHUMARTU01"


def ts(age_s: int) -> str:
    """A Slack ts `age_s` seconds before NOW."""
    return f"{int(NOW) - age_s}.000100"


def env(**extra: str) -> dict[str, str]:
    base = {
        "TAMAL_SLACK_BOT_TOKEN": TOKEN,
        "TAMAL_SLACK_DECISIONS_CHANNEL": CHANNEL,
        "TAMAL_AGENT_SIDE": "ermo",
        "TAMAL_SLACK_AGENT_BOTS": f"ermo={ERMO_BOT},arturo={ARTURO_BOT}",
        "TAMAL_SLACK_HUMAN_IDS": f"ermo={ERMO},arturo={ARTURO}",
        "USER": "dev",
    }
    base.update(extra)
    return base


def header(kind: str, side: str, affects: str = "both") -> str:
    return f"[{kind}] TM-1 · from: {side}-agents · affects: {affects}"


def within(items: list[dict[str, Any]], params: Mapping[str, str]) -> list[dict[str, Any]]:
    """Slack's bounds: oldest and latest are both exclusive."""
    low, high = float(params["oldest"]), float(params.get("latest", "1e12"))
    return [m for m in items if low < float(m["ts"]) < high]


class FakeSlack:
    """Answers history from `history`, replies from `replies[parent ts]`; records calls."""

    def __init__(
        self,
        history: list[dict[str, Any]] | None = None,
        replies: dict[str, list[dict[str, Any]]] | None = None,
        error: str | None = None,
        bot: str = ERMO_BOT,
        date: float | None = None,
    ) -> None:
        self.date = date  # Slack's own clock, as the HTTP Date header would report it
        self.history = history or []
        self.replies = replies or {}
        self.error = error
        self.bot = bot
        self.calls: list[tuple[str, dict[str, str]]] = []
        self.tokens: list[str] = []

    def __call__(self, method: str, params: Mapping[str, str], token: str) -> dict[str, Any]:
        self.calls.append((method, dict(params)))
        self.tokens.append(token)
        if self.error:
            return {"ok": False, "error": self.error}
        if method == "auth.test":
            reply: dict[str, Any] = {"ok": True, "user_id": self.bot}
            if self.date is not None:
                reply["_slack_date"] = self.date
            return reply
        if method == "conversations.history":
            return {"ok": True, "messages": within(self.history, params)}
        if method == "conversations.replies":
            kept = within(self.replies.get(params["ts"], []), params)
            return {"ok": True, "messages": [{"ts": params["ts"], "text": "parent"}, *kept]}
        if method == "chat.postMessage":
            return {"ok": True, "ts": ts(0)}
        return {"ok": True}

    def methods(self) -> list[str]:
        return [method for method, _ in self.calls if method != "auth.test"]

    def posted(self) -> list[dict[str, str]]:
        return [params for method, params in self.calls if method == "chat.postMessage"]


def run(
    argv: list[str],
    fake: FakeSlack | None = None,
    environ: dict[str, str] | None = None,
    keychain: str | None = None,
    now: float = NOW,
) -> tuple[int, str]:
    out = io.StringIO()
    code = agent_comms.main(
        argv,
        env=env() if environ is None else environ,
        transport=fake or FakeSlack(),
        keychain=lambda _user: keychain,
        now=lambda: now,
        out=out,
    )
    return code, out.getvalue()
