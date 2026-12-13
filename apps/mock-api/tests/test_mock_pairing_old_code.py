"""#678 (proposed): a code pairs again only the device it is still the code of, as the real
`app.pair_device` does. After an un-pairing and a pairing with a second code, a repeat of the
first pairing is `409 pairing_code_used`; a repeat of the second still pairs."""

from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
FIRST_SECRET = "r" * 42 + "w"
SECOND_SECRET = "s" * 42 + "w"


def _qr(name: str) -> str:
    made = client.post("/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": name})
    assert made.status_code == 201, made.text
    return i.PairingCode.model_validate(made.json()).code


def _pair(code: str, device: UUID, secret: str) -> Any:
    return client.post(
        "/v1/devices/pair",
        json={
            "code": code,
            "device_id": str(device),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": secret,
        },
    )


def test_the_first_code_does_not_pair_a_tablet_paired_again_with_another() -> None:
    device = uuid4()
    first = _qr("Caja 678 a")
    assert _pair(first, device, FIRST_SECRET).status_code == 201
    assert client.delete(f"/v1/devices/{device}").status_code == 204
    second = _qr("Caja 678 a")
    assert _pair(second, device, SECOND_SECRET).status_code == 201

    replay = _pair(first, device, FIRST_SECRET)
    assert replay.status_code == 409, replay.text
    assert replay.json()["error"]["code"] == "pairing_code_used"

    lost = _pair(second, device, SECOND_SECRET)
    assert lost.status_code == 201, lost.text
