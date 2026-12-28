"""#1837 (contract v0.207.0, proposed, "ultima-llamada"): `PUT /v1/pos/kitchen` against the
database, and the kitchen in the snapshot and the pull.

The cook calls it in their own PIN session; a manager with their PIN's proof of this very change
(the state and the minutes are signed: a proof of a last call of 15 minutes never passes for a
close, nor for 30 minutes). A waiter is refused, a clock more than 5 minutes ahead of the server's
is `422`, and an older mark is answered `applied: false` with what stands. The server's clock is
the test's (`route_rig.Clock`: `T0` plus a minute).
"""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from pin_session_rig import Pins, pin_rig
from push_rig import T0, Rig
from route_rig import Clock, auth, proof_key, seal_pins, session
from test_kitchen_close_db_1837 import AUDIT, forget

from tamal_contracts import pin
from tamal_contracts.kitchen import KitchenMarkResult, KitchenState, KitchenStatus
from tamal_contracts.sync import PosSnapshot, PullResponse
from tamal_pos_core.availability import sold_out_ends_at

pytestmark = pytest.mark.db

KITCHEN = "/v1/pos/kitchen"
SERVER_NOW = Clock().now  # what the route reads as the server's clock


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with psycopg.connect(db_url, autocommit=True) as admin:
        forget(admin, rig)
        try:
            with pin_rig(rig, db_url) as p:
                yield p
        finally:
            forget(admin, rig)


def by_session(pins: Pins, who: UUID, at: dt.datetime, state: str, **more: Any) -> Any:
    seal_pins(pins.rig)
    s = session(pins.rig, pins.tablet, who, SERVER_NOW - dt.timedelta(minutes=30))
    body = {
        "state": state,
        "changed_at": at.isoformat(),
        "pin_session": s.model_dump(mode="json", exclude={"flags"}),
        **more,
    }
    return pins.api.put(KITCHEN, json=body, headers=auth(pins.token))


def by_manager(
    pins: Pins,
    at: dt.datetime,
    state: str,
    minutes: int | None = None,
    *,
    signs: tuple[str, int | None] | None = None,
) -> Any:
    """The manager's PIN typed on the tablet; the proof signs `signs` (state and minutes) when a
    test wants a proof of another change."""
    if signs is None:
        signs = (state, (minutes or 15) if state == "last_call" else None)
    message = pin.kitchen_authorization_message(
        pins.manager, pins.tablet, pins.rig.here, at, state=signs[0], minutes=signs[1]
    )
    body: dict[str, Any] = {
        "state": state,
        "changed_at": at.isoformat(),
        "authorized_by": str(pins.manager),
        "authorization_proof": pin.prove(proof_key(pins.rig, pins.tablet, pins.manager), message),
    }
    if minutes is not None:
        body["minutes"] = minutes
    return pins.api.put(KITCHEN, json=body, headers=auth(pins.token))


def ends(pins: Pins, at: dt.datetime) -> dt.datetime:
    row = pins.one(
        "select jsonb_build_array(timezone, business_day_cutoff) from public.location"
        " where id = %s",
        (pins.rig.here,),
    )
    return sold_out_ends_at(at, str(row[0]), dt.time.fromisoformat(str(row[1])))


def last_audit(pins: Pins) -> Any:
    return pins.one(
        "select after from public.audit_log where entity_id = %s and action = %s"
        " order by id desc limit 1",
        (pins.rig.here, AUDIT),
    )


def test_the_cook_closes_the_kitchen_in_their_pin_session(pins: Pins) -> None:
    cook = pins.rig.person("kitchen")
    out = by_session(pins, cook, T0, "closed")
    assert out.status_code == 200, out.text
    got = KitchenMarkResult.model_validate(out.json())
    assert got == KitchenMarkResult(
        state=KitchenState.closed,
        changed_at=T0,
        minutes=None,
        closes_at=T0,
        ends_at=ends(pins, T0),
        by=cook,
        applied=True,
        server_time=SERVER_NOW,
    )
    after = last_audit(pins)
    assert (after["via"], after["by"], after["state"]) == ("pin_session", str(cook), "closed")
    assert after["pin_session_id"] is not None


def test_a_manager_calls_the_last_call_with_their_pin(pins: Pins) -> None:
    out = by_manager(pins, T0, "last_call")  # minutes left out: 15
    assert out.status_code == 200, out.text
    got = KitchenMarkResult.model_validate(out.json())
    assert (got.state, got.minutes, got.by, got.applied) == (
        KitchenState.last_call,
        15,
        pins.manager,
        True,
    )
    assert got.closes_at == T0 + dt.timedelta(minutes=15)
    after = last_audit(pins)
    assert (after["via"], after["minutes"], after["pin_session_id"]) == ("manager_pin", 15, None)


def test_a_proof_of_another_change_is_refused(pins: Pins) -> None:
    for state, minutes, signs in (
        ("closed", None, ("last_call", 15)),
        ("last_call", 30, ("last_call", 15)),
        ("open", None, ("closed", None)),
    ):
        out = by_manager(pins, T0, state, minutes, signs=signs)
        assert out.status_code == 403, (state, minutes, out.text)
    assert last_audit(pins) is None


def test_a_waiter_may_not_change_the_kitchen(pins: Pins) -> None:
    out = by_session(pins, pins.rig.person("waiter"), T0, "closed")
    assert out.status_code == 403, out.text
    assert last_audit(pins) is None


def test_a_clock_ahead_is_refused(pins: Pins) -> None:
    out = by_manager(pins, SERVER_NOW + dt.timedelta(minutes=6), "closed")
    assert out.status_code == 422, out.text
    assert out.json()["error"]["code"] == "validation_error"


def test_an_older_mark_is_answered_with_what_stands(pins: Pins) -> None:
    assert by_manager(pins, T0, "closed").status_code == 200
    out = by_manager(pins, T0 - dt.timedelta(minutes=5), "last_call", 20)
    assert out.status_code == 200, out.text
    got = KitchenMarkResult.model_validate(out.json())
    assert (got.applied, got.state, got.changed_at, got.minutes) == (
        False,
        KitchenState.closed,
        T0,
        None,
    )


def test_the_snapshot_and_every_pull_carry_the_kitchen(pins: Pins) -> None:
    where = {"location_id": str(pins.rig.here)}
    first = pins.api.get("/v1/pos/snapshot", params=where, headers=auth(pins.token))
    assert first.status_code == 200, first.text
    snap = PosSnapshot.model_validate(first.json())
    assert snap.kitchen == KitchenStatus(state=KitchenState.open)
    assert by_manager(pins, T0, "last_call", 10).status_code == 200
    pulled = pins.api.get(
        "/v1/pos/sync/pull", params={**where, "cursor": snap.cursor}, headers=auth(pins.token)
    )
    assert pulled.status_code == 200, pulled.text
    page = PullResponse.model_validate(pulled.json())
    standing = KitchenStatus(
        state=KitchenState.last_call,
        changed_at=T0,
        minutes=10,
        closes_at=T0 + dt.timedelta(minutes=10),
        ends_at=ends(pins, T0),
        by=pins.manager,
    )
    assert page.changes.kitchen == standing
    # A page with nothing new carries it too.
    again = pins.api.get(
        "/v1/pos/sync/pull", params={**where, "cursor": page.cursor}, headers=auth(pins.token)
    )
    assert PullResponse.model_validate(again.json()).changes.kitchen == standing
    second = pins.api.get("/v1/pos/snapshot", params=where, headers=auth(pins.token))
    assert PosSnapshot.model_validate(second.json()).kitchen == standing
