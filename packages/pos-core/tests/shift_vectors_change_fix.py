"""#1810 (proposed, recommended default "corregir-cambio"): the shared corte cases of "Corregir
cambio" (`change_fixes`, see `build_shift_vectors.py`). Each comes twice, with the order's events
in opposite orders (as two devices may hold them), and must read the same."""

from typing import Any
from uuid import UUID

from pos_documents import CASHIER, MANAGER, WAITER, at, edit, event, line, order, shift, uid
from pos_documents import shift_close as close_of
from shift_vectors_drawer_tips import S1

from tamal_contracts import pos as p


def _venta(n: int, price: int, tendered: int | None, *, method: str = "cash") -> p.Order:
    """A counter sale of one dish at `price`, paid whole by Ana at second 20, closed at 30."""
    change = None if tendered is None else tendered - price
    pay = p.Payment(
        id=uid(6, 300 + n), check_id=uid(1, 1), shift_id=S1, method=p.PaymentMethod(method),
        amount=price, tendered=tendered, change=change, created_at=at(20), created_by=CASHIER,
        device_id=UUID(int=20),
    )  # fmt: skip
    doc = order([line(300 + n, price, "1", item=1)], payments=[pay], id=uid(9, 300 + n),
                folio=f"C-{n:04d}")  # fmt: skip
    return edit(
        doc,
        30,
        status=p.OrderStatus.closed,
        closed_at=at(30),
        events=[event(300 + n, "closed", t=30)],
    )


def _fix(
    n: int,
    doc: p.Order,
    given: int,
    *,
    t: float,
    by: UUID = CASHIER,
    authorized_by: UUID | None = None,
    shift_id: UUID = S1,
    unproven: bool = False,
) -> p.Order:
    data = p.ChangeFixData(
        payment_id=doc.payments[0].id, shift_id=shift_id, change_given=given, cycle=0
    ).model_dump(mode="json")
    ev = p.OrderEvent(
        id=uid(5, 300 + n), kind=p.OrderEventKind.change_corrected, at=at(t), by=by,
        authorized_by=authorized_by, device_id=UUID(int=20), reason_code="change_fix",
        data=data, unproven=unproven,
    )  # fmt: skip
    return edit(doc, t, events=[*doc.events, ev])


def _flipped(doc: p.Order) -> p.Order:
    return doc.model_copy(update={"events": list(reversed(doc.events))})


def _bills() -> list[p.Order]:
    # Mariana's beer: $45.00 paid with $100.00, $55.00 change due, she gave $5.00 (+$50.00)
    beer = _fix(1, _venta(1, 4500, 10000), 500, t=40)
    # $80.00 with $100.00: first "gave $30.00" (-$10.00), then a manager's later "$25.00" stands
    twice = _fix(2, _venta(2, 8000, 10000), 3000, t=60)
    twice = _fix(3, twice, 2500, t=70, by=MANAGER, authorized_by=MANAGER)
    # a correction the server marked (a cashier's after the server held the shift closed):
    # listed for a manager, in no drawer
    marked = _fix(4, _venta(3, 6000, 20000), 10000, t=80, unproven=True)
    # one naming another drawer: in no drawer, listed nowhere (#1772's rule)
    away = _fix(5, _venta(4, 3000, 5000), 0, t=85, shift_id=uid(8, 9))
    # one on a card payment: there is no change to correct
    card = _fix(6, _venta(5, 7000, None, method="card"), 0, t=90)
    # a waiter's own correction of Ana's payment, written with no PIN and not marked (an older
    # server): it still counts, the marks are the server's word
    other = _fix(7, _venta(6, 2000, 5000), 2500, t=95, by=WAITER)
    # a reversed payment takes its correction along: in no drawer, listed nowhere
    reversed_pay = _venta(7, 4000, 10000)
    gone = p.PaymentReversal(at=at(50), by=MANAGER, authorized_by=MANAGER, reason_code="error")
    reversed_pay = edit(
        reversed_pay, 50, payments=[reversed_pay.payments[0].model_copy(update={"reversal": gone})]
    )
    reversed_pay = _fix(8, reversed_pay, 0, t=96)
    # a waiter's cash at the table is not the drawer's: its correction counts nowhere
    table = _venta(8, 5000, 10000)
    table = edit(table, 30, payments=[table.payments[0].model_copy(update={"at_table": True})])
    table = _fix(9, table, 0, t=97)
    return [beer, twice, marked, away, card, other, reversed_pay, table]


def change_fixes() -> list[tuple[Any, ...]]:
    """The bills above, and Mariana's beer alone with a close that counts $595.00: the guest
    left without the $50.00, so the drawer holds them, and the corte reads "Cuadra"."""
    bills = _bills()
    cuadra = _fix(1, _venta(1, 4500, 10000), 500, t=40)
    closed = shift(1, close=close_of(200, 59500), opening_float=50000)
    why = (
        "Corregir cambio (#1810): a $45.00 beer paid with $100.00 whose cashier gave $5.00 of "
        "$55.00 change (+$50.00 in the drawer), a sale corrected twice where the latest (a "
        "manager's) stands (-$5.00), one the server marked (listed, not counted), one naming "
        "another drawer and one on a card payment (neither counts nor is listed), one an "
        "older server stored unmarked (counts), and one on a reversed payment and one on a "
        "waiter's cash at the table (neither counts nor is listed)."
    )
    cuadra_why = (
        "Corregir cambio (#1810): Mariana's $45.00 beer paid with $100.00, $5.00 change given of "
        "$55.00 and the guest left, a $500.00 float, counted $595.00: the corte reads no "
        "difference."
    )
    return [
        ("drawer_change_fixes", why, S1, [shift(1)], bills, [], []),
        (
            "drawer_change_fixes_flipped",
            f"{why} The same documents with each order's events in the opposite order.",
            S1, [shift(1)], [_flipped(b) for b in bills], [], [],
        ),
        ("change_fix_cuadra", cuadra_why, S1, [closed], [cuadra], [], []),
        (
            "change_fix_cuadra_flipped",
            f"{cuadra_why} Events in the opposite order.",
            S1, [closed], [_flipped(cuadra)], [], [],
        ),
    ]  # fmt: skip
