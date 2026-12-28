"""#1679 (proposed, recommended default "devolver-platillo"): the shared corte cases of dishes
refunded on closed bills (`dish_refunds`, see `build_shift_vectors.py`). They run where waiters
collect (`REFUND_COLLECTS`), so the tips owed and paid read the same on the tablet."""

from decimal import Decimal as D
from typing import Any
from uuid import UUID

from pos_documents import CASHIER, MANAGER, TABLE, WAITER, at, edit, event, line, order, shift, uid
from shift_vectors_drawer_tips import S1, _payout

from tamal_contracts import pos as p
from tamal_pos_core.dish_refund import refund_amount

REFUND_COLLECTS = frozenset({"drawer_dish_refunds", "dish_refunds_at_the_cap"})


def _mesa(n: int, pays: list[tuple[str, int, int]]) -> p.Order:
    """2 Coca-Colas at $30 and 2 quesadillas at $48 on Pedro's table, paid as `pays` (method,
    amount, tip), closed at second 30."""
    lines = [line(10 * n + 1, 3000, "2", item=1), line(10 * n + 2, 4800, "2", item=2)]
    payments = [
        p.Payment(
            id=uid(6, 10 * n + i), check_id=uid(1, 1), shift_id=S1, method=p.PaymentMethod(m),
            amount=amount, tip=tip, created_at=at(20 + i), created_by=WAITER,
            device_id=UUID(int=20),
        )
        for i, (m, amount, tip) in enumerate(pays)
    ]  # fmt: skip
    doc = order(lines, payments=payments, id=uid(9, n), folio=f"D-{n:04d}", table_id=TABLE)
    closing = event(n, "closed", t=30)
    return edit(doc, 30, status=p.OrderStatus.closed, closed_at=at(30), events=[closing])


def _refund(n: int, doc: p.Order, items: list[tuple[int, str]], pay: int, *, tip: int = 0,
            t: float = 80, amount: int | None = None) -> p.Order:  # fmt: skip
    asked = [(doc.lines[i].id, D(q)) for i, q in items]
    worth = refund_amount(doc, asked) if amount is None else amount
    assert worth is not None
    data = p.DishRefundData(
        payment_id=doc.payments[pay].id, shift_id=S1,
        items=[p.RefundItem(line_id=line_id, qty=qty) for line_id, qty in asked],
        amount=worth, tip=tip, cycle=doc.reopen_count,
    ).model_dump(mode="json", exclude_none=True)  # fmt: skip
    ev = p.OrderEvent(
        id=uid(5, 100 + n), kind=p.OrderEventKind.dish_refunded, at=at(t), by=CASHIER,
        authorized_by=MANAGER, device_id=UUID(int=20), reason_code="no_llego", data=data,
    )  # fmt: skip
    return edit(doc, t, events=[*doc.events, ev])


def dish_refunds() -> list[tuple[Any, ...]]:
    """A split bill (card with a tip, cash): a Coca-Cola back on the card, a quesadilla back in
    cash. A card bill whose tip Pedro was paid at second 60 gives the tip back too at 80. A cash
    bill gives back more than it took (over). One refunded into the other register's drawer."""
    split = _mesa(1, [("card", 7500, 750), ("cash", 8100, 0)])
    split = _refund(1, split, [(0, "1")], 0)
    split = _refund(2, split, [(1, "1")], 1, t=85)
    card = _mesa(2, [("card", 15600, 1560)])
    card = _refund(3, card, [(0, "2")], 0, tip=1560, t=90)
    cash = _mesa(3, [("cash", 15600, 0)])
    cash = _refund(4, cash, [(1, "2")], 0, amount=20000, t=95)
    other = shift(2, device_id=UUID(int=21))
    away = _mesa(4, [("cash", 15600, 0)])
    away = _refund(5, away, [(0, "1")], 0, t=96)
    away = edit(away, 96, events=[
        e if e.kind is not p.OrderEventKind.dish_refunded
        else e.model_copy(update={"data": {**e.data, "shift_id": str(other.id)}})
        for e in away.events
    ])  # fmt: skip
    payout = _payout(9, WAITER, 1560, [card.payments[0].id], t=60)
    # #1689: a cash refund the server marked `unproven` (its proof did not check for its money,
    # or nobody with `pos.void` allowed it): it still left the drawer, listed `unverified`
    marked = _mesa(5, [("cash", 15600, 0)])
    marked = _refund(6, marked, [(0, "1")], 0, t=97)
    marked = edit(marked, 97, events=[
        e if e.kind is not p.OrderEventKind.dish_refunded
        else e.model_copy(update={"unproven": True})
        for e in marked.events
    ])  # fmt: skip
    return [
        (
            "drawer_dish_refunds",
            "Dishes refunded on closed bills (#1679): a Coca-Cola back on the card and a "
            "quesadilla back in cash of one split bill, a card bill's dishes and its tip after "
            "the tip was paid to the waiter (listed as paid and no longer earned), a cash refund "
            "over what was paid (listed, over), one the other register paid (not here), and "
            "(#1689) a cash refund the server marked unproven (out of the drawer, listed "
            "unverified).",
            S1, [shift(1), other], [split, card, cash, away, marked], [payout], [],
        ),
        _refunds_at_the_cap(),
    ]  # fmt: skip


def _refunds_at_the_cap() -> tuple[Any, ...]:
    """#1689: 52 cash refunds, two more than a corte lists. 50 give a quesadilla back ($48.00);
    a Coca-Cola ($30.00) was marked `unproven`, and one wrote $1.00, not what the rule gives
    (over). A flagged row is listed first, so the cap leaves out two clean quesadillas, never a
    row a manager must check."""
    bills = []
    for n in range(10, 60):
        bills.append(_refund(n, _mesa(n, [("cash", 15600, 0)]), [(1, "1")], 0, t=80))
    marked = _refund(60, _mesa(60, [("cash", 15600, 0)]), [(0, "1")], 0, t=81)
    marked = edit(marked, 81, events=[
        e if e.kind is not p.OrderEventKind.dish_refunded
        else e.model_copy(update={"unproven": True})
        for e in marked.events
    ])  # fmt: skip
    over = _refund(61, _mesa(61, [("cash", 15600, 0)]), [(0, "1")], 0, t=82, amount=100)
    return (
        "dish_refunds_at_the_cap",
        "Dish refunds past the corte's list cap (#1689): 50 clean quesadillas back in cash, a "
        "smaller Coca-Cola back the server marked unproven, and one of $1.00 that is not what the "
        "rule gives (over). Both flagged rows are kept; two quesadillas are left out.",
        S1, [shift(1)], [*bills, marked, over], [], [],
    )  # fmt: skip
