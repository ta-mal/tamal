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
from agent_comms_fake import CHANNEL, PR, TOKEN, FakeSlack, env, run, ts
from agent_comms_schema import CommsError

BASE = ["post", "--type", "DECISION", "--ticket", "TM-523", "--affects", "arturo"]
BODY = ["--what", "Rename the money column", "--why", "Clearer", "--todo", "nothing"]


@pytest.fixture(autouse=True)
def _state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(agent_comms, "DEFAULT_STATE", tmp_path / "state.json")


def post(*extra: str, links: tuple[str, ...] = (PR,)) -> list[str]:
    return [*BASE, *BODY, "--links", *links, *extra]


def test_the_same_news_is_not_posted_twice(tmp_path: Path) -> None:
    fake = FakeSlack()
    assert run(post(), fake)[0] == 0
    code, out = run(post("--what", "Reworded"), fake)
    assert code == 0
    assert "already posted" in out
    assert fake.methods() == ["chat.postMessage"]
    run(post("--again"), fake)
    run(post(links=(PR, "https://github.com/ta-mal/tamal/issues/9")), fake)
    assert fake.methods() == ["chat.postMessage"] * 3
    assert list(json.loads((tmp_path / "state.json").read_text())["posted"].values()) == [ts(0)] * 2


def test_post_sends_the_schema_text() -> None:
    fake = FakeSlack()
    code, out = run(post(), fake)
    assert code == 0, out
    assert fake.methods() == ["chat.postMessage"]
    params = fake.calls[0][1]
    assert params["channel"] == CHANNEL
    assert params["unfurl_links"] == "false"
    assert "thread_ts" not in params
    assert params["text"] == (
        "[DECISION] TM-523 · from: ermo-agents · affects: arturo\n"
        "What: Rename the money column\nWhy: Clearer\nYou need to: nothing\n"
        f"Links: {PR}"
    )
    assert out.strip() == f"agent comms: posted ts={ts(0)}"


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
    question = [*post()]
    question[2] = "QUESTION"
    assert "needs --to" in run(question)[1]
    code, out = run([*question, "--to", "ermo-agents"])
    assert code == 1
    assert "your own side" in out
    code, _ = run([*question, "--to", "@human:arturo"])
    assert code == 0
    answer = [*post()]
    answer[2] = "ANSWER"
    assert "--thread" in run(answer)[1]
    fake = FakeSlack()
    code, _ = run([*answer, "--thread", ts(60)], fake)
    assert code == 0
    assert fake.calls[0][1]["thread_ts"] == ts(60)
    assert "only for QUESTION" in run(post("--to", "@human:arturo"))[1]


def test_human_ping_only_with_a_configured_id() -> None:
    question = [*post("--to", "@human:arturo")]
    question[2] = "QUESTION"
    fake = FakeSlack()
    run(question, fake, environ=env(TAMAL_SLACK_HUMAN_IDS="arturo=U0ABCDEF12,ermo=bad"))
    assert fake.calls[0][1]["text"].endswith("\nPing: <@U0ABCDEF12>")
    fake = FakeSlack()
    run([*question, "--again"], fake)
    assert "Ping" not in fake.calls[0][1]["text"]


def test_agent_text_cannot_mention_or_mark_up() -> None:
    fake = FakeSlack()
    run(post("--why", "<!channel> & <@U0ABCDEF12>"), fake)
    assert "Why: &lt;!channel&gt; &amp; &lt;@U0ABCDEF12&gt;" in fake.calls[0][1]["text"]


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("xoxb-9-9-abc", "a Slack token"),
        ("ghp_" + "a" * 36, "a GitHub token"),
        ("sk-ant-" + "b" * 20, "an API key"),
        ("-----BEGIN EC PRIVATE KEY", "a private key"),
        ("cook@example.com", "an email address"),
        ("+52 33 1234 5678", "a phone number"),
        ("3312345678", "a phone number"),
        ("GOAA800101AB1", "an RFC"),
    ],
)
def test_post_refuses_secrets_and_personal_data(text: str, kind: str) -> None:
    fake = FakeSlack()
    code, out = run(post("--what", f"see {text}"), fake)
    assert code == 1
    assert kind in out
    assert text not in out
    assert fake.calls == []


def test_a_commit_sha_is_not_a_phone_number() -> None:
    sha = "https://github.com/ta-mal/tamal/commit/1234567890123abc"
    assert run(post(links=(sha,)))[0] == 0


def test_no_token_is_one_line_and_exit_0() -> None:
    for argv in (post(), ["poll"], ["ack", ts(5), "eyes"]):
        fake = FakeSlack()
        code, out = run(argv, fake, environ=env(TAMAL_SLACK_BOT_TOKEN=""), keychain=None)
        assert (code, out) == (0, "agent comms off: no Slack token\n")
        assert fake.calls == []


def test_unset_side_or_channel_is_off() -> None:
    code, out = run(["poll"], environ=env(TAMAL_AGENT_SIDE=""))
    assert (code, out.count("\n")) == (0, 1)
    assert "TAMAL_AGENT_SIDE" in out
    code, out = run(["poll"], environ=env(TAMAL_SLACK_DECISIONS_CHANNEL="#decisions"))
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


def test_the_token_is_never_printed(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(method: str, params: Any, token: str) -> dict[str, Any]:
        raise RuntimeError(f"failed with {token}")

    out = io.StringIO()
    code = agent_comms.main(["poll"], env=env(), transport=boom, now=lambda: 0.0, out=out)
    assert code == 1
    assert TOKEN not in out.getvalue()
    for argv in (post(), post("--dry-run"), ["ack", ts(5), "done"]):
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


def test_http_transport_sends_the_token_in_the_header_only(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[urllib.request.Request] = []

    def fake_open(request: urllib.request.Request, timeout: float) -> _Resp:
        seen.append(request)
        return _Resp(json.dumps({"ok": True}).encode())

    monkeypatch.setattr(urllib.request, "urlopen", fake_open)
    agent_comms.http_transport("reactions.add", {"channel": CHANNEL}, TOKEN)
    request = seen[0]
    assert request.full_url == "https://slack.com/api/reactions.add"
    assert request.get_header("Authorization") == f"Bearer {TOKEN}"
    assert isinstance(request.data, bytes)
    assert TOKEN.encode() not in request.data
    with pytest.raises(CommsError, match="not allowed"):
        agent_comms.http_transport("chat.delete", {}, TOKEN)


def test_http_rate_limit_is_one_clean_line(monkeypatch: pytest.MonkeyPatch) -> None:
    headers = Headers()
    headers["Retry-After"] = "30"

    def limited(request: urllib.request.Request, timeout: float) -> _Resp:
        raise urllib.error.HTTPError(request.full_url, 429, "Too Many", headers, None)

    monkeypatch.setattr(urllib.request, "urlopen", limited)
    with pytest.raises(CommsError) as caught:
        agent_comms.http_transport("conversations.history", {}, TOKEN)
    assert str(caught.value) == "Slack rate limit on conversations.history; retry after 30 s"
