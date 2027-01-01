"""#2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores") against the
database: the closed shifts of the last days, to read a corte again and reprint it from Caja.

`GET /v1/closed-shifts` and `GET /v1/closed-shifts/{id}` need `pos.shift`. A manager (who also
reads reports) gets every closed shift of their locations; a cashier only the shifts she opened,
in a PIN session or with an account linked to her staff row. An open shift is never listed or read
here. Another location, or a shift that is not the caller's, answers `404`; a waiter, the kitchen
and support get `403`."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pin_session_rig import Pins, account, error, pin_rig
from push_rig import Rig
from route_rig import auth, seal_pins
from shift_rig import SENT, a_shift
from v1_rig import token as v1_token

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome

pytestmark = pytest.mark.db

LIST = "/v1/closed-shifts"


class World:
    def __init__(self, rig: Rig) -> None:
        self.beto, self.carla = rig.person("cashier"), rig.person("cashier")
        self.mine = self._pushed(rig, rig.here, self.beto, closed=True)
        self.hers = self._pushed(rig, rig.here, self.carla, closed=True)
        self.open = self._pushed(rig, rig.here, self.beto, closed=False)
        self.there = self._pushed(rig, rig.there, self.beto, closed=True)

    @staticmethod
    def _pushed(rig: Rig, location: UUID, by: UUID, *, closed: bool) -> p.Shift:
        till = rig.device(location)  # a tablet each, so no shift clashes with another
        shift = a_shift(till, location, by, closed=closed)
        answer = rig.push(till, shifts=[shift], sent=SENT)
        assert all(r.outcome is not PushOutcome.rejected for r in answer.results), answer
        return shift


@pytest.fixture
def world(rig: Rig, db_url: str) -> Iterator[tuple[World, Pins]]:
    made = World(rig)  # pushed before `pin_rig` seals the PIN keys the routes read
    with pin_rig(rig, db_url) as pins:
        yield made, pins


def _listed(pins: Pins, headers: dict[str, str], **params: str) -> set[UUID]:
    """Every page, one row at a time, so the walk crosses the cursor."""
    rows: list[p.ClosedShift] = []
    cursor: str | None = None
    for _ in range(50):
        asked = {"limit": "1", **params, **({"cursor": cursor} if cursor else {})}
        answer = pins.api.get(LIST, params=asked, headers=headers)
        assert answer.status_code == 200, answer.text
        items = answer.json()["items"]
        assert len(items) <= 1
        rows += [p.ClosedShift.model_validate(x) for x in items]
        cursor = answer.json()["next_cursor"]
        if cursor is None:
            break
    assert cursor is None, "more pages than the test pushed"
    assert len({row.shift.id for row in rows}) == len(rows), "a row on two pages"
    for row in rows:
        assert row.shift.status is p.ShiftStatus.closed and row.shift.close is not None
        # the row's figures are its corte's, as the server works it out
        corte = pins.api.get(f"{LIST}/{row.shift.id}", headers=headers)
        assert corte.status_code == 200, corte.text
        assert row == p.ClosedShift.of(p.ShiftReport.model_validate(corte.json()))
    return {row.shift.id for row in rows}


def _pin(pins: Pins, who: UUID | None = None) -> dict[str, str]:
    return auth(pins.staff_token(pins.session(who=who)))


@contextmanager
def _person(pins: Pins, role: str, *, here_only: bool, staff: UUID | None = None) -> Iterator[Any]:
    """An account of this role, at the rig's location alone or at every one, linked to `staff`."""
    user, sub, conn = uuid4(), uuid4(), pins.rig.conn
    conn.execute(
        "insert into public.app_user (id, name, auth_user_id) values (%s, 'Prueba', %s)",
        (user, sub),
    )
    conn.execute(
        """insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)
           values (%s, %s, %s, %s, %s)""",
        (pins.rig.tenant, user, role, [pins.rig.here] if here_only else None, not here_only),
    )
    if staff is not None:
        conn.execute("update public.staff set user_id = %s where id = %s", (user, staff))
    conn.commit()
    try:
        yield {"Authorization": f"Bearer {v1_token(sub)}"}
    finally:
        with psycopg.connect(pins.rig.db_url, autocommit=True) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("update public.staff set user_id = null where user_id = %s", (user,))
            admin.execute("delete from public.membership where user_id = %s", (user,))
            admin.execute("delete from public.app_user where id = %s", (user,))


def test_a_cashier_lists_and_opens_only_the_shifts_she_opened(world: tuple[World, Pins]) -> None:
    w, pins = world
    beto = _pin(pins, w.beto)
    seen = _listed(pins, beto)
    assert w.mine.id in seen
    assert w.hers.id not in seen, "another cashier's corte is not hers"
    assert w.open.id not in seen, "an open shift is never listed here"
    assert w.there.id not in seen, "a PIN session reads its tablet's location alone"
    own = pins.api.get(f"{LIST}/{w.mine.id}", headers=beto)
    assert own.status_code == 200, own.text
    report = p.ShiftReport.model_validate(own.json())
    assert w.mine.close is not None
    assert (report.shift.id, report.counted_cash) == (w.mine.id, w.mine.close.counted_cash)
    for other in (w.hers.id, w.open.id, w.there.id, uuid4()):
        assert error(pins.api.get(f"{LIST}/{other}", headers=beto)) == (404, "not_found"), other


def test_a_cashier_with_an_account_reads_her_linked_staff_row_s_shifts(
    world: tuple[World, Pins],
) -> None:
    w, pins = world
    with _person(pins, "cashier", here_only=True, staff=w.beto) as linked:
        seen = _listed(pins, linked)
        assert w.mine.id in seen and w.hers.id not in seen and w.open.id not in seen
    with _person(pins, "cashier", here_only=True) as unlinked:
        assert _listed(pins, unlinked) == set(), "no staff row of hers: no corte is hers"


def test_a_manager_reads_every_closed_shift_of_her_locations(world: tuple[World, Pins]) -> None:
    w, pins = world
    manager = _pin(pins)
    seen = _listed(pins, manager)
    assert {w.mine.id, w.hers.id} <= seen
    assert w.open.id not in seen and w.there.id not in seen
    for shift in (w.mine.id, w.hers.id):
        assert pins.api.get(f"{LIST}/{shift}", headers=manager).status_code == 200
    assert error(pins.api.get(f"{LIST}/{w.open.id}", headers=manager)) == (404, "not_found")


def test_a_manager_of_another_location_is_refused(world: tuple[World, Pins]) -> None:
    w, pins = world
    there = {"location_id": str(pins.rig.there)}
    with _person(pins, "manager", here_only=True) as centro:
        assert error(pins.api.get(LIST, params=there, headers=centro)) == (404, "not_found")
        assert w.there.id not in _listed(pins, centro)
        assert error(pins.api.get(f"{LIST}/{w.there.id}", headers=centro)) == (404, "not_found")
    manager_pin = _pin(pins)
    assert error(pins.api.get(LIST, params=there, headers=manager_pin)) == (404, "not_found")
    with account(pins, "owner") as owner:
        assert w.there.id in _listed(pins, owner, **there), "every location is the owner's"
        assert pins.api.get(f"{LIST}/{w.there.id}", headers=owner).status_code == 200


def test_a_waiter_the_kitchen_and_support_are_refused(world: tuple[World, Pins]) -> None:
    w, pins = world
    for role in ("waiter", "kitchen"):
        person = pins.rig.person(role)
        seal_pins(pins.rig)
        headers = _pin(pins, person)
        for path in (LIST, f"{LIST}/{w.mine.id}"):
            answer = pins.api.get(path, headers=headers)
            assert error(answer) == (403, "forbidden"), (role, path)
            assert "counted_cash" not in answer.text
    with account(pins, "support") as support:
        assert error(pins.api.get(LIST, headers=support)) == (403, "forbidden")
