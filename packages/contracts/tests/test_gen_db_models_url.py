"""gen_db_models never assumes a database: no MERMIA_DB_URL and no --db-url means it refuses.

On ERMO's Mac port 54322 is another project's database, so a silent default read the wrong one.
These tests need no database: `psycopg.connect` is replaced by a recorder.
"""

import psycopg
import pytest

from mermia_contracts.tools import gen_db_models


class Connected(Exception):
    pass


@pytest.fixture
def connects(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    urls: list[str] = []

    def fake_connect(url: str, *args: object, **kwargs: object) -> None:
        urls.append(url)
        raise Connected(url)

    monkeypatch.setattr(psycopg, "connect", fake_connect)
    return urls


def test_without_a_url_it_refuses_and_never_connects(
    monkeypatch: pytest.MonkeyPatch, connects: list[str], capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("MERMIA_DB_URL", raising=False)
    try:
        code = gen_db_models.main(["--check"])
    except Connected:
        code = None
    assert connects == [], f"it connected to {connects}"
    assert code == 2
    assert "MERMIA_DB_URL is not set" in capsys.readouterr().err


def test_an_empty_url_is_the_same_as_none(
    monkeypatch: pytest.MonkeyPatch, connects: list[str]
) -> None:
    monkeypatch.setenv("MERMIA_DB_URL", "")
    try:
        code = gen_db_models.main(["--check"])
    except Connected:
        code = None
    assert connects == []
    assert code == 2


def test_the_env_url_is_used_when_set(monkeypatch: pytest.MonkeyPatch, connects: list[str]) -> None:
    monkeypatch.setenv("MERMIA_DB_URL", "postgresql://u@127.0.0.1:1/x")
    with pytest.raises(Connected):
        gen_db_models.main(["--check"])
    assert connects == ["postgresql://u@127.0.0.1:1/x"]


def test_the_flag_wins_over_the_env(monkeypatch: pytest.MonkeyPatch, connects: list[str]) -> None:
    monkeypatch.setenv("MERMIA_DB_URL", "postgresql://u@127.0.0.1:1/env")
    with pytest.raises(Connected):
        gen_db_models.main(["--check", "--db-url", "postgresql://u@127.0.0.1:2/flag"])
    assert connects == ["postgresql://u@127.0.0.1:2/flag"]


def test_no_default_url_is_left_in_the_module() -> None:
    assert not hasattr(gen_db_models, "DEFAULT_DB_URL")
