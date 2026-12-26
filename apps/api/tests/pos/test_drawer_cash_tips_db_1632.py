"""TM-1632 (contract v0.131.0, proposed, recommended default "como-tarjeta"), in the database.

- A cash tip the cashier takes into the drawer on a waiter's table is owed to that waiter: the
  server's corte says it (`tips_owed_to_waiters`) and the drawer expects it until it is paid.
- The cashier's payout of it to her is stored with no flag; the corte then says it paid
  (`tips_paid_to_waiters`) and owes nothing, and the drawer expects that much less.
- A payout of it to another waiter is stored, never refused, flagged `tip_not_theirs`, and pays
  nothing of it.
- A payout from another drawer pays it in this corte too (the server reads it apart), while the
  cash stays in this drawer's count.
"""

from collections.abc import Iterator
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at
from sales_rig import edited
from shift_rig import SENT, Day
from test_closed_shift_cash_db import day
from test_tip_payout_db_1576 import FLOAT, _movement, _open, _report

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

__all__ = ["day"]  # the fixture, shared with the #1487 tests

SALE, TIP = 57900, 5790
PAYOUT = p.CashMovementKind.tip_payout


@pytest.fixture
def table(day: Day) -> Iterator[UUID]:
    """A table of the location, this test's own (#1632: only a cash tip on a table is owed)."""
    rig, area, table = day.rig, uuid4(), uuid4()
    rig.conn.execute(
        "insert into public.dining_area (id, tenant_id, location_id, name)"
        " values (%s, %s, %s, 'TM-1632')",
        (area, rig.tenant, rig.here),
    )
    rig.conn.execute(
        "insert into public.dining_table (id, tenant_id, location_id, area_id, label)"
        " values (%s, %s, %s, %s, 'T1632')",
        (table, rig.tenant, rig.here, area),
    )
    rig.conn.commit()
    yield table
    rig.conn.rollback()
    rig.conn.execute("delete from public.dining_table where id = %s", (table,))
    rig.conn.execute("delete from public.dining_area where id = %s", (area,))
    rig.conn.commit()


def _at_the_drawer(rig: Rig, device: UUID, waiter: UUID, cashier: UUID, shift: UUID,
                   table: UUID) -> p.Order:  # fmt: skip
    """Her table, charged in cash at the register by the cashier with a tip: closed."""
    check = uuid4()
    order = rig.order(device, waiter, [rig.line(device, check, waiter, price=SALE, t=60)],
                      check=check, t=60, table_id=table, table_label="T1632")  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.cash, amount=SALE,
        tip=TIP, created_at=at(80), created_by=cashier, device_id=device, at_table=False,
    )  # fmt: skip
    return edited(order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(81),
                  updated_at=at(81))  # fmt: skip


def _push(rig: Rig, day: Day, movement: p.CashMovement, minute: int) -> list[str]:
    sessions = [rig.session(day.centro, day.cashier, at(minute))]
    answer = rig.push(day.centro, cash=[movement], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == movement.id]
    assert isinstance(result, PushResult) and result.outcome.value == "applied", result
    return list(result.flags)


@pytest.mark.db
def test_a_cash_tip_at_the_drawer_is_owed_to_her_and_paid_to_her_alone(
    day: Day, table: UUID
) -> None:
    rig, waiter, other = day.rig, day.rig.person("waiter"), day.rig.person("waiter")
    shift = _open(day)
    sale = _at_the_drawer(rig, day.centro, waiter, day.cashier, shift.id, table)
    answer = rig.push(day.centro, orders=[sale], shifts=[shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    (stored,) = [r for r in answer.results if r.id == sale.id]
    assert "sync_conflict" not in stored.flags  # the table is the location's
    pay = sale.payments[0].id

    before = _report(day, shift)
    assert before.expected_cash == FLOAT + SALE + TIP
    assert (before.tips_owed_to_waiters, before.tips_paid_to_waiters) == (TIP, 0)

    # to another waiter: stored, flagged, pays nothing of it (its cash still left the drawer)
    wrong = _movement(shift, PAYOUT, TIP, other, day.cashier, pay, 100)
    assert _push(rig, day, wrong, 95) == ["tip_not_theirs"]
    mid = _report(day, shift)
    assert (mid.tips_owed_to_waiters, mid.tips_paid_to_waiters) == (TIP, TIP)
    assert mid.expected_cash == FLOAT + SALE

    honest = _movement(shift, PAYOUT, TIP, waiter, day.cashier, pay, 110)
    assert _push(rig, day, honest, 105) == []
    after = _report(day, shift)
    assert (after.tips_owed_to_waiters, after.tips_paid_to_waiters) == (0, 2 * TIP)
    assert after.expected_cash == FLOAT + SALE + TIP - 2 * TIP


@pytest.mark.db
def test_a_payout_from_another_drawer_pays_it_in_this_corte(day: Day, table: UUID) -> None:
    rig, waiter = day.rig, day.rig.person("waiter")
    shift, other = _open(day), _open(day)
    sale = _at_the_drawer(rig, day.centro, waiter, day.cashier, shift.id, table)
    answer = rig.push(day.centro, orders=[sale], shifts=[shift, other], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    assert _report(day, shift).tips_owed_to_waiters == TIP

    elsewhere = _movement(other, PAYOUT, TIP, waiter, day.cashier, sale.payments[0].id, 100)
    assert _push(rig, day, elsewhere, 95) == []
    report = _report(day, shift)
    assert (report.tips_owed_to_waiters, report.tips_paid_to_waiters) == (0, 0)
    assert report.expected_cash == FLOAT + SALE + TIP
    assert _report(day, other).tips_paid_to_waiters == TIP
