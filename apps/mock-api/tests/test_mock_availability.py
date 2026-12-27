"""#1244: a manager marks a dish sold out from a paired tablet (contract v0.58.0): the proof, the
permission, the clock that settles two changes, and what the next pull carries."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts.availability import ItemAvailability, proof_subject
from tamal_contracts.identity import PairResponse
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import ALWAYS_PAIRS, proof_keys
from tamal_mock_api.state import STATE

client = TestClient(app)
NOW = dt.datetime.now(dt.UTC)
# The last dish of the demo menu: no other test of the shared mock marks it or sells it.
LAST = demo.MENU_ITEMS[-1].id


def _tablet() -> tuple[PairResponse, bytes]:
    paired = client.post(
        "/v1/devices/pair",
        json={
            "code": ALWAYS_PAIRS,
            "device_id": str(uuid4()),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": "r" * 42 + "w",
        },
    )
    assert paired.status_code == 201, paired.text
    pairing = PairResponse.model_validate(paired.json())
    return pairing, proof_keys(pin.unb64(pairing.verifier_key_b64))[demo.MARISOL]


def _put(
    item: UUID,
    available: bool,
    at: dt.datetime,
    *,
    who: UUID = demo.MARISOL,
    subject: str | None = None,
    tablet: tuple[PairResponse, bytes] | None = None,
) -> Any:
    pairing, key = tablet or _tablet()
    message = pin.authorization_message(
        who, pairing.device.id, subject or proof_subject(available), item, at
    )
    return client.put(
        f"/v1/pos/menu-items/{item}/availability",
        json={
            "is_available": available,
            "changed_at": at.isoformat(),
            "authorized_by": str(who),
            "authorization_proof": pin.prove(key, message),
        },
        headers={"Authorization": f"Bearer {pairing.device_token}"},
    )


def _restore(item: UUID) -> None:
    STATE.availability_clock.pop(item, None)
    held = next(m for m in STATE.menu_items() if m.id == item)
    if not held.is_available:
        STATE.change_menu_item(held.model_copy(update={"is_available": True, "sold_out": None}))


def test_a_manager_marks_a_dish_sold_out_and_back_and_the_pull_carries_it() -> None:
    item = LAST
    try:
        tablet = _tablet()
        out = _put(item, False, NOW, tablet=tablet)
        assert out.status_code == 200, out.text
        got = ItemAvailability.model_validate(out.json())
        assert (got.is_available, got.applied, got.changed_at) == (False, True, NOW)
        assert next(m for m in STATE.menu_items() if m.id == item).is_available is False
        back = _put(item, True, NOW + dt.timedelta(seconds=5), tablet=tablet)
        assert ItemAvailability.model_validate(back.json()).applied is True
        assert next(m for m in STATE.menu_items() if m.id == item).is_available is True
    finally:
        _restore(item)


def test_the_latest_clock_wins_whatever_the_order_of_arrival() -> None:
    item = LAST
    try:
        tablet = _tablet()
        later = NOW + dt.timedelta(minutes=1)
        assert _put(item, True, later, tablet=tablet).json()["applied"] is True
        # A mark made earlier on a tablet that was offline arrives last: it loses.
        stale = _put(item, False, NOW, tablet=tablet)
        got = ItemAvailability.model_validate(stale.json())
        assert (got.applied, got.is_available, got.changed_at) == (False, True, later)
        assert next(m for m in STATE.menu_items() if m.id == item).is_available is True
        # The same change twice is the same answer.
        again = _put(item, True, later, tablet=tablet)
        assert again.json()["applied"] is True
    finally:
        _restore(item)


def test_a_proof_for_another_subject_dish_or_person_is_refused() -> None:
    item = LAST
    try:
        assert _put(item, False, NOW, subject="void").status_code == 403
        # A proof that marked a dish sold out never puts it back.
        assert _put(item, True, NOW, subject="item_sold_out").status_code == 403
        assert _put(item, False, NOW, who=demo.ANA).status_code == 403  # a waiter holds no pos.void
        assert next(m for m in STATE.menu_items() if m.id == item).is_available is True
    finally:
        _restore(item)


def test_a_dish_that_is_not_on_the_menu_is_not_found() -> None:
    assert _put(uuid4(), False, NOW).status_code == 404


def test_a_clock_ahead_of_the_server_is_refused_and_changes_nothing() -> None:
    item = LAST
    try:
        far = dt.datetime.now(dt.UTC) + dt.timedelta(days=3)
        answer = _put(item, False, far)
        assert answer.status_code == 422
        assert answer.json()["error"]["code"] == "validation_error"
        # Nothing was stored: an honest mark right after is applied.
        got = ItemAvailability.model_validate(_put(item, False, NOW).json())
        assert got.applied is True
    finally:
        _restore(item)


def test_at_an_equal_clock_sold_out_wins_in_any_order() -> None:
    item = LAST
    at = dt.datetime.now(dt.UTC) - dt.timedelta(minutes=1)
    try:
        assert ItemAvailability.model_validate(_put(item, True, at).json()).applied is True
        out = ItemAvailability.model_validate(_put(item, False, at).json())
        assert (out.is_available, out.applied) == (False, True)
        back = ItemAvailability.model_validate(_put(item, True, at).json())
        assert (back.is_available, back.applied) == (False, False)
    finally:
        _restore(item)
