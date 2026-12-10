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


def ts(offset_s: int) -> str:
    """A Slack ts `offset_s` seconds before NOW."""
    return f"{int(NOW) - offset_s}.000100"


def env(**extra: str) -> dict[str, str]:
    base = {
        "TAMAL_SLACK_BOT_TOKEN": TOKEN,
        "TAMAL_SLACK_DECISIONS_CHANNEL": CHANNEL,
        "TAMAL_AGENT_SIDE": "ermo",
        "USER": "dev",
    }
    base.update(extra)
    return base


def header(kind: str, side: str, affects: str = "both") -> str:
    return f"[{kind}] TM-1 · from: {side}-agents · affects: {affects}"


class FakeSlack:
    """Answers history from `history`, replies from `replies[parent ts]`; records calls."""

    def __init__(
        self,
        history: list[dict[str, Any]] | None = None,
        replies: dict[str, list[dict[str, Any]]] | None = None,
        error: str | None = None,
    ) -> None:
        self.history = history or []
        self.replies = replies or {}
        self.error = error
        self.calls: list[tuple[str, dict[str, str]]] = []
        self.tokens: list[str] = []

    def __call__(self, method: str, params: Mapping[str, str], token: str) -> dict[str, Any]:
        self.calls.append((method, dict(params)))
        self.tokens.append(token)
        if self.error:
            return {"ok": False, "error": self.error}
        if method == "conversations.history":
            oldest = float(params["oldest"])
            return {"ok": True, "messages": [m for m in self.history if float(m["ts"]) > oldest]}
        if method == "conversations.replies":
            parent = params["ts"]
            oldest = float(params["oldest"])
            kept = [m for m in self.replies.get(parent, []) if float(m["ts"]) > oldest]
            return {"ok": True, "messages": [{"ts": parent, "text": "parent"}, *kept]}
        if method == "chat.postMessage":
            return {"ok": True, "ts": ts(0)}
        return {"ok": True}

    def methods(self) -> list[str]:
        return [method for method, _ in self.calls]


def run(
    argv: list[str],
    fake: FakeSlack | None = None,
    environ: dict[str, str] | None = None,
    keychain: str | None = None,
) -> tuple[int, str]:
    out = io.StringIO()
    code = agent_comms.main(
        argv,
        env=env() if environ is None else environ,
        transport=fake or FakeSlack(),
        keychain=lambda _user: keychain,
        now=lambda: NOW,
        out=out,
    )
    return code, out.getvalue()
