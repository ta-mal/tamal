"""#1829 (proposed, recommended default "cambiar-forma-de-pago", waiter loop r51): on a closed
bill a manager's PIN changes how a payment was paid, without reopening it. The tablet adds two
facts at one instant: the payment's reversal (reason `change_method`, the manager in
`authorized_by`) and a new payment of the same check, amount and tip with another method that
names the one it replaces (`replaces_payment_id`). Such a whole change is no "payment reversed
while the bill stood closed" (#831); anything short of it still is. The PIN that allows it is a
manager's (`pos.void`), always; the server stores and flags, never refuses."""

from dataclasses import replace

from change_method_documents import P1, changed, closed_paid
from pos_documents import CASHIER, CTX, ITEMS, MANAGER, STAFF, WAITER, at, edit, uid

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.change_method import CHANGE_METHOD_REASON, changed_payments

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def flags_of(document: p.Order, stored: p.Order | None = None) -> list[SyncFlag]:
    merged = merge_order(stored, document, KNOWS)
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
    for doc in (other_tip, other_amount, same_method, later, someone_else, plain_reason):
        assert changed_payments(doc) == frozenset()
        assert SyncFlag.sync_conflict in flags_of(doc, closed)
    # the reversal alone, the new payment lost: the bill owes again and stood closed
    back = p.PaymentReversal(
        at=at(20), by=CASHIER, authorized_by=MANAGER, reason_code=CHANGE_METHOD_REASON
    )
    alone = edit(closed, 20, payments=[closed.payments[0].model_copy(update={"reversal": back})])
    assert SyncFlag.sync_conflict in flags_of(alone, closed)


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
