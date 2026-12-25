"""#1487 (contract v0.94.0, proposed, recommended default "siguiente-turno"), in the database.

- A receipt in the next open shift that names the closed shift (`CashMovement.from_shift_id`) is
  stored and read back; one made by a person who may not reopen is flagged `permission_missing`
  (the server's check of the manager's PIN), never refused.
- The closed shift's report counts it as received after the close, and its waiter's pending
  drops by it (`HandIn.received_after_close`).
- The snapshot keeps the closed shift that left the cash (`left_shifts`) and the receipt, so a
  waiter's phone that downloads one stops showing it.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO
from push_rig import T0, Rig, at, waiters_collect
from route_rig import auth
from sales_rig import edited
from shift_rig import SENT, Day, push_day, restaurant

from tamal_contracts import pos as p
from tamal_contracts.sync import PosSnapshot

LEFT = 13700


@pytest.fixture
def day(conn: Any, db_url: str) -> Iterator[Day]:
    with restaurant(conn, db_url) as both:
        waiters_collect(db_url, CENTRO, True)
        try:
            yield push_day(*both)
        finally:
            waiters_collect(db_url, CENTRO, False)


def _table_sale(rig: Rig, device: UUID, waiter: UUID, shift: UUID) -> p.Order:
    check = uuid4()
    one = rig.line(device, check, waiter, price=LEFT, t=60)
    order = rig.order(device, waiter, [one], check=check, t=60)
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.cash,
        amount=order.totals.total, created_at=at(80), created_by=waiter, device_id=device,
        at_table=True,
    )  # fmt: skip
    return edited(
        order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(81), updated_at=at(81)
    )


def _shifts(day: Day, manager: UUID, waiter: UUID) -> tuple[p.Shift, p.Shift]:
    """A Centro shift a manager closed leaving the waiter's table cash with her, and the next."""
    rig, device = day.rig, day.centro
    first = p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=device, business_date=T0.date(),
        opened_at=at(-50), opened_by=manager, opening_float=100000,
        status=p.ShiftStatus.open, updated_at=at(-50),
    )  # fmt: skip
    sale = _table_sale(rig, device, waiter, first.id)
    close = p.ShiftClose(
        at=at(120), by=manager, counted=[p.DenominationCount(denomination=100000, count=1)],
        counted_cash=100000, expected_cash=100000, difference=0, opening_float=100000,
        hand_ins_left=[p.HandInLeft(staff_id=waiter, amount=sale.totals.total)],
    )  # fmt: skip
    closed = first.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(120)}
    )
    answer = rig.push(device, orders=[sale], shifts=[first], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = rig.push(device, shifts=[closed], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    following = p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=device, business_date=T0.date(),
        opened_at=at(130), opened_by=day.cashier, opening_float=50000,
        status=p.ShiftStatus.open, updated_at=at(130),
    )  # fmt: skip
    rig.push(device, shifts=[following], sent=SENT)
    return closed, following


def _receipt(closed: p.Shift, into: p.Shift, waiter: UUID, by: UUID) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=into.id, kind=p.CashMovementKind.cash_in, amount=LEFT,
        reason_code="waiter_hand_in", from_staff_id=waiter, from_shift_id=closed.id,
        created_at=at(140), created_by=by, device_id=into.device_id,
    )  # fmt: skip


def _recent(day: Day, closed: p.Shift) -> None:
    """Closed within `LEFT_SHIFTS_DAYS` of the server's clock, so the snapshot sends it: the rig's
    day is fixed in the past, and the set-once guard keeps `closed_at` (moved with triggers off,
    as menu_rig does)."""
    with psycopg.connect(day.rig.db_url) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute(
            "update public.pos_shift set closed_at = now() - interval '1 day' where id = %s",
            (closed.id,),
        )


def _snapshot(day: Day) -> PosSnapshot:
    seen = day.qr.api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(CENTRO)},
        headers=auth(day.tokens[day.centro]),
    )
    assert seen.status_code == 200, seen.text
    return PosSnapshot.model_validate(seen.json())


def _hand_in(day: Day, shift: p.Shift, waiter: UUID) -> p.HandIn:
    seen = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    assert seen.status_code == 200, seen.text
    report = p.ShiftReport.model_validate(seen.json())
    (mine,) = [h for h in report.hand_ins if h.staff_id == waiter]
    return mine


@pytest.mark.db
def test_the_next_shift_receives_what_a_closed_one_left(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    before = _hand_in(day, closed, waiter)
    assert (before.pending, before.received_after_close) == (LEFT, 0)

    # the snapshot keeps the closed shift that left it, so a phone still shows it
    _recent(day, closed)
    snap = _snapshot(day)
    assert closed.id in {s.id for s in snap.left_shifts}

    receipt = _receipt(closed, following, waiter, manager)
    # TM-1527: behind the manager's PIN session, or the receipt is held and receives nothing
    sessions = [day.rig.session(day.centro, manager, at(135))]
    answer = day.rig.push(day.centro, cash=[receipt], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == receipt.id]
    assert result.outcome.value == "applied", result
    assert result.flags == [], result

    after = _hand_in(day, closed, waiter)
    assert (after.pending, after.received_after_close) == (0, LEFT)
    snap = _snapshot(day)
    kept = {m.id: m for m in snap.cash_movements}
    assert kept[receipt.id].from_shift_id == closed.id
    # and the open shift counts it as its own drawer's cash, not as her table cash of today
    report = p.ShiftReport.model_validate(
        day.device_get(day.centro, f"/v1/pos/shifts/{following.id}/report").json()
    )
    assert report.expected_cash == following.opening_float + LEFT
    assert [h for h in report.hand_ins if h.staff_id == waiter] == []


@pytest.mark.db
def test_a_corrected_receipt_comes_with_its_correction_after_its_shift_closed(day: Day) -> None:
    """Review of #1487: the correction is in the receiving shift and names no closed shift."""
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    _recent(day, closed)
    receipt = _receipt(closed, following, waiter, manager)
    fix = p.CashMovement(
        id=uuid4(), shift_id=following.id, kind=p.CashMovementKind.correction, amount=-3700,
        reason_code="counted_wrong", corrects_id=receipt.id, created_at=at(150),
        created_by=manager, device_id=following.device_id,
    )  # fmt: skip
    close = p.ShiftClose(
        at=at(160), by=manager, counted_cash=60000, expected_cash=60000, difference=0,
        opening_float=following.opening_float,
    )  # fmt: skip
    done = following.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(160)}
    )
    # TM-1527: behind the manager's PIN session, or the correction is held and counts for nothing
    sessions = [day.rig.session(day.centro, manager, at(135))]
    day.rig.push(day.centro, cash=[receipt, fix], sessions=sessions, sent=SENT)
    day.rig.push(day.centro, shifts=[done], sent=SENT)

    kept = {m.id for m in _snapshot(day).cash_movements}
    assert {receipt.id, fix.id} <= kept
    after = _hand_in(day, closed, waiter)
    assert (after.pending, after.received_after_close) == (3700, LEFT - 3700)


@pytest.mark.db
def test_a_receipt_by_someone_who_may_not_reopen_is_flagged_not_refused(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    receipt = _receipt(closed, following, waiter, day.cashier)
    answer = day.rig.push(day.centro, cash=[receipt], sent=SENT)
    (result,) = answer.results
    assert result.outcome.value == "applied", result
    assert p.SyncFlag.permission_missing in result.flags
