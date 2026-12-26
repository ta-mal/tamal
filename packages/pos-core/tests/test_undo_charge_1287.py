"""#1287 (proposed, recommended default): "Deshacer cobro". The person who took a whole cash payment
may take it back within seconds with no manager's PIN: a reversal with the reason `undo_charge`
and a `reopened` event of the same instant. Both are exempt from `pos.void` and `pos.reopen`
only when every condition of `tamal_pos_core.undo_charge` holds; anything else keeps the rule
(stored and flagged `permission_missing`, never refused)."""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    uid,
    with_payment,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.undo_charge import undo_charge_of

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
PAID = uid(6, 1)


def flags_of(document: p.Order, stored: p.Order | None = None) -> list[SyncFlag]:
    merged = merge_order(stored, document, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    return merged.result.flags


def charged(method: str = "cash") -> p.Order:
    """One dish, paid in full by the cashier at t=100 and closed at t=100."""
    base = order([line(1)])
    paid = payment(1, base.totals.total, t=100, method=method)
    return edit(
        base,
        100,
        payments=[paid],
        status=p.OrderStatus.closed,
        closed_at=at(100),
        events=[event(1, "closed", t=100, by=CASHIER)],
    )


def undone(
    document: p.Order | None = None,
    *,
    t: float = 105,
    by: UUID = CASHIER,
    reason: str = "undo_charge",
    event_by: UUID | None = None,
    payment_id: UUID = PAID,
) -> p.Order:
    """The undo: the payment reversed with no manager and the order reopened at the same instant."""
    document = document or charged()
    back = reversal(t, by=by).model_copy(update={"reason_code": reason})
    reopened = event(2, "reopened", t=t, by=event_by or by, cycle=1).model_copy(
        update={"reason_code": reason, "data": {"cycle": 1, "payment_id": str(payment_id)}}
    )
    return edit(
        document,
        t,
        payments=with_payment(document, payment_id, reversal=back),
        status=p.OrderStatus.open,  # `closed_at` stays, as the tablet's reopen leaves it
        reopen_count=1,
        events=[*document.events, reopened],
    )


def test_the_charger_undoes_a_whole_cash_payment_with_no_manager() -> None:
    assert flags_of(undone()) == []


def test_it_is_clean_after_the_charge_already_synced() -> None:
    stored = merge_order(None, charged(), KNOWS).document
    assert stored is not None
    merged = merge_order(stored, undone(), KNOWS)
    assert merged.result.flags == []
    assert merged.document is not None
    assert merged.document.status is p.OrderStatus.open
    assert merged.document.payments[0].reversal is not None
    assert merged.document.totals.paid == 0 and merged.document.totals.due > 0


def test_a_second_tablet_still_pushing_the_closed_order_does_not_close_it_again() -> None:
    stored = merge_order(None, undone(), KNOWS).document
    assert stored is not None
    merged = merge_order(stored, charged(), KNOWS)  # the stale copy of a tablet that was offline
    assert merged.document is not None
    assert merged.document.status is p.OrderStatus.open
    assert merged.document.payments[0].reversal is not None
    assert merged.result.flags == []


def test_the_same_undo_arriving_twice_is_still_clean() -> None:
    first = merge_order(None, undone(), KNOWS).document
    assert first is not None
    assert merge_order(first, undone(), KNOWS).result.flags == []


def test_an_undo_after_the_window_is_flagged() -> None:
    assert flags_of(undone(t=100 + 61)) == [SyncFlag.permission_missing]


def test_somebody_elses_payment_is_not_undone_with_no_manager() -> None:
    assert SyncFlag.permission_missing in flags_of(undone(by=WAITER))


def test_a_transfer_payment_is_not_undone_this_way() -> None:
    # #1610: a card payment is (`test_undo_card_1610.py`); a transfer keeps the manager rule.
    assert SyncFlag.permission_missing in flags_of(undone(charged("transfer")))


def test_a_reopening_by_somebody_else_is_not_covered() -> None:
    assert SyncFlag.permission_missing in flags_of(undone(event_by=WAITER))


def test_the_reason_alone_buys_nothing_without_the_reopening_event() -> None:
    document = undone()
    # No event and no raised count either, so only the reversal's own rule can notice (not #837).
    bare = edit(
        document,
        105,
        events=[e for e in document.events if e.kind.value != "reopened"],
        reopen_count=0,
    )
    assert flags_of(bare) == [SyncFlag.permission_missing, SyncFlag.sync_conflict]


def test_a_part_payment_is_undone_with_no_manager_and_no_reopening() -> None:
    """#1319 follow-up (every payment): the bill never closed, so the undo is the reversal alone."""
    base = order([line(1, qty="2")])
    part = payment(1, base.totals.total // 2, t=100, method="cash")
    paid = edit(base, 100, payments=[part])
    back = reversal(105, by=CASHIER).model_copy(update={"reason_code": "undo_charge"})
    bare = edit(paid, 105, payments=with_payment(paid, PAID, reversal=back))
    assert flags_of(bare) == []
    merged = merge_order(None, bare, KNOWS).document
    assert merged is not None and merged.totals.paid == 0 and merged.status is p.OrderStatus.open
    # Same after the part payment already synced.
    stored = merge_order(None, paid, KNOWS).document
    assert stored is not None
    assert merge_order(stored, bare, KNOWS).result.flags == []
    # A reopening nobody needed is no part of the undo: it keeps the manager rule.
    reopened = event(2, "reopened", t=105, by=CASHIER, cycle=1).model_copy(
        update={"reason_code": "undo_charge", "data": {"cycle": 1, "payment_id": str(PAID)}}
    )
    with_event = edit(
        paid,
        105,
        payments=with_payment(paid, PAID, reversal=back),
        reopen_count=1,
        events=[reopened],
    )
    assert SyncFlag.permission_missing in flags_of(with_event)


def test_a_part_payment_undo_has_the_same_limits_as_a_whole_one() -> None:
    base = order([line(1, qty="2")])
    part = payment(1, base.totals.total // 2, t=100, method="cash")
    paid = edit(base, 100, payments=[part])

    def reversed_with(**changes: object) -> p.Order:
        back = reversal(105, by=CASHIER).model_copy(
            update={"reason_code": "undo_charge", **changes}
        )
        return edit(paid, 105, payments=with_payment(paid, PAID, reversal=back))

    assert SyncFlag.permission_missing in flags_of(reversed_with(by=WAITER))
    assert SyncFlag.permission_missing in flags_of(reversed_with(at=at(100 + 61)))
    assert SyncFlag.permission_missing in flags_of(reversed_with(reason_code="wrong_method"))
    transfer = edit(base, 100, payments=[payment(1, 500, t=100, method="transfer")])
    back = reversal(105, by=CASHIER).model_copy(update={"reason_code": "undo_charge"})
    assert SyncFlag.permission_missing in flags_of(
        edit(transfer, 105, payments=with_payment(transfer, PAID, reversal=back))
    )


def test_an_earlier_cycles_close_does_not_make_a_part_payment_an_undo() -> None:
    """Closed at t=10 and reopened by a manager at t=50, a cashier takes part of the bill at
    t=100 and reverses it at t=105: the old close is not this payment's close."""
    base = order([line(1, qty="2")])
    part = payment(1, base.totals.total // 2, t=100, method="cash")
    reopened_once = edit(
        base,
        100,
        payments=[part],
        status=p.OrderStatus.open,
        closed_at=at(10),
        reopen_count=1,
        events=[
            event(1, "closed", t=10, by=CASHIER),
            event(3, "reopened", t=50, by=MANAGER, authorized_by=MANAGER, cycle=1),
        ],
    )
    back = reversal(105, by=CASHIER).model_copy(update={"reason_code": "undo_charge"})
    again = event(2, "reopened", t=105, by=CASHIER, cycle=2).model_copy(
        update={"reason_code": "undo_charge", "data": {"cycle": 2, "payment_id": str(PAID)}}
    )
    undone_part = edit(
        reopened_once,
        105,
        payments=with_payment(reopened_once, PAID, reversal=back),
        reopen_count=2,
        events=[*reopened_once.events, again],
    )
    assert SyncFlag.permission_missing in flags_of(undone_part)


def _undo_marks(t: float, n: int, cycle: int, paid: UUID) -> tuple[p.PaymentReversal, p.OrderEvent]:
    back = reversal(t, by=CASHIER).model_copy(update={"reason_code": "undo_charge"})
    reopened = event(n, "reopened", t=t, by=CASHIER, cycle=cycle).model_copy(
        update={"reason_code": "undo_charge", "data": {"cycle": cycle, "payment_id": str(paid)}}
    )
    return back, reopened


def test_only_the_payment_that_closed_the_bill_is_undone_with_no_manager() -> None:
    """Half paid at t=100, the rest at t=103 closes the bill: reversing the FIRST half is not the
    undo of the closing payment, though the close at 103 is in range."""
    base = order([line(1, qty="2")])
    half = base.totals.total // 2
    first, second = (
        payment(1, half, t=100, method="cash"),
        payment(2, base.totals.total - half, t=103, method="cash"),
    )
    closed = edit(
        base,
        103,
        payments=[first, second],
        status=p.OrderStatus.closed,
        closed_at=at(103),
        events=[event(1, "closed", t=103, by=CASHIER)],
    )
    back, reopened = _undo_marks(106, 2, 1, first.id)
    crafted = edit(
        closed,
        106,
        payments=with_payment(closed, first.id, reversal=back),
        status=p.OrderStatus.open,
        reopen_count=1,
        events=[*closed.events, reopened],
    )
    assert SyncFlag.permission_missing in flags_of(crafted)
    # The closing payment's own undo, in the same bill, is the honest one.
    back2, reopened2 = _undo_marks(106, 2, 1, second.id)
    honest = edit(
        closed,
        106,
        payments=with_payment(closed, second.id, reversal=back2),
        status=p.OrderStatus.open,
        reopen_count=1,
        events=[*closed.events, reopened2],
    )
    assert SyncFlag.permission_missing not in flags_of(honest)


def test_a_close_that_a_reopening_lifted_leaves_the_payment_an_undo_by_the_reversal_alone() -> None:
    """The bill closed at t=100 with the payment and a manager reopened it at t=103: the bill is
    open, so the charger's reversal at t=106 is the undo, with no second reopening (TM-1319)."""
    base = order([line(1, qty="2")])
    full = payment(1, base.totals.total, t=100, method="cash")
    reopened_by_manager = edit(
        base,
        103,
        payments=[full],
        status=p.OrderStatus.open,
        closed_at=at(100),
        reopen_count=1,
        events=[
            event(1, "closed", t=100, by=CASHIER),
            event(3, "reopened", t=103, by=MANAGER, authorized_by=MANAGER, cycle=1),
        ],
    )
    back = reversal(106, by=CASHIER).model_copy(update={"reason_code": "undo_charge"})
    alone = edit(
        reopened_by_manager,
        106,
        payments=with_payment(reopened_by_manager, full.id, reversal=back),
    )
    assert SyncFlag.permission_missing not in flags_of(alone)


def test_a_part_taken_back_after_the_closing_payment_was_undone_stays_clean() -> None:
    """Half at t=100, the rest at t=103 closes; the rest is undone at t=106 (reversal plus
    reopening) and then the first half alone at t=108, the bill being open."""
    base = order([line(1, qty="2")])
    half = base.totals.total // 2
    first, second = (
        payment(1, half, t=100, method="cash"),
        payment(2, base.totals.total - half, t=103, method="cash"),
    )
    closed = edit(
        base,
        103,
        payments=[first, second],
        status=p.OrderStatus.closed,
        closed_at=at(103),
        events=[event(1, "closed", t=103, by=CASHIER)],
    )
    back2, reopened2 = _undo_marks(106, 2, 1, second.id)
    after_second = edit(
        closed,
        106,
        payments=with_payment(closed, second.id, reversal=back2),
        status=p.OrderStatus.open,
        reopen_count=1,
        events=[*closed.events, reopened2],
    )
    back1 = reversal(108, by=CASHIER).model_copy(update={"reason_code": "undo_charge"})
    last = edit(after_second, 108, payments=with_payment(after_second, first.id, reversal=back1))
    assert SyncFlag.permission_missing not in flags_of(last)


def test_an_undo_then_a_part_payment_then_a_crafted_undo_is_flagged() -> None:
    """Closed at t=100 and honestly undone at t=102; a part payment at t=104 is then reversed
    at t=106 with the same marks: the close at 100 is still in range, the reopening at 102 sits
    between it and the part payment."""
    done = undone(t=102)
    base = [*done.payments]
    part = payment(2, 500, t=104, method="cash")
    back, reopened = _undo_marks(106, 3, 2, part.id)
    with_part = edit(done, 104, payments=[*base, part], reopen_count=1)
    crafted = edit(
        with_part,
        106,
        payments=with_payment(with_part, part.id, reversal=back),
        reopen_count=2,
        events=[*with_part.events, reopened],
    )
    # Every payment can be undone alone since #1319's follow-up, but the reopening the bill
    # never needed (it was open) is not exempt, and the honest undo before it still is.
    assert reopened.id not in undo_charge_of(crafted).events
    assert done.payments[0].id in undo_charge_of(crafted).payments
    assert SyncFlag.permission_missing in flags_of(crafted)


def test_an_undo_a_new_charge_and_a_second_undo_all_stay_clean() -> None:
    """The reason to undo: the waiter charges again. A payment taken after the first undo
    must not turn the first undo into a flag, nor the second undo into one."""
    first = undone(t=102)
    recharge = payment(2, first.totals.total, t=104, method="cash")
    closed_again = edit(
        first,
        104,
        payments=[*first.payments, recharge],
        status=p.OrderStatus.closed,
        events=[*first.events, event(5, "closed", t=104, by=CASHIER)],
    )
    assert flags_of(closed_again) == []
    back, reopened = _undo_marks(106, 3, 2, recharge.id)
    second = edit(
        closed_again,
        106,
        payments=with_payment(closed_again, recharge.id, reversal=back),
        status=p.OrderStatus.open,
        reopen_count=2,
        events=[*closed_again.events, reopened],
    )
    assert flags_of(second) == []


def test_a_manager_authorizing_it_stays_clean_as_before() -> None:
    document = charged()
    back = reversal(105, by=CASHIER, authorized_by=MANAGER)
    managed = edit(
        document,
        105,
        payments=with_payment(document, PAID, reversal=back),
        status=p.OrderStatus.open,
        closed_at=None,
        reopen_count=1,
        events=[
            *document.events,
            event(2, "reopened", t=105, by=CASHIER, authorized_by=MANAGER, cycle=1),
        ],
    )
    assert flags_of(managed) == []
