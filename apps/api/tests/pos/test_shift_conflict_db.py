"""#293: two tablets that disagree about a shift, against the database (contract 03 v0.8,
section 5.1 rule 6 and section 5.2).

A push that brings another opening or another close of a stored shift is stored with
`sync_conflict`, which stays; the stored shift keeps its first opening and its earliest close.
An identical re-push writes nothing and takes no sync number. The shift report the server
answers (`GET /v1/pos/shifts/{id}/report`) is summed from the kept opening and close and carries
the flag.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import T0, Rig, at
from shift_rig import COUNTED, Day, push_day, restaurant

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushResponse

pytestmark = pytest.mark.db


SENT = at(70)
"""When the tests push: after every instant they push, so nothing is `clock_skew`."""


def answer_of(response: PushResponse) -> tuple[str, list[SyncFlag]]:
    (result,) = response.results
    return result.outcome.value, result.flags


def pushed(rig: Rig, device: UUID, shift: p.Shift) -> tuple[str, list[SyncFlag]]:
    return answer_of(rig.push(device, shifts=[shift], sent=SENT))


def stored_shift(rig: Rig, shift_id: UUID) -> p.Shift:
    row = rig.conn.execute(
        "select app.pos_shift_document(%s, %s)::text", (rig.tenant, shift_id)
    ).fetchone()
    rig.conn.rollback()
    assert row is not None and row[0] is not None
    return p.Shift.model_validate_json(row[0])


def opened(shift_id: UUID, device: UUID, by: UUID, opening_float: int, rig: Rig) -> p.Shift:
    return p.Shift(
        id=shift_id, location_id=rig.here, device_id=device, business_date=T0.date(),
        opened_at=at(-30), opened_by=by, opening_float=opening_float,
        status=p.ShiftStatus.open, updated_at=at(-30),
    )  # fmt: skip


def closed(shift: p.Shift, minutes: float, by: UUID, counted: int) -> p.Shift:
    close = p.ShiftClose(
        at=at(minutes), by=by, counted_cash=counted, expected_cash=shift.opening_float,
        difference=counted - shift.opening_float,
        counted=[p.DenominationCount(denomination=100, count=counted // 100)],
    )  # fmt: skip
    return shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": close.at}
    )


@pytest.fixture
def tablets(rig: Rig) -> tuple[UUID, UUID, UUID, UUID]:
    """The owner's tablet and another tablet of the same location, each with its person's PIN
    session, so no flag but the one under test is raised."""
    owner_tablet, other_tablet = rig.device(), rig.device()
    cashier, other = rig.person("cashier"), rig.person("manager")
    rig.push(owner_tablet, sessions=[rig.session(owner_tablet, cashier, at(-40))])
    rig.push(other_tablet, sessions=[rig.session(other_tablet, other, at(-40))])
    return owner_tablet, other_tablet, cashier, other


def test_a_tablet_that_pushed_first_does_not_take_the_opening_silently(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    owner_tablet, other_tablet, cashier, other = tablets
    shift_id = uuid4()
    hostile = closed(opened(shift_id, other_tablet, other, 0, rig), -20, other, 0)
    assert pushed(rig, other_tablet, hostile) == ("applied", [])

    head = rig.head()
    owners = opened(shift_id, owner_tablet, cashier, 100000, rig)
    assert pushed(rig, owner_tablet, owners) == (
        "merged",
        [SyncFlag.sync_conflict],
    )
    kept = stored_shift(rig, shift_id)
    assert (kept.device_id, kept.opened_by, kept.opening_float) == (other_tablet, other, 0)
    assert kept.close == hostile.close and kept.flags == [SyncFlag.sync_conflict]
    assert rig.head() > head

    # the same push again: nothing written, no sync number, and the flag stays
    head = rig.head()
    assert pushed(rig, owner_tablet, owners) == (
        "unchanged",
        [SyncFlag.sync_conflict],
    )
    assert rig.head() == head
    assert stored_shift(rig, shift_id).flags == [SyncFlag.sync_conflict]


def test_another_close_is_flagged_and_the_earliest_stands(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    owner_tablet, other_tablet, cashier, other = tablets
    shift = opened(uuid4(), owner_tablet, cashier, 100000, rig)
    assert pushed(rig, owner_tablet, shift) == ("applied", [])
    owners_close = closed(shift, 60, cashier, 100500)
    assert pushed(rig, owner_tablet, owners_close) == ("merged", [])

    # the other tablet copied the opening from a pull and pushes an earlier close
    earlier = closed(shift, 50, other, 0)
    assert pushed(rig, other_tablet, earlier) == (
        "merged",
        [SyncFlag.sync_conflict],
    )
    kept = stored_shift(rig, shift.id)
    assert kept.close == earlier.close and kept.flags == [SyncFlag.sync_conflict]
    # the owner's close again: it does not stand, nothing is written, and the flag stays
    assert pushed(rig, owner_tablet, owners_close) == (
        "unchanged",
        [SyncFlag.sync_conflict],
    )
    assert stored_shift(rig, shift.id).close == earlier.close


def test_an_identical_closed_re_push_writes_nothing(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    owner_tablet, _, cashier, _ = tablets
    shift = closed(opened(uuid4(), owner_tablet, cashier, 100000, rig), 60, cashier, 100500)
    assert pushed(rig, owner_tablet, shift) == ("applied", [])
    head = rig.head()
    assert pushed(rig, owner_tablet, shift) == ("unchanged", [])
    assert rig.head() == head
    assert stored_shift(rig, shift.id).flags == []


@pytest.fixture
def day(conn: Any, db_url: str) -> Iterator[Day]:
    with restaurant(conn, db_url) as both:
        yield push_day(*both)


def test_the_report_of_a_flagged_shift_counts_the_kept_close(day: Day) -> None:
    path = f"/v1/pos/shifts/{day.shift.id}/report"
    before = p.ShiftReport.model_validate(day.device_get(day.centro, path).json())
    assert SyncFlag.sync_conflict not in before.shift.flags

    # another tablet of the location pushes a second count, after the first
    late = closed(day.shift, 250, day.cashier, 1)
    answer = day.rig.push(day.rig.device(day.shift.location_id), shifts=[late], sent=at(300))
    assert SyncFlag.sync_conflict in answer.results[0].flags

    answer_now = day.device_get(day.centro, path)
    assert answer_now.status_code == 200, answer_now.text
    after = p.ShiftReport.model_validate(answer_now.json())
    assert SyncFlag.sync_conflict in after.shift.flags
    assert after.shift.close == day.shift.close
    assert (after.counted_cash, after.difference) == (COUNTED, 400)
    assert after.model_dump(exclude={"shift"}) == before.model_dump(exclude={"shift"})
