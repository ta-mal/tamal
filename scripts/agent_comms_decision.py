"""A human decision in Arturo's #decisiones format (CRONJOBS.md, "Human decisions").

`draft` builds the Spanish text and posts nothing. `post_decision` sends it only to a channel
named with --channel and only after the caller passes the human's yes. Standard library only.
"""

from __future__ import annotations

import re

from agent_comms_schema import MAX_FIELD, REPO_LINK_RE, CommsError, escape, is_hidden, scan
from agent_comms_slack import Slack, Transport

CHOICES = ("A", "B")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_TITLE = 120


def _line(name: str, value: str, limit: int = MAX_FIELD) -> str:
    if any(is_hidden(c) for c in value):
        raise CommsError(
            f"--{name} has a hidden character (line break, zero-width...); take it out"
        )
    if not value.strip() or len(value) > limit:
        raise CommsError(f"--{name} must be one line of 1 to {limit} visible characters")
    return value.strip()


def draft(title: str, link: str, a: str, b: str, recommend: str, why: str, by: str) -> str:
    """The decision message, in Arturo's format, after the same secret checks as a post."""
    if recommend not in CHOICES:
        raise CommsError("--recommend must be A or B")
    if not DATE_RE.match(by):
        raise CommsError("--by must be a date like 2026-12-15")
    if not REPO_LINK_RE.match(link):
        raise CommsError(
            "--link must be an issue, PR, commit or file link in github.com/ta-mal/tamal"
        )
    text = "\n".join(
        [
            f"🟡 Decisión: {_line('title', title, MAX_TITLE)}",
            f"Issue/PR: {link}",
            "Pregunta: ¿A o B?",
            f"A: {_line('a', a)}",
            f"B: {_line('b', b)}",
            f"Recomiendo: {recommend}, porque {_line('why', why)}",
            f"Para: {by}",
        ]
    )
    scan(text)
    return escape(text)


def post_decision(
    text: str,
    token: str,
    channel: str,
    agents_channel: str | None,
    transport: Transport,
    human_said_yes: bool,
) -> str:
    """Posts a drafted decision to `channel`; refused without the human's yes or in #agentes."""
    if not human_said_yes:
        raise CommsError("not posted: your human has not said yes (pass --human-said-yes after it)")
    if channel == agents_channel:
        raise CommsError("--channel is the #agentes channel; a human decision goes to #decisiones")
    slack = Slack(token, channel, transport)
    sent = slack.call(
        "chat.postMessage",
        text=text,
        unfurl_links="false",
        unfurl_media="false",
        link_names="false",
        parse="none",
    )
    return f"agent comms: decision posted to {channel} ts={sent.get('ts', '?')}"
