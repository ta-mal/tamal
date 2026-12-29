from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.v1 import pos_config
from tamal_contracts import API_VERSION, MIN_APP_VERSION
from tamal_contracts.identity import Health


def test_health_returns_ok_and_the_deployed_commit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RENDER_GIT_COMMIT", "abc123")

    response = TestClient(app).get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "commit": "abc123"}


def test_v1_health_answers_the_contract_without_a_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(pos_config.MIN_APP_VERSION_ENV, "1.4.0")

    response = TestClient(app).get("/v1/health")

    assert response.status_code == 200
    health = Health.model_validate(response.json())
    assert health.status == "ok"
    assert health.api_version == API_VERSION
    assert health.min_app_version == "1.4.0" == pos_config.min_app_version()
    assert abs(health.server_time - datetime.now(UTC)) < timedelta(minutes=1)


def test_v1_health_needs_no_token_in_the_schema() -> None:
    assert "security" not in app.openapi()["paths"]["/v1/health"]["get"]


def test_v1_health_defaults_the_minimum_when_the_host_sets_none(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv(pos_config.MIN_APP_VERSION_ENV, raising=False)

    response = TestClient(app).get("/v1/health")

    assert response.json()["min_app_version"] == MIN_APP_VERSION  # counted from the notes


def test_v1_health_never_asks_an_old_app_to_update(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(pos_config.MIN_APP_VERSION_ENV, "2.0")
    client = TestClient(app)

    for version in ("1.0.0", "not-a-version"):
        response = client.get("/v1/health", headers={"X-Tamal-App-Version": version})
        assert response.status_code == 200
        assert response.json()["min_app_version"] == "2.0"


def test_sentry_stays_off_without_a_dsn(monkeypatch: pytest.MonkeyPatch) -> None:
    import importlib

    import sentry_sdk

    import mermia_api.main

    monkeypatch.delenv("SENTRY_DSN", raising=False)
    importlib.reload(mermia_api.main)

    assert sentry_sdk.get_client().transport is None  # nothing can be sent


def test_an_error_log_line_becomes_a_sentry_event(monkeypatch: pytest.MonkeyPatch) -> None:
    import importlib
    import logging

    import sentry_sdk

    import mermia_api.main

    monkeypatch.setenv("SENTRY_DSN", "https://key@o0.ingest.sentry.io/0")
    importlib.reload(mermia_api.main)
    sent: list[dict[str, object]] = []
    sentry_sdk.get_client().options["before_send"] = lambda event, _hint: sent.append(event)
    try:
        logging.getLogger("mermia_api.hourly").info("an ordinary line")
        logging.getLogger("mermia_api.hourly").error("hourly job failed: InsufficientPrivilege")
        assert [e["logentry"]["message"] for e in sent] == [  # type: ignore[index]
            "hourly job failed: InsufficientPrivilege"
        ]
    finally:
        monkeypatch.delenv("SENTRY_DSN")
        sentry_sdk.init()


def test_sentry_reports_under_the_hosts_environment_and_commit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import importlib

    import sentry_sdk

    import mermia_api.main

    monkeypatch.setenv("SENTRY_DSN", "https://key@o0.ingest.sentry.io/0")
    monkeypatch.setenv("SENTRY_ENVIRONMENT", "staging")
    monkeypatch.setenv("RENDER_GIT_COMMIT", "abc123")
    importlib.reload(mermia_api.main)
    try:
        options = sentry_sdk.get_client().options
        assert sentry_sdk.get_client().transport is not None
        assert (options["environment"], options["release"]) == ("staging", "abc123")
        collected = options["data_collection"]
        assert collected["http_bodies"] == []
        assert collected["user_info"] is False
        assert collected["stack_frame_variables"] is False
        assert collected["database_query_data"] is False
    finally:
        monkeypatch.delenv("SENTRY_DSN")
        sentry_sdk.init()  # off again
