"""#1822 (proposed, recommended default "mesas-abiertas"): the shared corte cases of tables still
open at the cut (`open_orders`, `paid_on_open_orders`; see `build_shift_vectors.py`).

`round_50` is the waiter loop's round 50 to the centavo: Mesa 1 closed ($175.00 cash and a $26.25
tip, then a $85.00 dish refund in cash), Mesa 5 still open with three seats paid ($45.00 card,
$85.00 cash, $75.00 card and an $11.25 tip) and Mesas 2, 3 and 4 open with nothing paid. The
cashier charged $380.00 (+ $37.50 of tips); $205.00 of it is on Mesa 5, still open in this same
shift, never "de otros cortes".
"""

from decimal import Decimal as D
from typing import Any
from uuid import UUID

from pos_documents import CASHIER, MANAGER, at, edit, event, line, order, shift, shift_close, uid

from tamal_contracts import pos as p
from tamal_pos_core.dish_refund import refund_amount

R1, R0, R2 = uid(8, 51), uid(8, 50), uid(8, 52)
"""Round 50's shift, the shift before it on the same register, and the one after it."""


def _pay(n: int, amount: int, *, method: str = "card", tip: int = 0, t: float = 20,
         shift_id: UUID = R1) -> p.Payment:  # fmt: skip
    return p.Payment(
        id=uid(6, 500 + n), check_id=uid(1, 1), shift_id=shift_id, method=p.PaymentMethod(method),
        amount=amount, tip=tip, created_at=at(t), created_by=CASHIER, device_id=UUID(int=20),
    )  # fmt: skip


def _mesa(n: int, prices: list[int], pays: list[p.Payment], *, t: float = 0) -> p.Order:
    """Mesa `n`, opened at second `t`: one dish per price (IVA included), paid by `pays`."""
    lines = [line(5000 + 10 * n + i, price, item=i) for i, price in enumerate(prices)]
    return order(
        lines, payments=pays, id=uid(9, 500 + n), folio=f"R-{n:04d}", table_label=str(n),
        opened_at=at(t), t=t,
    )  # fmt: skip


def _closed(doc: p.Order, t: float, n: int) -> p.Order:
    ev = event(500 + n, "closed", t=t)
    return edit(doc, t, status=p.OrderStatus.closed, closed_at=at(t), events=[*doc.events, ev])


def _dish_refund(doc: p.Order, line_index: int, pay_index: int, t: float, n: int) -> p.Order:
    """One unit of a dish of a closed bill given back from its payment, a manager's PIN."""
    asked = [(doc.lines[line_index].id, D("1"))]
    worth = refund_amount(doc, asked)
    assert worth is not None
    data = p.DishRefundData(
        payment_id=doc.payments[pay_index].id, shift_id=R1,
        items=[p.RefundItem(line_id=line_id, qty=qty) for line_id, qty in asked],
        amount=worth, tip=0, cycle=doc.reopen_count,
    ).model_dump(mode="json", exclude_none=True)  # fmt: skip
    ev = p.OrderEvent(
        id=uid(5, 500 + n), kind=p.OrderEventKind.dish_refunded, at=at(t), by=CASHIER,
        authorized_by=MANAGER, device_id=UUID(int=20), reason_code="no_llego", data=data,
    )  # fmt: skip
    return edit(doc, t, events=[*doc.events, ev])


def round_50_orders() -> list[p.Order]:
    """Mesa 1 closed and refunded $85.00; Mesas 5, 2, 3 and 4 open (Mesa 5 paid by seat)."""
    mesa1 = _mesa(1, [9000, 8500], [_pay(1, 17500, method="cash", tip=2625, t=30)])
    mesa1 = _dish_refund(_closed(mesa1, 31, 1), 1, 0, 80, 1)
    seats = [
        _pay(2, 4500, t=40),
        _pay(3, 8500, method="cash", t=41),
        _pay(4, 7500, tip=1125, t=42),
    ]
    mesa5 = _mesa(5, [4500, 8500, 7500, 36500], seats, t=5)
    return [mesa1, mesa5, _mesa(2, [13000], [], t=6), _mesa(3, [9000], [], t=7),
            _mesa(4, [4500], [], t=8)]  # fmt: skip


def round_50_shift(*, closed: bool = True) -> p.Shift:
    """Mariana's drawer, closed at second 300 (counted $580.50)."""
    close = shift_close(300, counted=58050) if closed else None
    return shift(51, close=close, opening_float=50000)


def earlier_corte_orders() -> list[p.Order]:
    """Mesa 9 sold in the shift before (closed at 50, $100.00 in R0), reopened at 200 in R1 for
    a $30.00 dish paid in R1 at 210 and closed again at 220: R1 took $30.00 of a sale of another
    corte. Mesa 8, opened in R0 at 10 and still open, $40.00 paid in R1: a table still open,
    whatever corte opened it. Mesa 7, opened in R1 at 400, after R1's close: not open at R1's
    cut. Mesa 6, merged into Mesa 8: never listed."""
    mesa9 = _mesa(9, [10000], [_pay(9, 10000, method="cash", t=40, shift_id=R0)])
    mesa9 = _closed(mesa9, 50, 9)
    again = event(609, "reopened", t=200, cycle=1)
    mesa9 = edit(
        mesa9, 200, status=p.OrderStatus.open, closed_at=None, reopen_count=1,
        events=[*mesa9.events, again],
        lines=[*mesa9.lines, line(5099, 3000, t=200, item=3)],
    )  # fmt: skip
    mesa9 = edit(mesa9, 210, payments=[*mesa9.payments, _pay(10, 3000, method="cash", t=210)])
    mesa9 = _closed(mesa9, 220, 10)
    mesa8 = _mesa(8, [12000], [_pay(11, 4000, t=160)], t=10)
    mesa7 = _mesa(7, [5000], [], t=400)
    mesa6 = _mesa(6, [2500], [], t=11).model_copy(
        update={"merged_into_order_id": mesa8.id, "status": p.OrderStatus.cancelled,
                "cancelled_at": at(12)}
    )  # fmt: skip
    return [mesa9, mesa8, mesa7, mesa6]


def earlier_corte_shifts() -> list[p.Shift]:
    """R0 from 0 to 100 on the register, then R1 from 150, closed at 300."""
    before = shift(50, close=shift_close(100, counted=160000))
    mine = shift(51, opened_at=at(150), close=shift_close(300, counted=153000))
    return [before, mine]


def changed_after_the_cut_orders() -> list[p.Order]:
    """#1829: Mesa 12, opened at 5, $40.00 paid by card at 40 on another register's drawer (R2),
    still open at R1's close (300); closed at 400, and at 420 a manager's PIN changed that payment
    to cash ("Cambiar forma de pago"): the new payment carries the card's `created_at` (40), but
    at R1's cut the card was the live one, so the table is paid $40.00 once."""
    card = _pay(12, 4000, t=40, shift_id=R2)
    mesa12 = _closed(_mesa(12, [12000], [card], t=5), 400, 12)
    back = p.PaymentReversal(
        at=at(420), by=CASHIER, authorized_by=MANAGER, reason_code="change_method",
        device_id=UUID(int=20),
    )  # fmt: skip
    cash = _pay(13, 4000, method="cash", t=40, shift_id=R2).model_copy(
        update={"replaces_payment_id": card.id, "tendered": 4000, "change": 0}
    )
    changed = card.model_copy(update={"reversal": back})
    return [edit(mesa12, 420, payments=[changed, cash])]


def open_orders_cases() -> list[tuple[Any, ...]]:
    """The shared cases: round 50 closed and still open, and a payment from an earlier corte."""
    orders = round_50_orders()
    return [
        (
            "round_50_open_tables",
            "Waiter loop round 50 (#1822): Mesa 1 closed ($175.00 cash + $26.25 tip, then $85.00 "
            "given back in cash), Mesa 5 still open with three seats paid ($45.00 card, $85.00 "
            "cash, $75.00 card + $11.25 tip) and Mesas 2, 3 and 4 open: $205.00 is on a table "
            "open at the close, four tables are open and $630.00 is still owed.",
            R1, [round_50_shift()], orders, [], [],
        ),
        (
            "round_50_open_tables_shift_open",
            "Round 50 before the close (#1822): the same tables while the shift is open.",
            R1, [round_50_shift(closed=False)], orders, [], [],
        ),
        (
            "open_tables_and_an_earlier_corte",
            "A reopened bill sold in the shift before, paid $30.00 here (de otros cortes), a "
            "table opened in the shift before and still open, paid $40.00 here (a cuenta de "
            "mesas abiertas), one opened after the close and one merged away (#1822).",
            R1, earlier_corte_shifts(), earlier_corte_orders(), [], [],
        ),
        (
            "open_table_changed_after_the_cut",
            "A table open at the close, paid $40.00 by card on another register, closed later and "
            "its payment changed to cash with a manager's PIN (#1829): the new payment carries "
            "the card's time, but at the cut the card was live, so it reads paid $40.00 once.",
            R1, [round_50_shift()], changed_after_the_cut_orders(), [], [],
        ),
    ]  # fmt: skip
