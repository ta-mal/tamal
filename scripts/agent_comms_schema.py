"""The #agentes message schema (CRONJOBS.md): build a message to post, and show one read.

Used by scripts/agent_comms.py. Standard library only.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from urllib.parse import unquote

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
# Accepted refusals and gaps (process.md, "Agent comms: leftovers of the #563 reviews"): refused
# are a number next to a date, other own-repo link shapes and "PRs 520 521 522 523" (agents write
# "#520, #521"); lists of 3-digit numbers joined by "/" or " - " are a known gap.
# Separators a phone number is written with: space, brackets, dot, slash and the dashes.
_SEP = (
    r"\s().\N{HYPHEN}\N{NON-BREAKING HYPHEN}\N{FIGURE DASH}\N{EN DASH}\N{EM DASH}"
    r"\N{HORIZONTAL BAR}\N{MINUS SIGN}\N{FULLWIDTH HYPHEN-MINUS}\N{FRACTION SLASH}/-"
)
# What may separate the numbers of a list: a space, a slash, or a hyphen with spaces around it (a
# bare hyphen is how phone numbers are written).
_LS = r"(?: ?/ ?| - | )"
_BEFORE = rf"(?<![\d.+])(?<!\d[{_SEP}])(?<!\d[{_SEP}]{{2}})(?<!\d[{_SEP}]{{3}})"
_AFTER = rf"(?![\d.]|[{_SEP}]{{1,3}}\d)"
# Only links to our own repo are taken out whole (their numbers are issue, PR and run ids); the
# digits of any other URL (https://wa.me/52...) are checked like the rest of the text.
# Only the shapes with a number in them, and nothing glued to either end (but quotes, backticks,
# brackets and "*" may surround a link).
_ANCHOR = (
    r"#(?:(?:issue(?:comment)?|discussion_r|pullrequestreview|summary)-?\d{1,14}|step:\d+:\d+|logs)"
)
OWN_LINK = (
    r"(?<![\w/.#-])https://github\.com/ta-mal/tamal/(?:"
    rf"(?:issues|pull)/\d{{1,6}}(?:/files|/checks\?check_run_id=\d{{1,14}})?(?:{_ANCHOR})?"
    r"|commit/(?=[0-9]*[a-f])[0-9a-f]{7,40}"  # a sha has a letter in it
    rf"|actions/runs/\d{{1,14}}(?:/attempts/\d{{1,3}})?(?:/jobs?/\d{{1,14}})?(?:/artifacts/\d{{1,14}})?"
    rf"(?:{_ANCHOR})?"
    r")(?![\w/#-]|\.\w)"
)
_VER = r"v?\d{1,3}\.\d{1,3}\.\d{1,3}"  # 3.12.1
_SLASH_DATE = r"\d{1,2}/\d{1,2}/(?:19|20)\d{2}"  # 10/12/2026
# A real date (a year of 19xx or 20xx, month 01-12, day 01-31): not one a phone number could
# pass for, and a range of dates may be joined by a hyphen.
_DATE = r"(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])"
# A migration file's timestamp (YYYYMMDDHHMMSS, a real date and time) and GitHub's 11-digit run and
# job ids when a label names them ("run 27012345678", "runs/...", "job ..."). A phone number is
# never 14 digits or 11, so these do not hide one; a bare number or a 10-digit one is still checked.
_STAMP = r"(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d[0-5]\d"
_ID_LABEL = r"(?<![\w.])(?i:(?:check[_ ]?)?run|job)s?(?: id)?[ #:/=]{1,2}"
_AFTER_ID = rf"(?!\d|\.\d|[{_SEP}]{{1,3}}\d)"  # unlike _AFTER, "x.sql" and "x." may follow
NOT_PERSONAL = re.compile(
    rf"{OWN_LINK}"
    # a date: no digit before it (but a date and a hyphen or space may), none after it
    rf"|(?:{_BEFORE}|(?<={_DATE}-)|(?<={_DATE} )|(?<={_DATE} - )){_DATE}"
    r"(?:\N{EN DASH}(?:0[1-9]|[12]\d|3[01]))?"  # a day range with an en dash
    rf"(?![\d.]|[{_SEP}]{{1,3}}(?!{_DATE})\d)"
    # runs of slash dates or of versions, as a list of numbers is
    rf"|{_BEFORE}{_SLASH_DATE}(?:{_LS}{_SLASH_DATE})*{_AFTER}"
    rf"|{_BEFORE}{_VER}(?:{_LS}{_VER})*{_AFTER}"
    rf"|{_BEFORE}{_STAMP}(?:{_LS}{_STAMP})*{_AFTER_ID}"  # migration timestamps
    rf"|{_ID_LABEL}\d{{11}}{_AFTER_ID}"  # run and job ids
    # a Slack ts (seconds since 2017 to 2033, so no phone number starts like it)
    r"|(?<![\d.])1[5-9]\d{8}\.\d{6}(?!\d|\.\d)|\b\d{1,2}:\d{2}\b"
    rf"|{_BEFORE}#\d{{1,5}}{_AFTER}"  # issue and PR numbers
    rf"|{_BEFORE}\d{{1,4}}\.\d{{1,3}}(?: \d{{1,4}}\.\d{{1,3}}){{2,}}{_AFTER}"  # decimals
    # 534 538 539 540; but not when 52x xxx xxx xxx (a Mexican number with its country code) sits
    # anywhere in the list; a 4 x 4 list that passes the card check is refused in scan() before this
    rf"|{_BEFORE}(?!(?:\d{{3}}{_LS})*52\d(?:{_LS}\d{{3}}){{3}})"
    rf"(?:\d{{3}}(?:{_LS}\d{{3}}){{3,}}|\d{{4}}(?: \d{{4}}){{3,}}){_AFTER}"
    rf"|{_BEFORE}(?:\d{{1,10}}\s+(?i:centavos)|\d{{1,9}}\s+(?i:pesos|mxn))\b"  # an amount
)
# 16 digits, in fours or not; refused only when they pass the Luhn check.
CARD_RE = re.compile(r"(?<![\w.])(?=((?:\d{4}[ /-]){3}\d{4}(?![\w.])|\d{16}(?![\w.])))")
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
            r"|service[_-]?role[_-]?key)[\"']?\s*[=:]|token(?:[\"']\s*:|[\"']?\s*=))\s*[\"']?\S{8,}"
            # camelCase (accessToken) and a bare "token: <long value with a digit>"
            r"|(?<=[a-z])Token[\"']\s*:\s*[\"']?\S{8,}"
            r"|(?<![A-Za-z0-9])token\s*:\s*(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{20,}"
        ),
    ),
    ("a bearer token", re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}")),
    # the lookbehind starts the match at the start of a run, so a long run is read once
    ("an email address", re.compile(r"(?<![\w.+-])[\w.+-]+@[\w-]+\.[A-Za-z]{2,}")),
)
PERSONAL = (
    (
        "a phone number",
        re.compile(
            # not glued to a word or a decimal ("Cel." may precede); an "x" may follow
            rf"(?:(?<![\w.])|(?<=[A-Za-z]\.))\+?\(?\d(?:[{_SEP}]{{0,3}}\d){{9,14}}"
            r"(?:(?!\w)|(?=[xX]\d*(?!\w)))"
        ),
    ),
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


def _luhn(digits: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        n = int(ch)
        if i % 2:
            n = n * 2 - 9 if n > 4 else n * 2
        total += n
    return total % 10 == 0


def scan(text: str) -> None:
    """Refuses text with a secret or personal data in it; the error never echoes the match."""
    for card in CARD_RE.finditer(re.sub(OWN_LINK, " ", text)):
        if _luhn(re.sub(r"\D", "", card[1])):
            raise CommsError("the message contains what looks like a card number; take it out")
    # URL-encoded digits are read too ("%33%31" is "31")
    decoded = unquote(text)
    for variant in dict.fromkeys((text, decoded)):
        numbers = NOT_PERSONAL.sub(" ", variant)
        for kind, pattern in SECRETS:
            if pattern.search(variant):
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
