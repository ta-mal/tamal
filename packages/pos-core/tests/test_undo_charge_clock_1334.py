"""#1334 (proposed, recommended default): the no-PIN "Deshacer cobro" does not trust the tablet's
clock alone. A reversal that comes after the server stored the payment (an earlier push) is
exempt only when the server received it within `RECEIPT_BOUND` of when it received the payment;
the server's own clock decides, not the dates the tablet wrote. A late one is stored, never
refused, and flagged `permission_missing` and `clock_skew`; both stay. A payment and its undo
that arrive in one push are as before (the tablet's dates, at most `WINDOW` apart)."""

from dataclasses import replace
from datetime import timedelta

from pos_documents import CTX, ITEMS, STAFF, at
from test_undo_charge_1287 import PAID, charged, undone

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.context import PushContext
from tamal_pos_core.undo_charge import RECEIPT_BOUND

PAID_AT = at(100.5)
"""When the server received the payment (the tablet's clock said 100)."""


def at_server(seconds: float, receipts: bool = True) -> PushContext:
    return replace(
        CTX,
        staff=STAFF,
        menu_item_ids=ITEMS,
        received_at=PAID_AT + timedelta(seconds=seconds),
        payments_received={PAID: PAID_AT} if receipts else {},
    )


def stored_charge() -> p.Order:
    stored = merge_order(None, charged(), at_server(0)).document
    assert stored is not None
    return stored


def test_an_undo_received_soon_after_the_payment_needs_no_manager() -> None:
    merged = merge_order(stored_charge(), undone(), at_server(5))
    assert merged.result.flags == []


def test_a_backdated_undo_received_long_after_the_payment_needs_a_manager() -> None:
    # The reversal says 5 seconds after the payment; the server received it an hour later.
    merged = merge_order(stored_charge(), undone(), at_server(3600))
    assert merged.document is not None and merged.document.payments[0].reversal is not None
    assert SyncFlag.permission_missing in merged.result.flags
    assert SyncFlag.clock_skew in merged.result.flags


def test_the_receipt_bound_is_the_edge() -> None:
    edge = RECEIPT_BOUND.total_seconds()
    assert merge_order(stored_charge(), undone(), at_server(edge)).result.flags == []
    late = merge_order(stored_charge(), undone(), at_server(edge + 1))
    assert SyncFlag.permission_missing in late.result.flags


def test_a_payment_the_server_has_no_receipt_for_is_not_vouched_for() -> None:
    merged = merge_order(stored_charge(), undone(), at_server(5, receipts=False))
    assert SyncFlag.permission_missing in merged.result.flags


def test_the_mark_stays_when_the_same_undo_is_pushed_again() -> None:
    first = merge_order(stored_charge(), undone(), at_server(3600)).document
    assert first is not None
    again = merge_order(first, undone(), at_server(3601))
    assert SyncFlag.permission_missing in again.result.flags
    assert SyncFlag.clock_skew in again.result.flags


def test_payment_and_undo_pushed_together_are_clean_by_the_tablets_dates() -> None:
    # Offline: both reach the server in one push, however late; the dates are 5 seconds apart.
    together = merge_order(None, undone(), at_server(3600, receipts=False))
    assert SyncFlag.permission_missing not in together.result.flags
    # More than the window apart in the tablet's own dates: the manager rule, as before.
    apart = merge_order(None, undone(t=100 + 61), at_server(3600, receipts=False))
    assert SyncFlag.permission_missing in apart.result.flags


def test_an_order_whose_clock_was_flagged_gets_no_no_pin_undo() -> None:
    skewed = stored_charge().model_copy(update={"flags": [SyncFlag.clock_skew]})
    merged = merge_order(skewed, undone(), at_server(5))
    assert SyncFlag.permission_missing in merged.result.flags


def test_a_manager_reversal_is_not_asked_for_the_receipt() -> None:
    document = undone()
    back = document.payments[0].reversal
    assert back is not None
    proven = back.model_copy(update={"reason_code": "wrong_method"})
    manager_undo = document.model_copy(
        update={"payments": [document.payments[0].model_copy(update={"reversal": proven})]}
    )
    merged = merge_order(stored_charge(), manager_undo, at_server(3600))
    assert SyncFlag.clock_skew not in merged.result.flags
