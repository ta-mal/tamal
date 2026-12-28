"""#1829 (proposed, recommended default "cambiar-forma-de-pago", waiter loop r51): on a closed
bill a manager's PIN changes how a payment was paid, without reopening it. The tablet adds two
facts at one instant: the payment's reversal (reason `change_method`, the manager in
`authorized_by`) and a new payment of the same check, amount and tip with another method that
names the one it replaces (`replaces_payment_id`). Such a whole change is no "payment reversed
while the bill stood closed" (#831); anything short of it still is. The PIN that allows it is a
manager's (`pos.void`), always; the server stores and flags, never refuses."""

from dataclasses import replace
from uuid import UUID

from change_method_documents import P1, changed, closed_paid
from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
    WAITER,
    at,
    edit,
    shift,
    shift_close,
    uid,
)
from test_waiter_sales_1640 import PEOPLE, _round_17, _stored

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.change_method import CHANGE_METHOD_REASON, changed_payments
from tamal_pos_core.context import PushContext
from tamal_pos_core.hand_overs import waiter_at
from tamal_pos_core.identity import new_acts_of_order
from tamal_pos_core.waiter_sales import sales_by_waiter

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def flags_of(
    document: p.Order, stored: p.Order | None = None, knows: PushContext = KNOWS
) -> list[SyncFlag]:
    merged = merge_order(stored, document, knows)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    return merged.result.flags


def test_cash_to_card_on_a_closed_bill_is_stored_closed_with_no_flag() -> None:
    closed = closed_paid()
    assert flags_of(closed) == []
    merged = merge_order(closed, changed(closed), KNOWS)
    assert merged.document is not None and merged.result.flags == []
    doc = merged.document
    # never reopened: still closed, same close, no reopening
    assert (doc.status, doc.closed_at, doc.reopen_count) == (p.OrderStatus.closed, at(10), 0)
    assert not any(e.kind is p.OrderEventKind.reopened for e in doc.events)
    # the money is the same: the card payment carries the cash one's amount and tip
    assert (doc.totals.paid, doc.totals.due, doc.totals.tip) == (closed.totals.paid, 0, 1000)
    assert changed_payments(doc) == {P1}


def test_card_to_cash_and_a_chain_of_changes_are_whole_too() -> None:
    closed = closed_paid(method="card", tip=500)
    to_cash = changed(closed, method="cash")
    assert flags_of(to_cash, stored=closed) == []
    # and then the cash to a transfer (the new payment is changed in its turn)
    again = changed(to_cash, uid(6, 5, 1), t=30, method="transfer", n=6, reference="AB12")
    assert flags_of(again, stored=to_cash) == []
    assert changed_payments(again) == {P1, uid(6, 5, 1)}


def test_the_manager_permission_is_the_servers_not_the_tablets() -> None:
    closed = closed_paid()
    # nobody allowed it: a cashier's change with no PIN is stored, flagged
    assert SyncFlag.permission_missing in flags_of(changed(closed, authorized_by=None), closed)
    # a manager signed in still types a PIN: with no authorizer named, it is flagged too
    alone = changed(closed, by=MANAGER, authorized_by=None)
    assert SyncFlag.permission_missing in flags_of(alone, closed)
    # the PIN of a person who may not void (a cashier) allows nothing
    cashier = changed(closed, authorized_by=CASHIER)
    assert SyncFlag.permission_missing in flags_of(cashier, closed)
    # a waiter may not take the new payment (`pos.pay`)
    waiter = changed(closed, by=WAITER)
    assert SyncFlag.permission_missing in flags_of(waiter, closed)
    # the person signed in needs `pos.pay` even when the new payment never arrived
    back = p.PaymentReversal(
        at=at(20), by=WAITER, authorized_by=MANAGER, reason_code=CHANGE_METHOD_REASON
    )
    half = edit(closed, 20, payments=[closed.payments[0].model_copy(update={"reversal": back})])
    assert SyncFlag.permission_missing in flags_of(half, closed)
    # the manager's own PIN, signed in herself, is fine
    assert flags_of(changed(closed, by=MANAGER, authorized_by=MANAGER), closed) == []


def test_anything_short_of_a_whole_change_is_a_reversal_on_a_closed_bill() -> None:
    closed = closed_paid()
    other_tip = changed(closed, tip=0)
    other_amount = changed(closed, amount=closed.totals.total - 1)
    same_method = changed(closed, method="cash")
    later = changed(closed, created_at=at(25))
    someone_else = changed(closed, created_by=MANAGER)
    plain_reason = changed(closed, reason="customer_changed")
    # another drawer: the one that took the cash would end over and the other short
    other_drawer = changed(closed, into=uid(8, 2))
    cases = (other_tip, other_amount, same_method, later, someone_else, plain_reason, other_drawer)
    for doc in cases:
        assert changed_payments(doc) == frozenset()
        assert SyncFlag.sync_conflict in flags_of(doc, closed)
    # the reversal alone, the new payment lost: the bill owes again and stood closed
    back = p.PaymentReversal(
        at=at(20), by=CASHIER, authorized_by=MANAGER, reason_code=CHANGE_METHOD_REASON
    )
    alone = edit(closed, 20, payments=[closed.payments[0].model_copy(update={"reversal": back})])
    assert SyncFlag.sync_conflict in flags_of(alone, closed)


def test_the_tip_and_sale_stay_with_the_waiter_who_held_the_table_when_the_guest_paid() -> None:
    # round 17 (#1640): Ana's card half with its tip at 10, the table to Beto at 20, Beto's cash
    # half at 30, closed at 31. At 40 the cashier changes Ana's card to cash: still Ana's.
    anas, betos = _round_17()
    held = _stored(anas, betos)
    before = sales_by_waiter(held)
    card = held.payments[0]
    after = changed(held, card.id, t=40, method="cash")
    merged = merge_order(held, after, replace(KNOWS, staff={**STAFF, **PEOPLE}))
    # (the waiters' own payments lack `pos.pay` in this round's people: flagged before too)
    assert merged.document is not None and set(merged.result.flags) <= set(held.flags)
    assert SyncFlag.sync_conflict not in merged.result.flags
    doc = merged.document
    (new,) = [x for x in doc.payments if x.replaces_payment_id == card.id]
    assert new.created_at == card.created_at
    assert waiter_at(doc, new.created_at) == waiter_at(doc, card.created_at)
    assert sales_by_waiter(doc) == before


def test_a_change_after_its_drawer_closed_is_flagged_shift_closed() -> None:
    # the drawer's own register (device 0) closed it at 15; a change pushed into it at 20 would
    # reach into a counted corte: flagged, though the new payment is dated the old one's 5
    drawer = shift(1, close=shift_close(15, counted=161000))
    closed = closed_paid(into=drawer.id)
    knows = replace(KNOWS, closed_shifts={drawer.id: drawer})
    late = changed(closed, t=20, device=0)
    assert SyncFlag.shift_closed in flags_of(late, closed, knows)
    # made before the close (12), it was in the drawer the cashier counted: no flag
    early = changed(closed, t=12, device=0)
    assert SyncFlag.shift_closed not in flags_of(early, closed, knows)


def test_a_change_after_the_close_is_flagged_whichever_half_comes_first() -> None:
    # a forged split push: each half alone pairs nothing, so the check reads the merged order
    drawer = shift(1, close=shift_close(15, counted=161000))
    knows = replace(KNOWS, closed_shifts={drawer.id: drawer})
    closed = closed_paid(into=drawer.id)
    whole = changed(closed, t=20, device=0)
    new, back = whole.payments[-1], whole.payments[0].reversal
    alone = edit(closed, 20, payments=[*closed.payments, new])
    reversed_only = edit(
        closed, 20, payments=[closed.payments[0].model_copy(update={"reversal": back})]
    )
    for first, then in ((alone, reversed_only), (reversed_only, alone)):
        held = merge_order(closed, first, knows).document
        assert held is not None
        assert SyncFlag.shift_closed in flags_of(then, held, knows), first.payments[-1].id


def test_a_change_is_not_re_dated_by_its_own_device() -> None:
    # set once, earliest wins: an earlier `at` from the same register would move the change
    # before its drawer's close; flagged as a different reversal from another device is (#1560)
    closed = closed_paid()
    held = merge_order(closed, changed(closed, t=20, device=0), KNOWS).document
    assert held is not None
    assert SyncFlag.totals_mismatch in flags_of(changed(closed, t=12, device=0), held)


def test_new_cash_at_the_table_is_only_the_waiters_who_held_it() -> None:
    # the server clears `at_table` on a change's new cash by anyone but the waiter who held the
    # table when the guest paid (here WAITER, who opened it), as the tablet sets it
    knows = replace(KNOWS, table_cash_staff=frozenset({WAITER, CASHIER}))
    closed = closed_paid(method="card")
    for by, kept in ((WAITER, True), (CASHIER, False)):
        merged = merge_order(closed, changed(closed, method="cash", by=by, at_table=True), knows)
        assert merged.document is not None
        assert merged.document.payments[-1].at_table is kept, by
        assert (SyncFlag.table_cash_cleared in merged.result.flags) is not kept, by
    # who held it is read from the order the server holds: a copy that names its sender as the
    # opener does not make her the waiter
    forged = changed(closed, method="cash", by=CASHIER, at_table=True)
    forged = forged.model_copy(update={"opened_by": CASHIER, "assigned_to": CASHIER})
    merged = merge_order(closed, forged, knows)
    assert merged.document is not None and merged.document.payments[-1].at_table is False
    # an honest offline push: the server holds the table WAITER opened; CASHIER took it over,
    # charged it and changed it to her cash in one push: the hand-over counts, the mark stays
    opened = p.Order.model_validate(
        closed.model_dump() | {"payments": [], "events": [], "checks": closed.checks}
    ).model_copy(update={"status": p.OrderStatus.open, "closed_at": None})
    move = p.OrderEvent(
        id=UUID(int=5011), kind=p.OrderEventKind.waiter_changed, at=at(2), by=CASHIER,
        device_id=UUID(int=21), data={"from": str(WAITER), "to": str(CASHIER)},
    )  # fmt: skip
    taken = closed_paid(method="card", by=CASHIER)
    taken = edit(taken, 10, events=[move, *taken.events], assigned_to=CASHIER)
    both = changed(taken, method="cash", by=CASHIER, at_table=True)
    merged = merge_order(opened, both, knows)
    assert merged.document is not None and merged.document.payments[-1].at_table is True
    assert merged.result.flags == [], merged.result.flags
    # but a take-over this push brings, backdated before a payment the server holds, moves
    # nothing: who held the table then is in the events the server holds
    grab = move.model_copy(update={"at": at(4)})
    backdated = edit(forged, 20, events=[grab, *closed.events], assigned_to=CASHIER)
    merged = merge_order(closed, backdated.model_copy(update={"opened_by": WAITER}), knows)
    assert merged.document is not None and merged.document.payments[-1].at_table is False


def test_the_pin_session_is_looked_up_at_the_reversal_that_stands() -> None:
    # tablet B changed it at 60 and pushed first; tablet A changed it at 20 and pushes later:
    # the merge keeps A's earlier reversal, so A's new payment is looked up at 20, not 60
    closed = closed_paid()
    held = merge_order(closed, changed(closed, t=60, device=2), KNOWS).document
    assert held is not None
    times = [act.at for act in new_acts_of_order(held, changed(closed, t=20, device=1))]
    assert at(20) in times and at(60) not in times, times


def test_two_devices_in_either_order_end_the_same() -> None:
    closed = closed_paid()
    # device 1 changes the cash to card; device 2 still pushes the closed copy it held
    one = changed(closed, device=1)
    stale = edit(closed, 30)
    first = merge_order(merge_order(closed, one, KNOWS).document, stale, KNOWS)
    second = merge_order(merge_order(closed, stale, KNOWS).document, one, KNOWS)
    assert first.document is not None and second.document is not None
    assert first.document.payments == second.document.payments
    assert first.result.flags == second.result.flags == []
    # both devices change it offline, one to card, one to a transfer: the earliest reversal
    # stands, both new payments are kept (each charged the guest), the check is paid twice
    two = changed(closed, t=25, device=2, method="transfer", n=7, reference="ZZ99")
    a = merge_order(merge_order(closed, one, KNOWS).document, two, KNOWS)
    b = merge_order(merge_order(closed, two, KNOWS).document, one, KNOWS)
    assert a.document is not None and b.document is not None
    assert sorted(a.document.payments, key=lambda x: x.id) == sorted(
        b.document.payments, key=lambda x: x.id
    )
    reversed_ = next(x for x in a.document.payments if x.id == P1).reversal
    assert reversed_ is not None and reversed_.at == at(20)
    assert SyncFlag.sync_conflict in a.result.flags and SyncFlag.sync_conflict in b.result.flags
