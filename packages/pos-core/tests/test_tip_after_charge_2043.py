"""TM-2043 (proposed, recommended default "propina-despues", waiter loop r106): a tip the guest
adds after the card was charged.

Mesa 2 owes $215.00, paid by card with no tip, closed. The guest remembers the tip: the tablet
charges ONLY the tip, $21.50 (10 %), as its own payment of the check (`amount` 0, `tip` 2150).
The bill stays closed, nothing is reversed, no manager's PIN. The server adds it by id like any
payment (any order of arrival), counts its tip in the corte and the waiter's tips, never as a
sale; one that names a shift the server already holds closed is flagged `shift_closed`, whatever
the tablet's clock wrote. Fixed clocks: `at(seconds)`.
"""

from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CTX,
    ITEMS,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    shift_close,
    uid,
)
from pos_documents import shift as a_shift
from pydantic import ValidationError

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesGroupBy
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.day_sales import day_sales
from tamal_pos_core.sale_shift import sale_shift_id
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of
from tamal_pos_core.waiter_sales import sales_by_waiter

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
OPEN = a_shift(1)
S1 = OPEN.id
BILL = 21500
TIP = 2150  # 10 % of the bill


def _closed_sale() -> p.Order:
    """Mesa 2: $215.00 by card, no tip, closed at second 30."""
    doc = order([line(1, BILL)], payments=[payment(1, BILL, t=20, shift_id=S1)])
    return edit(doc, 30, status=p.OrderStatus.closed, closed_at=at(30),
                events=[event(1, "closed", t=30)])  # fmt: skip


def _tip_after(doc: p.Order, *, t: float = 60, method: str = "card", shift_id: UUID = S1,
               device: int = 0) -> p.Order:  # fmt: skip
    tip = payment(2, 0, t=t, method=method, tip=TIP, shift_id=shift_id, device=device)
    if method == "cash":
        tip = tip.model_copy(update={"tendered": TIP, "change": 0})
    return edit(doc, t, payments=[*doc.payments, tip])


def _stored(*pushes: p.Order, ctx: object = KNOWS) -> tuple[p.Order, frozenset[SyncFlag]]:
    held: p.Order | None = None
    for pushed in pushes:
        held = merge_order(held, pushed, ctx).document  # type: ignore[arg-type]
    assert held is not None
    return held, frozenset(held.flags)


def _report(doc: p.Order, the_shift: p.Shift = OPEN) -> p.ShiftReport:
    return shift_report(the_shift, [doc], [], location_name="Sucursal", names={},
                        shifts=[the_shift])  # fmt: skip


def test_a_tip_only_payment_is_a_payment_of_its_tip_alone() -> None:
    tip = payment(2, 0, tip=TIP)
    assert tip.amount == 0 and tip.tip == TIP and tip.tip_only
    with pytest.raises(ValidationError):
        payment(3, 0)  # nothing and no tip is no payment


def test_the_bill_stays_closed_and_paid_and_only_its_tip_grows() -> None:
    sale = _closed_sale()
    doc, flags = _stored(sale, _tip_after(sale))
    assert doc.status is p.OrderStatus.closed
    assert (doc.totals.total, doc.totals.paid, doc.totals.due) == (BILL, BILL, 0)
    assert doc.totals.tip == TIP
    assert doc.checks[0].status is p.CheckStatus.paid
    assert len(doc.payments) == 2 and all(pay.reversal is None for pay in doc.payments)
    assert not flags & {SyncFlag.sync_conflict, SyncFlag.totals_mismatch, SyncFlag.shift_closed}


def test_any_order_of_arrival_ends_the_same() -> None:
    sale = _closed_sale()
    later = _tip_after(sale, device=1)
    one, _ = _stored(sale, later)
    two, _ = _stored(later, sale)  # the closing tablet's old push arrives after the tip
    assert {pay.id for pay in one.payments} == {pay.id for pay in two.payments}
    assert one.totals == two.totals
    assert two.status is p.OrderStatus.closed


def test_the_corte_counts_the_tip_never_as_a_sale() -> None:
    sale, _ = _stored(_closed_sale())
    before = _report(sale)
    doc, _ = _stored(sale, _tip_after(sale))
    after = _report(doc)
    assert after.tips == before.tips + TIP
    assert (after.net_sales, after.tax, after.orders_closed) == (
        before.net_sales,
        before.tax,
        before.orders_closed,
    )
    card = next(m for m in after.by_method if m.method is p.PaymentMethod.card)
    assert (card.amount, card.tips) == (BILL, TIP)
    assert expected_cash_of(OPEN, [doc], [], shifts=[OPEN]) == expected_cash_of(
        OPEN, [sale], [], shifts=[OPEN]
    )


def test_a_cash_tip_after_sits_in_the_drawer_like_any_cash_tip() -> None:
    sale, _ = _stored(_closed_sale())
    doc, _ = _stored(sale, _tip_after(sale, method="cash"))
    after = _report(doc)
    assert (after.tips, after.net_sales) == (TIP, BILL)
    # cash taken at the drawer is in it, tip included (money rule: amount + tip), sale unchanged
    assert expected_cash_of(OPEN, [doc], [], shifts=[OPEN]) == OPEN.opening_float + TIP


def test_ventas_de_hoy_count_it_as_the_bills_waiters_tip() -> None:
    sale, _ = _stored(_closed_sale())
    doc, _ = _stored(sale, _tip_after(sale))
    day = OPEN.business_date
    rows, total = day_sales([doc], group_by=SalesGroupBy.staff, start=day, end=day,
                            timezone="America/Mexico_City")  # fmt: skip
    _, before = day_sales([sale], group_by=SalesGroupBy.staff, start=day, end=day,
                          timezone="America/Mexico_City")  # fmt: skip
    assert (total.net_sales, total.tickets) == (before.net_sales, before.tickets)
    assert total.tips == TIP
    waiter = next(row for row in rows if row.key == str(WAITER))
    assert waiter.tips == TIP


def test_the_server_flags_a_tip_into_a_shift_it_holds_closed_whatever_the_clock() -> None:
    sale, _ = _stored(_closed_sale())
    closed = a_shift(1, close=shift_close(90))
    ctx = replace(KNOWS, closed_shifts={S1: closed})
    # the tablet stamped the tip at second 60, before the close at 90: the server's record wins
    doc, flags = _stored(sale, _tip_after(sale, t=60), ctx=ctx)
    assert SyncFlag.shift_closed in flags
    assert doc.totals.tip == TIP  # stored, never refused


def test_a_tip_into_the_open_shift_is_not_flagged() -> None:
    sale, _ = _stored(_closed_sale())
    later = a_shift(2, t=100)
    ctx = replace(KNOWS, closed_shifts={S1: a_shift(1, close=shift_close(90))})
    _, flags = _stored(sale, _tip_after(sale, t=120, shift_id=later.id), ctx=ctx)
    assert SyncFlag.shift_closed not in flags


def test_a_tip_after_never_becomes_the_closing_payment() -> None:
    """Review round 1: the closing tablet's clock was behind, so its charge is stamped after the
    close (40 > 30). The tip taken later in the next shift must not become the closing payment
    and carry the sale into that shift."""
    first = a_shift(1, close=shift_close(90))
    second = a_shift(2, t=100, opened_at=at(100))
    doc = order([line(1, BILL)], payments=[payment(1, BILL, t=40, shift_id=S1)])
    sale = edit(doc, 40, status=p.OrderStatus.closed, closed_at=at(30),
                events=[event(1, "closed", t=30)])  # fmt: skip
    stored, _ = _stored(sale, _tip_after(sale, t=120, shift_id=second.id))
    assert sale_shift_id(stored, [first, second]) == first.id


def test_a_tip_after_does_not_stop_the_sale_split_by_waiter() -> None:
    """Review round 1: a tip-only payment stamped before the charge (a clock behind) must not end
    the split of the sale by who held the table when each payment was taken."""
    other = UUID(int=15)
    handed = p.OrderEvent(
        id=uid(5, 1), kind=p.OrderEventKind.waiter_changed, at=at(50), by=WAITER,
        device_id=CTX.device_id, data={"from": str(WAITER), "to": str(other)},
    )  # fmt: skip
    tip_first = payment(2, 0, t=10, tip=TIP, shift_id=S1)
    doc = order([line(1, BILL)], payments=[tip_first, payment(1, BILL, t=20, shift_id=S1)])
    sale = edit(doc, 60, status=p.OrderStatus.closed, closed_at=at(60), assigned_to=other,
                events=[handed, event(1, "closed", t=60)])  # fmt: skip
    assert sales_by_waiter(sale) == {WAITER: BILL}


def test_the_sale_stays_in_its_shift_when_the_tip_lands_in_the_next() -> None:
    first = a_shift(1, close=shift_close(90))
    second = a_shift(2, t=100, opened_at=at(100))
    sale, _ = _stored(_closed_sale())
    doc, _ = _stored(sale, _tip_after(sale, t=120, shift_id=second.id))
    old = shift_report(first, [doc], [], location_name="Sucursal", names={},
                       shifts=[first, second])  # fmt: skip
    new = shift_report(second, [doc], [], location_name="Sucursal", names={},
                       shifts=[first, second])  # fmt: skip
    assert (old.net_sales, old.tips, old.orders_closed) == (BILL, 0, 1)
    assert (new.net_sales, new.tips, new.orders_closed) == (0, TIP, 0)
