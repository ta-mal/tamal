"""Settings are read as `TAMAL_<name>` first, with `MERMIA_<name>` as the old spelling (TM-128, S2).

The hosted service still has only `MERMIA_DB_URL`, so the old name must keep working until the host
is switched. No database and no network.
"""

import importlib.util
import logging
from pathlib import Path

import pytest

from mermia_contracts import envvars

ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture(autouse=True)
def fresh_warnings() -> None:
    envvars.reset_warned()


def test_the_new_name_wins_over_the_old() -> None:
    environ = {"TAMAL_DB_URL": "new", "MERMIA_DB_URL": "old"}
    assert envvars.read("DB_URL", environ) == "new"


def test_the_old_name_still_works_and_warns_once(caplog: pytest.LogCaptureFixture) -> None:
    environ = {"MERMIA_DB_URL": "s3cret-value"}
    with caplog.at_level(logging.WARNING):
        assert envvars.read("DB_URL", environ) == "s3cret-value"
        assert envvars.read("DB_URL", environ) == "s3cret-value"
    warnings = [r.getMessage() for r in caplog.records if "MERMIA_DB_URL" in r.getMessage()]
    assert len(warnings) == 1
    assert "TAMAL_DB_URL" in warnings[0]
    assert "s3cret-value" not in warnings[0]  # never the value


def test_the_new_name_alone_does_not_warn(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        assert envvars.read("DB_URL", {"TAMAL_DB_URL": "new"}) == "new"
    assert not caplog.records


@pytest.mark.parametrize("environ", [{}, {"TAMAL_DB_URL": "", "MERMIA_DB_URL": ""}])
def test_neither_set_gives_none(environ: dict[str, str]) -> None:
    assert envvars.read("DB_URL", environ) is None


def test_an_empty_new_name_falls_back_to_the_old() -> None:
    assert envvars.read("DB_URL", {"TAMAL_DB_URL": "", "MERMIA_DB_URL": "old"}) == "old"


def test_reads_the_process_environment_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MERMIA_DB_URL", raising=False)
    monkeypatch.setenv("TAMAL_DB_URL", "from-env")
    assert envvars.read("DB_URL") == "from-env"


def test_the_test_run_copies_a_new_name_to_the_old_one_the_db_tests_read() -> None:
    spec = importlib.util.spec_from_file_location("root_conftest", ROOT / "conftest.py")
    assert spec is not None and spec.loader is not None
    root = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(root)
    environ = {"TAMAL_DB_URL": "new", "TAMAL_API_URL": "api", "MERMIA_API_URL": "keep"}
    root.bridge_old_names(environ)
    assert environ["MERMIA_DB_URL"] == "new"
    assert environ["MERMIA_API_URL"] == "keep"


def test_no_service_code_reads_a_mermia_setting_directly() -> None:
    """Every read goes through `envvars.read`; the old spelling lives in that one file."""
    offenders = [
        str(path.relative_to(ROOT))
        for base in (ROOT / "apps", ROOT / "packages", ROOT / "scripts")
        for path in base.rglob("*.py")
        if "tests" not in path.parts
        and path.name != "envvars.py"
        and ("environ" in (text := path.read_text()) or "getenv" in text)
        and any(f'"MERMIA_{n}' in text for n in ("DB_URL", "API_URL", "API_KEY", "SIGNING"))
    ]
    assert not offenders, f"read these through mermia_contracts.envvars.read: {offenders}"
