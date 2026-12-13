"""#653 (proposed, contract v0.31.0) against the database: the QR's id comes back when it is made,
the tablet it paired says that id in `GET /v1/devices` (and in the pairing's own answer and a
rename), a tablet paired again names its new QR, and `?active=true` leaves un-paired tablets out.
The id is shown to the people who manage devices only; it pairs no one."""

from collections.abc import Iterator
from typing import Any
from uuid import UUID

import pytest
from pairing_rig import CENTRO, MANAGER, OWNER, Pairing, pairing, sha256

from tamal_contracts.common import Page
from tamal_contracts.identity import Device, PairingCode, PairResponse

pytestmark = pytest.mark.db


@pytest.fixture
def qr(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        yield rig


def make(qr: Pairing, name: str) -> PairingCode:
    answer = qr.api.post(
        "/v1/devices/pairing-codes",
        json={"location_id": str(CENTRO), "device_name": name},
        headers=qr.bearer(OWNER),
    )
    assert answer.status_code == 201, answer.text
    made = PairingCode.model_validate(answer.json())
    qr.made(made.code)
    return made


def pair(qr: Pairing, code: str, device: UUID | None = None) -> PairResponse:
    answer = qr.pair(code, device)
    assert answer.status_code == 201, answer.text
    return PairResponse.model_validate(answer.json())


def listed(qr: Pairing, user: UUID = OWNER, **params: Any) -> dict[UUID, Device]:
    answer = qr.api.get("/v1/devices", params=params, headers=qr.bearer(user))
    assert answer.status_code == 200, answer.text
    return {d.id: d for d in Page[Device].model_validate(answer.json()).items}


def test_the_qr_has_the_id_the_database_keeps_for_it(qr: Pairing) -> None:
    made = make(qr, "Caja QR id")
    stored = qr.one(
        "select id from public.device_pairing_code where code_hash = %s", (sha256(made.code),)
    )
    assert made.id == stored


def test_the_paired_tablet_names_its_qr_in_the_list_and_the_pairing_answer(qr: Pairing) -> None:
    made = make(qr, "Caja QR 1")
    paired = pair(qr, made.code)
    assert paired.device.pairing_code_id == made.id
    assert listed(qr)[paired.device.id].pairing_code_id == made.id
    renamed = qr.api.patch(
        f"/v1/devices/{paired.device.id}", json={"name": "Barra"}, headers=qr.bearer(OWNER)
    )
    assert renamed.status_code == 200, renamed.text
    assert Device.model_validate(renamed.json()).pairing_code_id == made.id
    assert listed(qr, MANAGER)[paired.device.id].pairing_code_id == made.id


def test_a_tablet_paired_again_names_the_new_qr(qr: Pairing) -> None:
    first = make(qr, "Caja QR 2")
    paired = pair(qr, first.code)
    gone = qr.api.delete(f"/v1/devices/{paired.device.id}", headers=qr.bearer(OWNER))
    assert gone.status_code == 204
    second = make(qr, "Caja QR 2")
    assert second.id != first.id
    pair(qr, second.code, paired.device.id)
    assert listed(qr)[paired.device.id].pairing_code_id == second.id


def test_active_only_leaves_out_an_un_paired_tablet(qr: Pairing) -> None:
    kept = pair(qr, make(qr, "Caja QR 3").code).device.id
    gone = pair(qr, make(qr, "Caja QR 4").code).device.id
    assert qr.api.delete(f"/v1/devices/{gone}", headers=qr.bearer(OWNER)).status_code == 204
    everything = listed(qr)
    active = listed(qr, active="true")
    assert gone in everything and everything[gone].revoked_at is not None
    assert kept in active and gone not in active
    assert all(d.revoked_at is None for d in active.values())
    assert set(listed(qr, active="false")) == set(everything)


def test_active_only_pages_by_active_devices(qr: Pairing) -> None:
    ids = [pair(qr, make(qr, f"Caja QR p{n}").code).device.id for n in range(3)]
    assert qr.api.delete(f"/v1/devices/{ids[1]}", headers=qr.bearer(OWNER)).status_code == 204
    seen: list[UUID] = []
    cursor: str | None = None
    while True:
        query: dict[str, Any] = {
            "active": "true",
            "limit": 1,
            **({"cursor": cursor} if cursor else {}),
        }
        answer = qr.api.get("/v1/devices", params=query, headers=qr.bearer(OWNER))
        assert answer.status_code == 200, answer.text
        page = Page[Device].model_validate(answer.json())
        assert len(page.items) <= 1
        seen += [d.id for d in page.items]
        if page.next_cursor is None:
            break
        cursor = page.next_cursor
    assert ids[0] in seen and ids[2] in seen and ids[1] not in seen
