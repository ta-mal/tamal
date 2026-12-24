"""#1334 (proposed, recommended default): the no-PIN "Deshacer cobro" does not trust the tablet's
clock alone. It is exempt only when the server received the reversal within `RECEIPT_BOUND` of
when it received the payment; the server's own receipts decide, not the dates the tablet wrote.
A late one is stored, never refused, and flagged `permission_missing`, on every push after, from
the stored receipts alone. A payment and its undo that arrive in one push are as before (the
tablet's dates, at most `WINDOW` apart)."""

from dataclasses import replace
from datetime import timedelta

from pos_documents import CTX, ITEMS, STAFF, at, edit, reversal, with_payment
from test_undo_charge_1287 import PAID, charged, undone

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.context import PushContext
from tamal_pos_core.undo_charge import RECEIPT_BOUND

PAID_AT = at(100.5)
"""When the server received the payment (the tablet's clock said 100)."""


def at_server(
    seconds: float, *, reversed_after: float | None = None, receipts: bool = True
) -> PushContext:
    """The server `seconds` after it stored the payment. `reversed_after`: it already stored the
    reversal that long after the payment."""
    back = {} if reversed_after is None else {PAID: PAID_AT + timedelta(seconds=reversed_after)}
    return replace(
        CTX,
        staff=STAFF,
        menu_item_ids=ITEMS,
        received_at=PAID_AT + timedelta(seconds=seconds),
        payments_received={PAID: PAID_AT} if receipts else {},
        reversals_received=back,
    )


def stored_charge() -> p.Order:
    stored = merge_order(None, charged(), at_server(0)).document
    assert stored is not None
    return stored


def test_an_undo_received_soon_after_the_payment_needs_no_manager() -> None:
    assert merge_order(stored_charge(), undone(), at_server(5)).result.flags == []


def test_a_backdated_undo_received_long_after_the_payment_needs_a_manager() -> None:
    # The reversal says 5 seconds after the payment; the server received it an hour later.
    merged = merge_order(stored_charge(), undone(), at_server(3600))
    assert merged.document is not None and merged.document.payments[0].reversal is not None
    assert SyncFlag.permission_missing in merged.result.flags
    assert SyncFlag.clock_skew not in merged.result.flags  # the sale is not blamed on a clock


def test_the_receipt_bound_is_the_edge() -> None:
    edge = RECEIPT_BOUND.total_seconds()
    assert merge_order(stored_charge(), undone(), at_server(edge)).result.flags == []
    late = merge_order(stored_charge(), undone(), at_server(edge + 1))
    assert SyncFlag.permission_missing in late.result.flags


def test_the_verdict_stays_on_every_later_push_from_the_stored_receipts() -> None:
    first = merge_order(stored_charge(), undone(), at_server(3600)).document
    assert first is not None
    # The same undo again, long after, with the server's receipt of the reversal on file.
    again = merge_order(first, undone(), at_server(7200, reversed_after=3600))
    assert SyncFlag.permission_missing in again.result.flags
    assert again.result.outcome is PushOutcome.unchanged


def test_an_honest_undo_stays_clean_whatever_another_device_does_later() -> None:
    first = merge_order(stored_charge(), undone(), at_server(5)).document
    assert first is not None
    # A second tablet whose clock is hours off sends the order again, unchanged.
    off = replace(at_server(7200, reversed_after=5), sent_at=PAID_AT - timedelta(hours=3))
    again = merge_order(first, undone(), off)
    assert again.result.outcome is PushOutcome.unchanged
    assert SyncFlag.permission_missing not in again.result.flags
    assert SyncFlag.clock_skew not in again.result.flags


def test_payment_and_undo_pushed_together_are_clean_by_the_tablets_dates() -> None:
    # Offline: both reach the server in one push, however late; the dates are 5 seconds apart.
    together = merge_order(None, undone(), at_server(3600, receipts=False))
    assert SyncFlag.permission_missing not in together.result.flags
    # More than the window apart in the tablet's own dates: the manager rule, as before.
    apart = merge_order(None, undone(t=100 + 61), at_server(3600, receipts=False))
    assert SyncFlag.permission_missing in apart.result.flags


def test_a_payment_stored_earlier_in_the_same_push_has_no_receipt_yet() -> None:
    """An order named twice in one push: the first copy brings the payment, the second its undo.
    The payment is held, with no receipt (it is stored when the push is written): as one copy."""
    merged = merge_order(stored_charge(), undone(), at_server(3600, receipts=False))
    assert SyncFlag.permission_missing not in merged.result.flags


def test_a_manager_reversal_is_not_asked_for_the_receipt() -> None:
    document = charged()
    by_manager = edit(document, 105, payments=with_payment(document, PAID, reversal=reversal(105)))
    merged = merge_order(stored_charge(), by_manager, at_server(3600))
    assert SyncFlag.permission_missing not in merged.result.flags
