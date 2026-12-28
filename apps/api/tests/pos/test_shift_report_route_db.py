"""TM-176, #292: the shift report against the database (contract 03 sections 3 and 5.5).

`GET /v1/pos/shifts/{id}/report` (device token) and `GET /v1/shifts/{id}` (`reports.read`) answer
the same `ShiftReport`, summed by the server from the documents it stored, in centavos:

- what the tablet prints from its own documents (`tamal_pos_core.shift_report` on what it
  pushed) is what the server answers;
- a payment of another location's order that names the shift is in no number (#292);
- held orders and orders before the location's Tamal start date count: the report is the drawer,
  not the sales facts (`docs/decisions/pos-sync.md`, "The shift report sums the drawer, held and
  pre-start sales included");
- a device reads only its own location's shifts; a person only their locations' (`404` else).
"""

from collections.abc import Iterator
from typing import Any

import pytest
from pairing_rig import MANAGER, OWNER, Pairing
from push_rig import Rig, at
from sales_rig import edited
from shift_rig import COUNTED, FLOAT, SENT, Day, gap, push_day, restaurant, sold

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core.shift_report import shift_report

pytestmark = pytest.mark.db

CUTOVER = "2026-10-12"


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


@pytest.fixture
def day(world: tuple[Rig, Pairing]) -> Day:
    return push_day(*world)


def report_of(answer: Any) -> p.ShiftReport:
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json())


def error(answer: Any) -> tuple[int, str]:
    return answer.status_code, answer.json()["error"]["code"]


def device_report(day: Day, device: Any = None, shift: Any = None) -> Any:
    target = shift or day.shift.id
    return day.device_get(device or day.centro, f"/v1/pos/shifts/{target}/report")


def test_the_device_report_in_centavos(day: Day) -> None:
    report = report_of(device_report(day))
    assert report.shift.id == day.shift.id
    assert (report.orders_closed, report.orders_cancelled, report.orders_reopened) == (2, 0, 0)
    assert report.net_sales == 11600 + 5800
    assert report.tax == 1600 + 800  # 11600 - 10000, 5800 - 5000
    assert (report.tips, report.discounts, report.courtesies) == (1000, 0, 0)
    assert (report.voids_count, report.voids_amount) == (0, 0)
    assert report.by_method == [
        p.MethodTotal(method=p.PaymentMethod.cash, count=1, amount=11600, tips=1000),
        p.MethodTotal(method=p.PaymentMethod.card, count=1, amount=5800, tips=0),
    ]
    assert [m.id for m in report.cash_movements] == [day.cash_in.id]
    assert report.expected_cash == FLOAT + 11600 + 1000 + 2000 == 114600
    assert (report.counted_cash, report.difference) == (COUNTED, 400)
    assert report.location_name and report.cashier_name == "Prueba"
    assert report.staff_names == {day.cashier: "Prueba"}


def test_the_server_answers_what_the_tablet_prints(day: Day) -> None:
    served = report_of(device_report(day))
    printed = shift_report(
        day.shift,
        day.held_open(day.centro, day.a, day.b),  # #1822: with the bills it holds open
        [day.cash_in],
        location_name=served.location_name,
        names={day.cashier: "Prueba"},
        shifts=[],
    )
    assert served.model_dump(exclude={"shift", "cash_movements"}) == printed.model_dump(
        exclude={"shift", "cash_movements"}
    )
    # `flags` and (v0.8) `received` are the server's: what it raised and what it received
    server_side = {"flags", "received"}
    assert served.shift.model_dump(exclude=server_side) == day.shift.model_dump(exclude=server_side)
    assert [r.device_id for r in served.shift.received] == [day.centro, day.centro]


def test_the_server_report_lists_each_courtesy_and_names_its_people(day: Day) -> None:
    """#847: the corte's courtesy rows name who gave and who allowed each one, the names read
    from the database (the people of a courtesy are not in the shift's own list of people)."""
    rig = day.rig
    boss = rig.person("manager")
    one = sold(rig, day.centro, day.cashier, day.shift.id, 4000, p.PaymentMethod.card, t=60)
    free = p.Discount(
        kind=p.DiscountKind.courtesy,
        reason_code="birthday",
        at=at(61),
        by=day.cashier,
        authorized_by=boss,
    )
    line = one.lines[0].model_copy(update={"discount": free})
    pushed = edited(one, lines=[line])
    answer = rig.push(day.centro, orders=[pushed], sent=SENT)
    assert all(r.outcome is not PushOutcome.rejected for r in answer.results), answer

    served = report_of(device_report(day))

    assert [(c.folio, c.reason_code, c.by, c.authorized_by) for c in served.courtesy_items] == [
        (pushed.folio, "birthday", day.cashier, boss)
    ]
    assert served.courtesies == served.courtesy_items[0].amount > 0
    assert {day.cashier, boss} <= set(served.staff_names)


def test_another_locations_payment_into_the_shift_is_in_no_number(day: Day) -> None:
    """#292: Polanco's 90.00 cash names Centro's shift. It is stored, and Centro's drawer does not
    expect it."""
    assert day.rig.stored(day.stray.id) is not None
    report = report_of(device_report(day))
    assert report.expected_cash == 114600
    assert report.net_sales == 17400
    assert all(m.amount != 9000 for m in report.by_method)


def test_held_and_pre_start_orders_count_in_the_drawer(day: Day) -> None:
    """No start date: every POS sale of Centro is before it, and no fact is written. The rig's
    pushes carry no PIN sessions, so with a start date they are held (`identity_unverified`).
    Either way the cash was taken: the report counts it."""
    assert gap(day.rig, day.a.id) == "before cut-over"
    before = report_of(device_report(day))
    rig = day.rig
    rig.conn.execute("set local role postgres")
    rig.conn.execute(
        "insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)"
        " values (%s, %s, %s)",
        (rig.tenant, rig.here, CUTOVER),
    )
    rig.conn.commit()
    again = edited_reprojected(day)
    assert gap(day.rig, again) == "held: identity_unverified"
    after = report_of(device_report(day))
    assert after.model_dump(exclude={"shift"}) == before.model_dump(exclude={"shift"})
    assert after.net_sales == 17400 and after.expected_cash == 114600


def edited_reprojected(day: Day) -> Any:
    """Push order A again with a note, so it is projected under the new start date."""
    changed = day.a.model_copy(
        update={
            "note": "mesa junto a la ventana",
            "changed_at": day.a.changed_at.model_copy(update={"note": day.a.closed_at}),
        }
    )
    day.rig.push(day.centro, orders=[changed], sent=day.a.updated_at)
    return day.a.id


def test_the_back_office_report_is_the_devices(day: Day) -> None:
    from_device = device_report(day)
    from_office = day.user_get(OWNER, f"/v1/shifts/{day.shift.id}")
    assert from_office.status_code == 200, from_office.text
    assert from_office.json() == from_device.json()
    manager = day.user_get(MANAGER, f"/v1/shifts/{day.shift.id}")
    assert manager.status_code == 200, manager.text


def test_a_device_reads_only_its_own_locations_shifts(day: Day) -> None:
    assert error(device_report(day, device=day.polanco)) == (404, "not_found")
    assert error(device_report(day, shift=day.rig.devices[0])) == (404, "not_found")
    # #1666 (the blind count): Polanco's own shift is still open, so its corte is not the
    # device's but the owner's (who may reopen)
    mine = device_report(day, device=day.polanco, shift=day.polanco_shift.id)
    assert error(mine) == (403, "forbidden")
    own = report_of(day.user_get(OWNER, f"/v1/shifts/{day.polanco_shift.id}"))
    assert own.counted_cash is None and own.expected_cash == FLOAT
    # the stray payment named Centro's shift: its money is in no number, and since v0.10 (#379)
    # its order's sale is this shift's, open on the tablet that closed the order
    assert (own.net_sales, own.by_method, own.sales_paid_elsewhere) == (9000, [], 9000)


def test_a_person_reads_only_their_locations_shifts(day: Day) -> None:
    polanco = f"/v1/shifts/{day.polanco_shift.id}"
    assert error(day.user_get(MANAGER, polanco)) == (404, "not_found")
    assert day.user_get(OWNER, polanco).status_code == 200


def test_no_token_and_no_permission(day: Day) -> None:
    path = f"/v1/pos/shifts/{day.shift.id}/report"
    assert error(day.qr.api.get(path)) == (401, "unauthenticated")
    cashier = day.qr.cashier()  # an account without reports.read
    assert error(day.user_get(cashier, f"/v1/shifts/{day.shift.id}")) == (403, "forbidden")
