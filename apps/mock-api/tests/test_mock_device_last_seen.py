"""TM-635: like the real API, the mock marks a device seen when its token is used on `/v1/pos/*`,
and `GET /v1/devices` answers it as `last_seen_at`."""

from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)


def _pair() -> i.PairResponse:
    made = client.post(
        "/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": "Caja seen"}
    )
    code = i.PairingCode.model_validate(made.json()).code
    answer = client.post(
        "/v1/devices/pair",
        json={
            "code": code,
            "device_id": str(uuid4()),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": "s" * 43,
        },
    )
    assert answer.status_code == 201, answer.text
    return i.PairResponse.model_validate(answer.json())


def _last_seen(device_id: str) -> str | None:
    rows = {d["id"]: d for d in client.get("/v1/devices").json()["items"]}
    seen: str | None = rows[device_id]["last_seen_at"]
    return seen


def test_a_snapshot_marks_the_device_seen_and_the_list_answers_it() -> None:
    paired = _pair()
    device_id = str(paired.device.id)
    assert _last_seen(device_id) is None
    answer = client.get(
        "/v1/pos/snapshot",
        params={"location_id": LOC},
        headers={"Authorization": f"Bearer {paired.device_token}"},
    )
    assert answer.status_code == 200, answer.text
    assert _last_seen(device_id) is not None
