"""#1800 (proposed, recommended default "descuentos-en-corte") against the database: the server's
corte lists each discount and courtesy with its bill and table, reason, who gave it, who allowed it
and when, sums them by reason so the subtotals add up to "Descuentos" and "Cortesías", and names
those people (`staff_names`, read from `public.staff`). Who gets it is the report's rule (#1666,
the blind count): an open shift's report only to someone who may reopen; a counted one to the
device and to whoever reads reports.

The day of `shift_rig` plus Mesa 1: 4 beers at $45.00 with a 50 % staff meal on the whole bill
from the manager, and 2 tacos with one comped by the cashier on the manager's PIN."""

from collections.abc import Iterator
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import MANAGER, OWNER, Pairing
from push_rig import Rig, at
from sales_rig import edited
from shift_rig import SENT, Day, a_shift, push_day, restaurant

from tamal_contracts import pos as p

pytestmark = pytest.mark.db


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


@pytest.fixture
def day(world: tuple[Rig, Pairing]) -> Day:
    return push_day(*world)


def _mesa1(day: Day, shift: p.Shift, boss: UUID, giver: UUID) -> p.Order:
    rig, tablet = day.rig, day.centro
    check = uuid4()
    beers = rig.line(tablet, check, boss, price=4500, qty="4", t=10)
    tacos = rig.line(tablet, check, boss, price=2800, qty="2", t=10).model_copy(
        update={
            "discount": p.Discount(
                kind=p.DiscountKind.courtesy, qty=1, reason_code="queja", at=at(12),
                by=day.cashier, authorized_by=boss,
            )
        }
    )  # fmt: skip
    staff_meal = p.Discount(
        kind=p.DiscountKind.percent, percent=Decimal("50"), reason_code="staff_meal", at=at(13),
        by=giver,
    )  # fmt: skip
    mesa1 = rig.order(
        tablet, boss, [beers, tacos], check=check, t=10, table_label="Mesa 1", discount=staff_meal
    )
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash,
        amount=mesa1.totals.total, created_at=at(40), created_by=day.cashier, device_id=tablet,
    )  # fmt: skip
    mesa1 = edited(
        mesa1, payments=[pay], status=p.OrderStatus.closed, closed_at=at(41), updated_at=at(41)
    )
    answer = day.rig.push(tablet, orders=[mesa1], sent=SENT)
    assert [r.code for r in answer.results] == [None], answer
    return mesa1


def _assert_listed(
    report: p.ShiftReport, mesa1: p.Order, boss: UUID, giver: UUID, cashier: UUID
) -> None:
    # 4 beers $180.00 and one of 2 tacos $28.00 free; 50 % of the $208.00 left
    mine = [d for d in report.discount_items if d.order_id == mesa1.id]
    assert [(d.folio, d.table_label, d.line_id, d.percent, d.amount, d.by) for d in mine] == [
        (mesa1.folio, "Mesa 1", None, Decimal("50"), 10400, giver)
    ]
    assert [(d.reason_code, d.authorized_by, d.at) for d in mine] == [("staff_meal", None, at(13))]
    comped = [c for c in report.courtesy_items if c.order_id == mesa1.id]
    assert [(c.table_label, c.qty, c.amount, c.by, c.authorized_by) for c in comped] == [
        ("Mesa 1", Decimal("1"), 2800, cashier, boss)
    ]
    # the reasons add up to the totals the corte prints
    assert sum(r.amount for r in report.discount_reasons) + report.courtesies == report.discounts
    assert sum(r.amount for r in report.courtesy_reasons) == report.courtesies
    assert ("staff_meal", 1, 10400) in [
        (r.reason_code, r.count, r.amount) for r in report.discount_reasons
    ]
    assert ("queja", 1, 2800) in [
        (r.reason_code, r.count, r.amount) for r in report.courtesy_reasons
    ]
    # every person a row names is named, from the staff table: `giver` only gave the bill's
    assert {boss, giver, cashier} <= set(report.staff_names)


def test_the_counted_corte_lists_each_discount_and_names_its_people(day: Day) -> None:
    boss, giver = day.rig.person("manager"), day.rig.person("manager")
    mesa1 = _mesa1(day, day.shift, boss, giver)
    answer = day.device_get(day.centro, f"/v1/pos/shifts/{day.shift.id}/report")
    assert answer.status_code == 200, answer.text
    _assert_listed(p.ShiftReport.model_validate(answer.json()), mesa1, boss, giver, day.cashier)
    # the back office reads the same report
    office = day.user_get(OWNER, f"/v1/shifts/{day.shift.id}")
    assert office.json() == answer.json()


def test_an_open_drawers_discounts_are_only_for_someone_who_may_reopen(day: Day) -> None:
    boss, giver = day.rig.person("manager"), day.rig.person("manager")
    shift = a_shift(day.centro, day.shift.location_id, day.cashier, closed=False)
    answer = day.rig.push(day.centro, shifts=[shift], sent=SENT)
    assert [r.code for r in answer.results] == [None], answer
    mesa1 = _mesa1(day, shift, boss, giver)
    path = f"/v1/shifts/{shift.id}"
    device = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    assert device.status_code == 403 and "discount_items" not in device.text
    for blind in (day.qr.cashier(), day.qr.cashier("support")):
        refused = day.user_get(blind, path)
        assert refused.status_code == 403
        assert "discount_reasons" not in refused.text and "staff_meal" not in refused.text
    seen = day.user_get(MANAGER, path)
    assert seen.status_code == 200, seen.text
    _assert_listed(p.ShiftReport.model_validate(seen.json()), mesa1, boss, giver, day.cashier)
