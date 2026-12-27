"""#293 round 2, against the database (contract 03 v0.8, section 5.1 rule 6 and 5.9).

- An early fake close and then the honest close of one shift: both are stored in `received`
  with the tablet that pushed each, the shift is held, and the back office's reads and the shift
  report show both values.
- A person clears it (`app.pos_shift_clear_conflict`): they pick the honest count, an audit row
  is written, the flag goes, the report counts the picked value, and re-pushes of either value
  change nothing. The refusals: a version they never saw, a location that is not theirs, an
  amount no tablet sent without a reason, a count for an open shift, a shift that is not held.
- A recount: proven on the shift's tablet it replaces the count without holding the shift;
  from a tablet where nobody typed that PIN it holds the shift.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import MANAGER, OWNER, POLANCO
from push_rig import Rig, at
from shift_rig import COUNTED, Day, push_day, restaurant
from test_recount_pin_db_175 import _allowed as allowed
from test_shift_conflict_db import SENT, closed, opened, pushed, stored_shift, tablets

from mermia_api.pos.shift_holds import ShiftClearance, clear_conflict
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sales_review import ShiftDecision
from tamal_pos_core import standing_count

pytestmark = pytest.mark.db
__all__ = ["tablets"]  # the fixture, shared with test_shift_conflict_db

CONFLICT = SyncFlag.sync_conflict


def clear(
    rig: Rig, shift_id: UUID, seq: int, user: UUID = OWNER, **decision: Any
) -> ShiftClearance:
    return clear_conflict(
        rig.conn, rig.tenant, shift_id, change_seq=seq, user_id=user,
        decision=ShiftDecision(**decision),
    )  # fmt: skip


def seq_of(rig: Rig, shift_id: UUID) -> int:
    return rig.count("select change_seq from public.pos_shift where id = %s", shift_id)


def audits(rig: Rig, shift_id: UUID, action: str) -> list[tuple[Any, Any]]:
    rows = rig.conn.execute(
        """select before, after from public.audit_log
           where entity_type = 'pos_shift' and entity_id = %s and action = %s order by ts, id""",
        (shift_id, action),
    ).fetchall()
    rig.conn.rollback()
    return [(row[0], row[1]) for row in rows]


def closes(shift: p.Shift) -> list[tuple[UUID | None, int]]:
    return [(r.device_id, r.close.counted_cash) for r in shift.received if r.close]


@pytest.fixture
def day(conn: Any, db_url: str) -> Iterator[Day]:
    with restaurant(conn, db_url) as both:
        yield push_day(*both)


def test_a_fake_early_close_and_the_honest_one_are_both_kept_shown_and_cleared(day: Day) -> None:
    rig, shift = day.rig, day.shift
    path = f"/v1/shifts/{shift.id}"
    # another tablet of Centro pushes an earlier close of the same drawer, counting nothing
    other = rig.device(shift.location_id)
    fake = closed(shift, 150, day.cashier, 0)
    answer = rig.push(other, shifts=[fake], sent=SENT)
    assert CONFLICT in answer.results[0].flags

    kept = stored_shift(rig, shift.id)
    assert kept.close == fake.close  # the earliest close is kept, as before
    assert sorted(closes(kept), key=str) == sorted([(day.centro, COUNTED), (other, 0)], key=str)
    seen = day.user_get(OWNER, path)
    assert seen.status_code == 200, seen.text
    report = p.ShiftReport.model_validate(seen.json())
    assert CONFLICT in report.shift.flags
    assert {count for _, count in closes(report.shift)} == {COUNTED, 0}
    assert (report.counted_cash, report.difference) == (0, -114600)  # the kept one, while held
    listed = day.user_get(OWNER, "/v1/shifts", location_id=str(shift.location_id))
    (row,) = [s for s in listed.json()["items"] if s["id"] == str(shift.id)]
    assert CONFLICT.value in row["flags"] and len(row["received"]) == 3

    # the owner picks the honest count
    seq = seq_of(rig, shift.id)
    done = clear(rig, shift.id, seq, opening_float=100000, counted_cash=COUNTED)
    assert done.code == "cleared" and done.change_seq is not None and done.change_seq > seq
    ((before, after),) = audits(rig, shift.id, "pos_shift.conflict_cleared")
    assert (before["counted_cash"], after["counted_cash"], after["sent_by_a_device"]) == (
        0,
        COUNTED,
        True,
    )
    assert len(before["received"]) == 3
    report = p.ShiftReport.model_validate(day.user_get(OWNER, path).json())
    assert CONFLICT not in report.shift.flags
    assert report.shift.resolution is not None and report.shift.resolution.by == OWNER
    assert (report.opening_float, report.counted_cash, report.difference) == (100000, COUNTED, 400)
    # the same report on the tablet
    tablet = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    assert p.ShiftReport.model_validate(tablet.json()).counted_cash == COUNTED

    # both tablets push what they had again: nothing written, nothing held
    head = rig.head(shift.location_id)
    for device, document in ((other, fake), (day.centro, shift)):
        again = rig.push(device, shifts=[document], sent=SENT)
        assert (again.results[0].outcome.value, CONFLICT in again.results[0].flags) == (
            "unchanged",
            False,
        )
    assert rig.head(shift.location_id) == head
    assert clear(
        rig, shift.id, seq_of(rig, shift.id), opening_float=100000, counted_cash=COUNTED
    ).code == ("not_held")


def held_open_shift(rig: Rig, device: UUID, other: UUID, by: UUID) -> p.Shift:
    shift = opened(uuid4(), device, by, 100000, rig)
    shift = shift.model_copy(update={"location_id": rig.location_of(device)})
    rig.push(device, shifts=[shift], sent=SENT)
    rig.push(other, shifts=[shift.model_copy(update={"opening_float": 1})], sent=SENT)
    kept = stored_shift(rig, shift.id)
    assert CONFLICT in kept.flags
    return kept


def test_what_a_clearance_refuses(rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]) -> None:
    owner_tablet, other_tablet, cashier, _ = tablets
    shift = held_open_shift(rig, owner_tablet, other_tablet, cashier)
    seq = seq_of(rig, shift.id)
    assert clear(rig, shift.id, seq + 1, opening_float=100000, counted_cash=None) == (
        ShiftClearance("changed", seq)
    )
    assert clear(rig, uuid4(), seq, opening_float=100000, counted_cash=None).code == "not_found"
    assert clear(rig, shift.id, seq, uuid4(), opening_float=100000, counted_cash=None).code == (
        "not_found"
    )
    assert clear(rig, shift.id, seq, opening_float=100000, counted_cash=5).code == "invalid"
    assert clear(rig, shift.id, seq, opening_float=99000, counted_cash=None).code == "reason_needed"
    # an amount no tablet sent stands with a reason
    entered = clear(
        rig, shift.id, seq, opening_float=99000, counted_cash=None, reason="Faltaba un billete"
    )
    assert entered.code == "cleared"
    ((_, after),) = audits(rig, shift.id, "pos_shift.conflict_cleared")
    assert (after["opening_float"], after["reason"], after["sent_by_a_device"]) == (
        99000,
        "Faltaba un billete",
        False,
    )
    assert stored_shift(rig, shift.id).resolution is not None


def test_a_manager_of_another_location_is_refused_and_it_is_audited(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    there = POLANCO if rig.here != POLANCO else rig.there
    device, other = rig.device(there), rig.device(there)
    shift = held_open_shift(rig, device, other, rig.person("cashier"))
    refused = clear(
        rig, shift.id, seq_of(rig, shift.id), MANAGER, opening_float=100000, counted_cash=None
    )
    assert refused.code == "forbidden"
    assert [after for _, after in audits(rig, shift.id, "pos_shift.conflict_refused")] == [
        {"reason": "location"}
    ]
    assert CONFLICT in stored_shift(rig, shift.id).flags


def test_a_proven_recount_replaces_the_count_and_an_unproven_one_holds_it(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    owner_tablet, other_tablet, cashier, manager = tablets
    shift = closed(opened(uuid4(), owner_tablet, cashier, 100000, rig), 60, cashier, 100500)
    assert pushed(rig, owner_tablet, shift) == ("applied", [])
    assert shift.close is not None
    recount = shift.close.model_copy(
        update={
            "at": at(65),
            "counted_cash": 100300,
            "difference": 300,
            "recount_reason": "Recontado",
        }
    )
    # #175: the cashier saw her result, so the manager's PIN on her tablet allows the recount
    again = allowed(rig, shift.model_copy(update={"close": recount, "updated_at": at(65)}), manager)
    assert pushed(rig, owner_tablet, again) == ("merged", [])
    stored = stored_shift(rig, shift.id)
    assert stored.close == shift.close and standing_count(stored) == 100300
    assert closes(stored) == [(owner_tablet, 100500), (owner_tablet, 100300)]
    # the recount is in the push's audit row
    assert (
        rig.count(
            "select count(*) from public.audit_log"
            " where entity_id = %s and action = 'pos_shift.push_merged'",
            shift.id,
        )
        == 1
    )
    # the same recount from a tablet where the cashier never typed their PIN holds the shift
    later = recount.model_copy(update={"at": at(66), "counted_cash": 1, "difference": -99999})
    outcome, flags = pushed(rig, other_tablet, again.model_copy(update={"close": later}))
    # (and with no manager's PIN for it, #175)
    assert outcome == "merged"
    assert set(flags) == {CONFLICT, SyncFlag.identity_unverified, SyncFlag.permission_missing}
    assert standing_count(stored_shift(rig, shift.id)) == 100500  # the kept close, while held


def test_a_typed_count_needs_a_reason_when_the_shift_has_no_standing_recount(day: Day) -> None:
    rig, shift = day.rig, day.shift
    other = rig.device(shift.location_id)
    assert (
        CONFLICT
        in rig.push(other, shifts=[closed(shift, 150, day.cashier, 0)], sent=SENT).results[0].flags
    )
    assert stored_shift(rig, shift.id).recount is None
    seq = seq_of(rig, shift.id)
    # a count no tablet sent, with no reason: refused (it used to clear, the comparison being NULL)
    assert clear(rig, shift.id, seq, opening_float=100000, counted_cash=5).code == "reason_needed"
    assert CONFLICT in stored_shift(rig, shift.id).flags
    typed = clear(rig, shift.id, seq, opening_float=100000, counted_cash=5, reason="Recontado")
    assert typed.code == "cleared"
    ((_, after),) = audits(rig, shift.id, "pos_shift.conflict_cleared")
    assert (after["counted_cash"], after["sent_by_a_device"]) == (5, False)
