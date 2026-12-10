"""#416 (contract v0.26): every stray payment of a shift, page by page.

A shift report lists at most `SHIFT_REPORT_LIST_MAX` stray payments, the biggest (`amount` +
`tip`) first, and counts the rest (#384). A device sets every amount, so a faulty or stolen tablet
can push 50 big fake strays and push a real one out of the list. `stray_payments_page` lists them
all, in the order the report keeps them (the biggest first, then the earliest, then the payment
id), so its first page of 50 is the report's 50 and the next pages hold the ones it left out.
The cursor is the last row's place in that order (keyset), never a count of rows.

Every number is worked out by hand in the comments.
"""

import datetime as dt
from uuid import UUID

import pytest
from pos_documents import OTHER_LOC, at, edit, event, line, order, payment, reversal, shift, uid

from tamal_contracts import pos as p
from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX as MAX
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.strays import (
    StrayKey,
    decode_stray_cursor,
    encode_stray_cursor,
    stray_payments_page,
)

A = shift(1)
UNKNOWN = uid(8, 99)
"""A shift id no shift of the location has."""


def _stray(i: int, amount: int, t: float, *, tip: int = 0, into: UUID = UNKNOWN) -> p.Order:
    """Order `i`: one card payment of `amount` (and `tip`) into `into` at `t`, closed after."""
    pay = payment(i, amount, t=t, tip=tip, device=1, shift_id=into)
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=t + 1, device=1)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def _all(orders: list[p.Order], limit: int) -> list[list[p.StrayPayment]]:
    """Every page, following each page's cursor as a client does."""
    pages: list[list[p.StrayPayment]] = []
    after: StrayKey | None = None
    while True:
        rows, after = stray_payments_page(A, orders, shifts=[A], after=after, limit=limit)
        pages.append(rows)
        if after is None:
            return pages
        after = decode_stray_cursor(encode_stray_cursor(after))  # through the wire


def test_a_real_stray_pushed_out_of_the_report_is_on_the_next_page() -> None:
    # 50 fakes of 9,999.00 from a stolen tablet, then Marta's real 450.00 card payment that
    # went to the wrong shift: the report keeps the 50 fakes and counts her one
    fakes = [_stray(i, 999900, 10 + i) for i in range(MAX)]
    real = _stray(500, 45000, 5)
    orders = [real, *fakes]
    report = shift_report(A, orders, [], location_name="Centro", names={}, shifts=[A])
    assert real.id not in {s.order_id for s in report.stray_payments}
    assert report.stray_payments_omitted == 1
    first, second = _all(orders, MAX)
    # page 1 is the report's 50; page 2 is the one it left out
    assert {s.payment_id for s in first} == {s.payment_id for s in report.stray_payments}
    assert [s.order_id for s in second] == [real.id]
    assert (second[0].amount, second[0].tip, second[0].shift_id) == (45000, 0, UNKNOWN)


def test_the_order_is_the_reports_biggest_first_then_earliest() -> None:
    # sizes (amount + tip): 100.00, 100.00 (later), 90.00 + 15.00 tip = 105.00, 50.00
    orders = [
        _stray(1, 10000, 20),
        _stray(2, 10000, 30),
        _stray(3, 9000, 40, tip=1500),
        _stray(4, 5000, 10),
    ]
    rows = [s.order_id for page in _all(orders, 2) for s in page]
    assert rows == [uid(9, 3), uid(9, 1), uid(9, 2), uid(9, 4)]


def test_page_one_is_the_reports_kept_rows_whatever_the_ties() -> None:
    # 60 strays in 3 sizes, 20 of each, times interleaved: 300.00 at t = 3k, 200.00 at
    # t = 3k + 1, 100.00 at t = 3k + 2. The report keeps the 20 of 300.00, the 20 of 200.00
    # and the 10 earliest of 100.00; the page is the same 50, then the 10 later ones
    sizes = (30000, 20000, 10000)
    orders = [_stray(3 * k + j, sizes[j], 3 * k + j) for k in range(20) for j in range(3)]
    report = shift_report(A, orders, [], location_name="Centro", names={}, shifts=[A])
    first, second = _all(orders, MAX)
    assert {s.payment_id for s in first} == {s.payment_id for s in report.stray_payments}
    assert [s.amount for s in second] == [10000] * 10
    assert [s.order_id for s in second] == [uid(9, 3 * k + 2) for k in range(10, 20)]


def test_every_page_holds_new_rows_and_together_every_stray_once() -> None:
    orders = [_stray(i, 1000 * (i % 7 + 1), i) for i in range(23)]
    pages = _all(orders, 5)
    assert [len(page) for page in pages] == [5, 5, 5, 5, 3]
    ids = [s.payment_id for page in pages for s in page]
    assert sorted(ids) == sorted(o.payments[0].id for o in orders)


def test_a_stray_that_arrives_between_pages_never_repeats_a_row() -> None:
    orders = [_stray(1, 3000, 1), _stray(2, 2000, 2), _stray(3, 1000, 3)]
    rows, after = stray_payments_page(A, orders, shifts=[A], after=None, limit=2)
    assert [s.order_id for s in rows] == [uid(9, 1), uid(9, 2)]
    # a bigger one arrives: it ranks before the cursor, so page 2 goes on where page 1 stopped
    later = [*orders, _stray(4, 9000, 4)]
    rows, after = stray_payments_page(A, later, shifts=[A], after=after, limit=2)
    assert [s.order_id for s in rows] == [uid(9, 3)] and after is None


def test_only_the_reports_strays_are_listed() -> None:
    mine = _stray(1, 1000, 1, into=A.id)  # into the shift itself: no stray
    known = shift(2)
    into_known = _stray(2, 1000, 2, into=known.id)  # into another shift of the location
    elsewhere = _stray(3, 1000, 3).model_copy(update={"location_id": OTHER_LOC})
    next_day = _stray(4, 1000, 4).model_copy(update={"business_date": dt.date(2026, 12, 2)})
    gone = _stray(5, 1000, 5)
    gone = gone.model_copy(update={"payments": [gone.payments[0].model_copy(
        update={"reversal": reversal(t=6)})]})  # fmt: skip
    real = _stray(6, 1000, 6)
    orders = [mine, into_known, elsewhere, next_day, gone, real]
    rows, after = stray_payments_page(A, orders, shifts=[A, known], after=None, limit=200)
    report = shift_report(A, orders, [], location_name="Centro", names={}, shifts=[A, known])
    assert [s.order_id for s in rows] == [real.id] and after is None
    assert rows == report.stray_payments


def test_a_shift_with_no_strays_has_one_empty_page() -> None:
    assert _all([_stray(1, 1000, 1, into=A.id)], 50) == [[]]


def test_the_cursor_is_the_last_rows_place() -> None:
    key = StrayKey(size=45000, at=at(5), payment_id=uid(6, 500, 1))
    assert decode_stray_cursor(encode_stray_cursor(key)) == key


@pytest.mark.parametrize(
    "text",
    [
        "",
        "not base64 !",
        "bm9wZQ",  # "nope"
        encode_stray_cursor(StrayKey(size=1, at=at(5), payment_id=UUID(int=1)))[:-3],
    ],
)
def test_a_cursor_the_server_did_not_write_is_refused(text: str) -> None:
    with pytest.raises(ValueError):
        decode_stray_cursor(text)


def test_a_cursor_with_a_negative_size_or_no_time_zone_is_refused() -> None:
    naive = StrayKey(size=1, at=dt.datetime(2026, 12, 1, 14, 0), payment_id=UUID(int=1))
    negative = StrayKey(size=-1, at=at(5), payment_id=UUID(int=1))
    # past what an amount and a tip can add up to: a Postgres bigint would refuse it (a 500)
    too_big = StrayKey(size=2 * MAX_CENTS + 1, at=at(5), payment_id=UUID(int=1))
    huge = StrayKey(size=10**30, at=at(5), payment_id=UUID(int=1))
    for key in (naive, negative, too_big, huge):
        with pytest.raises(ValueError):
            decode_stray_cursor(encode_stray_cursor(key))
    biggest = StrayKey(size=2 * MAX_CENTS, at=at(5), payment_id=UUID(int=1))
    assert decode_stray_cursor(encode_stray_cursor(biggest)) == biggest


def test_a_cursor_longer_than_any_the_server_writes_is_refused() -> None:
    with pytest.raises(ValueError):
        decode_stray_cursor("A" * 201)
