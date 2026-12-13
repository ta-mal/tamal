"""TM-176: the back office reads orders and shifts against the database (contract 03 section 3).

- `GET /v1/orders`: one `OrderSummary` per order of the caller's locations, filtered by location,
  business date range, status, staff (who opened it or whom it is assigned to) and flags, in
  pages; a `location_id` outside the caller's locations is `404`.
- `GET /v1/orders/{id}`: the order as the server stores it, with its whole trail.
- `GET /v1/shifts`: the shifts of the caller's locations, filtered by location, date and status.
- Held orders and orders before the start date are listed like any other: the list is the POS's,
  not the sales facts'.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO, Pairing
from push_rig import T0, Rig, at
from sales_rig import edited
from shift_rig import SENT, Day, push_day, restaurant

from tamal_contracts import pos as p
from tamal_contracts.common import Page

pytestmark = pytest.mark.db

DAY = T0.date().isoformat()


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


@pytest.fixture
def day(world: tuple[Rig, Pairing]) -> Day:
    return push_day(*world)


def every[T](day: Day, user: UUID, path: str, model: type[T], **params: Any) -> list[T]:
    """Every item the user's list shows, page after page."""
    items: list[T] = []
    cursor: str | None = None
    while True:
        answer = day.user_get(user, path, **params, **({"cursor": cursor} if cursor else {}))
        assert answer.status_code == 200, answer.text
        page = Page[model].model_validate(answer.json())  # type: ignore[valid-type]
        items.extend(page.items)
        if page.next_cursor is None:
            return items
        cursor = page.next_cursor


def orders(day: Day, user: UUID = OWNER, **params: Any) -> dict[UUID, p.OrderSummary]:
    return {o.id: o for o in every(day, user, "/v1/orders", p.OrderSummary, **params)}


def error(answer: Any) -> tuple[int, str]:
    return answer.status_code, answer.json()["error"]["code"]


def test_an_order_row_says_what_the_order_is(day: Day) -> None:
    row = orders(day, location_id=str(CENTRO), start=DAY, end=DAY)[day.a.id]
    stored = day.rig.stored(day.a.id)
    assert stored is not None
    assert row == p.OrderSummary(
        id=day.a.id, location_id=CENTRO, business_date=T0.date(), folio=day.a.folio,
        channel=p.OrderChannel.dine_in, table_label=None, status=p.OrderStatus.closed,
        assigned_to=day.cashier, opened_at=day.a.opened_at, closed_at=day.a.closed_at,
        total=11600, tip=1000, voided_lines=0, has_discount=False, reopen_count=0,
        flags=stored.flags,
    )  # fmt: skip


def test_the_filters_narrow_the_list(day: Day) -> None:
    mine = {day.a.id, day.b.id}
    assert mine <= set(orders(day, location_id=str(CENTRO)))
    assert day.stray.id not in orders(day, location_id=str(CENTRO))
    assert day.stray.id in orders(day, location_id=str(POLANCO))
    assert not mine & set(orders(day, start="2026-12-04"))
    assert not mine & set(orders(day, end="2026-12-02"))
    assert mine <= set(orders(day, status="closed", start=DAY, end=DAY))
    assert not mine & set(orders(day, status="open"))
    staff = orders(day, staff_id=str(day.cashier))
    assert set(staff) == {day.a.id, day.b.id, day.stray.id}
    # the rig's pushes carry no PIN session: every order is `identity_unverified` (held)
    assert mine <= set(orders(day, flagged="true", staff_id=str(day.cashier)))
    assert not mine & set(orders(day, flagged="false", staff_id=str(day.cashier)))


def test_the_list_filters_by_table(day: Day) -> None:
    """#176, contract v0.9: `table_id` lists the orders at that table, of the caller's locations."""
    table, other = uuid4(), uuid4()
    seated = edited(day.a, table_id=table, table_label="7")
    seated = seated.model_copy(
        update={"changed_at": seated.changed_at.model_copy(update={"table": at(250)})}
    )
    answer = day.rig.push(day.centro, orders=[seated], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    assert set(orders(day, table_id=str(table))) == {day.a.id}
    assert orders(day, table_id=str(table))[day.a.id].table_label == "7"
    assert orders(day, table_id=str(other)) == {}
    assert orders(day, MANAGER, table_id=str(table), location_id=str(CENTRO)).keys() == {day.a.id}
    assert orders(day, table_id=str(table), location_id=str(POLANCO)) == {}


def test_the_list_comes_in_pages(day: Day) -> None:
    first = day.user_get(OWNER, "/v1/orders", staff_id=str(day.cashier), limit=1)
    assert first.status_code == 200, first.text
    assert len(first.json()["items"]) == 1 and first.json()["next_cursor"]
    assert len(orders(day, staff_id=str(day.cashier), limit=1)) == 3


def test_a_manager_sees_only_their_locations(day: Day) -> None:
    seen = orders(day, MANAGER, staff_id=str(day.cashier))
    assert set(seen) == {day.a.id, day.b.id}
    assert error(day.user_get(MANAGER, "/v1/orders", location_id=str(POLANCO))) == (
        404,
        "not_found",
    )
    assert error(day.user_get(MANAGER, f"/v1/orders/{day.stray.id}")) == (404, "not_found")
    assert error(day.user_get(MANAGER, "/v1/shifts", location_id=str(POLANCO))) == (
        404,
        "not_found",
    )


def test_an_order_comes_with_its_whole_trail(day: Day) -> None:
    answer = day.user_get(OWNER, f"/v1/orders/{day.a.id}")
    assert answer.status_code == 200, answer.text
    order = p.Order.model_validate(answer.json())
    assert order == day.rig.stored(day.a.id)
    assert [x.id for x in order.lines] == [x.id for x in day.a.lines]
    assert [x.id for x in order.payments] == [x.id for x in day.a.payments]
    assert error(day.user_get(OWNER, f"/v1/orders/{day.shift.id}")) == (404, "not_found")


def test_the_shifts_of_the_callers_locations(day: Day) -> None:
    def shifts(user: UUID, **params: Any) -> set[UUID]:
        return {s.id for s in every(day, user, "/v1/shifts", p.Shift, **params)}

    both = {day.shift.id, day.polanco_shift.id}
    assert both <= shifts(OWNER)
    assert day.shift.id in shifts(OWNER, status="closed", start=DAY, end=DAY)
    assert day.polanco_shift.id in shifts(OWNER, status="open", location_id=str(POLANCO))
    assert day.shift.id not in shifts(OWNER, status="open")
    assert day.shift.id not in shifts(OWNER, start="2026-12-04")
    assert shifts(MANAGER) & both == {day.shift.id}


def test_no_permission(day: Day) -> None:
    cashier = day.qr.cashier()
    for path in ("/v1/orders", f"/v1/orders/{day.a.id}", "/v1/shifts"):
        assert error(day.user_get(cashier, path)) == (403, "forbidden")
