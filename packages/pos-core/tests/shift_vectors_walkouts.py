"""#1994 (proposed, recommended default "fuga-gerente"): the shared corte cases of bills a guest
left without paying (`walkouts_*`, see `build_shift_vectors.py`). The tablet's corte must read
the same to the centavo: what was paid is a sale, the unpaid rest is no sale and is listed apart."""

from typing import Any
from uuid import UUID

from pos_documents import CASHIER, MANAGER, TABLE, WAITER, at, edit, event, line, order, shift, uid
from shift_vectors_drawer_tips import S1

from tamal_contracts import pos as p


def _mesa(n: int, paid: int, *, reopen_count: int = 0) -> p.Order:
    """A Gringa ($85.00) and a Corona ($45.00) on Pedro's table, `paid` in cash at second 20."""
    lines = [line(10 * n + 1, 8500, item=1), line(10 * n + 2, 4500, item=2)]
    payments = [
        p.Payment(
            id=uid(6, 10 * n), check_id=uid(1, 1), shift_id=S1, method=p.PaymentMethod.cash,
            amount=paid, tip=0, created_at=at(20), created_by=CASHIER, device_id=UUID(int=20),
        )
    ] if paid else []  # fmt: skip
    return order(lines, payments=payments, id=uid(9, n), folio=f"F-{n:04d}", table_id=TABLE,
                 table_label=str(n), reopen_count=reopen_count)  # fmt: skip


def _walked_out(doc: p.Order, n: int, *, cycle: int = 0, unproven: bool = False,
                amount: int | None = None) -> p.Order:  # fmt: skip
    """Closed at second 40 with a `closed` and a `walked_out` event Luis's PIN allowed."""
    closing = event(n, "closed", t=40)
    walk = p.OrderEvent(
        id=uid(5, 200 + n), kind=p.OrderEventKind.walked_out, at=at(40), by=WAITER,
        authorized_by=MANAGER, device_id=UUID(int=20), note="Se fue sin pagar",
        data={"cycle": cycle, "amount": doc.totals.due if amount is None else amount},
        unproven=unproven,
    )  # fmt: skip
    return edit(doc, 40, status=p.OrderStatus.closed, closed_at=at(40),
                events=[*doc.events, closing, walk])  # fmt: skip


def walkouts() -> list[tuple[Any, ...]]:
    """Mesa 1 paid $50.00 of $130.00 and left: $50.00 sale, $80.00 walkout. Mesa 2 paid nothing:
    $130.00 walkout, no sale. Mesa 3's walkout the server marked unproven: no walkout, the whole
    bill reads as sold. Mesa 4 was reopened since its walkout (cycle 0, bill at 1): none either.
    Mesa 5's tablet saw $70.00 owed, it owes $80.00 (flagged for a person; the $80.00 counts)."""
    bills = [
        _walked_out(_mesa(1, 5000), 1),
        _walked_out(_mesa(2, 0), 2),
        _walked_out(_mesa(3, 5000), 3, unproven=True),
        _walked_out(_mesa(4, 5000, reopen_count=1), 4, cycle=0),
        _walked_out(_mesa(5, 5000), 5, amount=7000),
    ]
    return [
        (
            "walkouts",
            "Bills a guest left without paying (#1994): a partial payment that stays a sale and "
            "an unpaid rest listed apart, a whole walkout, one the server marked unproven and one "
            "of an earlier cycle (neither counts), and one whose tablet saw another amount.",
            S1, [shift(1)], bills, [], [],
        ),
    ]  # fmt: skip
