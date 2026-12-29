"""TM-1931: the contract file carries no version number, and its staleness check still bites.

The number is counted from the contract notes once a PR is on main (`GET /v1/health`). A typed
`info.version` would make every contract PR regenerate the same line, and two of them would clash.
"""

import json
from pathlib import Path

import pytest

from tamal_contracts import API_VERSION
from tamal_mock_api import export_openapi
from tamal_mock_api.app import OPENAPI_VERSION, app


def test_the_contract_file_names_no_version_number() -> None:
    spec = json.loads(export_openapi.TARGET.read_text(encoding="utf-8"))
    assert spec["info"]["version"] == OPENAPI_VERSION == "see GET /v1/health"
    assert API_VERSION not in json.dumps(spec["info"])


def test_the_health_of_the_mock_still_answers_the_counted_version() -> None:
    assert app.openapi()["info"]["version"] == OPENAPI_VERSION
    assert API_VERSION.startswith("0.")


def test_the_staleness_check_fails_on_a_stale_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    stale = json.loads(export_openapi.render())
    stale["info"]["version"] = "0.223.0"  # what a branch from before the switch would carry
    target = tmp_path / "tamal.v1.json"
    target.write_text(json.dumps(stale, indent=2, ensure_ascii=False, sort_keys=True) + "\n")
    monkeypatch.setattr(export_openapi, "TARGET", target)

    assert export_openapi.main(["--check"]) == 1
    assert "stale" in capsys.readouterr().out

    target.write_text(export_openapi.render(), encoding="utf-8")
    assert export_openapi.main(["--check"]) == 0


def test_the_staleness_check_fails_when_the_file_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(export_openapi, "TARGET", tmp_path / "missing.json")
    assert export_openapi.main(["--check"]) == 1
