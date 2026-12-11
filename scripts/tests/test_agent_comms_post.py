"""agent_comms post and ack: the schema check, the token rules (TM-541). No network."""

from __future__ import annotations

import io
import json
import sys
import urllib.error
import urllib.request
from email.message import Message as Headers
from pathlib import Path
from typing import Any

import agent_comms
import pytest
from agent_comms_fake import ARTURO, CHANNEL, PR, TOKEN, FakeSlack, env, run, ts
from agent_comms_schema import CommsError
from agent_comms_slack import http_transport

BASE = ["post", "--type", "DECISION", "--ticket", "TM-523", "--affects", "arturo"]
BODY = ["--what", "Rename the money column", "--why", "Clearer", "--todo", "nothing"]
ISSUE = "https://github.com/ta-mal/tamal/issues/9"


@pytest.fixture(autouse=True)
def _state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        agent_comms, "default_state", lambda root=agent_comms.ROOT: tmp_path / "state.json"
    )


def post(*extra: str, links: tuple[str, ...] = (PR,), kind: str = "DECISION") -> list[str]:
    return [BASE[0], "--type", kind, *BASE[3:], *BODY, "--links", *links, *extra]


def test_post_sends_the_schema_text() -> None:
    fake = FakeSlack()
    code, out = run(post(), fake)
    assert code == 0, out
    assert fake.methods() == ["chat.postMessage"]
    params = fake.posted()[0]
    assert params["channel"] == CHANNEL
    assert (params["unfurl_links"], params["link_names"], params["parse"]) == (
        "false",
        "false",
        "none",
    )
    assert "thread_ts" not in params
    assert params["text"] == (
        "[DECISION] TM-523 · from: ermo-agents · affects: arturo\n"
        "What: Rename the money column\nWhy: Clearer\nYou need to: nothing\n"
        f"Links: {PR}"
    )
    assert out.strip() == f"agent comms: posted ts={ts(0)}"


def test_the_same_news_is_not_posted_twice(tmp_path: Path) -> None:
    fake = FakeSlack()
    assert run(post(), fake)[0] == 0
    for again in (post("--what", "Reworded"), post(kind="HEADS-UP", links=(ISSUE, PR))):
        code, out = run(again, fake)
        assert code == 0
        assert "already posted" in out
    assert len(fake.posted()) == 1
    run(post("--again"), fake)
    run(post(kind="INCIDENT"), fake)
    run(post(links=("https://github.com/ta-mal/tamal/pull/541",)), fake)
    assert len(fake.posted()) == 4
    assert len(json.loads((tmp_path / "state.json").read_text())["posted"]) == 3


def test_questions_and_answers_are_never_deduplicated() -> None:
    fake = FakeSlack()
    for _ in range(2):
        run(post("--to", "arturo-agents", kind="QUESTION"), fake)
    assert len(fake.posted()) == 2


def test_dry_run_prints_and_sends_nothing() -> None:
    fake = FakeSlack()
    code, out = run(post("--dry-run"), fake, environ=env(TAMAL_SLACK_BOT_TOKEN=""))
    assert code == 0
    assert fake.calls == []
    assert out.startswith("[DECISION] TM-523 · from: ermo-agents")


@pytest.mark.parametrize(
    ("argv", "error"),
    [
        (["--ticket", "523"], "--ticket must be"),
        (["--what", "two\nlines"], "--what must be one line"),
        (["--what", f"hidden{chr(0x202E)}text"], "--what must be one line"),
        (["--what", f"hidden{chr(0xFE0F)}text"], "--what must be one line"),
        (["--what", f"warning {chr(0x26A0)}{chr(0xFE0F)}"], "hidden character"),
        (["--what", f"blank{chr(0x3164)}text"], "hidden character"),
        (["--what", f"blank{chr(0x115F)}text"], "hidden character"),
        (["--what", f"blank{chr(0x034F)}text"], "hidden character"),
        (["--what", f"blank{chr(0x2800)}text"], "hidden character"),
        (["--why", " "], "--why must be one line"),
        (["--todo", "x" * 501], "--todo must be one line"),
    ],
)
def test_post_rejects_bad_fields(argv: list[str], error: str) -> None:
    fake = FakeSlack()
    code, out = run(post(*argv), fake)
    assert code == 1
    assert error in out
    assert fake.calls == []


def test_links_need_a_repo_link() -> None:
    code, out = run(post(links=("https://example.com/x",)))
    assert code == 1
    assert "github.com/ta-mal/tamal" in out
    code, out = run(post(links=("http://github.com/ta-mal/tamal/pull/1",)))
    assert code == 1
    assert "https URLs" in out


def test_question_needs_to_and_answer_needs_thread() -> None:
    assert "needs --to" in run(post(kind="QUESTION"))[1]
    code, out = run(post("--to", "ermo-agents", kind="QUESTION"))
    assert code == 1
    assert "your own side" in out
    assert run(post("--to", "@human:arturo", kind="QUESTION"))[0] == 0
    assert "--thread" in run(post(kind="ANSWER"))[1]
    fake = FakeSlack()
    assert run(post("--thread", ts(60), kind="ANSWER"), fake)[0] == 0
    assert fake.posted()[0]["thread_ts"] == ts(60)
    assert "only for QUESTION" in run(post("--to", "@human:arturo"))[1]


def test_human_ping_only_with_a_configured_id() -> None:
    question = post("--to", "@human:arturo", kind="QUESTION")
    fake = FakeSlack()
    run(question, fake)
    assert fake.posted()[0]["text"].endswith(f"\nPing: <@{ARTURO}>")
    fake = FakeSlack()
    run(question, fake, environ=env(TAMAL_SLACK_HUMAN_IDS="arturo=bad"))
    assert "Ping" not in fake.posted()[0]["text"]


def test_agent_text_cannot_mention_or_mark_up() -> None:
    fake = FakeSlack()
    run(post("--why", "<!channel> & <@U0ABCDEF12>"), fake)
    assert "Why: &lt;!channel&gt; &amp; &lt;@U0ABCDEF12&gt;" in fake.posted()[0]["text"]


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("xoxb-9-9-abc", "a Slack token"),
        ("xoxe-9-abc", "a Slack token"),
        ("ghp_" + "a" * 36, "a GitHub token"),
        ("sk-ant-" + "b" * 20, "an API key"),
        ("AIza" + "c" * 35, "an API key"),
        ("sk_live_abc", "a payment key"),
        ("EAA" + "d" * 40, "a Meta token"),
        ("-----BEGIN EC PRIVATE KEY", "a private key"),
        ("password=hunter2abc", "a password"),
        ("DB_PASSWORD=hunter2hunter2", "a password"),
        ("CLIENT_SECRET=abcdefghijk", "a password"),
        ("key=sk-" + "b" * 20, "an API key"),
        ('"sk-' + "b" * 20, "an API key"),
        ("cook@example.com", "an email address"),
        ("+52 33 1234 5678", "a phone number"),
        ("(33) 1234-5678", "a phone number"),
        ("33.1234.5678", "a phone number"),
        ("3312345678", "a phone number"),
        ("331 234 5678", "a phone number"),
        ("3312345678 and 3398765432", "a phone number"),
        ("331.234.5678", "a phone number"),
        ("33 1234 5678 pesos", "a phone number"),
        ("call 3312345678 MXN", "a phone number"),
        ("3312345678 pesos", "a phone number"),
        ("331234  5678 pesos", "a phone number"),
        ("331234 (5678 pesos", "a phone number"),
        ("(33) 1234- 5678 MXN", "a phone number"),
        ("+523312345678 pesos", "a phone number"),
        ("523312345678 MXN", "a phone number"),
        ("1.5 2.5 333.123 4567", "a phone number"),
        ("+52 33 1234 5678 MXN", "a phone number"),
        ("33 1234 5678.25", "a phone number"),
        ("333.123 4567", "a phone number"),
        ("#33 1234 5678", "a phone number"),
        ("534 538 539 331 234 5678", "a phone number"),
        ("tokens: 1; token=abcdefgh1234", "a password"),
        ('"password": "hunter2hunter2"', "a password"),
        ("SERVICE_ROLE_KEY=abcdefghij", "a password"),
        ('{"token": "abcdefgh1234"}', "a password"),
        ('"access_token": "abcdefgh1234"', "a password"),
        ("33\N{EN DASH}1234\N{EM DASH}5678", "a phone number"),
        ("33/1234/5678", "a phone number"),
        ("33 - 1234 - 5678", "a phone number"),
        ("Cel.3312345678", "a phone number"),
        ("3312345678x", "a phone number"),
        ("3312-34-56-78", "a phone number"),
        ("https://wa.me/523312345678", "a phone number"),
        ("523 312 345 678", "a phone number"),
        ("4111 1111 1111 1111", "a card number"),
        ("4111111111111111", "a card number"),
        ("100 523 312 345 678", "a phone number"),
        ("33\N{MINUS SIGN}1234\N{NON-BREAKING HYPHEN}5678", "a phone number"),
        ("33 1234-56-78", "a phone number"),
        ("33 1234-12-10", "a phone number"),
        ("33 1210-12-12", "a phone number"),
        ("33 12.345.678", "a phone number"),
        ("005-213-312-345-678", "a phone number"),
        ("447-911-123-456", "a phone number"),
        ("+34 612.345.678", "a phone number"),
        ("tel 33 3123 45 12/10/2026", "a phone number"),
        ("5233-1234-5678-0000", "a phone number"),
        ("20261212200000 3312345678", "a phone number"),
        ("3312345678 20261212200000", "a phone number"),
        ("20261212200000 33 1234 5678", "a phone number"),
        ("5233 1234 5678 20261212200000", "a phone number"),
        ("20261312200000", "a phone number"),
        ("run 3312345678", "a phone number"),
        ("run 523312345678", "a phone number"),
        ("run 27012345678 3312345678", "a phone number"),
        ("xrun 27012345678", "a phone number"),
        ("https://github.com/ta-mal/tamal/commit/3312345678", "a phone number"),
        ("4111/1111/1111/1111", "a card number"),
        ("(33) 2026-01-15", "a phone number"),
        ("1000 4111 1111 1111 1111", "a card number"),
        ("https://github.com/ta-mal/tamal/pull/1#3312345678", "a phone number"),
        ("78-2012-12-10", "a phone number"),
        ("x:https://wa.me/523312345678", "a phone number"),
        ("https://github.com/ta-mal/tamal/x/33-1234-5678", "a phone number"),
        ("https://github.com/ta-mal/tamal/pull/1#.wa.me/523312345678", "a phone number"),
        ("xhttps://github.com/ta-mal/tamal/pull/3312345678", "a phone number"),
        ("https://github.com/ta-mal/tamal/4111-1111-1111-1111", "a card number"),
        ("GOAA800101AB1", "an RFC"),
        ("goaa800101ab1", "an RFC"),
        ("GOAA800101HJCRRN09", "a CURP"),
    ],
)
def test_post_refuses_secrets_and_personal_data(text: str, kind: str) -> None:
    fake = FakeSlack()
    code, out = run(post("--what", f"see {text}"), fake)
    assert code == 1
    assert kind in out
    assert text not in out
    assert fake.calls == []


@pytest.mark.parametrize(
    "text",
    [
        "from 2026-12-10 to 2026-12-11",
        "reply to 1765400000.123456",
        "at 10:30, v0.26.0, #538",
        "branch TM-600-risk-score-alerts-for-owners",
        "the secret: lives in the Keychain",
        "merged PRs 534 538 539 540",
        "PRs 1001 1002 1003 1004",
        "the token: tamal-slack-bot is in the Keychain",
        "merged PRs #534 538 539 540 541",
        "values 0.5 1.5 2.5 3.5 4.5",
        "total 1234567890 centavos",
        "total 123456789 pesos",
        "PRs 534, 538, 539, 540, 541",
        "PRs #534 #538 #539 #540",
        "from 2026-12-10 - 2026-12-12",
        "the token tokens are in the Keychain",
        "see https://github.com/ta-mal/tamal/pull/540#issuecomment-1234567890",
        "run https://github.com/ta-mal/tamal/actions/runs/12345678901.",
        "PRs 540/541/542/543",
        "PRs 540 / 541 / 542 / 543",
        "PRs 540 - 541 - 542 - 543",
        "540 \N{MIDDLE DOT} 541 \N{MIDDLE DOT} 542 \N{MIDDLE DOT} 543",
        "versions 3.12.1 / 2.11.4 / 0.115.6",
        "10/12/2026 - 12/12/2026",
        "2026-12-10-2026-12-12",
        "https://github.com/ta-mal/tamal/actions/runs/12345678901/job/12345678902#step:5:12",
        "https://github.com/ta-mal/tamal/actions/runs/12345678901#summary-12345678902",
        "https://github.com/ta-mal/tamal/pull/563/checks?check_run_id=12345678901",
        "on 2026-12-10 at 10:30 and 2026-12-11, 2026-12-12 - 2026-12-13",
        "`https://github.com/ta-mal/tamal/actions/runs/12345678901`",
        '"https://github.com/ta-mal/tamal/actions/runs/12345678901"',
        "<https://github.com/ta-mal/tamal/pull/540#issuecomment-1234567890>",
        "*https://github.com/ta-mal/tamal/actions/runs/12345678901*",
        "https://github.com/ta-mal/tamal/actions/runs/12345678901/attempts/2",
        "thread https://ta-mal.slack.com/archives/C08ABCDEF/p4111111111111111",
        "(https://github.com/ta-mal/tamal/pull/540) and 2026-02-28",
        "20261212200000_menu_archive_race.sql",
        "new supabase/migrations/20261212200000_menu_archive_race.sql, after 20261212190000_x.sql",
        "migration 20261212200000.sql",
        "migration `20261212200000`",
        "migration (20261212200000)",
        "migrations 20261212190000, 20261212200000.",
        "migrations 20261212190000 20261212200000",
        "migrations 20261212190000 / 20261212200000",
        "20261212200000-menu.sql",
        "sha bd6baf854016d169150a0d0a69c2a1509daa036b and 1797021454.360559",
        "gh run 27012345678 failed",
        "run id 27012345678",
        "run #27012345678.",
        "runs/27012345678",
        "job 27012345678",
        "check_run 27012345678",
    ],
)
def test_dates_versions_and_ts_are_not_phone_numbers(text: str) -> None:
    assert run(post("--what", text))[0] == 0


def test_long_numbers_in_links_are_not_phone_numbers() -> None:
    sha = "https://github.com/ta-mal/tamal/commit/1234567890123abc"
    runs = "https://github.com/ta-mal/tamal/actions/runs/12345678901"
    assert run(post(links=(sha, runs)))[0] == 0


def test_no_token_is_one_line_and_exit_0() -> None:
    for argv in (post(), ["poll"], ["ack", ts(5), "eyes"], ["whoami"]):
        fake = FakeSlack()
        code, out = run(argv, fake, environ=env(TAMAL_SLACK_BOT_TOKEN=""), keychain=None)
        assert (code, out) == (0, "agent comms off: no Slack token\n")
        assert fake.calls == []


def test_unset_side_or_channel_is_off() -> None:
    code, out = run(["poll"], environ=env(TAMAL_AGENT_SIDE=""))
    assert (code, out.count("\n")) == (0, 1)
    assert "TAMAL_AGENT_SIDE" in out
    code, out = run(["poll"], environ=env(TAMAL_SLACK_AGENTS_CHANNEL="#agentes"))
    assert code == 0
    assert "channel id" in out


def test_keychain_token_on_macos(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "darwin")
    fake = FakeSlack(error=f"invalid_auth {TOKEN}")
    code, out = run(["poll"], fake, environ=env(TAMAL_SLACK_BOT_TOKEN=""), keychain=TOKEN)
    assert code == 1
    assert fake.tokens == [TOKEN]
    assert TOKEN not in out
    assert "[redacted]" in out


def test_a_user_token_is_refused() -> None:
    fake = FakeSlack()
    code, out = run(["poll"], fake, environ=env(TAMAL_SLACK_BOT_TOKEN="xoxp-1-2-3"))
    assert code == 1
    assert "not a bot token" in out
    assert "xoxp-1-2-3" not in out
    assert fake.calls == []


def test_the_token_is_never_printed() -> None:
    def boom(method: str, params: Any, token: str) -> dict[str, Any]:
        raise RuntimeError(f"failed with {token}")

    out = io.StringIO()
    code = agent_comms.main(["poll"], env=env(), transport=boom, now=lambda: 0.0, out=out)
    assert code == 1
    assert TOKEN not in out.getvalue()
    for argv in (post(), post("--dry-run"), ["ack", ts(5), "done"], ["whoami"], ["poll"]):
        assert TOKEN not in run(argv)[1]


def test_ack_reacts_and_tolerates_already_reacted() -> None:
    fake = FakeSlack()
    assert run(["ack", ts(5), "done"], fake)[0] == 0
    assert fake.calls == [
        ("reactions.add", {"channel": CHANNEL, "timestamp": ts(5), "name": "white_check_mark"})
    ]
    assert run(["ack", ts(5), "eyes"], FakeSlack(error="already_reacted"))[0] == 0
    assert run(["ack", ts(5), "eyes"], FakeSlack(error="not_in_channel"))[0] == 1
    fake = FakeSlack()
    assert run(["ack", "12; rm", "eyes"], fake)[0] == 1
    assert fake.calls == []


class _Resp(io.BytesIO):
    def __enter__(self) -> _Resp:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


def test_http_sends_the_token_in_one_unredirected_header(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[urllib.request.Request] = []

    def fake_open(request: urllib.request.Request, timeout: float) -> _Resp:
        seen.append(request)
        return _Resp(json.dumps({"ok": True}).encode())

    monkeypatch.setattr(urllib.request, "urlopen", fake_open)
    http_transport("reactions.add", {"channel": CHANNEL}, TOKEN)
    request = seen[0]
    assert request.full_url == "https://slack.com/api/reactions.add"
    assert request.unredirected_hdrs == {"Authorization": f"Bearer {TOKEN}"}
    assert "Authorization" not in request.headers
    assert isinstance(request.data, bytes)
    assert TOKEN.encode() not in request.data
    with pytest.raises(CommsError, match="not allowed"):
        http_transport("chat.delete", {}, TOKEN)


def test_http_reports_slacks_own_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_open(request: urllib.request.Request, timeout: float) -> _Resp:
        resp = _Resp(json.dumps({"ok": True}).encode())
        resp.headers = {"Date": "Thu, 10 Dec 2026 12:00:00 GMT"}  # type: ignore[attr-defined]
        return resp

    monkeypatch.setattr(urllib.request, "urlopen", fake_open)
    body = http_transport("auth.test", {}, TOKEN)
    assert body["_slack_date"] == 1_796_904_000.0


def test_http_ignores_a_date_without_a_zone(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_open(request: urllib.request.Request, timeout: float) -> _Resp:
        resp = _Resp(json.dumps({"ok": True}).encode())
        resp.headers = {"Date": "Thu, 10 Dec 2026 12:00:00 -0000"}  # type: ignore[attr-defined]
        return resp

    monkeypatch.setattr(urllib.request, "urlopen", fake_open)
    assert "_slack_date" not in http_transport("auth.test", {}, TOKEN)


def test_a_link_cannot_hide_a_blank_character() -> None:
    link = f"{ISSUE}{chr(0x3164)}"
    code, out = run(post(links=(PR, link)))
    assert code == 1
    assert "--links must be https URLs" in out


def test_http_rate_limit_is_one_clean_line(monkeypatch: pytest.MonkeyPatch) -> None:
    headers = Headers()
    headers["Retry-After"] = "30"

    def limited(request: urllib.request.Request, timeout: float) -> _Resp:
        raise urllib.error.HTTPError(request.full_url, 429, "Too Many", headers, None)

    monkeypatch.setattr(urllib.request, "urlopen", limited)
    with pytest.raises(CommsError) as caught:
        http_transport("conversations.history", {}, TOKEN)
    assert str(caught.value) == "Slack rate limit on conversations.history; retry after 30 s"
