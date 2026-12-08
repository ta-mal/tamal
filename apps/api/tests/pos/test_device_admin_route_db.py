"""TM-159: listing and un-pairing devices against the database (contract 03 sections 2 and 5.8).

`GET /v1/devices`: an owner or a manager, on an account session, lists the devices of the
locations in their scope (a manager of Centro never sees Polanco's), un-paired ones included with
`revoked_at`, in pages; never a token hash. A cashier gets `403`.

`DELETE /v1/devices/{id}`: `204`, and from then on the device's token answers `401
device_revoked` on every `/v1/pos` route; the device stays in the list with `revoked_at`; one
audit row `device.revoked`; a second call changes nothing. A device out of scope, of another
restaurant or unknown is `404`, and stays paired. What the device had not sent arrives once it is
paired again with a new QR, flagged `identity_unverified` (its verifier key is new); the spent QR
of its first pairing no longer brings it back.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO, Pairing, pairing
from push_rig import Rig, at
from route_rig import auth, give_token, push_body, seal_pins, session

from tamal_contracts.common import Page
from tamal_contracts.identity import Device, PairResponse

pytestmark = pytest.mark.db

DEVICES = "/v1/devices"
PUSH = "/v1/pos/sync/push"
REVOKED = (401, "device_revoked", "Este dispositivo fue desvinculado. Hay que vincularlo de nuevo.")


@pytest.fixture
def qr(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        yield rig


def error(answer: Any) -> tuple[int, str, str]:
    body = answer.json()["error"]
    return answer.status_code, body["code"], body["message_es"]


def paired(qr: Pairing, location: UUID = CENTRO, name: str = "Caja admin") -> PairResponse:
    answer = qr.pair(qr.code(location, name=name))
    assert answer.status_code == 201, answer.text
    return PairResponse.model_validate(answer.json())


def listed(qr: Pairing, user: UUID, **params: Any) -> dict[UUID, Device]:
    """Every device the user's list shows, page after page."""
    seen: dict[UUID, Device] = {}
    cursor: str | None = None
    while True:
        query = {**params, **({"cursor": cursor} if cursor else {})}
        answer = qr.api.get(DEVICES, params=query, headers=qr.bearer(user))
        assert answer.status_code == 200, answer.text
        page = Page[Device].model_validate(answer.json())
        seen.update({d.id: d for d in page.items})
        if page.next_cursor is None:
            return seen
        cursor = page.next_cursor


def revoke(qr: Pairing, user: UUID, device: UUID) -> Any:
    return qr.api.delete(f"{DEVICES}/{device}", headers=qr.bearer(user))


def pos_calls(qr: Pairing, token: str, device: UUID) -> list[Any]:
    """The device's three `/v1/pos` calls with its token."""
    where = {"location_id": str(CENTRO)}
    return [
        qr.api.get("/v1/pos/snapshot", params=where, headers=auth(token)),
        qr.api.get("/v1/pos/sync/pull", params={**where, "cursor": "c1.0.0"}, headers=auth(token)),
        qr.api.post(PUSH, json=push_body(device, CENTRO), headers=auth(token)),
    ]


# Listing ----------------------------------------------------------------------------------------


def test_an_owner_lists_every_device_and_never_a_token(qr: Pairing) -> None:
    centro, polanco = paired(qr), paired(qr, POLANCO, "Barra")
    answer = qr.api.get(DEVICES, headers=qr.bearer(OWNER))
    assert answer.status_code == 200, answer.text
    assert all(set(d) == set(Device.model_fields) for d in answer.json()["items"])
    assert centro.device_token not in answer.text
    devices = listed(qr, OWNER)
    assert devices[centro.device.id] == centro.device
    assert devices[polanco.device.id].name == "Barra"


def test_a_manager_lists_only_their_locations_and_a_filter_narrows_it(qr: Pairing) -> None:
    centro, polanco = paired(qr), paired(qr, POLANCO)
    mine = listed(qr, MANAGER)
    assert centro.device.id in mine and polanco.device.id not in mine
    assert polanco.device.id not in listed(qr, MANAGER, location_id=str(POLANCO))
    only_polanco = listed(qr, OWNER, location_id=str(POLANCO))
    assert polanco.device.id in only_polanco and centro.device.id not in only_polanco
    assert {d.location_id for d in only_polanco.values()} == {POLANCO}


def test_the_list_comes_in_pages(qr: Pairing) -> None:
    made = {paired(qr).device.id for _ in range(3)}
    first = qr.api.get(DEVICES, params={"limit": 1}, headers=qr.bearer(OWNER))
    assert first.status_code == 200, first.text
    assert len(first.json()["items"]) == 1 and first.json()["next_cursor"] is not None
    assert made <= set(listed(qr, OWNER, limit=1))


def test_a_cashier_may_neither_list_nor_un_pair(qr: Pairing) -> None:
    device = paired(qr)
    cashier = qr.cashier()
    forbidden = (403, "forbidden", "No tienes permiso para hacer esto.")
    assert error(qr.api.get(DEVICES, headers=qr.bearer(cashier))) == forbidden
    assert error(revoke(qr, cashier, device.device.id)) == forbidden
    assert qr.one("select revoked_at from public.pos_device where id = %s",
                  (device.device.id,)) is None  # fmt: skip


# Un-pairing -------------------------------------------------------------------------------------


def test_un_pairing_ends_the_token_at_once_on_every_pos_route(qr: Pairing) -> None:
    device = paired(qr)
    assert [a.status_code for a in pos_calls(qr, device.device_token, device.device.id)][:1] == [
        200
    ]
    answer = revoke(qr, MANAGER, device.device.id)
    assert answer.status_code == 204, answer.text
    assert [error(a) for a in pos_calls(qr, device.device_token, device.device.id)] == [REVOKED] * 3
    still = listed(qr, OWNER)[device.device.id]
    assert still.revoked_at is not None and still.folio_prefix == device.device.folio_prefix
    audit = qr.admin.execute(
        """select actor_user_id, after ->> 'location_id' from public.audit_log
           where action = 'device.revoked' and entity_id = %s""",
        (device.device.id,),
    ).fetchall()
    assert audit == [(MANAGER, str(CENTRO))]


def test_un_pairing_twice_changes_nothing_the_second_time(qr: Pairing) -> None:
    device = paired(qr).device.id
    assert revoke(qr, OWNER, device).status_code == 204
    when = qr.one("select revoked_at from public.pos_device where id = %s", (device,))
    again = revoke(qr, OWNER, device)
    assert again.status_code == 204, again.text
    assert qr.one("select revoked_at from public.pos_device where id = %s", (device,)) == when
    assert qr.one("select count(*) from public.audit_log where action = 'device.revoked'"
                  " and entity_id = %s", (device,)) == 1  # fmt: skip


def test_a_device_out_of_scope_or_unknown_is_404_and_stays_paired(qr: Pairing) -> None:
    polanco = paired(qr, POLANCO)
    not_found = (404, "not_found", "No lo encontramos.")
    assert error(revoke(qr, MANAGER, polanco.device.id)) == not_found
    assert error(revoke(qr, OWNER, uuid4())) == not_found
    assert qr.one("select revoked_at from public.pos_device where id = %s",
                  (polanco.device.id,)) is None  # fmt: skip
    snap = qr.api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(POLANCO)},
        headers=auth(polanco.device_token),
    )
    assert snap.status_code == 200, snap.text


def test_a_device_id_that_is_not_a_uuid_is_422(qr: Pairing) -> None:
    answer = qr.api.delete(f"{DEVICES}/caja-1", headers=qr.bearer(OWNER))
    assert answer.status_code == 422, answer.text


# What it had not sent ---------------------------------------------------------------------------


def test_unsent_sales_arrive_flagged_once_the_device_is_paired_again(qr: Pairing, rig: Rig) -> None:
    tablet = rig.device()
    qr.devices.append(tablet)  # its audit rows are removed with the pairing rig's
    token = give_token(rig, tablet)
    waiter = rig.person("waiter")
    seal_pins(rig)
    check = uuid4()
    sale = rig.order(tablet, waiter, [rig.line(tablet, check, waiter)], check=check)
    body = push_body(
        tablet, rig.here, orders=[sale], sessions=[session(rig, tablet, waiter, at(-1))]
    )

    assert revoke(qr, OWNER, tablet).status_code == 204
    assert error(qr.api.post(PUSH, json=body, headers=auth(token))) == REVOKED
    assert rig.stored(sale.id) is None, "a revoked device stores nothing"

    again = qr.pair(qr.code(rig.here, name="Caja de vuelta"), tablet)
    assert again.status_code == 201, again.text
    back = PairResponse.model_validate(again.json())
    assert back.device.id == tablet and back.device.revoked_at is None
    assert listed(qr, OWNER)[tablet].revoked_at is None
    pushed = qr.api.post(PUSH, json=body, headers=auth(back.device_token))
    assert pushed.status_code == 200, pushed.text
    assert [(r["entity"], r["outcome"], r["flags"]) for r in pushed.json()["results"]] == [
        ("pin_session", "applied", ["identity_unverified"]),
        ("order", "applied", ["identity_unverified"]),
    ]
    assert rig.stored(sale.id) is not None
    assert error(qr.api.post(PUSH, json=body, headers=auth(token)))[:2] == (
        401,
        "unauthenticated",
    ), "the old token is forgotten: only the new one works"


def test_the_spent_qr_of_its_first_pairing_does_not_bring_it_back(qr: Pairing) -> None:
    first = qr.code()
    device = PairResponse.model_validate(qr.pair(first).json()).device.id
    assert revoke(qr, OWNER, device).status_code == 204
    assert error(qr.pair(first, device)) == (
        409,
        "pairing_code_used",
        "Ese código ya se usó. Pide otro.",
    )
