"""#1686 (proposed, recommended default "corte-con-detalle"): the corte lists each void, remake
and reversed payment with the dish or payment, the amount, the reason, who did it, who allowed it
(the PIN holder) and when, like its courtesies (#847), not only their counts and sums.

Waiter loop round 24: Pedro (WAITER) takes a Coca-Cola off Mesa 2 after the bar made it, with
Luis's (MANAGER) PIN; he has the quesadilla remade ("Salió mal"); Ana (CASHIER) charges Mesa 1
$150.00 by card and reverts it with Luis's PIN. Fixed clocks: `at(seconds)`."""

from decimal import Decimal
from functools import partial
from uuid import UUID

from pos_documents import (
    CASHIER,
    MANAGER,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    shift,
    shift_close,
    uid,
    void,
)
from test_drawer_cash_tips_1632 import _corte, _to
from test_shift_report import NAMES, S
from test_tip_paid_reversed_1592 import CARD_TIP, _reversed
from test_waiter_tips_1576 import CARD, _pay_id

from tamal_contracts import pos as p
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX
from tamal_pos_core.shift_report import shift_report

_report = partial(shift_report, location_name="Centro", shifts=[shift(2)], names=NAMES)
STATION = str(uid(40, 1))


def _sent(one: p.OrderLine, t: float = 1) -> p.OrderLine:
    return one.model_copy(update={"sent_at": at(t)})


def _remake(n: int, line_id: UUID, t: float, *, cost: int | None = 1101) -> p.OrderEvent:
    return event(n, "line_remade", t=t, by=WAITER).model_copy(
        update={
            "data": {"line_id": str(line_id), "station_id": STATION},
            "reason_code": "mal_hecho",
            "note": "Bien dorada",
            "waste_cost": cost,
        }
    )


def _closed(doc: p.Order, t: float, *events: p.OrderEvent) -> p.Order:
    return edit(
        doc, t, status=p.OrderStatus.closed, closed_at=at(t),
        events=[*events, event(90 + int(t), "closed", t=t)],
    )  # fmt: skip


def _mesa2() -> p.Order:
    """Quesadilla $45.00 remade; Coca-Cola $30.00 taken off, made already, with Luis's PIN."""
    quesadilla = _sent(line(1, 4500, item=1), 5)
    coca = _sent(line(2, 3000, item=2), 5).model_copy(
        update={
            "void": void(20, by=WAITER, authorized_by=MANAGER, was_prepared=True).model_copy(
                update={"reason_code": "quality", "note": "Sin gas"}
            )
        }
    )
    doc = order(
        [quesadilla, coca],
        payments=[payment(1, 4500, t=40, method="cash", shift_id=S)],
        id=uid(9, 2),
        folio="D-0002",
    )
    return _closed(doc, 41, _remake(1, quesadilla.id, 25))


def _mesa1(*, undo: bool = False) -> p.Order:
    """$150.00 by card with a $22.50 tip, then reverted ("Se cobró mal") with Luis's PIN; the
    bill reopened. `undo`: Ana's own "Deshacer cobro" instead (no PIN, #1287)."""
    paid = payment(1, 15000, t=30, method="card", tip=2250, shift_id=S, device=1)
    gone = p.PaymentReversal(
        at=at(60), by=CASHIER, authorized_by=None if undo else MANAGER,
        reason_code="undo_charge" if undo else "charged_wrong",
    )  # fmt: skip
    doc = order(
        [_sent(line(1, 15000, device=1), 5)],
        payments=[paid.model_copy(update={"reversal": gone})],
        id=uid(9, 1),
        folio="D-0001",
    )
    return edit(doc, 60, reopen_count=1)


def _closed_shift() -> p.Shift:
    return shift(1, close=shift_close(200, counted=150000, by=MANAGER))


def test_each_void_names_the_dish_the_reason_who_took_it_off_and_who_allowed_it() -> None:
    report = _report(_closed_shift(), [_mesa2(), _mesa1()], [])
    assert (report.voids_count, report.voids_amount) == (1, 3000)
    assert report.void_items == [
        p.VoidItem(
            order_id=uid(9, 2), folio="D-0002", line_id=uid(2, 2), name="Item 2",
            qty=Decimal("1"), amount=3000, reason_code="quality", note="Sin gas",
            was_prepared=True, by=WAITER, authorized_by=MANAGER, at=at(20),
        )
    ]  # fmt: skip
    assert report.void_items_omitted == 0
    assert report.staff_names[WAITER] == "Pedro"
    assert report.staff_names[MANAGER] == "Luis"


def test_each_remake_names_the_dish_the_reason_and_who_asked() -> None:
    report = _report(_closed_shift(), [_mesa2()], [])
    assert (report.remakes_count, report.remakes_cost) == (1, 1101)
    assert report.remake_items == [
        p.RemakeItem(
            order_id=uid(9, 2), folio="D-0002", event_id=uid(7, 1), line_id=uid(2, 1),
            name="Item 1", qty=Decimal("1"), reason_code="mal_hecho", note="Bien dorada",
            waste_cost=1101, by=WAITER, at=at(25),
        )
    ]  # fmt: skip
    assert report.staff_names[WAITER] == "Pedro"


def test_a_reverted_card_payment_has_its_own_line_and_count() -> None:
    report = _report(_closed_shift(), [_mesa2(), _mesa1()], [])
    assert (report.reversed_payments_count, report.reversed_payments_amount) == (1, 15000)
    assert report.reversed_payments == [
        p.ReversedPayment(
            order_id=uid(9, 1), folio="D-0001", payment_id=uid(6, 1, 1),
            method=p.PaymentMethod.card, amount=15000, tip=2250, reason_code="charged_wrong",
            charged_by=CASHIER, by=CASHIER, authorized_by=MANAGER, at=at(60),
        )
    ]  # fmt: skip
    assert report.reversed_payments_omitted == 0
    assert {CASHIER, MANAGER} <= set(report.staff_names)
    # the reverted card is in no money, as before: only the cash of Mesa 2 is
    assert [(m.method, m.amount) for m in report.by_method] == [(p.PaymentMethod.cash, 4500)]


def test_a_no_pin_undo_is_listed_too_with_nobody_authorizing() -> None:
    report = _report(_closed_shift(), [_mesa1(undo=True)], [])
    assert [(r.reason_code, r.by, r.authorized_by) for r in report.reversed_payments] == [
        ("undo_charge", CASHIER, None)
    ]
    assert report.reversed_payments_count == 1


def test_a_reversal_whose_tip_a_payout_already_paid_names_the_waiter() -> None:
    """#1592's case: Pedro was paid his card tip, then the card was refunded."""
    payout = _to(WAITER, [_pay_id(CARD)], amount=CARD_TIP, t=40)
    report = _corte([_reversed(CARD, 50)], [payout])
    assert [(r.payment_id, r.by, r.tip_paid_to) for r in report.reversed_payments] == [
        (_pay_id(CARD), MANAGER, WAITER)
    ]


def test_what_the_counts_leave_out_the_lists_leave_out() -> None:
    """A dish voided before any station got it is no void of the corte; a remake of a dish taken
    off counts as the void only; a payment of another drawer is not this one's."""
    unsent = line(3, 2000).model_copy(update={"void": void(10)})
    gone = _sent(line(4, 2500), 5).model_copy(update={"void": void(19)})
    doc = order(
        [_sent(line(1, 4000), 5), unsent, gone],
        payments=[payment(1, 4000, t=40, shift_id=S)],
        id=uid(9, 5),
        folio="D-0005",
    )
    other = order(
        [_sent(line(1, 6000, device=2), 5)],
        payments=[
            payment(1, 6000, t=30, device=2, shift_id=uid(8, 2)).model_copy(
                update={"reversal": p.PaymentReversal(at=at(50), by=MANAGER, reason_code="x")}
            )
        ],
        id=uid(9, 6),
        folio="D-0006",
    )
    report = _report(_closed_shift(), [_closed(doc, 41, _remake(2, gone.id, 20)), other], [])
    assert [v.line_id for v in report.void_items] == [gone.id]
    assert report.voids_count == 1
    assert report.remake_items == [] and report.remakes_count == 0
    assert report.reversed_payments == [] and report.reversed_payments_count == 0


def test_more_than_fifty_reversals_keep_the_biggest_in_time_order_and_count_all() -> None:
    docs = []
    for n in range(1, SHIFT_REPORT_LIST_MAX + 2):
        paid = payment(n, 1000 + n, t=n, method="cash", shift_id=S).model_copy(
            update={"reversal": p.PaymentReversal(at=at(500 - n), by=CASHIER, reason_code="x")}
        )
        docs.append(order([line(1, 1000 + n)], payments=[paid], id=uid(9, 100 + n)))
    report = _report(_closed_shift(), docs, [])
    assert report.reversed_payments_count == SHIFT_REPORT_LIST_MAX + 1
    assert report.reversed_payments_amount == sum(1000 + n for n in range(1, 52))
    assert len(report.reversed_payments) == SHIFT_REPORT_LIST_MAX
    assert report.reversed_payments_omitted == 1
    assert uid(9, 101) not in {r.order_id for r in report.reversed_payments}  # the smallest
    times = [r.at for r in report.reversed_payments]
    assert times == sorted(times)
