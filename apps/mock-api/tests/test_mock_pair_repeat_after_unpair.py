"""TM-627 item 10 (contract 5.8): a repeat of a pairing after the device was un-paired is
`409 pairing_code_used`, as on the real server (`app.pair_device` answers `used` when the
device is revoked). It never hands back the stored answer, whose token is dead."""

from collections.abc import Iterator
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import DEVICES

client = TestClient(app)


@pytest.fixture(autouse=True)
def _free_folio_prefixes() -> Iterator[None]:
    """The mock hands out a few folio prefixes; earlier files may have used them all."""
    before = dict(DEVICES.paired)
    DEVICES.paired.clear()
    yield
    DEVICES.paired.clear()
    DEVICES.paired.update(before)


def _request(code: str) -> dict[str, str]:
    return {
        "code": code,
        "device_id": str(uuid4()),
        "platform": "android",
        "app_version": "0.1.0",
        "retry_secret": "r" * 43,
    }


def _new_code() -> str:
    made = client.post(
        "/v1/devices/pairing-codes",
        json={"location_id": str(demo.LOC), "device_name": "Caja repetida"},
    )
    return i.PairingCode.model_validate(made.json()).code


def test_a_repeat_after_un_pairing_is_used_not_the_dead_token() -> None:
    code = _new_code()
    body = _request(code)
    first = client.post("/v1/devices/pair", json=body)
    assert first.status_code == 201, first.text
    device_id = i.PairResponse.model_validate(first.json()).device.id

    # Before un-pairing, the same request still gets the same answer (a lost answer).
    again = client.post("/v1/devices/pair", json=body)
    assert again.status_code == 201
    assert again.json() == first.json()

    assert client.delete(f"/v1/devices/{device_id}").status_code == 204

    after = client.post("/v1/devices/pair", json=body)
    assert after.status_code == 409, after.text
    assert after.json()["error"]["code"] == "pairing_code_used"
    assert "device_token" not in after.text
    # A look at the code says the same: it is spent.
    look = client.post("/v1/devices/pairing-codes/lookup", json={"code": code})
    assert look.status_code == 409
