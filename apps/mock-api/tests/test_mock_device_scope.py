"""TM-flaky-tablets: browser tests share one mock, so each can ask for a private list of tablets.

The mock-only header `X-Mock-Scope` marks the QRs a caller makes; `GET /v1/devices` with the same
header lists only the tablets those QRs paired. No header: the whole list, as before.
"""

from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
SECRET = "r" * 42 + "w"


def _qr(name: str, scope: str | None) -> i.PairingCode:
    headers = {} if scope is None else {"X-Mock-Scope": scope}
    made = client.post(
        "/v1/devices/pairing-codes",
        json={"location_id": LOC, "device_name": name},
        headers=headers,
    )
    assert made.status_code == 201, made.text
    return i.PairingCode.model_validate(made.json())


def _pair(code: str) -> str:
    device_id = str(uuid4())
    answer = client.post(
        "/v1/devices/pair",
        json={
            "code": code,
            "device_id": device_id,
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": SECRET,
        },
    )
    assert answer.status_code == 201, answer.text
    return device_id


def _listed(scope: str | None, **params: str) -> list[str]:
    headers = {} if scope is None else {"X-Mock-Scope": scope}
    answer = client.get("/v1/devices", params=params, headers=headers)
    assert answer.status_code == 200, answer.text
    return [d["id"] for d in answer.json()["items"]]


def test_a_scoped_list_holds_only_the_tablets_of_its_own_qrs() -> None:
    mine, other = uuid4().hex, uuid4().hex
    ours = _pair(_qr("Alcance A", mine).code)
    theirs = _pair(_qr("Alcance B", other).code)
    assert _listed(mine) == [ours]
    assert _listed(other) == [theirs]


def test_a_scoped_list_leaves_out_the_demo_tablets_and_unscoped_ones() -> None:
    mine = uuid4().hex
    unscoped = _pair(_qr("Alcance C", None).code)
    assert _listed(mine) == []
    # No header: everything, the demo tablets and the unscoped one included.
    everyone = _listed(None)
    assert unscoped in everyone
    assert str(demo.DEVICES[0].id) in everyone


def test_a_scoped_list_drops_an_unpaired_tablet_when_asked_for_active_ones() -> None:
    mine = uuid4().hex
    gone = _pair(_qr("Alcance D", mine).code)
    assert client.delete(f"/v1/devices/{gone}").status_code == 204
    assert _listed(mine, active="true") == []
    assert _listed(mine) == [gone]
