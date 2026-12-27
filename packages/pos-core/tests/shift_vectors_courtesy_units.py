"""#1744 (proposed, recommended default "cortesia-por-plato"): the shared corte case of courtesies
on some of a line's units (see `build_shift_vectors.py`). The server and the tablet list each with
the units it made free and what they cost (the courtesy's own part, never the order discount's
share of the units still charged) and sum them in `courtesies`."""

from decimal import Decimal
from typing import Any

from pos_documents import MANAGER, WAITER, at, edit, event, line, order, payment, shift, uid

from tamal_contracts import pos as p

S1 = uid(8, 1)


def _comp(qty: int | None, t: float) -> p.Discount:
    return p.Discount(
        kind=p.DiscountKind.courtesy,
        qty=qty,
        reason_code="queja",
        at=at(t),
        by=WAITER,
        authorized_by=MANAGER,
    )


def _gringas(n: int, qty: str, comp: p.Discount) -> p.OrderLine:
    return line(1, 8500, qty, device=n).model_copy(update={"sent_at": at(1), "discount": comp})


def _sold(
    n: int, lines: list[p.OrderLine], paid: int, discount: p.Discount | None = None
) -> p.Order:
    pay = payment(n, paid, method="cash", t=10, shift_id=S1, device=n)
    return edit(
        order(lines, payments=[pay], id=uid(9, n), folio=f"C-{n:04d}", discount=discount),
        20,
        status=p.OrderStatus.closed,
        closed_at=at(20),
        events=[event(1, "closed", t=20)],
    )


def courtesy_units() -> list[tuple[Any, ...]]:
    ten_off = p.Discount(
        kind=p.DiscountKind.percent,
        percent=Decimal("10"),
        reason_code="promo",
        at=at(6),
        by=MANAGER,
    )
    # 2 x $85.00, one comped, and a $45.00 beer: $130.00
    one_of_two = _sold(1, [_gringas(1, "2", _comp(1, 5)), line(2, 4500, device=1)], 13000)
    # 3 x $85.00, two comped, 10 % off the $85.00 left: $76.50; the courtesy is $170.00
    two_of_three = _sold(2, [_gringas(2, "3", _comp(2, 6))], 7650, discount=ten_off)
    # the whole line of 2, as before, and a $45.00 beer
    whole = _sold(3, [_gringas(3, "2", _comp(None, 7)), line(2, 4500, device=3)], 4500)
    return [
        (
            "courtesy_units",
            "Courtesies on some of a line's units (#1744): 1 of 2 and 2 of 3 Gringas at $85.00 "
            "(the second with 10 % off the order, whose share is no courtesy), and a whole line "
            "of 2. Each is listed with the units it made free and what they cost, and "
            "`courtesies` sums them.",
            S1, [shift(1)], [one_of_two, two_of_three, whole], [], [],
        )
    ]  # fmt: skip
