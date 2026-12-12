"""agent_comms scan: the gaps left open by the #563 reviews (TM-566). No network."""

from __future__ import annotations

import time

import pytest
from agent_comms_fake import FakeSlack, run
from agent_comms_schema import CommsError, scan
from test_agent_comms_post import post


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ('"accessToken": "abcdefgh1234"', "a password"),
        ("{'refreshToken': 'abcdefgh1234'}", "a password"),
        ("token: abcdefgh1234567890xyz", "a password"),
        ("Authorization: Bearer abcdefgh1234567890", "a bearer token"),
        ("bearer eyabcdefghijklmnop", "a bearer token"),
        ("33\N{FULLWIDTH HYPHEN-MINUS}1234\N{FULLWIDTH HYPHEN-MINUS}5678", "a phone number"),
        ("33\N{FRACTION SLASH}1234\N{FRACTION SLASH}5678", "a phone number"),
        ("3312345678.123456", "a phone number"),
        ("%33%33%31%32%33%34%35%36%37%38", "a phone number"),
        ("%2B52%2033%201234%205678", "a phone number"),
    ],
)
def test_post_refuses_the_spellings_the_reviews_found(text: str, kind: str) -> None:
    fake = FakeSlack()
    code, out = run(post("--what", f"see {text}"), fake)
    assert code == 1
    assert kind in out
    assert text not in out
    assert fake.calls == []


@pytest.mark.parametrize(
    "text",
    [
        "from 2026-12-10\N{EN DASH}12",
        "on 2026-12-10\N{EN DASH}12 and 2026-12-15",
        "the token: tamal-slack-bot is in the Keychain",
        "the bearer tokens are in the Keychain",
        "reply to 1765400000.123456 and 1797021454.360559",
        "reply to 1765400000.123456.",
        "ts 1765400000.123456, then 1797021454.360559.",
        "100% done, see %23538",
    ],
)
def test_post_still_lets_ordinary_text_through(text: str) -> None:
    assert run(post("--what", text))[0] == 0


def _seconds(text: str) -> float:
    """The best of three runs, so one pause of the machine does not decide the test."""
    best = float("inf")
    for _ in range(3):
        start = time.perf_counter()
        scan(text)
        best = min(best, time.perf_counter() - start)
    return best


def test_a_long_input_is_scanned_in_linear_time() -> None:
    base = max(_seconds("a" * 5_000), 1e-4)
    # 10x the input: linear is about 10x; the old email pattern was about 100x
    assert _seconds("a" * 50_000) < base * 40


def test_scan_still_refuses_an_email_inside_long_text() -> None:
    with pytest.raises(CommsError, match="an email address"):
        scan("a" * 5_000 + " cook@example.com")
