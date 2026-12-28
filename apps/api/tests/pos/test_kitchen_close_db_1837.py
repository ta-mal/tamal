"""#1837 (contract v0.245.0, proposed, recommended default "ultima-llamada") against the database.

The kitchen mark of a location (`app.pos_set_kitchen_state`): the shared vectors'
(`packages/api-contracts/vectors/kitchen_state.json`) marks of several devices end the same in
every order of arrival, a fresh location row each time; what the sync documents carry
(`Reader.kitchen`, the snapshot's and every pull's) reads as the vectors' `status` says; only a
person who holds `pos.sold_out` at the location may change it; a clock ahead of the server's is
refused; each applied change writes one audit row, a repeat or a mark that loses none. Every test
removes the location's mark and its audit rows (`forget`).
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
from push_rig import Rig
from route_rig import SECRETS

from mermia_api.pos.documents import Reader
from tamal_contracts.kitchen import KitchenState, KitchenStatus
from tamal_pos_core.availability import sold_out_ends_at
from tamal_pos_core.kitchen import KitchenMark, closes_at, kitchen_status

pytestmark = pytest.mark.db

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[4] / "packages/api-contracts/vectors/kitchen_state.json").read_text()
)
SET = (
    "select state, changed_at, minutes, by, ends_at, applied"
    " from app.pos_set_kitchen_state(%s, %s, %s, %s, %s, %s, %s)"
)
AUDIT = "location.kitchen_state_set"
Admin = psycopg.Connection[Any]


def now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def forget(admin: Admin, rig: Rig) -> None:
    """The location's kitchen mark and its audit rows, gone: no mark, the kitchen is open."""
    admin.execute("set session_replication_role = replica")
    try:
        admin.execute(
            "delete from public.pos_kitchen_state where tenant_id = %s and location_id = %s",
            (rig.tenant, rig.here),
        )
        admin.execute(
            "delete from public.audit_log where tenant_id = %s and entity_id = %s and action = %s",
            (rig.tenant, rig.here, AUDIT),
        )
    finally:
        admin.execute("set session_replication_role = origin")


def place(admin: Admin, rig: Rig) -> tuple[str, dt.time]:
    row = admin.execute(
        "select timezone, business_day_cutoff from public.location where id = %s", (rig.here,)
    ).fetchone()
    assert row is not None
    return str(row[0]), row[1]


def stand(
    admin: Admin, rig: Rig, mark: KitchenMark, ends_at: dt.datetime | None = None
) -> dt.datetime:
    """The location's mark as a device's change left it, written as it stands; its end."""
    ends = ends_at or sold_out_ends_at(mark.changed_at, *place(admin, rig))
    admin.execute(
        """insert into public.pos_kitchen_state
             (tenant_id, location_id, state, minutes, changed_at, changed_by, ends_at)
           values (%s, %s, %s, %s, %s, %s, %s)""",
        (rig.tenant, rig.here, mark.state.value, mark.minutes, mark.changed_at, mark.by, ends),
    )
    return ends


@pytest.fixture
def kitchen(rig: Rig, db_url: str) -> Iterator[Admin]:
    with psycopg.connect(db_url, autocommit=True) as admin:
        forget(admin, rig)
        try:
            yield admin
        finally:
            forget(admin, rig)


def held(admin: Admin, rig: Rig) -> tuple[Any, ...] | None:
    row = admin.execute(
        "select state, changed_at, minutes, changed_by from public.pos_kitchen_state"
        " where tenant_id = %s and location_id = %s",
        (rig.tenant, rig.here),
    ).fetchone()
    return None if row is None else tuple(row)


def audits(admin: Admin, rig: Rig) -> list[tuple[Any, Any]]:
    rows = admin.execute(
        "select before, after from public.audit_log where tenant_id = %s and entity_id = %s"
        " and action = %s order by id",  # uuid v7: by time
        (rig.tenant, rig.here, AUDIT),
    ).fetchall()
    return [(r[0], r[1]) for r in rows]


def test_marks_of_several_devices_end_the_same_in_every_order(rig: Rig, kitchen: Admin) -> None:
    """The vectors' people 1 < 2 are two rig people with `pos.sold_out` in the order of their ids;
    a mark with no person is a third (in the vectors such marks only ever meet each other). Every
    instant is moved two days back from now (the database refuses a clock ahead of its own)."""
    tablet = rig.device()
    one, two = sorted([rig.person("kitchen"), rig.person("manager")], key=str)
    nobody = rig.person("kitchen")
    people: dict[str | None, UUID] = {
        "00000000-0000-4000-8000-000000000001": one,
        "00000000-0000-4000-8000-000000000002": two,
        None: nobody,
    }
    shift = dt.datetime(2026, 12, 27, 6, tzinfo=dt.UTC) - (now() - dt.timedelta(days=2))
    where = place(kitchen, rig)

    def at(raw: str) -> dt.datetime:
        return dt.datetime.fromisoformat(raw) - shift

    def expected(m: dict[str, Any]) -> tuple[Any, ...]:
        return (m["state"], at(m["at"]), m["minutes"], people[m["by"]])

    for case in VECTORS["orders"]:
        for order in itertools.permutations(case["marks"]):
            forget(kitchen, rig)
            for m in order:
                row = kitchen.execute(
                    SET,
                    (tablet, m["state"], m["minutes"], at(m["at"]), people[m["by"]], None, None),
                ).fetchone()
                assert row is not None
                answer, applied = tuple(row[:4]), row[5]
                assert answer == held(kitchen, rig), (case["name"], order, m)
                assert applied is (answer == expected(m)), (case["name"], order, m)
                assert row[4] == sold_out_ends_at(row[1], *where)
            assert held(kitchen, rig) == expected(case["ends"]), (case["name"], order)


def _mark(raw: dict[str, Any] | None) -> KitchenMark | None:
    if raw is None:
        return None
    return KitchenMark(
        KitchenState(raw["state"]),
        dt.datetime.fromisoformat(raw["at"]),
        raw["minutes"],
        None if raw["by"] is None else UUID(raw["by"]),
    )


def _instant(raw: str | None) -> dt.datetime | None:
    return None if raw is None else dt.datetime.fromisoformat(raw)


@pytest.mark.parametrize("case", VECTORS["status"], ids=lambda c: c["name"])
def test_the_document_reads_as_the_vectors_say(
    rig: Rig, kitchen: Admin, case: dict[str, Any]
) -> None:
    """What a snapshot and every pull carry (`Reader.kitchen`), read with `kitchen_status` at the
    vector's server clock."""
    written = _mark(case["mark"])
    ends = None
    if written is not None:
        ends = stand(kitchen, rig, written, _instant(case["ends_at"]) or written.changed_at)
    doc = Reader(kitchen, rig.tenant, rig.here, b"", SECRETS).kitchen()
    if written is None:
        assert doc == KitchenStatus(state=KitchenState.open)
    else:
        assert (doc.state, doc.changed_at, doc.minutes, doc.by) == (
            written.state,
            written.changed_at,
            written.minutes,
            written.by,
        )
        assert doc.closes_at == closes_at(written)
        assert doc.ends_at == (None if written.state is KitchenState.open else ends)
    read = None if doc.changed_at is None else KitchenMark(doc.state, doc.changed_at, doc.minutes)
    status, closing = kitchen_status(read, doc.ends_at, dt.datetime.fromisoformat(case["now"]))
    assert (status.value, closing) == (case["status"], _instant(case["closes_at"]))


def test_only_a_person_with_pos_sold_out_here_changes_the_kitchen(rig: Rig, kitchen: Admin) -> None:
    tablet = rig.device()
    at = now() - dt.timedelta(minutes=1)
    for who in (rig.person("waiter"), rig.person("cashier"), rig.person("kitchen", linked=False)):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            kitchen.execute(SET, (tablet, "closed", None, at, who, "pin_session", None))
    assert held(kitchen, rig) is None and audits(kitchen, rig) == []
    cook = rig.person("kitchen")
    row = kitchen.execute(SET, (tablet, "closed", None, at, cook, "pin_session", None)).fetchone()
    assert row is not None and row[5] is True
    assert held(kitchen, rig) == ("closed", at, None, cook)


def test_a_clock_ahead_of_the_servers_is_refused_never_moved(rig: Rig, kitchen: Admin) -> None:
    tablet, cook = rig.device(), rig.person("kitchen")
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        kitchen.execute(
            SET, (tablet, "closed", None, now() + dt.timedelta(minutes=6), cook, None, None)
        )
    assert held(kitchen, rig) is None
    ahead = now() + dt.timedelta(minutes=4)
    row = kitchen.execute(SET, (tablet, "last_call", 15, ahead, cook, None, None)).fetchone()
    assert row is not None and row[5] is True and row[1] == ahead


def test_the_shape_of_a_mark_is_checked(rig: Rig, kitchen: Admin) -> None:
    tablet, cook = rig.device(), rig.person("kitchen")
    at = now() - dt.timedelta(minutes=1)
    for state, minutes in (("closed", 15), ("last_call", None), ("last_call", 121), ("x", None)):
        with pytest.raises(psycopg.errors.InvalidParameterValue):
            kitchen.execute(SET, (tablet, state, minutes, at, cook, None, None))
    assert held(kitchen, rig) is None


def test_each_applied_change_is_audited_and_a_repeat_or_a_loser_is_not(
    rig: Rig, kitchen: Admin
) -> None:
    tablet, cook, manager = rig.device(), rig.person("kitchen"), rig.person("manager")
    session, at = uuid4(), now() - dt.timedelta(minutes=10)
    ends = sold_out_ends_at(at, *place(kitchen, rig))
    first = (tablet, "last_call", 15, at, cook, "pin_session", session)
    row = kitchen.execute(SET, first).fetchone()
    assert row is not None and tuple(row) == ("last_call", at, 15, cook, ends, True)
    ((before, after),) = audits(kitchen, rig)
    assert before is None
    assert (after["state"], after["minutes"], after["by"], after["via"]) == (
        "last_call",
        15,
        str(cook),
        "pin_session",
    )
    assert (after["pin_session_id"], after["device_id"]) == (str(session), str(tablet))
    assert dt.datetime.fromisoformat(after["changed_at"]) == at
    assert dt.datetime.fromisoformat(after["ends_at"]) == ends
    # The same mark again, and an older one: what stands is answered, nothing is written.
    again = kitchen.execute(SET, first).fetchone()
    assert again is not None and tuple(again) == ("last_call", at, 15, cook, ends, True)
    older = at - dt.timedelta(minutes=1)
    lost = kitchen.execute(
        SET, (tablet, "closed", None, older, manager, "manager_pin", None)
    ).fetchone()
    assert lost is not None and tuple(lost) == ("last_call", at, 15, cook, ends, False)
    assert len(audits(kitchen, rig)) == 1
    later = at + dt.timedelta(minutes=1)
    closed = kitchen.execute(
        SET, (tablet, "closed", None, later, manager, "manager_pin", None)
    ).fetchone()
    assert closed is not None and closed[5] is True
    _, (before, after) = audits(kitchen, rig)
    assert (before["state"], before["minutes"], before["by"]) == ("last_call", 15, str(cook))
    assert (after["state"], after["minutes"], after["via"], after["pin_session_id"]) == (
        "closed",
        None,
        "manager_pin",
        None,
    )
