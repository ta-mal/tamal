"""#416 (contract v0.26): `GET /v1/shifts/{id}/stray-payments` against the database.

A shift report lists at most 50 stray payments (#384); this lists every one, page by page, in the
order the report keeps them, read straight from `pos_payment` with a keyset cursor
(`mermia_api.pos.stray_reads`). The day of `shift_rig`, plus six Centro card payments that name
Polanco's shift (no shift of Centro), in centavos:

- S1 300.00 at t = 100, S2 450.00 + 50.00 tip at t = 110, S3 100.00 at t = 120, S4 300.00 at
  t = 130, S5 200.00 at t = 140; S6 700.00 at t = 150, given back (in no list).

By `amount` + `tip`, then the earliest: S2 (500.00), S1, S4 (300.00 each, S1 first), S5, S3.
"""

from typing import Any
from uuid import uuid4

import pytest
from pairing_rig import MANAGER, OWNER
from push_rig import at
from shift_rig import SENT, Day, push_day, restaurant, sold

from tamal_contracts import pos as p
from tamal_contracts.common import Page
from tamal_pos_core.strays import stray_payments_page

pytestmark = pytest.mark.db


@pytest.fixture
def world(conn: Any, db_url: str) -> Any:
    with restaurant(conn, db_url) as both:
        yield both


@pytest.fixture
def strays(world: Any) -> tuple[Day, list[p.Order]]:
    day = push_day(*world)
    elsewhere = day.polanco_shift.id
    card = p.PaymentMethod.card
    by = day.cashier
    s1 = sold(day.rig, day.centro, by, elsewhere, 30000, card, t=100)
    s2 = sold(day.rig, day.centro, by, elsewhere, 45000, card, tip=5000, t=110)
    s3 = sold(day.rig, day.centro, by, elsewhere, 10000, card, t=120)
    s4 = sold(day.rig, day.centro, by, elsewhere, 30000, card, t=130)
    s5 = sold(day.rig, day.centro, by, elsewhere, 20000, card, t=140)
    s6 = sold(day.rig, day.centro, by, elsewhere, 70000, card, t=150)
    given_back = p.PaymentReversal(at=at(175), by=by, reason_code="wrong_method")
    s6 = s6.model_copy(
        update={"payments": [s6.payments[0].model_copy(update={"reversal": given_back})]}
    )
    answer = day.rig.push(day.centro, orders=[s1, s2, s3, s4, s5, s6], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    return day, [s2, s1, s4, s5, s3]


def _path(day: Day, shift: Any = None) -> str:
    return f"/v1/shifts/{shift or day.shift.id}/stray-payments"


def _page(answer: Any) -> Page[p.StrayPayment]:
    assert answer.status_code == 200, answer.text
    return Page[p.StrayPayment].model_validate(answer.json())


def _error(answer: Any) -> tuple[int, str]:
    return answer.status_code, answer.json()["error"]["code"]


def test_pages_of_two_list_every_stray_biggest_first(strays: tuple[Day, list[p.Order]]) -> None:
    day, expected = strays
    pages: list[list[p.StrayPayment]] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {"limit": 2} | ({} if cursor is None else {"cursor": cursor})
        page = _page(day.user_get(OWNER, _path(day), **params))
        pages.append(page.items)
        cursor = page.next_cursor
        if cursor is None:
            break
    assert [len(items) for items in pages] == [2, 2, 1]
    rows = [s for items in pages for s in items]
    assert [s.order_id for s in rows] == [o.id for o in expected]
    assert (rows[0].amount, rows[0].tip, rows[0].method) == (45000, 5000, p.PaymentMethod.card)
    assert {s.shift_id for s in rows} == {day.polanco_shift.id}


def test_the_page_is_the_reports_list_and_the_pure_rule(
    strays: tuple[Day, list[p.Order]],
) -> None:
    day, expected = strays
    page = _page(day.user_get(MANAGER, _path(day)))
    report = p.ShiftReport.model_validate(day.user_get(OWNER, f"/v1/shifts/{day.shift.id}").json())
    assert page.next_cursor is None
    assert sorted(page.items, key=lambda s: s.payment_id) == sorted(
        report.stray_payments, key=lambda s: s.payment_id
    )
    # what the mock answers from the same documents (`tamal_pos_core.strays`)
    stored = [day.rig.stored(o.id) for o in [day.a, day.b, *expected]]
    pure, _ = stray_payments_page(
        day.shift, [o for o in stored if o is not None], shifts=[day.shift], after=None, limit=50
    )
    assert page.items == pure


def test_a_real_stray_past_the_reports_50_is_on_page_two(world: Any) -> None:
    """The story of #416 in Postgres: 51 fake strays of 9,999.00 and Marta's real 450.00. The
    last two fakes share their size and their device time, so the payment id decides which of
    them the report keeps: page 1 of 50 must be the report's 50, and page 2 the fake it dropped,
    then hers."""
    day = push_day(*world)
    elsewhere, card, by = day.polanco_shift.id, p.PaymentMethod.card, day.cashier
    fakes = [sold(day.rig, day.centro, by, elsewhere, 999900, card, t=100 + i) for i in range(49)]
    fakes += [sold(day.rig, day.centro, by, elsewhere, 999900, card, t=160) for _ in range(2)]
    real = sold(day.rig, day.centro, by, elsewhere, 45000, card, t=90)
    answer = day.rig.push(day.centro, orders=[real, *fakes], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    report = p.ShiftReport.model_validate(day.user_get(OWNER, f"/v1/shifts/{day.shift.id}").json())
    assert report.stray_payments_omitted == 2
    first = _page(day.user_get(MANAGER, _path(day)))
    assert {s.payment_id for s in first.items} == {s.payment_id for s in report.stray_payments}
    second = _page(day.user_get(MANAGER, _path(day), cursor=first.next_cursor))
    assert second.next_cursor is None
    tied = sorted((f.payments[0].id for f in fakes[49:]), key=lambda i: i.bytes)
    assert [s.payment_id for s in second.items] == [tied[1], real.payments[0].id]
    stored = [o for o in (day.rig.stored(f.id) for f in [real, *fakes]) if o is not None]
    pure, _ = stray_payments_page(day.shift, stored, shifts=[day.shift], after=None, limit=60)
    assert [s.payment_id for s in [*first.items, *second.items]] == [s.payment_id for s in pure]


def test_who_may_list_them(strays: tuple[Day, list[p.Order]]) -> None:
    day, _ = strays
    assert _error(day.qr.api.get(_path(day))) == (401, "unauthenticated")
    device = day.qr.api.get(
        _path(day), headers={"Authorization": "Bearer tamal_device_" + "x" * 43}
    )
    assert _error(device) == (401, "unauthenticated")
    support = day.qr.cashier("support")  # reads shift reports, but has no `sales.review`
    assert day.user_get(support, f"/v1/shifts/{day.shift.id}").status_code == 200
    assert _error(day.user_get(support, _path(day))) == (403, "forbidden")
    assert _error(day.user_get(day.qr.cashier(), _path(day))) == (403, "forbidden")
    # Centro's manager: not Polanco's shift, nor one that does not exist
    assert _error(day.user_get(MANAGER, _path(day, day.polanco_shift.id))) == (404, "not_found")
    assert _error(day.user_get(MANAGER, _path(day, uuid4()))) == (404, "not_found")
    polanco = _page(day.user_get(OWNER, _path(day, day.polanco_shift.id)))
    # Polanco's own stray (its 90.00 named Centro's shift) is its list, not Centro's
    assert [s.order_id for s in polanco.items] == [day.stray.id]


def test_a_cursor_the_server_did_not_write(strays: tuple[Day, list[p.Order]]) -> None:
    day, _ = strays
    for cursor in ("bm9wZQ", "%%%"):
        bad = day.user_get(OWNER, _path(day), cursor=cursor)
        assert _error(bad) == (422, "validation_error")
    for limit in (0, 201):
        assert day.user_get(OWNER, _path(day), limit=limit).status_code == 422
