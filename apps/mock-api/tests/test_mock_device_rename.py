"""#325 (proposed, contract v0.25.0): `PATCH /v1/devices/{id}` renames a device, so a manager does
not have to un-pair and pair it again for a cosmetic change. The mock keeps the new name in
`GET /v1/devices`."""

from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
SECRET = "r" * 42 + "w"


def _paired(name: str = "Caja 2") -> UUID:
    made = client.post("/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": name})
    assert made.status_code == 201, made.text
    code = i.PairingCode.model_validate(made.json()).code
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


def _listed(device_id: UUID) -> dict[str, Any]:
    rows: dict[str, dict[str, Any]] = {
        d["id"]: d for d in client.get("/v1/devices").json()["items"]
    }
    return rows[str(device_id)]


def test_a_manager_renames_a_device_and_the_list_shows_it() -> None:
    device_id = _paired()
    renamed = client.patch(f"/v1/devices/{device_id}", json={"name": "Barra"})
    assert renamed.status_code == 200, renamed.text
    device = i.Device.model_validate(renamed.json())
    assert (device.id, device.name) == (device_id, "Barra")
    assert _listed(device_id)["name"] == "Barra"


def test_a_blank_or_missing_name_is_422_and_an_unknown_device_404() -> None:
    device_id = _paired()
    for body in ({"name": ""}, {"name": "  "}, {}, {"name": "x" * 121}):
        assert client.patch(f"/v1/devices/{device_id}", json=body).status_code == 422
    assert _listed(device_id)["name"] == "Caja 2"
    assert client.patch(f"/v1/devices/{uuid4()}", json={"name": "Barra"}).status_code == 404


def test_an_un_paired_device_can_be_renamed_too() -> None:
    device_id = _paired()
    assert client.delete(f"/v1/devices/{device_id}").status_code == 204
    assert client.patch(f"/v1/devices/{device_id}", json={"name": "Vieja"}).status_code == 200
    row = _listed(device_id)
    assert row["name"] == "Vieja" and row["revoked_at"] is not None


def test_paired_again_a_device_has_the_name_of_the_new_code() -> None:
    device_id = _paired()
    client.patch(f"/v1/devices/{device_id}", json={"name": "Barra"})
    client.delete(f"/v1/devices/{device_id}")
    made = client.post(
        "/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": "Caja 3"}
    )
    code = i.PairingCode.model_validate(made.json()).code
    again = client.post(
        "/v1/devices/pair",
        json={
            "code": code,
            "device_id": str(device_id),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": SECRET,
        },
    )
    assert again.status_code == 201, again.text
    assert _listed(device_id)["name"] == "Caja 3"


def test_the_contract_asks_for_devices_manage() -> None:
    """The mock does not enforce permissions; the OpenAPI file says which one the route needs."""
    spec = client.get("/openapi.json").json()
    assert spec["paths"]["/v1/devices/{id}"]["patch"]["x-permission"] == "devices.manage"
