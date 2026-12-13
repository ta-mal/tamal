"""TM-141: the QR pairing routes against the database (contract 03 section 5.8).

Create: an owner or a manager makes a QR for a location in scope (201), a cashier cannot (403),
a location out of scope or of another restaurant is 404, a blank name 422; the token is stored
only as a hash and the audit row never carries it. Pair: a new device pairs and its token opens
the snapshot, where the verifier key it got checks a PIN verifier; a lost answer gives a new
token and the same key, but only with the first request's retry secret (#321); 404 is counted
and logged without the token, 429 follows five of them; an old QR (after a new QR was made) is
410 or 409, and 409 `device_id_taken` (another place, or a device still paired) spends and
counts nothing. Answers with a token are never cached.
"""

import logging
from collections.abc import Iterator
from uuid import UUID, uuid4

import pytest
from pairing_rig import (
    ADDRESS,
    CENTRO,
    MANAGER,
    OWNER,
    POLANCO,
    RETRY_SECRET,
    Pairing,
    pairing,
    sha256,
)
from push_rig import Rig
from route_rig import auth, seal_pins

from tamal_contracts import pin
from tamal_contracts.identity import PAIRING_QR_PREFIX, PairingCode, PairingCodeInfo, PairResponse
from tamal_contracts.sync import PosSnapshot

pytestmark = pytest.mark.db

TAKEN_ES = "Esta tablet ya estaba vinculada. Intenta de nuevo."
"""Covers both cases: paired to another place, or still paired here (#321)."""


@pytest.fixture
def qr(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        yield rig


def error(answer: object) -> tuple[int, str, str]:
    body = answer.json()["error"]  # type: ignore[attr-defined]
    return answer.status_code, body["code"], body["message_es"]  # type: ignore[attr-defined]


def create(qr: Pairing, user: UUID, location: UUID, name: str = "Caja 2") -> object:
    return qr.api.post(
        "/v1/devices/pairing-codes",
        json={"location_id": str(location), "device_name": name},
        headers=qr.bearer(user),
    )


# Creating a pairing QR ---------------------------------------------------------------------


def test_an_owner_makes_a_qr_that_is_stored_only_as_a_hash(qr: Pairing) -> None:
    answer = create(qr, OWNER, CENTRO)
    assert answer.status_code == 201, answer.text  # type: ignore[attr-defined]
    made = PairingCode.model_validate(answer.json())  # type: ignore[attr-defined]
    qr.made(made.code)
    assert made.qr_text == PAIRING_QR_PREFIX + made.code and made.location_id == CENTRO
    row = qr.admin.execute(
        """select tenant_id, created_by, device_name, expires_at - created_at
           from public.device_pairing_code where code_hash = %s""",
        (sha256(made.code),),
    ).fetchone()
    assert row is not None and row[1:3] == (OWNER, "Caja 2") and row[3].total_seconds() == 300
    assert qr.one("select count(*) from public.device_pairing_code where code_hash = %s",
                  (made.code,)) == 0  # fmt: skip
    audit = qr.one(
        """select after::text from public.audit_log where action = 'device.pairing_code_created'
           and actor_user_id = %s order by ts desc limit 1""",
        (OWNER,),
    )
    assert audit is not None and "Caja 2" in audit and str(CENTRO) in audit
    assert made.code.removeprefix("tamal_pair_") not in audit and sha256(made.code) not in audit


def test_a_manager_makes_one_for_their_location_only(qr: Pairing) -> None:
    answer = create(qr, MANAGER, CENTRO)
    assert answer.status_code == 201, answer.text  # type: ignore[attr-defined]
    qr.made(answer.json()["code"])  # type: ignore[attr-defined]
    assert error(create(qr, MANAGER, POLANCO)) == (404, "not_found", "No lo encontramos.")


def test_a_cashier_cannot_and_another_restaurant_is_not_found(qr: Pairing) -> None:
    assert error(create(qr, qr.cashier(), CENTRO)) == (
        403,
        "forbidden",
        "No tienes permiso para hacer esto.",
    )
    assert error(create(qr, OWNER, uuid4()))[:2] == (404, "not_found")


# Pairing -----------------------------------------------------------------------------------


def test_a_device_pairs_and_its_token_and_key_work(qr: Pairing, rig: Rig) -> None:
    person = rig.person("waiter")
    seal_pins(rig)
    code = qr.code(rig.here, name="Caja 3")
    looked = qr.look(code)
    assert looked.status_code == 200, looked.text
    assert PairingCodeInfo.model_validate(looked.json()).location.id == rig.here

    answer = qr.pair(code)
    assert answer.status_code == 201, answer.text
    paired = PairResponse.model_validate(answer.json())
    assert (paired.device.name, paired.device.location_id) == ("Caja 3", rig.here)
    assert (paired.tenant.id, paired.device.paired_by) == (rig.tenant, OWNER)
    stored = qr.one("select token_hash from public.pos_device where id = %s", (paired.device.id,))
    assert stored == sha256(paired.device_token)

    snap = qr.api.get(
        "/v1/pos/snapshot", params={"location_id": str(rig.here)}, headers=auth(paired.device_token)
    )
    assert snap.status_code == 200, snap.text
    staff = {s.id: s for s in PosSnapshot.model_validate(snap.json()).staff}
    verifier = staff[person].pin
    assert verifier is not None
    key = pin.unb64(paired.verifier_key_b64)
    assert pin.b64(pin.verifier_hash(key, rig.pin_keys[person])) == verifier.hash_b64


def test_a_lost_answer_gives_a_new_token_and_the_same_key(qr: Pairing) -> None:
    code, device = qr.code(), uuid4()
    first = PairResponse.model_validate(qr.pair(code, device).json())
    again = qr.pair(code, device)
    assert again.status_code == 201, again.text
    second = PairResponse.model_validate(again.json())
    assert second.device_token != first.device_token
    assert second.verifier_key_b64 == first.verifier_key_b64
    assert second.device.folio_prefix == first.device.folio_prefix
    old = qr.api.get(
        "/v1/pos/snapshot", params={"location_id": str(CENTRO)}, headers=auth(first.device_token)
    )
    assert old.status_code == 401, "the first token, which nobody received, is forgotten"


def test_a_repeat_without_the_first_requests_secret_is_not_the_first_device(
    qr: Pairing, caplog: pytest.LogCaptureFixture
) -> None:
    """#321: someone with a photo of the QR and the device id (every order names it) cannot
    get a second token: the repeat needs the retry secret of the request that spent the code.
    The app hears `used`, as for another device; the log says what it was, without secrets."""
    code, device = qr.code(), uuid4()
    first = PairResponse.model_validate(qr.pair(code, device).json())
    with caplog.at_level(logging.WARNING):
        stolen = qr.pair(code, device, retry_secret="x" * 43)
    assert error(stolen) == (409, "pairing_code_used", "Ese código ya se usó. Pide otro.")
    lines = [r.getMessage() for r in caplog.records if "pairing.retry_refused" in r.getMessage()]
    assert len(lines) == 1 and ADDRESS in lines[0] and "x" * 43 not in lines[0]
    still = qr.api.get(
        "/v1/pos/snapshot", params={"location_id": str(CENTRO)}, headers=auth(first.device_token)
    )
    assert still.status_code == 200, "the real tablet's token keeps working"
    stored = qr.one("select retry_hash from public.device_pairing_code where code_hash = %s",
                    (sha256(code),))  # fmt: skip
    assert stored == sha256(RETRY_SECRET), "only the secret's SHA-256 is kept"
    assert wrong_codes(qr) == 0, "a used code is a real token: never a wrong code"
    assert qr.pair(code, device).status_code == 201, "the first device still can"


def test_an_unknown_code_is_404_counted_and_logged_without_the_token(
    qr: Pairing, caplog: pytest.LogCaptureFixture
) -> None:
    unknown = qr.code()
    qr.admin.execute(
        "delete from public.device_pairing_code where code_hash = %s", (sha256(unknown),)
    )
    with caplog.at_level(logging.WARNING):
        answer = qr.pair(unknown)
    assert error(answer) == (
        404,
        "pairing_code_invalid",
        "Ese código no es válido. Pide otro al gerente.",
    )
    assert qr.one("select count(*) from public.device_pairing_failure where address = %s",
                  (ADDRESS,)) == 1  # fmt: skip
    lines = [r.getMessage() for r in caplog.records if "pairing.code_unknown" in r.getMessage()]
    assert len(lines) == 1 and ADDRESS in lines[0]
    secret_part = unknown.removeprefix("tamal_pair_")
    assert all(secret_part not in r.getMessage() and sha256(unknown) not in r.getMessage()
               for r in caplog.records)  # fmt: skip


def test_after_five_unknown_codes_the_address_waits_also_with_a_right_code(
    qr: Pairing, caplog: pytest.LogCaptureFixture
) -> None:
    right = qr.code()
    for _ in range(5):
        assert qr.look("tamal_pair_" + "u" * 43).status_code == 404
    with caplog.at_level(logging.WARNING):
        answer = qr.pair(right)
    assert error(answer) == (429, "rate_limited", "Demasiados intentos. Espera unos minutos.")
    assert 1 <= int(answer.headers["Retry-After"]) <= 600
    assert any("pairing.held_back" in r.getMessage() for r in caplog.records)
    assert qr.one("select used_at from public.device_pairing_code where code_hash = %s",
                  (sha256(right),)) is None  # fmt: skip


def wrong_codes(qr: Pairing) -> int:
    return int(qr.one("select count(*) from public.device_pairing_failure where address = %s",
                      (ADDRESS,)))  # fmt: skip


def spent(qr: Pairing, code: str) -> bool:
    return qr.one("select used_at from public.device_pairing_code where code_hash = %s",
                  (sha256(code),)) is not None  # fmt: skip


def test_an_old_qr_is_410_or_409_after_a_new_qr_and_counts_nothing(qr: Pairing) -> None:
    expired = qr.code(minutes=-1)
    used = qr.code()
    assert qr.pair(used).status_code == 201
    made = create(qr, OWNER, CENTRO)  # a new QR removes old codes, but only day-old ones
    assert made.status_code == 201, made.text  # type: ignore[attr-defined]
    qr.made(made.json()["code"])  # type: ignore[attr-defined]

    assert error(qr.pair(expired)) == (
        410,
        "pairing_code_expired",
        "Ese código ya venció. Pide otro.",
    )
    assert error(qr.look(expired))[:2] == (410, "pairing_code_expired")
    assert error(qr.pair(used)) == (409, "pairing_code_used", "Ese código ya se usó. Pide otro.")
    assert wrong_codes(qr) == 0, "an old QR was a real token: never a wrong code"


def test_a_new_qr_for_the_same_device_ends_the_earlier_unused_one(qr: Pairing) -> None:
    """#624: after "Nuevo QR" the first QR is 410 (never a wrong code); a QR of another name or
    place, one already used, and the new one are untouched."""
    first = create(qr, OWNER, CENTRO, "Barra 7").json()["code"]  # type: ignore[attr-defined]
    other_name = create(qr, OWNER, CENTRO, "Barra 8").json()["code"]  # type: ignore[attr-defined]
    other_place = create(qr, OWNER, POLANCO, "Barra 7").json()["code"]  # type: ignore[attr-defined]
    for code in (first, other_name, other_place):
        qr.made(code)

    second = create(qr, OWNER, CENTRO, "Barra 7").json()["code"]  # type: ignore[attr-defined]
    qr.made(second)

    assert error(qr.look(first))[:2] == (410, "pairing_code_expired")
    assert error(qr.pair(first))[:2] == (410, "pairing_code_expired")
    assert qr.look(second).status_code == 200
    assert qr.look(other_name).status_code == 200
    assert qr.look(other_place).status_code == 200
    assert wrong_codes(qr) == 0, "an ended QR was a real token: never a wrong code"
    assert qr.pair(second).status_code == 201


def test_a_device_id_of_another_place_spends_and_counts_nothing(qr: Pairing) -> None:
    at_centro = PairResponse.model_validate(qr.pair(qr.code()).json()).device.id
    elsewhere = qr.code(POLANCO)
    assert error(qr.pair(elsewhere, at_centro)) == (
        409,
        "device_id_taken",
        TAKEN_ES,
    )
    assert not spent(qr, elsewhere)
    assert wrong_codes(qr) == 0, "checked before any later pairing forgets the wrong codes"
    assert qr.pair(elsewhere).status_code == 201, "with a new id the same code pairs"


def test_a_fresh_qr_cannot_take_over_a_device_that_is_still_paired(qr: Pairing) -> None:
    first = PairResponse.model_validate(qr.pair(qr.code()).json())
    fresh = qr.code(name="Intrusa")
    assert error(qr.pair(fresh, first.device.id)) == (
        409,
        "device_id_taken",
        TAKEN_ES,
    )
    still = qr.api.get(
        "/v1/pos/snapshot", params={"location_id": str(CENTRO)}, headers=auth(first.device_token)
    )
    assert still.status_code == 200, "the paired device keeps working"
    assert qr.one("select name from public.pos_device where id = %s", (first.device.id,)) == (
        first.device.name
    )
    assert not spent(qr, fresh) and wrong_codes(qr) == 0


def test_a_blank_device_name_is_422_and_stores_nothing(qr: Pairing) -> None:
    before = qr.one("select count(*) from public.device_pairing_code")
    answer = create(qr, OWNER, CENTRO, name="  ")
    assert error(answer) == (422, "validation_error", "Revisa los datos e intenta de nuevo.")
    assert [d["field"] for d in answer.json()["error"]["details"]] == ["device_name"]  # type: ignore[attr-defined]
    assert qr.one("select count(*) from public.device_pairing_code") == before


def test_answers_that_carry_a_token_are_never_cached(qr: Pairing) -> None:
    made = create(qr, OWNER, CENTRO)
    assert made.status_code == 201, made.text  # type: ignore[attr-defined]
    code = made.json()["code"]  # type: ignore[attr-defined]
    qr.made(code)
    assert made.headers["Cache-Control"] == "no-store"  # type: ignore[attr-defined]
    looked = qr.look(code)
    assert (looked.status_code, looked.headers.get("Cache-Control")) == (200, "no-store")
    paired = qr.pair(code)
    assert (paired.status_code, paired.headers.get("Cache-Control")) == (201, "no-store")
