"""#1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90) against the
database.

`GET /v1/reports/voids` gives a manager every dish taken off after the kitchen got it on the
business day's bills, after they are paid: the dish, the table, the amount in centavos, who took
it off, who allowed it and why, with the people named from `public.staff`. The server decides
who is told (`reports.read`: a manager's PIN session yes; a cashier's, a waiter's or a cook's
`403`, which reads nothing) and which day "today" is (its clock and the location's cutoff, as
`GET /v1/reports/sales`). On a day one shift sold, once its bills are closed, the count is that
shift's corte's (an open bill's void is listed at once; the corte counts it when the bill ends)."""

import datetime as dt
from collections.abc import Iterator
from uuid import UUID, uuid4

import pytest
from pin_session_rig import Pins, account, error, pin_rig
from push_rig import T0, Rig, at
from route_rig import auth, seal_pins
from sales_rig import edited
from shift_rig import a_shift
from test_sales_report_db_1757 import _day, _push

from mermia_api.v1 import voids_report as route
from tamal_contracts import pos as p
from tamal_contracts.finance import VoidsReport

pytestmark = pytest.mark.db

PATH = "/v1/reports/voids"


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as made:
        yield made


def _mesa2(rig: Rig, device: UUID, waiter: UUID, manager: UUID, cashier: UUID,
           shift: UUID) -> p.Order:  # fmt: skip
    """`waiter`'s Mesa 2: a $85.00 dish kept and a $45.00 beer taken off after the bar got it,
    with `manager` named as allowing it; paid by `cashier` into `shift` and closed."""
    check = uuid4()
    kept = rig.line(device, check, waiter, price=8500, t=0).model_copy(update={"sent_at": at(1)})
    beer = rig.line(device, check, waiter, price=4500, t=0).model_copy(
        update={
            "sent_at": at(1),
            "void": p.LineVoid(
                at=at(2), by=waiter, authorized_by=manager, reason_code="error_captura",
                note="Era refresco", was_prepared=False,
            ),
        }
    )  # fmt: skip
    order = rig.order(device, waiter, [kept, beer], check=check, t=0, table_label="Mesa 2")
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.cash,
        amount=order.totals.total, created_at=at(20), created_by=cashier, device_id=device,
    )  # fmt: skip
    return edited(
        order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(20), updated_at=at(20)
    )


def test_a_manager_reads_who_voided_what_and_who_allowed_it_after_payment(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    day = _day(rig)
    monkeypatch.setattr(route, "_now", lambda: T0 + dt.timedelta(hours=9))  # 11 p.m.
    ana, marisol, cashier = (rig.person(r) for r in ("waiter", "manager", "cashier"))
    till = rig.device()
    shift = a_shift(till, rig.here, cashier, closed=True)
    mesa2 = _mesa2(rig, till, ana, marisol, cashier, shift.id)
    _push(rig, till, [mesa2], [shift])
    with pin_rig(rig, db_url) as pins:
        token = pins.staff_token(pins.session())  # a manager's PIN session
        answer = pins.api.get(PATH, headers=auth(token))
        assert answer.status_code == 200, answer.text
        report = VoidsReport.model_validate(answer.json())
        assert (report.location_id, report.start, report.end) == (rig.here, day, day)
        assert (report.count, report.amount, report.items_omitted) == (1, 4500, 0)
        [row] = report.items
        assert (row.order_id, row.folio, row.table_label, row.amount) == (
            mesa2.id, mesa2.folio, "Mesa 2", 4500,
        )  # fmt: skip
        assert (row.by, row.authorized_by, row.reason_code, row.note, row.was_prepared) == (
            ana, marisol, "error_captura", "Era refresco", False,
        )  # fmt: skip
        assert set(report.staff_names) == {ana, marisol}
        assert all(report.staff_names.values())
        # the shift's corte counts the same void
        corte = pins.api.get(f"/v1/shifts/{shift.id}", headers=auth(token))
        assert corte.status_code == 200, corte.text
        shift_report = p.ShiftReport.model_validate(corte.json())
        assert (shift_report.voids_count, shift_report.voids_amount) == (1, 4500)
        # another day has none
        other = (day - dt.timedelta(days=1)).isoformat()
        before = pins.api.get(PATH, params={"start": other, "end": other}, headers=auth(token))
        assert VoidsReport.model_validate(before.json()).count == 0


def test_a_cashier_a_waiter_or_a_cook_is_refused_and_reads_no_void(pins: Pins) -> None:
    for role in ("cashier", "waiter", "kitchen"):
        person = pins.rig.person(role)
        seal_pins(pins.rig)
        token = pins.staff_token(pins.session(who=person))
        answer = pins.api.get(PATH, headers=auth(token))
        assert error(answer) == (403, "forbidden"), role
        assert "authorized_by" not in answer.text
    with account(pins, "waiter") as bearer:
        assert error(pins.api.get(PATH, headers=bearer)) == (403, "forbidden")


def test_another_location_one_date_alone_or_a_long_range_is_refused(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    there = {"location_id": str(pins.rig.there)}
    assert error(pins.api.get(PATH, params=there, headers=auth(token))) == (404, "not_found")
    for query in (
        {"start": "2026-12-01"},
        {"start": "2026-12-01", "end": "2026-12-08"},
        {"start": "2026-12-02", "end": "2026-12-01"},
    ):
        answer = pins.api.get(PATH, params=query, headers=auth(token))
        assert error(answer) == (422, "validation_error"), query
    with account(pins, "owner") as bearer:
        assert error(pins.api.get(PATH, headers=bearer)) == (422, "validation_error")
        here = {"location_id": str(pins.rig.here)}
        assert pins.api.get(PATH, params=here, headers=bearer).status_code == 200
