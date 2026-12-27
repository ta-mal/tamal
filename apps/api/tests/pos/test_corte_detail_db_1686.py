"""#1686 (proposed, recommended default "corte-con-detalle") against the database: the server's
corte lists each void, remake and reversed payment with who did it and who allowed it, and names
those people (`staff_names`, read from `public.staff`). Who gets it is the report's rule (#1666,
the blind count): an open shift's report only to someone who may reopen; a counted one to the
device and to whoever reads reports.

The day of `shift_rig` plus Mesa 2 (a dish taken off after the kitchen got it, with a manager
named as allowing it, and a dish remade) and Mesa 1 ($150.00 by card, reverted by the cashier
with the manager named)."""

from collections.abc import Iterator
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


def _cases(day: Day, shift: p.Shift, waiter: UUID, manager: UUID) -> tuple[p.Order, p.Order]:
    rig, tablet = day.rig, day.centro
    check = uuid4()
    kept = rig.line(tablet, check, waiter, price=4500, t=10).model_copy(update={"sent_at": at(11)})
    taken = rig.line(tablet, check, waiter, price=3000, t=10).model_copy(
        update={
            "sent_at": at(11),
            "void": p.LineVoid(
                at=at(20), by=waiter, authorized_by=manager, reason_code="quality",
                was_prepared=True,
            ),
        }
    )  # fmt: skip
    mesa2 = rig.order(tablet, waiter, [kept, taken], check=check, t=10)
    remake = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.line_remade, at=at(25), by=waiter, device_id=tablet,
        reason_code="mal_hecho", data={"line_id": str(kept.id), "station_id": str(uuid4())},
    )  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash, amount=4500,
        created_at=at(40), created_by=day.cashier, device_id=tablet,
    )  # fmt: skip
    mesa2 = edited(
        mesa2, events=[*mesa2.events, remake], payments=[pay], status=p.OrderStatus.closed,
        closed_at=at(41), updated_at=at(41),
    )  # fmt: skip
    check1 = uuid4()
    mesa1 = rig.order(
        tablet, waiter, [rig.line(tablet, check1, waiter, price=15000, t=12)], check=check1, t=12
    )
    card = p.Payment(
        id=uuid4(), check_id=check1, shift_id=shift.id, method=p.PaymentMethod.card,
        amount=15000, created_at=at(30), created_by=day.cashier, device_id=tablet,
        reversal=p.PaymentReversal(
            at=at(60), by=day.cashier, authorized_by=manager, reason_code="charged_wrong"
        ),
    )  # fmt: skip
    mesa1 = edited(mesa1, payments=[card], updated_at=at(60))
    answer = rig.push(tablet, orders=[mesa2, mesa1], sent=SENT)
    assert [r.code for r in answer.results] == [None, None], answer
    return mesa2, mesa1


def _assert_listed(report: p.ShiftReport, waiter: UUID, manager: UUID, cashier: UUID) -> None:
    assert [(v.amount, v.by, v.authorized_by, v.was_prepared) for v in report.void_items] == [
        (3000, waiter, manager, True)
    ]
    assert [(m.by, m.reason_code) for m in report.remake_items] == [(waiter, "mal_hecho")]
    assert (report.reversed_payments_count, report.reversed_payments_amount) == (1, 15000)
    assert [(r.method, r.by, r.authorized_by) for r in report.reversed_payments] == [
        (p.PaymentMethod.card, cashier, manager)
    ]
    # every person a row names is named, from the staff table
    assert {waiter, manager, cashier} <= set(report.staff_names)


def test_the_counted_corte_lists_each_case_and_names_its_people(day: Day) -> None:
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    _cases(day, day.shift, waiter, manager)
    answer = day.device_get(day.centro, f"/v1/pos/shifts/{day.shift.id}/report")
    assert answer.status_code == 200, answer.text
    report = p.ShiftReport.model_validate(answer.json())
    _assert_listed(report, waiter, manager, day.cashier)
    # the back office reads the same report
    office = day.user_get(OWNER, f"/v1/shifts/{day.shift.id}")
    assert office.json() == answer.json()


def test_an_open_drawers_cases_are_only_for_someone_who_may_reopen(day: Day) -> None:
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    shift = a_shift(day.centro, day.shift.location_id, day.cashier, closed=False)
    answer = day.rig.push(day.centro, shifts=[shift], sent=SENT)
    assert [r.code for r in answer.results] == [None], answer
    _cases(day, shift, waiter, manager)
    path = f"/v1/shifts/{shift.id}"
    device = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    assert device.status_code == 403 and "void_items" not in device.text
    for blind in (day.qr.cashier(), day.qr.cashier("support")):
        refused = day.user_get(blind, path)
        assert refused.status_code == 403 and "reversed_payments" not in refused.text
    seen = day.user_get(MANAGER, path)
    assert seen.status_code == 200, seen.text
    _assert_listed(p.ShiftReport.model_validate(seen.json()), waiter, manager, day.cashier)
