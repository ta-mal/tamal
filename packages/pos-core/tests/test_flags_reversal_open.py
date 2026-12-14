"""#831: the server does not trust the tablet's "reopen first" rule. A payment reversal on an
order the merged document shows closed at that moment is stored and flagged `sync_conflict`
(a person looks), never refused. A reopening in the same push, or anywhere in the merged
document before the reversal, counts as open (a tablet may reopen and reverse offline)."""

from dataclasses import replace

from pos_documents import (
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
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

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
P1, P2 = uid(6, 1), uid(6, 2)


def flags_of(document: p.Order, stored: p.Order | None = None) -> list[SyncFlag]:
    merged = merge_order(stored, document, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    return merged.result.flags


def closed_twice_paid(*events: p.OrderEvent, reopens: int = 0) -> p.Order:
    """Two devices charged the whole check (flagged on its own); the order was closed at t=10.
    Reversing the second payment leaves nothing due, so only this rule can notice."""
    base = order([line(1)])
    total = base.totals.total
    paid = [payment(1, total, t=5, device=1), payment(2, total, t=6, device=2)]
    return edit(
        base,
        10,
        payments=paid,
        status=p.OrderStatus.closed,
        closed_at=at(10),
        reopen_count=reopens,
        events=[event(1, "closed", t=10), *events],
    )


def reverse_second(document: p.Order, t: float) -> p.Order:
    payments = with_payment(document, uid(6, 2, 2), reversal=reversal(t))
    return edit(document, t, payments=payments)


def test_a_reversal_on_a_closed_order_is_stored_and_flagged_not_refused() -> None:
    closed = closed_twice_paid()
    assert flags_of(closed) == [SyncFlag.sync_conflict]  # paid twice: its own flag
    reversed_ = reverse_second(closed, 20)
    merged = merge_order(closed, reversed_, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected
    assert merged.document is not None
    assert any(pay.reversal is not None for pay in merged.document.payments)  # stored
    assert merged.result.flags == [SyncFlag.sync_conflict]


def test_a_reversal_after_a_reopening_in_the_same_push_is_fine() -> None:
    closed = closed_twice_paid()
    pushed = edit(
        reverse_second(closed, 20),
        20,
        status=p.OrderStatus.open,
        closed_at=None,
        reopen_count=1,
        events=[*closed.events, event(2, "reopened", t=15, by=MANAGER)],
    )
    assert flags_of(pushed, stored=closed) == []


def test_a_reopening_that_arrives_before_or_after_the_reversal_gives_the_same_answer() -> None:
    closed = closed_twice_paid()
    reopen = edit(
        closed,
        15,
        status=p.OrderStatus.open,
        reopen_count=1,
        events=[*closed.events, event(2, "reopened", t=15, by=MANAGER)],
    )
    reverse = reverse_second(reopen, 20)
    # the tablet that reversed also reopened; the other tablet's copy has only the closed state
    first = merge_order(closed, reverse, KNOWS).document
    assert first is not None and flags_of(reopen, stored=first) == []
    assert flags_of(reverse, stored=closed) == []


def test_a_reversal_dated_before_a_reopening_was_made_on_a_closed_order() -> None:
    closed = closed_twice_paid()
    reopened_later = edit(
        reverse_second(closed, 12),
        20,
        status=p.OrderStatus.open,
        closed_at=None,
        reopen_count=1,
        events=[*closed.events, event(2, "reopened", t=15, by=MANAGER)],
    )
    assert flags_of(reopened_later, stored=closed) == [SyncFlag.sync_conflict]


def test_a_reversal_on_an_open_order_raises_nothing() -> None:
    base = order([line(1)])
    total = base.totals.total
    paid = edit(base, 5, payments=[payment(1, total, t=5), payment(2, total, t=6, device=2)])
    assert flags_of(paid) == [SyncFlag.sync_conflict]  # paid twice, still open
    assert flags_of(reverse_second(paid, 20), stored=paid) == []
