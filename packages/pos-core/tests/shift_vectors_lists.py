"""#832: the shared corte cases of the long lists (strays, after the close, paid into a closed
shift) past their cap of 50 (see `build_shift_vectors.py`)."""

from typing import Any

from pos_documents import at, edit, event, line, order, payment, reversal, shift, shift_close, uid

from tamal_contracts import pos as p

S1, S2 = uid(8, 1), uid(8, 2)
LOST = uid(8, 99)
"""A shift the location lacks: a payment naming it is a stray."""


def _closed(doc: p.Order, t: float, *, also: list[p.OrderEvent] | None = None) -> p.Order:
    events = [event(1, "closed", t=t), *(also or [])]
    return edit(doc, t, status=p.OrderStatus.closed, events=events, closed_at=at(t))


def _stray_flood() -> tuple[str, str, Any, Any, Any, Any, Any]:
    docs = []
    for n in range(1, 53):
        # one big tip at the end must be kept; the rest rank by amount, the earlier first
        amount = 1000 + (n % 5) * 100
        tip = 900 if n == 52 else 0
        pay = payment(n, amount, method="cash", t=10 + n, tip=tip, shift_id=LOST)
        docs.append(
            _closed(
                order(
                    [line(1, amount, device=n)], payments=[pay], id=uid(9, n), folio=f"E-{n:04d}"
                ),
                70,
            )
        )
    return (
        "stray_payments_flood",
        "52 live payments naming a shift the location lacks: 50 are listed, the biggest first "
        "kept (the big tip too), 2 omitted, none in any money.",
        S1, [shift(1)], docs, [], [],
    )  # fmt: skip


def _after_close_flood() -> tuple[str, str, Any, Any, Any, Any, Any]:
    closed = shift(1, close=shift_close(100, counted=150000))
    docs: list[p.Order] = []
    for n in range(1, 31):  # cancelled after the close, with cash taken before it
        pay = payment(n, 1000 + n * 10, method="cash", t=10, shift_id=S1)
        docs.append(
            edit(
                _closed(
                    order([line(1, 1000 + n * 10, device=n)], payments=[pay], id=uid(9, n)), 50
                ),
                200 + n,
                status=p.OrderStatus.cancelled,
                cancelled_at=at(200 + n),
                events=[event(1, "closed", t=50), event(2, "cancelled", t=200 + n)],
            )
        )
    for n in range(31, 61):  # reopened after the close, paid by card: no counted cash
        pay = payment(n, 2000, method="card", t=10, shift_id=S1)
        docs.append(
            _closed(
                order([line(1, 2000, device=n)], payments=[pay], id=uid(9, n)),
                50,
                also=[event(2, "reopened", t=300 + n)],
            )
        )
    for n in range(61, 66):  # cash refunded after the close
        pay = payment(n, 500 * (n - 60), method="cash", t=10, shift_id=S1)
        pay = pay.model_copy(update={"reversal": reversal(400 + n)})
        docs.append(_closed(order([line(1, 500, device=n)], payments=[pay], id=uid(9, n)), 50))
    for n in range(66, 69):  # a second payment taken after the close
        first = payment(n, 700, method="cash", t=10, shift_id=S1)
        late = payment(n + 100, 300, method="cash", t=500 + n, shift_id=S1)
        docs.append(
            _closed(order([line(1, 1000, device=n)], payments=[first, late], id=uid(9, n)), 50)
        )
    for n in range(69, 71):  # first closed after the close, its payment taken before
        pay = payment(n, 900, method="cash", t=10, shift_id=S1)
        docs.append(
            edit(
                order([line(1, 900, device=n)], payments=[pay], id=uid(9, n)),
                350,
                status=p.OrderStatus.closed,
                closed_at=at(350),
                events=[event(1, "closed", t=350)],
            )
        )
    return (
        "after_close_flood",
        "70 changes after the close, all kinds: 50 are listed (the rows touching the counted "
        "cash first, the kinds taking turns), 20 omitted.",
        S1, [closed], docs, [], [],
    )  # fmt: skip


def _paid_into_closed_flood() -> tuple[str, str, Any, Any, Any, Any, Any]:
    first = shift(1, close=shift_close(100, counted=150000))
    next_one = shift(2, opened_at=at(150), business_date=first.business_date)
    docs = []
    for n in range(1, 53):  # taken after the first shift's close: in the next drawer
        pay = payment(n, 1000 + (n % 7) * 100, method="cash", t=200 + n, shift_id=S1)
        docs.append(_closed(order([line(1, 1000, device=n)], payments=[pay], id=uid(9, n)), 80))
    return (
        "paid_into_closed_flood",
        "52 payments naming the closed shift taken after its close, so in the next shift's "
        "drawer: 50 are listed, the biggest first, 2 omitted.",
        S2, [first, next_one], docs, [], [],
    )  # fmt: skip


def lists_flood() -> list[tuple[Any, ...]]:
    return [_stray_flood(), _after_close_flood(), _paid_into_closed_flood()]
