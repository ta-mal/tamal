"""#653 (proposed, contract v0.31.0): a QR has an id, the tablet it paired says which QR it was, and
`GET /v1/devices?active=true` leaves un-paired tablets out."""

from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
SECRET = "r" * 42 + "w"


def _qr(name: str) -> i.PairingCode:
    made = client.post("/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": name})
    assert made.status_code == 201, made.text
    return i.PairingCode.model_validate(made.json())


def _pair(code: str) -> UUID:
    device_id = uuid4()
    answer = client.post(
        "/v1/devices/pair",
        json={
            "code": code,
            "device_id": str(device_id),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": SECRET,
        },
    )
    assert answer.status_code == 201, answer.text
    return device_id


def _listed(**params: str) -> dict[str, dict[str, object]]:
    answer = client.get("/v1/devices", params=params)
    assert answer.status_code == 200, answer.text
    return {d["id"]: d for d in answer.json()["items"]}


def test_two_qrs_have_two_ids() -> None:
    assert _qr("Caja 8").id != _qr("Caja 8").id


def test_the_tablet_says_which_qr_paired_it() -> None:
    first, second = _qr("Caja 9"), _qr("Caja 9")  # the first one is ended by the second (#624)
    device = _pair(second.code)
    assert _listed()[str(device)]["pairing_code_id"] == str(second.id)
    assert first.id != second.id
    paired = client.post(
        "/v1/devices/pair",
        json={
            "code": second.code,
            "device_id": str(device),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": SECRET,
        },
    )
    assert i.PairResponse.model_validate(paired.json()).device.pairing_code_id == second.id


def test_a_tablet_paired_again_names_its_new_qr() -> None:
    first = _qr("Caja 10")
    device = _pair(first.code)
    assert client.delete(f"/v1/devices/{device}").status_code == 204
    second = _qr("Caja 10")
    answer = client.post(
        "/v1/devices/pair",
        json={
            "code": second.code,
            "device_id": str(device),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": SECRET,
        },
    )
    assert answer.status_code == 201, answer.text
    assert _listed()[str(device)]["pairing_code_id"] == str(second.id)


def test_active_only_leaves_out_an_un_paired_tablet_and_keeps_the_rest() -> None:
    device = _pair(_qr("Caja 11").code)
    assert client.delete(f"/v1/devices/{device}").status_code == 204
    everything = _listed()
    active = _listed(active="true")
    assert str(device) in everything and everything[str(device)]["revoked_at"] is not None
    assert str(device) not in active
    assert set(active) == {k for k, d in everything.items() if d["revoked_at"] is None}
    assert set(active) != set(everything)
    assert set(_listed(active="false")) == set(everything)
