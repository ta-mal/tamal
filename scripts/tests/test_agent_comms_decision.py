"""agent_comms draft-decision and the old env name hint (#agentes / #decisiones). No network."""

from __future__ import annotations

from pathlib import Path

import agent_comms
import pytest
from agent_comms_fake import CHANNEL, PR, TOKEN, FakeSlack, env, run

DECISIONES = "C0DECISION9"
ARGS = [
    "draft-decision",
    "--title",
    "Pantalla de cobro",
    "--link",
    PR,
    "--a",
    "Una sola pantalla (pro: rapida; contra: menos opciones)",
    "--b",
    "Dos pantallas (pro: flexible; contra: mas toques)",
    "--recommend",
    "A",
    "--why",
    "el mesero cobra con una mano",
    "--by",
    "2026-12-15",
]
EXPECTED = (
    "🟡 Decisión: Pantalla de cobro\n"
    f"Issue/PR: {PR}\n"
    "Pregunta: ¿A o B?\n"
    "A: Una sola pantalla (pro: rapida; contra: menos opciones)\n"
    "B: Dos pantallas (pro: flexible; contra: mas toques)\n"
    "Recomiendo: A, porque el mesero cobra con una mano\n"
    "Para: 2026-12-15"
)


@pytest.fixture(autouse=True)
def _state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        agent_comms, "default_state", lambda root=agent_comms.ROOT: tmp_path / "state.json"
    )


def swap(argv: list[str], flag: str, value: str) -> list[str]:
    out = list(argv)
    out[out.index(flag) + 1] = value
    return out


def test_draft_prints_arturos_format_and_posts_nothing() -> None:
    fake = FakeSlack()
    code, out = run(ARGS, fake, environ={})  # works with no setup at all
    assert code == 0, out
    assert out.startswith(EXPECTED + "\n")
    assert "nothing posted" in out
    assert fake.calls == []


def test_post_needs_channel_and_the_humans_yes() -> None:
    fake = FakeSlack()
    code, out = run([*ARGS, "--post"], fake)
    assert (code, fake.calls) == (1, [])
    assert "--channel" in out
    code, out = run([*ARGS, "--post", "--channel", DECISIONES], fake)
    assert (code, fake.calls) == (1, [])
    assert "has not said yes" in out


def test_post_goes_only_to_the_named_channel() -> None:
    fake = FakeSlack()
    code, out = run([*ARGS, "--post", "--channel", DECISIONES, "--human-said-yes"], fake)
    assert code == 0, out
    params = fake.posted()[0]
    assert params["channel"] == DECISIONES
    assert params["text"] == EXPECTED
    assert (params["link_names"], params["parse"]) == ("false", "none")
    assert "decision posted to C0DECISION9" in out
    assert TOKEN not in out


def test_post_refuses_the_agents_channel() -> None:
    fake = FakeSlack()
    code, out = run([*ARGS, "--post", "--channel", CHANNEL, "--human-said-yes"], fake)
    assert (code, fake.calls) == (1, [])
    assert "#agentes" in out


def test_post_is_refused_when_the_agents_channel_is_not_known() -> None:
    fake = FakeSlack()
    post = [*ARGS, "--post", "--channel", CHANNEL, "--human-said-yes"]
    for setting in ("", "#agentes"):
        code, out = run(post, fake, environ=env(TAMAL_SLACK_AGENTS_CHANNEL=setting))
        assert (code, fake.calls) == (1, [])
        assert "TAMAL_SLACK_AGENTS_CHANNEL" in out


def test_post_without_a_token_is_an_error_not_a_quiet_exit() -> None:
    fake = FakeSlack()
    post = [*ARGS, "--post", "--channel", DECISIONES, "--human-said-yes"]
    code, out = run(post, fake, environ=env(TAMAL_SLACK_BOT_TOKEN=""), keychain=None)
    assert (code, fake.calls) == (1, [])
    assert "no Slack token" in out


def test_the_same_decision_is_not_posted_twice() -> None:
    post = [*ARGS, "--post", "--channel", DECISIONES, "--human-said-yes"]
    assert run(post, FakeSlack())[0] == 0
    fake = FakeSlack()
    code, out = run(post, fake)
    assert (code, fake.calls) == (0, [])
    assert "already posted" in out
    code, out = run([*post, "--again"], fake)
    assert code == 0
    assert len(fake.posted()) == 1


@pytest.mark.parametrize(
    ("flag", "value", "words"),
    [
        ("--recommend", "C", "invalid choice"),
        ("--by", "tomorrow", "--by"),
        ("--link", "https://example.com/x", "--link"),
        ("--a", "line one\nline two", "hidden"),
        ("--title", "x" * 121, "--title"),
        ("--why", "usa xoxb-123-456 para entrar", "Slack token"),
    ],
)
def test_bad_fields_are_refused(flag: str, value: str, words: str) -> None:
    fake = FakeSlack()
    try:
        code, out = run(swap(ARGS, flag, value), fake)
    except SystemExit:  # argparse: invalid choice
        assert words == "invalid choice"
        return
    assert code == 1
    assert words in out
    assert fake.calls == []


def test_text_cannot_become_a_mention() -> None:
    code, out = run(swap(ARGS, "--a", "avisar a <!channel> & todos"), FakeSlack())
    assert code == 0
    assert "&lt;!channel&gt; &amp; todos" in out


def test_old_channel_name_prints_a_hint_never_its_value() -> None:
    fake = FakeSlack()
    code, out = run(
        ["poll"],
        fake,
        environ=env(TAMAL_SLACK_AGENTS_CHANNEL="", TAMAL_SLACK_DECISIONS_CHANNEL="C0OLDVALUE9"),
    )
    assert code == 0
    assert "rename TAMAL_SLACK_DECISIONS_CHANNEL to TAMAL_SLACK_AGENTS_CHANNEL" in out
    assert "agent comms off" in out
    assert "C0OLDVALUE9" not in out
    assert fake.calls == []
