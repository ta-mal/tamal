"""The #agentes message schema (CRONJOBS.md): build a message to post, and show one read.

Used by scripts/agent_comms.py. Standard library only.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

SIDES = ("ermo", "arturo")
TYPES = ("DECISION", "HEADS-UP", "QUESTION", "ANSWER", "BLOCKED", "INCIDENT")
AFFECTS = ("ermo", "arturo", "both", "project")
NEEDS_TO = ("QUESTION", "BLOCKED")
TO_VALUES = ("ermo-agents", "arturo-agents", "@human:ermo", "@human:arturo")
MAX_FIELD = 500
# What a "<<<" or ">>>" in Slack text becomes, so no message can fake the poll's own markers.
MARK_OPEN = chr(0x2039) * 3
MARK_CLOSE = chr(0x203A) * 3
# Unicode categories never shown or posted: controls, format (bidi, zero-width), separators.
HIDDEN = ("Cc", "Cf", "Co", "Cs", "Zl", "Zp")
# Variation selectors (marks, not Cf) can carry text no one sees too.
SELECTORS = ((0xFE00, 0xFE0F), (0xE0100, 0xE01EF))
# Blank-looking characters outside those categories: Hangul fillers, grapheme joiner, blank braille.
BLANKS = frozenset(map(chr, (0x3164, 0x115F, 0x1160, 0xFFA0, 0x034F, 0x2800)))

CHANNEL_RE = re.compile(r"^[CG][A-Z0-9]{6,}$")
TS_RE = re.compile(r"^\d{9,11}\.\d{6}$")
USER_ID_RE = re.compile(r"^[UW][A-Z0-9]{6,}$")
TICKET_RE = re.compile(r"^(TM-\d+|none)$")
REPO_LINK_RE = re.compile(r"^https://github\.com/ta-mal/tamal/(issues|pull|blob|tree|commit)/\S+$")
PR_LINK_RE = re.compile(r"^https://github\.com/ta-mal/tamal/pull/(\d+)\b")
HEADER_RE = re.compile(
    r"^\[(?P<type>[A-Z-]+)\] (?P<ticket>\S+) · from: (?P<side>ermo|arturo)-agents"
    r" · affects: (?P<affects>\S+)(?: · to: (?P<to>\S+))?$"
)
# Dates, times, Slack ts and URLs are taken out before the number checks below.
# The number exemptions below never touch digits that could belong to a phone number: nothing
# digit-like (one or two separators, a "+", a ".") before them, and for lists nothing after.
_BEFORE = r"(?<![\d.+])(?<!\d[\s().-])(?<!\d[\s().-]{2})"
_AFTER = r"(?![\d.]|[\s().-]{1,2}\d)"
NOT_PERSONAL = re.compile(
    r"https://\S+|\d{4}-\d{2}-\d{2}|\d{9,11}\.\d{6}|\b\d{1,2}:\d{2}\b"
    rf"|{_BEFORE}#\d{{1,5}}{_AFTER}"  # issue and PR numbers
    rf"|{_BEFORE}\d{{1,4}}\.\d{{1,3}}(?: \d{{1,4}}\.\d{{1,3}}){{2,}}{_AFTER}"  # decimals
    rf"|{_BEFORE}(?:\d{{3}}(?: \d{{3}}){{3,}}|\d{{4}}(?: \d{{4}}){{3,}}){_AFTER}"  # 534 538 539 540
    rf"|{_BEFORE}(?:\d{{1,10}}\s+(?i:centavos)|\d{{1,9}}\s+(?i:pesos|mxn))\b"  # an amount
)
# Never posted. Each names what it catches; the error never echoes the match.
SECRETS = (
    ("a Slack token", re.compile(r"xox[abeoprs]-|xapp-")),
    ("a GitHub token", re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}|github_pat_")),
    (
        "an API key",
        re.compile(
            r"(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}"
        ),
    ),
    ("a payment key", re.compile(r"\b[sr]k_(live|test)_")),
    ("a Meta token", re.compile(r"\bEAA[A-Za-z0-9]{30,}")),
    ("a private key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY")),
    ("a JWT", re.compile(r"eyJ[A-Za-z0-9_-]{8,}\.eyJ")),
    (
        "a password",
        re.compile(
            r"(?i)(?<![A-Za-z0-9])(?:(?:password|passwd|pwd|secret|api[_-]?key"
            r"|service[_-]?role[_-]?key)[\"']?\s*[=:]|token[\"']?\s*=)\s*[\"']?\S{8,}"
        ),
    ),
    ("an email address", re.compile(r"[\w.+-]+@[\w-]+\.[A-Za-z]{2,}")),
)
PERSONAL = (
    ("a phone number", re.compile(r"(?<![\w.])\+?\(?\d(?:[\s().-]{0,2}\d){9,14}(?!\w)")),
    ("an RFC", re.compile(r"(?i)\b[a-zñ&]{3,4}\d{6}[a-z\d]{3}\b")),
    ("a CURP", re.compile(r"(?i)\b[a-z]{4}\d{6}[hm][a-z]{5}[a-z\d]\d\b")),
)


class CommsError(Exception):
    """A failure to report in one line (exit 1)."""


@dataclass(frozen=True)
class Message:
    type: str
    ticket: str
    affects: str
    what: str
    why: str
    todo: str
    links: Sequence[str]
    to: str | None = None
    thread: str | None = None


def member_ids(raw: str) -> dict[str, str]:
    """Member ids from "ermo=U...,arturo=U..."; bad pairs are dropped."""
    ids: dict[str, str] = {}
    for pair in raw.split(","):
        name, _, uid = pair.strip().partition("=")
        if name in SIDES and USER_ID_RE.match(uid):
            ids[name] = uid
    return ids


def escape(text: str) -> str:
    """Slack's own escaping: no text an agent writes becomes a mention or link markup."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def is_hidden(char: str) -> bool:
    """A character that shows nothing: controls, format, separators, variation selectors."""
    code = ord(char)
    if char in BLANKS:
        return True
    if any(low <= code <= high for low, high in SELECTORS):
        return True
    return unicodedata.category(char) in HIDDEN


def _check(msg: Message, side: str) -> None:
    if msg.type not in TYPES:
        raise CommsError(f"--type must be one of {', '.join(TYPES)}")
    if not TICKET_RE.match(msg.ticket):
        raise CommsError("--ticket must be TM-<issue number> or none")
    if msg.affects not in AFFECTS:
        raise CommsError(f"--affects must be one of {', '.join(AFFECTS)}")
    if msg.type in NEEDS_TO and msg.to not in TO_VALUES:
        raise CommsError(f"{msg.type} needs --to, one of {', '.join(TO_VALUES)}")
    if msg.type not in NEEDS_TO and msg.to is not None:
        raise CommsError(f"--to is only for {' and '.join(NEEDS_TO)}")
    if msg.to == f"{side}-agents":
        raise CommsError("--to names your own side's agents; ask the other side or a human")
    if msg.type == "ANSWER" and msg.thread is None:
        raise CommsError("ANSWER goes in the thread of the question: pass --thread <ts>")
    if msg.thread is not None and not TS_RE.match(msg.thread):
        raise CommsError("--thread must be a Slack ts like 1765400000.123456")
    for name, value in (("what", msg.what), ("why", msg.why), ("todo", msg.todo)):
        if any(is_hidden(c) for c in value):
            raise CommsError(
                f"--{name} must be one line of 1 to {MAX_FIELD} visible characters: it has a"
                " hidden character (line break, zero-width, blank filler or variation selector,"
                " such as the U+FE0F after some emoji); take it out"
            )
        if not value.strip() or len(value) > MAX_FIELD:
            raise CommsError(f"--{name} must be one line of 1 to {MAX_FIELD} visible characters")
    if not all(
        link.startswith("https://")
        and link.isprintable()
        and not any(is_hidden(c) for c in link)
        and " " not in link
        for link in msg.links
    ):
        raise CommsError("--links must be https URLs")
    if not any(REPO_LINK_RE.match(link) for link in msg.links):
        raise CommsError(
            "--links needs at least one issue, PR, commit or file link in github.com/ta-mal/tamal:"
            " nothing is decided only in Slack"
        )


def scan(text: str) -> None:
    """Refuses text with a secret or personal data in it; the error never echoes the match."""
    numbers = NOT_PERSONAL.sub(" ", text)
    for kind, pattern in SECRETS:
        if pattern.search(text):
            raise CommsError(f"the message contains what looks like {kind}; take it out")
    for kind, pattern in PERSONAL:
        if pattern.search(numbers):
            raise CommsError(f"the message contains what looks like {kind}; take it out")


def render(msg: Message, side: str, humans: Mapping[str, str]) -> str:
    """The text to post, after checking the schema. Raises CommsError."""
    _check(msg, side)
    header = f"[{msg.type}] {msg.ticket} · from: {side}-agents · affects: {msg.affects}"
    if msg.to:
        header += f" · to: {msg.to}"
    text = "\n".join(
        [
            header,
            f"What: {msg.what}",
            f"Why: {msg.why}",
            f"You need to: {msg.todo}",
            f"Links: {' '.join(msg.links)}",
        ]
    )
    scan(text)
    text = escape(text)
    human = (msg.to or "").removeprefix("@human:")
    if human in humans:
        text += f"\nPing: <@{humans[human]}>"
    return text


def news_key(msg: Message) -> str | None:
    """What makes two posts the same news, for the duplicate check; None: never deduplicated.

    DECISION and HEADS-UP about the same PRs are the same news whatever the wording, so a sweep
    that posts a merge another post already covered is refused. INCIDENT is its own kind.
    """
    if msg.type not in ("DECISION", "HEADS-UP", "INCIDENT"):
        return None
    kind = "incident" if msg.type == "INCIDENT" else "news"
    prs = sorted({m[1] for link in msg.links if (m := PR_LINK_RE.match(link))})
    about = [f"pr:{n}" for n in prs] or sorted(msg.links)
    return " ".join([kind, msg.thread or "-", *about])


def shown(raw: str, limit: int) -> str:
    """Slack text as printed for an agent: unescaped, nothing hidden, no fake markers, capped."""
    text = raw.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    text = "".join(c for c in text if c in "\n\t" or not is_hidden(c))
    text = text.replace("<<<", MARK_OPEN).replace(">>>", MARK_CLOSE)
    if len(text) > limit:
        text = text[:limit] + " … (cut; read the rest in Slack)"
    return text


def header_of(text: str) -> tuple[str | None, str]:
    """(side, type) claimed by a message's first line; (None, "-") when not in the schema."""
    head = HEADER_RE.match(text.split("\n", 1)[0])
    if head is None:
        return None, "-"
    return head["side"], head["type"] if head["type"] in TYPES else "-"
