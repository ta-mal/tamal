"""#1994 (proposed, recommended default "fuga-gerente", waiter loop r98): "Se fue sin pagar".

Mesa 1 owes $130.00 (a Gringa $85.00 and a Corona $45.00, sent); the guest paid $50.00 in cash
and left. A manager's PIN closes the bill as a walkout: the $50.00 stays collected and is a sale,
the $80.00 left is the walkout amount, no sale, listed in the corte and the day's sales apart,
and nothing is charged to the waiter.
"""

import datetime as dt
from dataclasses import replace
from itertools import permutations
from typing import Any
from uuid import UUID

import pytest
from pos_documents import (
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    SHIFT,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    pin_session,
    shift,
)

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.finance import SalesGroupBy
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.day_sales import day_sales
from tamal_pos_core.event_proofs import MANAGER_EVENTS
from tamal_pos_core.identity import Act, all_proven, new_acts_of_order
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.waiter_sales import sales_by_waiter
from tamal_pos_core.walkout import sale_tax, sale_total, standing_walkout, walkout_amount

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def _mesa(paid: int = 5000) -> p.Order:
    """Mesa 1, $130.00 sent at second 1, and a cash payment of `paid` at second 3."""
    lines = [
        line(1, 8500).model_copy(update={"sent_at": at(1)}),
        line(2, 4500, item=1).model_copy(update={"sent_at": at(1)}),
    ]
    payments = [payment(1, paid, t=3, method="cash")] if paid else []
    return order(lines, payments=payments, table_label="1")


def _walkout(event_n: int = 50, *, cycle: int = 0, **data: Any) -> p.OrderEvent:
    one = event(event_n, "walked_out", t=9, by=WAITER, authorized_by=MANAGER, cycle=cycle)
    return one.model_copy(update={"data": one.data | data, "note": "Se fue sin pagar"})


def _walked_out(bill: p.Order, walkout: p.OrderEvent | None = None, t: float = 9) -> p.Order:
    """The bill closed at second `t` with a `closed` and a `walked_out` event."""
    walk = walkout if walkout is not None else _walkout(amount=bill.totals.due)
    closing = event(49, "closed", t=t, by=WAITER)
    return edit(
        bill,
        t,
        status=p.OrderStatus.closed,
        closed_at=at(t),
        events=[*bill.events, closing, walk],
    )


def test_the_walkout_is_a_manager_event() -> None:
    assert p.OrderEventKind.walked_out in MANAGER_EVENTS


def test_the_unpaid_rest_is_the_walkout_and_the_payment_stays_a_sale() -> None:
    bill = _walked_out(_mesa())
    assert walkout_amount(bill) == 8000
    assert sale_total(bill) == 5000
    # the IVA of the $50.00 collected: $130.00 holds $17.93, $80.00 of it holds $11.03
    assert bill.totals.tax == 1793
    assert sale_tax(bill) == 1793 - 1103


def test_a_bill_with_no_payment_walks_out_whole() -> None:
    bill = _walked_out(_mesa(paid=0))
    assert walkout_amount(bill) == 13000 and sale_total(bill) == 0 and sale_tax(bill) == 0


def test_an_open_bill_or_one_with_no_walkout_has_none() -> None:
    assert walkout_amount(_mesa()) == 0
    assert sale_total(_mesa()) == 13000


def test_a_walkout_with_no_manager_or_marked_unproven_counts_for_nothing() -> None:
    nobody = _walkout(amount=8000).model_copy(update={"authorized_by": None})
    assert standing_walkout(_walked_out(_mesa(), nobody)) is None
    marked = _walkout(amount=8000).model_copy(update={"unproven": True})
    assert walkout_amount(_walked_out(_mesa(), marked)) == 0


def test_a_take_out_walked_out_on_never_waits_in_para_llevar() -> None:
    """#1817: the guest is gone, so there is no bag to hand over; it goes to "Cuentas cerradas",
    as the tablet's `awaitingPickup` reads it. A walkout that counts for nothing leaves it
    waiting like any closed take-out."""
    from tamal_pos_core.handed_out import awaiting_pickup

    takeout = _mesa().model_copy(update={"channel": p.OrderChannel.takeout, "table_id": None})
    assert not awaiting_pickup(_walked_out(takeout))
    nobody = _walkout(amount=8000).model_copy(update={"authorized_by": None})
    assert awaiting_pickup(_walked_out(takeout, nobody))


def test_a_walkout_of_an_earlier_cycle_counts_for_nothing() -> None:
    reopened = event(60, "reopened", t=8, by=MANAGER, authorized_by=MANAGER, cycle=1)
    bill = _mesa()
    bill = edit(bill, 8, reopen_count=1, events=[*bill.events, reopened])
    assert walkout_amount(_walked_out(bill, _walkout(amount=8000, cycle=0))) == 0
    assert walkout_amount(_walked_out(bill, _walkout(amount=8000, cycle=1))) == 8000


def _stored(*documents: p.Order) -> p.Order:
    held: p.Order | None = None
    for pushed in documents:
        merged = merge_order(held, pushed, KNOWS)
        assert merged.result.outcome in (PushOutcome.applied, PushOutcome.merged)
        held = merged.document
    assert held is not None
    return held


def test_the_server_stores_a_walkout_closed_with_nothing_to_look_at() -> None:
    stored = _stored(_mesa(), _walked_out(_mesa()))
    assert stored.status is p.OrderStatus.closed
    assert stored.totals.due == 8000
    assert SyncFlag.sync_conflict not in stored.flags
    assert SyncFlag.permission_missing not in stored.flags
    assert walkout_amount(stored) == 8000


def test_a_whole_walkout_with_no_payment_is_nothing_to_look_at_either() -> None:
    stored = _stored(_walked_out(_mesa(paid=0)))
    assert SyncFlag.sync_conflict not in stored.flags


def test_a_closed_bill_that_owes_with_no_walkout_is_still_for_a_person() -> None:
    bill = _mesa()
    closing = event(49, "closed", t=9, by=WAITER)
    closed = edit(bill, 9, status=p.OrderStatus.closed, closed_at=at(9), events=[closing])
    assert SyncFlag.sync_conflict in _stored(closed).flags


def test_a_walkout_whose_authorizer_lacks_pos_void_is_marked_and_counts_for_nothing() -> None:
    waiter_only = _walkout(amount=8000).model_copy(update={"authorized_by": WAITER})
    stored = _stored(_walked_out(_mesa(), waiter_only))
    walk = next(e for e in stored.events if e.kind is p.OrderEventKind.walked_out)
    assert walk.unproven
    assert walkout_amount(stored) == 0
    assert SyncFlag.sync_conflict in stored.flags


def test_a_dish_added_after_the_walkout_on_another_tablet_is_for_a_person() -> None:
    walked = _walked_out(_mesa())
    late = line(3, 2000, item=2, t=10, device=1).model_copy(update={"sent_at": at(10)})
    other = edit(_mesa(), 10, lines=[*_mesa().lines, late])
    for arrival in permutations([walked, other]):
        stored = _stored(*arrival)
        assert stored.status is p.OrderStatus.closed
        assert SyncFlag.sync_conflict in stored.flags
        # security review: only the $80.00 the manager allowed leaves the sales; the dish
        # added after it stays a sale owed
        assert stored.totals.due == 10000
        assert walkout_amount(stored) == 8000
        assert sale_total(stored) == 15000 - 8000


def test_a_payment_reversed_after_the_walkout_never_grows_it() -> None:
    walked = _walked_out(_mesa())
    back = p.PaymentReversal(at=at(10), by=MANAGER, reason_code="charged_wrong")
    gone = edit(walked, 10, payments=[walked.payments[0].model_copy(update={"reversal": back})])
    assert gone.totals.due == 13000
    assert walkout_amount(gone) == 8000 and sale_total(gone) == 5000


def _act(walk: p.OrderEvent, bill: p.Order) -> Act:
    [act] = [a for a in new_acts_of_order(None, bill) if a.subject_id == walk.id]
    return act


def _proven(act: Act) -> bool:
    return all_proven(
        [act],
        device_id=DEVICE0,
        sessions=[pin_session(1, WAITER)],
        proof_keys=PROOF_KEYS,
        session_max=dt.timedelta(hours=12),
    )


def test_the_managers_proof_signs_the_walkouts_amount_and_cycle() -> None:
    message = pin.walkout_authorization_message(
        MANAGER, DEVICE0, UUID(int=7), at(9), order_id=UUID(int=9), cycle=1, amount=8000
    )
    assert message.decode().split("\n") == [
        "tamal/pin-authorization/v4", str(MANAGER), str(DEVICE0), "walkout", str(UUID(int=7)),
        str(pin.instant_ms(at(9))), str(UUID(int=9)), "1", "8000",
    ]  # fmt: skip
    for amount in (0, -1):
        with pytest.raises(ValueError):
            pin.walkout_authorization_message(
                MANAGER, DEVICE0, UUID(int=7), at(9), order_id=UUID(int=9), cycle=1, amount=amount
            )
    bill = _mesa()
    walk = _walkout(amount=8000)

    def signed(amount: int, kind: str = "walkout") -> p.OrderEvent:
        if kind == "walkout":
            message = pin.walkout_authorization_message(
                MANAGER, DEVICE0, walk.id, walk.at, order_id=bill.id, cycle=0, amount=amount
            )
        else:  # the v3 event message, as a cancel's
            message = pin.event_authorization_message(
                MANAGER, DEVICE0, walk.id, walk.at, "walked_out", bill.id, 0
            )
        return walk.model_copy(
            update={"authorization_proof": pin.prove(PROOF_KEYS[MANAGER], message)}
        )

    assert _proven(_act(signed(8000), _walked_out(bill, signed(8000))))
    # a proof for $80.00 never passes for $130.00, and a cancel-style proof never checks
    bigger = signed(8000).model_copy(update={"data": {"cycle": 0, "amount": 13000}})
    assert not _proven(_act(bigger, _walked_out(bill, bigger)))
    v3 = signed(8000, kind="event")
    assert not _proven(_act(v3, _walked_out(bill, v3)))


def test_the_corte_leaves_the_walkout_out_of_sales_and_lists_it() -> None:
    of = shift(id=SHIFT)
    stored = _stored(_walked_out(_mesa()))
    names = {WAITER: "Ana", MANAGER: "Marisol"}
    report = shift_report(of, [stored], [], location_name="Centro", names=names, shifts=[of])
    assert report.orders_closed == 1
    assert report.net_sales == 5000
    assert report.tax == 1793 - 1103
    assert report.walkouts_count == 1 and report.walkouts_amount == 8000
    [row] = report.walkout_items
    assert (row.amount, row.paid, row.folio, row.table_label) == (8000, 5000, "A-0001", "1")
    assert row.waiter_id == WAITER and row.authorized_by == MANAGER
    assert row.note == "Se fue sin pagar"
    # the money is only the $50.00 that came in: nothing charged to anybody
    assert sum(m.amount for m in report.by_method) == 5000
    assert report.paid_not_in_sales == 0
    assert {WAITER, MANAGER} <= set(report.staff_names)


def test_the_days_sales_leave_the_walkout_out_and_count_it_apart() -> None:
    stored = _stored(_walked_out(_mesa()))
    # main's merge: by payment method (TM-2237) the walkout is never "Sin cobro"; by day
    # (TM-2238) a day's row is a sale only for what was paid; by dish dated (TM-2237) too
    for group, dated in [
        (SalesGroupBy.hour, False),
        (SalesGroupBy.staff, False),
        (SalesGroupBy.payment_method, False),
        (SalesGroupBy.day, False),
        (SalesGroupBy.item, True),
    ]:
        rows, total = day_sales(
            [stored],
            group_by=group,
            start=stored.business_date,
            end=stored.business_date,
            timezone="America/Mexico_City",
            item_refunds_by_date=dated,
        )
        assert total.net_sales == 5000
        assert (total.walkouts_count, total.walkouts_amount) == (1, 8000)
        assert sum(r.net_sales for r in rows) == 5000
        if group is not SalesGroupBy.day:  # a day's row is that day's total (TM-2238)
            assert all(r.walkouts_count is None for r in rows)


def test_by_dish_the_walkout_comes_off_each_dish_in_proportion_and_units_stay() -> None:
    # #1859's rule holds: the rows' money plus `dish_refunds` is the total's net sales; the
    # $80.00 unpaid comes off the $85.00 and $45.00 dishes in proportion (5231 and 2769)
    stored = _stored(_walked_out(_mesa()))
    rows, total = day_sales(
        [stored],
        group_by=SalesGroupBy.item,
        start=stored.business_date,
        end=stored.business_date,
        timezone="America/Mexico_City",
    )
    assert (total.net_sales, total.walkouts_count, total.walkouts_amount) == (5000, 1, 8000)
    assert sum(r.net_sales for r in rows) + (total.dish_refunds or 0) == total.net_sales
    assert sorted(r.net_sales for r in rows) == [4500 - 2769, 8500 - 5231]
    assert all(r.units == 1 for r in rows)  # the dishes were cooked


def test_the_waiter_is_credited_only_what_was_paid_and_charged_nothing() -> None:
    assert sales_by_waiter(_walked_out(_mesa())) == {WAITER: 5000}
    assert sales_by_waiter(_walked_out(_mesa(paid=0))) == {}


@pytest.mark.parametrize("amount", [None, "8000", 0, True])
def test_a_walkout_with_no_amount_counts_for_nothing(amount: Any) -> None:
    walk = _walkout()
    walk = walk.model_copy(
        update={"data": walk.data | ({} if amount is None else {"amount": amount})}
    )
    stored = _stored(_walked_out(_mesa(), walk))
    assert walkout_amount(stored) == 0 and sale_total(stored) == 13000
    assert SyncFlag.sync_conflict in stored.flags


def test_a_walkout_that_saw_less_than_is_owed_counts_what_it_saw_for_a_person() -> None:
    stored = _stored(_walked_out(_mesa(), _walkout(amount=7999)))
    assert walkout_amount(stored) == 7999 and sale_total(stored) == 5001
    assert SyncFlag.sync_conflict in stored.flags
