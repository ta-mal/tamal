"""#1728 (contract v0.172.0, proposed, recommended default "agotado-por-hoy"): a mark "Por hoy"
(the default) ends at the start of the location's next business day, decided by the server;
"Hasta que lo quite" stays; the dish's document says who marked it and when."""

import datetime as dt
import itertools
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts.availability import ItemAvailability, SoldOutUntil, proof_subject
from tamal_contracts.identity import PairResponse
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import ALWAYS_PAIRS, proof_keys
from tamal_mock_api.state import STATE
from tamal_pos_core.availability import sold_out_ends_at

client = TestClient(app)
# The second to last dish: the mark tests of #1244 and #1664 use the last one.
DISH = demo.MENU_ITEMS[-2].id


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


def _put(
    tablet: tuple[PairResponse, dict[UUID, bytes]],
    at: dt.datetime,
    *,
    who: UUID = demo.MARISOL,
    until: str | None = None,
    signs: SoldOutUntil | None = None,
    available: bool = False,
) -> Any:
    pairing, keys = tablet
    kind = SoldOutUntil(until) if until is not None else SoldOutUntil.day_end
    subject = proof_subject(available, signs or kind)
    message = pin.authorization_message(who, pairing.device.id, subject, DISH, at)
    body: dict[str, Any] = {
        "is_available": available,
        "changed_at": at.isoformat(),
        "authorized_by": str(who),
        "authorization_proof": pin.prove(keys[who], message),
    }
    if until is not None:
        body["until"] = until
    return client.put(
        f"/v1/pos/menu-items/{DISH}/availability",
        json=body,
        headers={"Authorization": f"Bearer {pairing.device_token}"},
    )


def _held() -> Any:
    return next(m for m in STATE.menu_items() if m.id == DISH)


def _restore() -> None:
    STATE.availability_clock.pop(DISH, None)
    held = _held()
    STATE.change_menu_item(held.model_copy(update={"is_available": True, "sold_out": None}))


def test_por_hoy_is_the_default_and_the_server_says_when_it_ends() -> None:
    now = dt.datetime.now(dt.UTC)
    here = STATE.location[1]
    try:
        out = _put(_tablet(), now)
        assert out.status_code == 200, out.text
        got = ItemAvailability.model_validate(out.json())
        assert got.is_available is False and got.sold_out is not None
        assert got.sold_out.ends_at == sold_out_ends_at(
            now, here.timezone, here.business_day_cutoff
        )
        assert (got.sold_out.since, got.sold_out.by) == (now, demo.MARISOL)
        assert _held().sold_out == got.sold_out  # every tablet's next pull carries who and when
    finally:
        _restore()


def test_hasta_que_lo_quite_has_no_end_and_needs_its_own_proof() -> None:
    now = dt.datetime.now(dt.UTC)
    tablet = _tablet()
    try:
        replayed = _put(tablet, now, until="removed", signs=SoldOutUntil.day_end)
        assert replayed.status_code == 403, replayed.text
        out = _put(tablet, now, until="removed")
        assert out.status_code == 200, out.text
        got = ItemAvailability.model_validate(out.json())
        assert got.is_available is False and got.sold_out is not None
        assert got.sold_out.ends_at is None
    finally:
        _restore()


def test_a_late_por_hoy_of_an_earlier_day_is_kept_and_reads_for_sale() -> None:
    """A tablet offline overnight sends last night's mark: it stands (its clock is the latest)
    but its day is over, so the dish reads for sale at once."""
    yesterday = dt.datetime.now(dt.UTC) - dt.timedelta(hours=25)
    try:
        out = _put(_tablet(), yesterday)
        assert out.status_code == 200, out.text
        got = ItemAvailability.model_validate(out.json())
        assert (got.applied, got.is_available, got.sold_out) == (True, True, None)
    finally:
        _restore()


def test_the_back_office_agotado_over_an_ended_por_hoy_marks_it_again() -> None:
    """Last night's "Por hoy" ended (the stored value is still false): the back office's
    "agotado" is a mark of its own that lasts until put back, never lost as false over false."""
    try:
        assert _put(_tablet(), dt.datetime.now(dt.UTC) - dt.timedelta(hours=25)).status_code == 200
        changed = client.patch(f"/v1/menu/items/{DISH}", json={"is_available": False})
        assert changed.status_code == 200, changed.text
        held = _held()
        assert held.is_available is False and held.sold_out is not None
        assert (held.sold_out.ends_at, held.sold_out.by) == (None, None)
    finally:
        _restore()


def test_reads_show_an_ended_por_hoy_for_sale_and_putting_it_back_forgets_it() -> None:
    """The menu read, the snapshot and the back office read the ended mark as the API's documents
    do; the back office's "hay" over it leaves no stale mark."""
    try:
        assert _put(_tablet(), dt.datetime.now(dt.UTC) - dt.timedelta(hours=25)).status_code == 200
        read = client.get(f"/v1/menu/items/{DISH}").json()
        assert (read["is_available"], read["sold_out"]) == (True, None)
        device = next(m for m in STATE.menu_items() if m.id == DISH)
        assert (device.is_available, device.sold_out) == (True, None)
        stored = next(m for m in STATE.full_menu() if m.id == DISH)
        clock = STATE.availability_clock.get(DISH)
        renamed = client.patch(f"/v1/menu/items/{DISH}", json={"name": stored.name})
        assert (renamed.json()["is_available"], renamed.json()["sold_out"]) == (True, None)
        # "hay" over a dish that already reads for sale changes nothing, as the database does
        changed = client.patch(f"/v1/menu/items/{DISH}", json={"is_available": True})
        assert changed.status_code == 200, changed.text
        assert (changed.json()["is_available"], changed.json()["sold_out"]) == (True, None)
        after = next(m for m in STATE.full_menu() if m.id == DISH)
        assert (after.is_available, after.sold_out) == (stored.is_available, stored.sold_out)
        assert STATE.availability_clock.get(DISH) == clock
    finally:
        _restore()


def test_two_tablets_at_one_instant_end_the_same_in_either_order() -> None:
    """A cook's "Por hoy" and a manager's "Hasta que lo quite" stamped at one instant."""
    now = dt.datetime.now(dt.UTC).replace(microsecond=0)
    ends: list[Any] = []
    for order in itertools.permutations([(demo.MARISOL, "removed"), (demo.CHUY, "day_end")]):
        try:
            tablet = _tablet()
            for who, until in order:
                assert _put(tablet, now, who=who, until=until).status_code == 200
            ends.append(_held().sold_out)
        finally:
            _restore()
    assert ends[0] == ends[1]
    assert ends[0].ends_at is None and ends[0].by == demo.MARISOL
