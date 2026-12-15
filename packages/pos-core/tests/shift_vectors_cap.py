"""#970: the shared corte cases of sums past the money cap (see `build_shift_vectors.py`).

Each amount is inside the cap, but together they pass it: the server stops every sum at
`MAX_CENTS` (#962) and the tablet's own corte must give the same numbers, never throw."""

from typing import Any

from pos_documents import (
    WAITER,
    at,
    cash,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    shift,
    shift_close,
    uid,
    void,
)
from test_shift_report import _courtesy, _percent, _sent

from tamal_contracts import pos as p
from tamal_contracts.common import MAX_CENTS

S1 = uid(8, 1)
BIG = MAX_CENTS - 10


def _closed(doc: p.Order, t: float) -> p.Order:
    instant: dict[str, Any] = {"closed_at": at(t)}
    return edit(doc, t, status=p.OrderStatus.closed, events=[event(1, "closed", t=t)], **instant)


def _paid(n: int, method: str, shift_id: Any = S1) -> p.Payment:
    pay = payment(n, BIG, method=method, t=5 + n, tip=BIG, device=n, shift_id=shift_id)
    return pay.model_copy(update={"created_by": WAITER})


def sums_past_the_cap() -> list[tuple[Any, ...]]:
    """Cash and card payments, sales, discounts, courtesies, voids and unclosed orders that each
    sum past the cap: every total of the corte reads "at least this much" and none raises."""
    docs: list[p.Order] = []
    for n in (1, 2):
        pay = _paid(n, "cash")
        docs.append(
            _closed(order([_sent(line(1, 1000, device=n))], payments=[pay], id=uid(9, n)), 20 + n)
        )
    for n in (3, 4):
        pay = _paid(n, "card")
        docs.append(
            _closed(order([_sent(line(1, 1000, device=n))], payments=[pay], id=uid(9, n)), 20 + n)
        )
    for n in (5, 6):  # sales that pass the cap together, taxed and with a percent discount
        one = _sent(line(1, BIG, device=n)).model_copy(update={"discount": _percent("50")})
        docs.append(_closed(order([one], payments=[], id=uid(9, n), folio=f"D-{n:04d}"), 30 + n))
    for n in (7, 8):  # courtesies
        one = _sent(line(1, BIG, device=n)).model_copy(update={"discount": _courtesy()})
        docs.append(_closed(order([one], payments=[], id=uid(9, n), folio=f"D-{n:04d}"), 30 + n))
    for n in (9, 10):  # kitchen voids
        gone = _sent(line(1, BIG, device=n)).model_copy(update={"void": void(5)})
        docs.append(_closed(order([gone], payments=[], id=uid(9, n), folio=f"V-{n:04d}"), 30 + n))
    for n in (11, 12):  # cash taken on an order still open
        pay = _paid(n, "cash")
        docs.append(order([line(1, 1000, device=n)], payments=[pay], id=uid(9, n)))
    for n in (13, 14):  # paid into another shift of the location
        pay = _paid(n, "cash", shift_id=uid(8, 2))
        docs.append(
            _closed(order([_sent(line(1, 1000, device=n))], payments=[pay], id=uid(9, n)), 40 + n)
        )
    return [
        (
            "sums_past_the_cap",
            "Payments, tips, sales, tax, discounts, courtesies, voids and cash that each sum past "
            "the money cap: the corte stops every sum at the cap and still builds (#962, #970).",
            S1, [shift(1), shift(2)], docs, [], [],
        ),
        (
            "cash_out_past_the_cap",
            "Two withdrawals each inside the cap: the expected cash stops at minus the cap.",
            S1, [shift(1)], [],
            [cash(n, BIG, kind=p.CashMovementKind.cash_out) for n in (1, 2)], [],
        ),
    ]  # fmt: skip


LOST = uid(8, 99)


def ranking_at_the_cap() -> list[tuple[Any, ...]]:
    """#991: 51 rows whose amount plus tip passes 2**53. The first one's sum is 2**53, the others'
    2**53 + 1: exactly the first is the smallest, but in plain numbers all tie, so the first would
    be kept and the last dropped. The 50 kept must be the exact biggest."""
    strays: list[p.Order] = []
    refunds: list[p.Order] = []
    for n in range(1, 52):
        tip = 1 if n == 1 else 2
        pay = payment(n, MAX_CENTS, method="cash", t=10 + n, tip=tip, shift_id=LOST)
        strays.append(_closed(order([line(1, 1000, device=n)], payments=[pay], id=uid(9, n)), 70))
        taken = payment(n, MAX_CENTS, method="cash", t=10, tip=tip, shift_id=S1)
        taken = taken.model_copy(update={"reversal": reversal(400 + n)})
        refunds.append(
            _closed(order([line(1, 1000, device=n)], payments=[taken], id=uid(9, n)), 50)
        )
    return [
        (
            "stray_payments_at_the_cap",
            "51 strays whose amount plus tip passes 2**53: the first is exactly the smallest, so "
            "50 are listed without it (plain numbers would tie them and drop the last) (#991).",
            S1, [shift(1)], strays, [], [],
        ),
        (
            "after_close_refunds_at_the_cap",
            "51 cash refunds after the close whose amount plus tip passes 2**53: the first is "
            "exactly the smallest, so the 50 kept leave it out (#991).",
            S1, [shift(1, close=shift_close(100, counted=150000))], refunds, [], [],
        ),
    ]  # fmt: skip
