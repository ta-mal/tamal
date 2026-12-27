"""#1664 (contract v0.145.0, proposed, recommended default "cocina-agota"): the cook marks a dish
agotado from Cocina, and back, in their own PIN session with no manager's PIN; a person without
`pos.sold_out`, another tablet's session, a forged proof or a session out of its window cannot."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts.availability import ItemAvailability
from tamal_contracts.identity import PairResponse
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import ALWAYS_PAIRS, proof_keys
from tamal_mock_api.state import STATE

client = TestClient(app)
# The last dish of the demo menu: the mark tests of #1244 use it too, and each puts it back.
LAST = demo.MENU_ITEMS[-1].id


def _tablet() -> tuple[PairResponse, dict[UUID, bytes]]:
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
    return pairing, proof_keys(pin.unb64(pairing.verifier_key_b64))


def _session(
    tablet: tuple[PairResponse, dict[UUID, bytes]],
    who: UUID,
    started: dt.datetime,
    *,
    device: UUID | None = None,
) -> dict[str, Any]:
    pairing, keys = tablet
    session_id = uuid4()
    on = device or pairing.device.id
    proof = pin.prove(keys[who], pin.session_message(session_id, who, on, started))
    return {
        "id": str(session_id),
        "staff_id": str(who),
        "device_id": str(on),
        "started_at": started.isoformat(),
        "proof": proof,
    }


def _put(
    tablet: tuple[PairResponse, dict[UUID, bytes]],
    available: bool,
    at: dt.datetime,
    session: dict[str, Any],
) -> Any:
    return client.put(
        f"/v1/pos/menu-items/{LAST}/availability",
        json={"is_available": available, "changed_at": at.isoformat(), "pin_session": session},
        headers={"Authorization": f"Bearer {tablet[0].device_token}"},
    )


def _shown() -> bool:
    return next(m for m in STATE.menu_items() if m.id == LAST).is_available


def _restore() -> None:
    STATE.availability_clock.pop(LAST, None)
    held = next(m for m in STATE.menu_items() if m.id == LAST)
    if not held.is_available:
        STATE.change_menu_item(held.model_copy(update={"is_available": True, "sold_out": None}))


def test_the_cook_marks_a_dish_agotado_and_back_with_their_own_pin_session() -> None:
    now = dt.datetime.now(dt.UTC)
    try:
        tablet = _tablet()
        session = _session(tablet, demo.CHUY, now - dt.timedelta(hours=1))
        out = _put(tablet, False, now, session)
        assert out.status_code == 200, out.text
        got = ItemAvailability.model_validate(out.json())
        assert (got.is_available, got.applied, got.changed_at) == (False, True, now)
        assert _shown() is False  # every tablet's next pull carries it
        back = _put(tablet, True, now + dt.timedelta(seconds=3), session)
        assert back.status_code == 200, back.text
        assert ItemAvailability.model_validate(back.json()).applied is True
        assert _shown() is True
    finally:
        _restore()


def test_a_person_without_pos_sold_out_cannot_mark_in_their_session() -> None:
    """A waiter (Ana) and a cashier (Beto) still need a manager's PIN (decision D4)."""
    now = dt.datetime.now(dt.UTC)
    try:
        tablet = _tablet()
        for who in (demo.ANA, demo.BETO):
            refused = _put(tablet, False, now, _session(tablet, who, now - dt.timedelta(minutes=5)))
            assert refused.status_code == 403, (who, refused.text)
        assert _shown() is True
    finally:
        _restore()


def test_a_session_of_another_tablet_a_forged_proof_or_out_of_its_window_cannot_mark() -> None:
    now = dt.datetime.now(dt.UTC)
    try:
        tablet = _tablet()
        other = _session(tablet, demo.CHUY, now - dt.timedelta(minutes=5), device=uuid4())
        forged = {
            **_session(tablet, demo.CHUY, now - dt.timedelta(minutes=5)),
            "proof": "A" * 43 + "=",
        }
        old = _session(tablet, demo.CHUY, now - dt.timedelta(hours=13))
        late = _session(tablet, demo.CHUY, now - dt.timedelta(hours=13))
        before = _session(tablet, demo.CHUY, now - dt.timedelta(minutes=5))
        for session, at in (
            (other, now),
            (forged, now),
            (old, now),  # the 12 hours of the session are over
            (late, now - dt.timedelta(hours=12, minutes=30)),  # dated inside, arrives after
            (before, now - dt.timedelta(minutes=6)),  # dated before the PIN
        ):
            refused = _put(tablet, False, at, session)
            assert refused.status_code == 403, refused.text
        assert _shown() is True
    finally:
        _restore()
