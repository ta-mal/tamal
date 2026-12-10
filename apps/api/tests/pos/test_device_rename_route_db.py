"""TM-513: renaming a device against the database (contract 03 section 5.8 "Renaming", #325).

`PATCH /v1/devices/{id}` with `{"name": ...}`: an owner, admin or manager on an account session,
for a device at a location in their scope. It answers the `Device` with its new name, one audit
row `device.renamed` per rename (the names before and after), and changes nothing else: the
device keeps its id, folio prefix and token, so it keeps syncing. An un-paired device can be
renamed. Last write wins. A blank, empty, over-long or unknown-field body is `422`; a device out
of scope, of another restaurant or unknown is `404`; a cashier `403`.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO, Pairing, pairing, sha256
from route_rig import auth

from mermia_api.v1 import device_admin
from tamal_contracts.identity import Device, PairResponse

pytestmark = pytest.mark.db

DEVICES = "/v1/devices"
NOT_FOUND = (404, "not_found", "No lo encontramos.")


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


def rename(qr: Pairing, user: UUID, device: UUID, name: Any) -> Any:
    return qr.api.patch(f"{DEVICES}/{device}", json={"name": name}, headers=qr.bearer(user))


def name_of(qr: Pairing, device: UUID) -> str:
    return str(qr.one("select name from public.pos_device where id = %s", (device,)))


def audit_rows(qr: Pairing, device: UUID) -> list[tuple[Any, ...]]:
    return qr.admin.execute(
        """select actor_user_id, before ->> 'name', after ->> 'name', after ->> 'location_id'
           from public.audit_log where action = 'device.renamed' and entity_id = %s
           order by ts, id""",
        (device,),
    ).fetchall()


def test_a_manager_renames_a_device_and_nothing_else_changes(qr: Pairing) -> None:
    made = paired(qr)
    answer = rename(qr, MANAGER, made.device.id, "Barra")
    assert answer.status_code == 200, answer.text
    assert Device.model_validate(answer.json()) == made.device.model_copy(update={"name": "Barra"})
    assert name_of(qr, made.device.id) == "Barra"
    listed = qr.api.get(DEVICES, headers=qr.bearer(OWNER)).json()["items"]
    assert {d["id"]: d["name"] for d in listed}[str(made.device.id)] == "Barra"
    assert audit_rows(qr, made.device.id) == [(MANAGER, "Caja admin", "Barra", str(CENTRO))]
    # the device keeps its token and its verifier key: it still syncs, nothing is flagged
    snap = qr.api.get(
        "/v1/pos/snapshot", params={"location_id": str(CENTRO)}, headers=auth(made.device_token)
    )
    assert snap.status_code == 200, snap.text


def test_an_owner_renames_a_device_at_any_location(qr: Pairing) -> None:
    polanco = paired(qr, POLANCO)
    answer = rename(qr, OWNER, polanco.device.id, "Terraza")
    assert answer.status_code == 200 and answer.json()["name"] == "Terraza", answer.text


def test_the_last_rename_wins_and_each_one_is_audited(qr: Pairing) -> None:
    made = paired(qr).device.id
    assert rename(qr, OWNER, made, "Uno").status_code == 200
    assert rename(qr, MANAGER, made, "Dos").status_code == 200
    assert rename(qr, MANAGER, made, "Dos").status_code == 200  # the same name is still a rename
    assert name_of(qr, made) == "Dos"
    assert audit_rows(qr, made) == [
        (OWNER, "Caja admin", "Uno", str(CENTRO)),
        (MANAGER, "Uno", "Dos", str(CENTRO)),
        (MANAGER, "Dos", "Dos", str(CENTRO)),
    ]


def test_an_un_paired_device_can_be_renamed(qr: Pairing) -> None:
    made = paired(qr).device.id
    assert qr.api.delete(f"{DEVICES}/{made}", headers=qr.bearer(OWNER)).status_code == 204
    answer = rename(qr, MANAGER, made, "Retirada")
    assert answer.status_code == 200, answer.text
    assert answer.json()["revoked_at"] is not None and answer.json()["name"] == "Retirada"


@pytest.mark.parametrize(
    "name", ["", " ", " \t\n ", "x" * 121, None, 7, ["a"]], ids=repr
)  # fmt: skip
def test_a_blank_or_bad_name_is_422_and_changes_nothing(qr: Pairing, name: Any) -> None:
    made = paired(qr).device.id
    answer = rename(qr, OWNER, made, name)
    assert answer.status_code == 422, answer.text
    assert answer.json()["error"]["code"] == "validation_error"
    assert name_of(qr, made) == "Caja admin" and audit_rows(qr, made) == []


def test_a_name_of_120_characters_is_kept_as_sent(qr: Pairing) -> None:
    made = paired(qr).device.id
    long = " Caja " + "ñ" * 114
    assert len(long) == 120
    answer = rename(qr, OWNER, made, long)
    assert answer.status_code == 200 and answer.json()["name"] == long, answer.text


def test_a_body_with_other_fields_or_none_is_422(qr: Pairing) -> None:
    made = paired(qr).device.id
    extra = qr.api.patch(
        f"{DEVICES}/{made}",
        json={"name": "Barra", "location_id": str(POLANCO)},
        headers=qr.bearer(OWNER),
    )
    empty = qr.api.patch(f"{DEVICES}/{made}", json={}, headers=qr.bearer(OWNER))
    assert (extra.status_code, empty.status_code) == (422, 422)
    assert name_of(qr, made) == "Caja admin"


def test_a_device_out_of_scope_or_unknown_is_404_and_keeps_its_name(qr: Pairing) -> None:
    polanco = paired(qr, POLANCO)
    assert error(rename(qr, MANAGER, polanco.device.id, "Mía")) == NOT_FOUND
    assert error(rename(qr, OWNER, uuid4(), "Nada")) == NOT_FOUND
    assert (
        name_of(qr, polanco.device.id) == "Caja admin" and audit_rows(qr, polanco.device.id) == []
    )


def test_a_cashier_may_not_rename(qr: Pairing) -> None:
    made = paired(qr).device.id
    answer = rename(qr, qr.cashier(), made, "Mía")
    assert error(answer) == (403, "forbidden", "No tienes permiso para hacer esto.")
    assert name_of(qr, made) == "Caja admin" and audit_rows(qr, made) == []


def test_a_device_token_cannot_rename_itself(qr: Pairing) -> None:
    made = paired(qr)
    answer = qr.api.patch(
        f"{DEVICES}/{made.device.id}", json={"name": "Yo"}, headers=auth(made.device_token)
    )
    assert answer.status_code == 401, answer.text
    assert name_of(qr, made.device.id) == "Caja admin"


def test_a_device_id_that_is_not_a_uuid_is_422(qr: Pairing) -> None:
    answer = qr.api.patch(f"{DEVICES}/caja-1", json={"name": "Barra"}, headers=qr.bearer(OWNER))
    assert answer.status_code == 422, answer.text


def test_a_rename_that_waits_too_long_for_a_push_is_503_and_changes_nothing(
    qr: Pairing, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A push holds the device's row until it commits: the manager gets the retryable `503`
    with `Retry-After`, never a request that hangs, and trying again once the push ends works."""
    made = paired(qr)
    monkeypatch.setattr(device_admin, "LOCK_TIMEOUT", "200ms")
    push = psycopg.connect(db_url)
    try:
        # without a limit on the PATCH the test would wait for ever: this ends the push instead
        push.execute("set idle_in_transaction_session_timeout = '3s'")
        push.execute("set local role service_role")
        push.execute(
            "select * from app.pos_push_begin(%s, %s)",
            (made.device.id, sha256(made.device_token)),
        )
        answer = rename(qr, OWNER, made.device.id, "Barra")
    finally:
        push.close()
    assert error(answer)[:2] == (503, "unavailable"), answer.text
    assert answer.headers["Retry-After"].isdigit()
    assert name_of(qr, made.device.id) == "Caja admin" and audit_rows(qr, made.device.id) == []
    assert rename(qr, OWNER, made.device.id, "Barra").status_code == 200
