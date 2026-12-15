"""#832: the shared corte cases of the long lists (strays, after the close, paid into a closed
shift) past their cap of 50 (see `build_shift_vectors.py`)."""

from typing import Any

from pos_documents import (
    WAITER,
    at,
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


def _cancelled(n: int, t: float, *, pay_n: int | None = None, cancels: int = 1) -> p.Order:
    """An order of S1 closed before its close (at 50) and cancelled `cancels` times from `t`
    (each a second later), its cash taken before the close."""
    pay = payment(pay_n or n, 1000, method="cash", t=10, shift_id=S1)
    doc = _closed(order([line(1, 1000, device=n)], payments=[pay], id=uid(9, n)), 50)
    events = [event(1, "closed", t=50)]
    for k in range(cancels):
        events.append(event(2 + k, "cancelled", t=t + k))
    return edit(doc, t + cancels, status=p.OrderStatus.cancelled, cancelled_at=at(t), events=events)


def _edges_after_close() -> tuple[str, str, Any, Any, Any, Any, Any]:
    """#966: a voided row, rows with equal `at`, and times under a millisecond apart."""
    closed = shift(1, close=shift_close(100, counted=150000))
    voided = _closed(order([line(1, 1000, device=1)], id=uid(9, 1)), 50)
    sent = voided.lines[0].model_copy(update={"sent_at": at(20), "void": void(200)})
    voided = edit(voided, 200, lines=[sent])
    tied = [_cancelled(2, 210), _cancelled(3, 210)]
    both = _closed(order([line(1, 1000, device=4)], id=uid(9, 4)), 50)
    both = edit(
        both,
        220,
        events=[
            event(1, "closed", t=50),
            event(2, "reopened", t=220),
            event(3, "cancelled", t=220),
        ],
    )
    pays = [
        payment(51, 400, method="cash", t=230, shift_id=S1),
        payment(52, 300, t=230, shift_id=S1),
    ]
    two_pay = _closed(order([line(1, 1000, device=5)], payments=pays, id=uid(9, 5)), 50)
    # a change under a millisecond after the close is after it (a refund of counted cash too),
    # and two times inside one millisecond are ordered by the microseconds, not the order id
    tiny = [
        _cancelled(6, 100.0004),
        _cancelled(7, 100.0015),
        _cancelled(9, 300.0001),
        _cancelled(8, 300.0004),
    ]
    refund = payment(10, 1500, method="cash", t=10, shift_id=S1)
    refund = refund.model_copy(update={"reversal": reversal(100.0004)})
    refunded = _closed(order([line(1, 1500, device=10)], payments=[refund], id=uid(9, 10)), 50)
    return (
        "after_close_voids_ties_and_microseconds",
        "A kitchen void, rows with equal times, and times a few microseconds apart (a refund "
        "0.4 ms after the close included): the server and the tablet read every time to the "
        "microsecond.",
        S1, [closed], [voided, *tied, both, two_pay, *tiny, refunded], [], [],
    )  # fmt: skip


def _latest_row_takes_cash() -> tuple[str, str, Any, Any, Any, Any, Any]:
    """#966 (#418): one order cancelled twice costs its cash once, to its latest row, so past
    the cap the older row is the one left off."""
    closed = shift(1, close=shift_close(100, counted=150000))
    twice = _cancelled(60, 200, pay_n=60, cancels=2)
    docs = [_cancelled(n, 100 + n) for n in range(1, 50)]
    return (
        "after_close_latest_row_takes_the_cash",
        "An order cancelled twice with cash and 49 cancels of others: 51 rows, 50 listed; "
        "the cash goes to its later row, so its earlier row is the one omitted.",
        S1, [closed], [twice, *docs], [], [],
    )  # fmt: skip


def _qr_around_a_close() -> list[tuple[Any, ...]]:
    """#966 (#950): a device-made qr payment taken after a shift's close is in no list of the
    shift or of the next one; a cash payment taken then is."""
    first = shift(1, close=shift_close(100, counted=150000))
    next_one = shift(2, opened_at=at(150), business_date=first.business_date)
    forged = payment(1, 5000, method="qr", t=200, shift_id=S1, device=7)
    forged = forged.model_copy(update={"created_by": WAITER})
    marked = order(
        [line(1, 5000, device=1)],
        payments=[forged],
        id=uid(9, 1),
        folio="Q-0001",
        flags=[p.SyncFlag.permission_missing, p.SyncFlag.device_qr_fact],
    )
    late_cash = payment(2, 2000, method="cash", t=210, shift_id=S1)
    plain = order([line(1, 2000, device=2)], payments=[late_cash], id=uid(9, 2), folio="Q-0002")
    docs = [_closed(marked, 50), _closed(plain, 50)]
    why = "a device-made qr payment taken after the close is in review, not listed; cash is."
    return [
        ("qr_after_close_first", f"The closed shift: {why}", S1, [first, next_one], docs, [], []),
        ("qr_after_close_next", f"The next drawer: {why}", S2, [first, next_one], docs, [], []),
    ]  # fmt: skip


def lists_edges() -> list[tuple[Any, ...]]:
    return [_edges_after_close(), _latest_row_takes_cash(), *_qr_around_a_close()]


def lists_flood() -> list[tuple[Any, ...]]:
    return [_stray_flood(), _after_close_flood(), _paid_into_closed_flood()]
