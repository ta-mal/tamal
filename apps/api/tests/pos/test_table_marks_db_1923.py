"""#1923 (contract v0.258.0, proposed, recommended default "apartar-mesa") against the database.

A waiter holds a free table for 21:00 · García and takes the hold off; a manager puts it out of
service and back; a waiter may not touch the service; another tablet's session, a forged proof or
a table of another location are refused; the snapshot carries the marks; a sale on a held or out
of service table is stored with no flag. The database's clock rule runs the contract's vectors
(`packages/api-contracts/vectors/table_marks.json`) in every order of arrival. Every test takes
its marks off the table it used.
"""

import datetime as dt
import itertools
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pin_session_rig import Pins, pin_rig
from push_rig import Rig, at
from route_rig import auth, push_body, seal_pins, session

from tamal_contracts.pos import PinSession
from tamal_contracts.table_marks import TableMarks

pytestmark = pytest.mark.db

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[4] / "packages/api-contracts/vectors/table_marks.json").read_text()
)


def now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        try:
            yield p
        finally:
            with psycopg.connect(db_url, autocommit=True) as admin:
                admin.execute(
                    "delete from public.pos_table_mark where tenant_id = %s", (rig.tenant,)
                )


def a_table(pins: Pins) -> UUID:
    row = pins.rig.conn.execute(
        """select t.id from public.dining_table t
           join public.dining_area a on a.tenant_id = t.tenant_id and a.id = t.area_id
           where t.tenant_id = %s and t.location_id = %s and t.is_active and a.is_active
           order by t.id limit 1""",
        (pins.rig.tenant, pins.rig.here),
    ).fetchone()
    pins.rig.conn.rollback()
    assert row is not None, "the seed has a table at the location"
    return UUID(str(row[0]))


def person_session(pins: Pins, role: str) -> PinSession:
    who = pins.rig.person(role)
    seal_pins(pins.rig)
    return session(pins.rig, pins.tablet, who, now() - dt.timedelta(minutes=30))


def put(pins: Pins, table: UUID, s: PinSession, at: dt.datetime, **change: Any) -> Any:
    return pins.api.put(
        f"/v1/pos/tables/{table}/marks",
        json={
            "changed_at": at.isoformat(),
            "pin_session": s.model_dump(mode="json", exclude={"flags"}),
            **change,
        },
        headers=auth(pins.token),
    )


def audits(pins: Pins, table: UUID, action: str) -> list[dict[str, Any]]:
    rows = pins.rig.conn.execute(
        "select after from public.audit_log where entity_id = %s and action = %s"
        " and after ->> 'device_id' = %s order by id",
        (table, action, str(pins.tablet)),
    ).fetchall()
    pins.rig.conn.rollback()
    return [r[0] for r in rows]


def test_a_waiter_holds_a_table_and_takes_the_hold_off(pins: Pins) -> None:
    table, waiter = a_table(pins), person_session(pins, "waiter")
    at = now() - dt.timedelta(minutes=2)
    held = put(pins, table, waiter, at, kind="hold", on=True, held_for="21:00", name="García")
    assert held.status_code == 200, held.text
    got = TableMarks.model_validate(held.json())
    assert got.applied and got.hold is not None
    assert (got.hold.held, got.hold.held_for, got.hold.name, got.hold.by) == (
        True,
        "21:00",
        "García",
        waiter.staff_id,
    )
    [after] = audits(pins, table, "table.hold_set")
    assert after["has_name"] is True and "García" not in json.dumps(after)
    assert after["pin_session_id"] == str(waiter.id)
    off = put(pins, table, waiter, at + dt.timedelta(minutes=1), kind="hold", on=False)
    assert off.status_code == 200, off.text
    hold = TableMarks.model_validate(off.json()).hold
    assert hold is not None and (hold.held, hold.name) == (False, None)
    snap = pins.api.get(
        "/v1/pos/snapshot", params={"location_id": str(pins.rig.here)}, headers=auth(pins.token)
    )
    assert snap.status_code == 200, snap.text
    [mine] = [t for t in snap.json()["tables"] if t["id"] == str(table)]
    assert mine["hold"]["held"] is False and mine["service"] is None


def test_a_manager_puts_a_table_out_of_service_and_a_waiter_may_not(pins: Pins) -> None:
    table = a_table(pins)
    waiter, manager = person_session(pins, "waiter"), pins.session(dt.timedelta(minutes=30))
    at = now() - dt.timedelta(minutes=2)
    refused = put(pins, table, waiter, at, kind="out_of_service", on=True)
    assert refused.status_code == 403, refused.text
    out = put(pins, table, manager, at, kind="out_of_service", on=True)
    assert out.status_code == 200, out.text
    assert TableMarks.model_validate(out.json()).service.out_of_service  # type: ignore[union-attr]
    back = put(pins, table, waiter, at + dt.timedelta(seconds=30), kind="out_of_service", on=False)
    assert back.status_code == 403, back.text
    back = put(pins, table, manager, at + dt.timedelta(minutes=1), kind="out_of_service", on=False)
    assert back.status_code == 200, back.text
    assert len(audits(pins, table, "table.service_set")) == 2


@pytest.mark.parametrize("role", ["kitchen"])
def test_a_person_who_may_not_sell_may_not_hold(pins: Pins, role: str) -> None:
    table = a_table(pins)
    answer = put(pins, table, person_session(pins, role), now(), kind="hold", on=True)
    assert answer.status_code == 403, answer.text
    assert audits(pins, table, "table.hold_set") == []


def test_another_tablets_session_a_forged_proof_or_a_table_elsewhere_is_refused(
    pins: Pins,
) -> None:
    table = a_table(pins)
    waiter = pins.rig.person("waiter")
    seal_pins(pins.rig)
    other = pins.rig.device()
    fresh = now() - dt.timedelta(minutes=5)
    good = session(pins.rig, pins.tablet, waiter, fresh)
    for s in (
        session(pins.rig, other, waiter, fresh),  # made on another tablet
        good.model_copy(update={"proof": "A" * 43 + "="}),  # forged
    ):
        answer = put(pins, table, s, now(), kind="hold", on=True)
        assert answer.status_code == 403, answer.text
    elsewhere = put(pins, pins.rig.item, good, now(), kind="hold", on=True)  # not a table
    assert elsewhere.status_code == 404, elsewhere.text
    ahead = put(pins, table, good, now() + dt.timedelta(minutes=10), kind="hold", on=True)
    assert ahead.status_code == 422, ahead.text  # the clock is checked before the session
    assert audits(pins, table, "table.hold_set") == []


PAST = dt.timedelta(days=400)
"""The vectors' instants moved this far back, so none is ahead of the database's clock."""


def _call(pins: Pins, table: UUID, raw: dict[str, Any]) -> bool:
    row = pins.rig.conn.execute(
        "select applied from app.pos_set_table_mark(%s, %s, 'hold', %s, %s, %s, %s, %s, null)",
        (
            pins.tablet,
            table,
            raw["held"],
            raw.get("held_for") if raw["held"] else None,
            raw.get("name") if raw["held"] else None,
            dt.datetime.fromisoformat(raw["at"]) - PAST,
            UUID(raw["by"]),
        ),
    ).fetchone()
    assert row is not None
    return bool(row[0])


def test_the_database_settles_holds_as_the_vectors_say_in_every_order(pins: Pins) -> None:
    """The rule runs with the vectors' own people: each is made a waiter of the location first."""
    table = a_table(pins)
    people = {
        UUID(m["by"])
        for c in VECTORS["hold_orders"] + VECTORS["hold_stands"]
        for m in [
            *c.get("marks", []),
            c.get("held") or {},
            c.get("incoming") or {},
            c.get("ends") or {},
        ]
        if m
    }
    conn = pins.rig.conn
    conn.execute("set local role postgres")
    for who in people:
        conn.execute(
            """insert into public.staff (id, tenant_id, display_name, pos_role)
               values (%s, %s, 'Vector', 'waiter') on conflict (id) do nothing""",
            (who, pins.rig.tenant),
        )
        conn.execute(
            """insert into public.staff_location (tenant_id, staff_id, location_id)
               values (%s, %s, %s) on conflict do nothing""",
            (pins.rig.tenant, who, pins.rig.here),
        )
    conn.execute("set local role service_role")
    try:
        for case in VECTORS["hold_stands"]:
            conn.execute("savepoint v")
            if case["held"] is not None:
                _call(pins, table, case["held"])
            assert _call(pins, table, case["incoming"]) is case["stands"], case["name"]
            conn.execute("rollback to savepoint v")
        for case in VECTORS["hold_orders"]:
            for order in itertools.permutations(case["marks"]):
                conn.execute("savepoint v")
                for mark in order:
                    _call(pins, table, mark)
                held = conn.execute(
                    "select held, held_for, hold_name, hold_changed_at, hold_by"
                    " from public.pos_table_mark where table_id = %s",
                    (table,),
                ).fetchone()
                ends = case["ends"]
                assert held == (
                    ends["held"],
                    ends.get("held_for"),
                    ends.get("name"),
                    dt.datetime.fromisoformat(ends["at"]) - PAST,
                    UUID(ends["by"]),
                ), (case["name"], order)
                conn.execute("rollback to savepoint v")
    finally:
        conn.rollback()


def test_a_sale_on_a_held_and_out_of_service_table_is_stored_with_no_flag(pins: Pins) -> None:
    """Seating a held table always works: the push never refuses a sale for a mark, and flags it
    exactly as it flags the same sale on the table before it was marked."""
    rig, table, tablet = pins.rig, a_table(pins), pins.tablet
    waiter = rig.person("waiter")
    seal_pins(rig)
    ana = session(rig, tablet, waiter, at(-1))

    def sale() -> list[tuple[str, str, list[str]]]:
        check = uuid4()
        order = rig.order(tablet, waiter, [rig.line(tablet, check, waiter)], check=check)
        order = order.model_copy(update={"table_id": table, "table_label": "7"})
        body = push_body(tablet, rig.here, orders=[order], sessions=[ana])
        answer = pins.api.post("/v1/pos/sync/push", json=body, headers=auth(pins.token))
        assert answer.status_code == 200, answer.text
        stored = rig.stored(order.id)
        assert stored is not None and stored.table_id == table
        return [
            (r["entity"], r["outcome"], r["flags"])
            for r in answer.json()["results"]
            if r["entity"] == "order"
        ]

    before = sale()
    assert before == [("order", "applied", [])], before
    manager = pins.session(dt.timedelta(minutes=30))
    marked = now() - dt.timedelta(minutes=2)
    assert (
        put(pins, table, manager, marked, kind="hold", on=True, held_for="21:00").status_code == 200
    )
    assert put(pins, table, manager, marked, kind="out_of_service", on=True).status_code == 200
    assert sale() == before
