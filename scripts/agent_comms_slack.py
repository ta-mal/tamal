"""Slack Web API access and the local state file for scripts/agent_comms.py (TM-541).

Standard library only. The token goes in the Authorization header only, never in a URL or body,
and is not re-sent on a redirect.
"""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterator, Mapping
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

from agent_comms_schema import TS_RE, CommsError

METHODS = (
    "auth.test",
    "conversations.history",
    "conversations.replies",
    "chat.postMessage",
    "reactions.add",
)
MAX_PAGES = 10
LOCK_WAIT_S = 10

Transport = Callable[[str, Mapping[str, str], str], dict[str, Any]]


def http_transport(method: str, params: Mapping[str, str], token: str) -> dict[str, Any]:
    """One Slack Web API call: a form POST to slack.com."""
    if method not in METHODS:
        raise CommsError(f"Slack method not allowed: {method}")
    request = urllib.request.Request(
        f"https://slack.com/api/{method}",
        data=urllib.parse.urlencode(dict(params)).encode(),
        method="POST",
    )
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=20) as resp:
            body = json.load(resp)
            date = resp.headers.get("Date") if getattr(resp, "headers", None) else None
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            wait = exc.headers.get("Retry-After", "?")
            raise CommsError(f"Slack rate limit on {method}; retry after {wait} s") from None
        raise CommsError(f"Slack {method}: HTTP {exc.code}") from None
    except (OSError, ValueError) as exc:
        raise CommsError(f"Slack {method}: network or reply error ({type(exc).__name__})") from None
    if not isinstance(body, dict):
        raise CommsError(f"Slack {method}: unexpected reply")
    if date:  # Slack's own clock, for the poll's cutoff
        with contextlib.suppress(TypeError, ValueError):
            when = parsedate_to_datetime(date)
            if when.tzinfo is not None:  # "-0000" has no zone: it would read as the Mac's time
                body["_slack_date"] = when.timestamp()
    return body


class Slack:
    def __init__(self, token: str, channel: str, transport: Transport) -> None:
        self._token, self.channel, self._transport = token, channel, transport
        self.clock: float | None = None  # Slack's time at its latest reply, when it said

    def call(self, method: str, **params: str) -> dict[str, Any]:
        if method != "auth.test":
            params = {"channel": self.channel, **params}
        body = self._transport(method, params, self._token)
        date = body.get("_slack_date")
        if isinstance(date, (int, float)):
            self.clock = float(date)
        if not body.get("ok"):
            raise CommsError(f"Slack {method}: {body.get('error', 'unknown error')}")
        return body

    def bot_user(self) -> str:
        """This token's bot member id (auth.test needs no scope)."""
        return str(self.call("auth.test").get("user_id", ""))

    def pages(self, method: str, **params: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        cursor = ""
        for _ in range(MAX_PAGES):
            extra = {"cursor": cursor} if cursor else {}
            body = self.call(method, limit="200", **params, **extra)
            out.extend(m for m in body.get("messages", []) if isinstance(m, dict))
            cursor = str((body.get("response_metadata") or {}).get("next_cursor") or "")
            if not cursor:
                break
        return out


def load_state(path: Path) -> dict[str, Any]:
    """{"last_ts": everything up to here was read, "posted": {news key: ts}}; {} at first."""
    if not path.exists():
        return {}
    try:
        state = json.loads(path.read_text())
        last = state.get("last_ts", "0000000000.000000")
        if not TS_RE.match(last) or not isinstance(state.get("posted", {}), dict):
            raise ValueError(last)
        return dict(state)
    except (OSError, ValueError, AttributeError, TypeError):
        raise CommsError(f"state file unreadable: {path}; delete it to start over") from None


def save_state(path: Path, state: Mapping[str, Any]) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name, suffix=".tmp")
    with os.fdopen(fd, "w") as handle:
        handle.write(json.dumps(state) + "\n")
    os.replace(tmp, path)


@contextlib.contextmanager
def locked(path: Path) -> Iterator[None]:
    """One poll or post at a time per state file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path.with_name(path.name + ".lock"), "a") as handle:
        for _ in range(LOCK_WAIT_S * 10):
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                time.sleep(0.1)
        else:
            raise CommsError(f"another poll or post holds {path.name}.lock; try again later")
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)
