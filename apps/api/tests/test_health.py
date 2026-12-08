from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.v1 import pos_config
from tamal_contracts import API_VERSION
from tamal_contracts.identity import Health


def test_health_returns_ok() -> None:
    response = TestClient(app).get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_v1_health_answers_the_contract_without_a_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(pos_config.MIN_APP_VERSION_ENV, "1.4.0")

    response = TestClient(app).get("/v1/health")

    assert response.status_code == 200
    health = Health.model_validate(response.json())
    assert health.status == "ok"
    assert health.api_version == API_VERSION
    assert health.min_app_version == "1.4.0" == pos_config.min_app_version()
    assert abs(health.server_time - datetime.now(UTC)) < timedelta(minutes=1)


def test_v1_health_never_asks_an_old_app_to_update(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(pos_config.MIN_APP_VERSION_ENV, "2.0")
    client = TestClient(app)

    for version in ("1.0.0", "not-a-version"):
        response = client.get("/v1/health", headers={"X-Tamal-App-Version": version})
        assert response.status_code == 200
        assert response.json()["min_app_version"] == "2.0"
