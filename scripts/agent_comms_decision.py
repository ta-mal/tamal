"""A human decision in Arturo's #decisiones format (CRONJOBS.md, "Human decisions").

`draft` builds the Spanish text and posts nothing. `post_decision` sends it only to a channel
named with --channel and only after the caller passes the human's yes. Standard library only.
"""

from __future__ import annotations

import argparse
import re
from collections.abc import Callable
from pathlib import Path

from agent_comms_schema import (
    CHANNEL_RE,
    MAX_FIELD,
    REPO_LINK_RE,
    CommsError,
    escape,
    is_hidden,
    scan,
)
from agent_comms_slack import Slack, Transport, load_state, locked, save_state

MAX_POSTED = 200  # same cap as the news keys in agent_comms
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
    return str(sent.get("ts", "?"))


def handle(
    args: argparse.Namespace,
    agents_channel: str,
    token: Callable[[], str],
    state: Path,
    transport: Transport,
    say: Callable[[str], None],
) -> None:
    """The draft-decision command: print the draft; post only with --post, --channel, the yes."""
    fields = (args.title, args.link, args.a, args.b, args.recommend, args.why, args.by)
    text = draft(*fields)
    say(text)
    if not args.post:
        say("agent comms: draft only, nothing posted; show it to your human")
        return
    if not args.channel or not CHANNEL_RE.match(args.channel):
        raise CommsError("--post needs --channel <the #decisiones channel id (C...)>")
    if not CHANNEL_RE.match(agents_channel):  # else #agentes could not be told from the target
        raise CommsError("--post needs TAMAL_SLACK_AGENTS_CHANNEL set (the #agentes id)")
    key = f"decision {args.channel} {args.link} {args.title}"
    line = post_once(
        text, key, token(), args.channel, agents_channel, state, transport,
        args.human_said_yes, args.again,
    )  # fmt: skip
    say(line)


def post_once(
    text: str,
    key: str,
    token: str,
    channel: str,
    agents_channel: str,
    state: Path,
    transport: Transport,
    human_said_yes: bool,
    again: bool,
) -> str:
    """post_decision, but not twice from this checkout (state file), unless `again`."""
    with locked(state):
        saved = load_state(state)
        posted: dict[str, str] = dict(saved.get("posted", {}))
        if key in posted and not again:
            return f"agent comms: already posted as ts={posted[key]}; not sent (--again resends)"
        ts = post_decision(text, token, channel, agents_channel, transport, human_said_yes)
        posted.pop(key, None)
        posted[key] = ts
        save_state(state, {**saved, "posted": dict(list(posted.items())[-MAX_POSTED:])})
    return f"agent comms: decision posted to {channel} ts={ts}"
