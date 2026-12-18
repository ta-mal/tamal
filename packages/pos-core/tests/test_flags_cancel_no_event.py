"""#1088: an order pushed as cancelled with dishes already sent (or a payment) and no `cancelled`
event has nobody whose `pos.void` could be checked. It is stored and flagged `permission_missing`
(and `identity_unverified` where the server checks PIN proofs), never refused. A cancel that came
to nothing needs no event, and a `cancelled` event of the current cycle covers it."""

from dataclasses import replace

from pos_documents import (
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
    uid,
    with_line,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import PushContext, merge_order

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
CHECKED = replace(KNOWS, proof_keys={})
L1 = uid(2, 1)


def sent() -> p.Order:
    base = order([line(1)])
    return edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))


def cancel(document: p.Order, *, with_event: bool, t: float = 20, cycle: int = 0) -> p.Order:
    events = [*document.events]
    if with_event:
        events.append(managed(5, "cancelled", t, cycle))
    return edit(document, t, status=p.OrderStatus.cancelled, cancelled_at=at(t), events=events)


def managed(n: int, kind: str, t: float, cycle: int, device: int = 0) -> p.OrderEvent:
    """A manager-approved event of `cycle` (#1090: the cycle a cancel ends, a reopening starts)."""
    return event(n, kind, t=t, device=device, by=WAITER, authorized_by=MANAGER, cycle=cycle)


def flags_of(
    pushed: p.Order, stored: p.Order | None = None, ctx: PushContext = KNOWS
) -> list[SyncFlag]:
    merged = merge_order(stored, pushed, ctx)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    assert merged.document.status is p.OrderStatus.cancelled  # stored, never refused
    return merged.result.flags


def test_a_sent_check_pushed_cancelled_with_no_event_is_flagged() -> None:
    assert flags_of(cancel(sent(), with_event=False), sent()) == [SyncFlag.permission_missing]
    held = flags_of(cancel(sent(), with_event=False), sent(), CHECKED)
    assert SyncFlag.identity_unverified in held


def test_the_same_cancel_with_its_event_is_not_flagged() -> None:
    assert flags_of(cancel(sent(), with_event=True), sent()) == []


def test_a_cancel_that_came_to_nothing_needs_no_event() -> None:
    unsent = order([line(1)])
    assert flags_of(cancel(unsent, with_event=False), unsent) == []


def test_an_earlier_cancel_does_not_cover_a_later_one() -> None:
    """Cancelled with its event, reopened, sent again, then cancelled with no event."""
    first = cancel(sent(), with_event=True, t=20)
    reopened = edit(
        first,
        1000,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=1,
        events=[*first.events, managed(6, "reopened", 1000, 1)],
    )
    again = edit(
        reopened, 1100, status=p.OrderStatus.cancelled, cancelled_at=at(1100), reopen_count=1
    )
    assert flags_of(again, reopened) == [SyncFlag.permission_missing]


# The accepted cost of #1088 (a real cancel stamped before another tablet's reopening of the
# same cycle was held) is gone with #1090: `test_cancel_cycle_1090.py` pins that it is not.


def test_a_reopen_soon_after_a_cancel_does_not_cover_a_bare_second_cancel() -> None:
    """The bare second cancel is stamped 250 s in: inside the old clock tolerance of the first
    cancel, so only its cycle tells them apart (#1090)."""
    first = cancel(sent(), with_event=True, t=20)
    reopened = edit(
        first,
        200,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=1,
        events=[*first.events, managed(6, "reopened", 200, 1)],
    )
    again = edit(
        reopened, 250, status=p.OrderStatus.cancelled, cancelled_at=at(250), reopen_count=1
    )
    assert flags_of(again, reopened) == [SyncFlag.permission_missing]


def test_a_backdated_cancelled_at_cannot_pull_an_old_event_in() -> None:
    first = cancel(sent(), with_event=True, t=20)
    reopened = edit(
        first,
        1000,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=1,
        events=[*first.events, managed(6, "reopened", 1000, 1)],
    )
    backdated = edit(
        reopened, 1100, status=p.OrderStatus.cancelled, cancelled_at=at(15), reopen_count=1
    )
    assert flags_of(backdated, reopened) == [SyncFlag.permission_missing]
    # and pushing the same step again with an earlier `cancelled_at` does not clear the flag
    honest = edit(
        reopened, 1100, status=p.OrderStatus.cancelled, cancelled_at=at(1100), reopen_count=1
    )
    stored = merge_order(reopened, honest, KNOWS).document
    assert flags_of(backdated, stored) == [SyncFlag.permission_missing]


def test_a_duplicate_reopen_of_an_earlier_cycle_does_not_pull_an_old_cancel_in() -> None:
    """Two tablets reopened cycle 1 (two events, one count), cycle 2 was cancelled with its
    event and reopened, then a bare cancel backdates `cancelled_at` to cycle 2's cancel."""
    first = cancel(sent(), with_event=True, t=20)
    reopened = edit(
        first,
        1500,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=1,
        events=[
            *first.events,
            managed(6, "reopened", 1000, 1),
            managed(7, "reopened", 1500, 1, device=1),
        ],
    )
    second = edit(
        reopened,
        3000,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(3000),
        events=[*reopened.events, managed(8, "cancelled", 3000, 1)],
    )
    again = edit(
        second,
        5000,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=2,
        events=[*second.events, managed(9, "reopened", 5000, 2)],
    )
    for stamp in (3000, 6000):
        bare = edit(
            again, 6000, status=p.OrderStatus.cancelled, cancelled_at=at(stamp), reopen_count=2
        )
        assert flags_of(bare, again) == [SyncFlag.permission_missing]
        assert SyncFlag.identity_unverified in flags_of(bare, again, CHECKED)


def test_a_cancel_stamped_in_the_future_covers_nothing() -> None:
    """A real approved cancel written for a day far ahead must not cover every later bare
    cancel after a reopening."""
    first = cancel(sent(), with_event=True, t=30 * 86400)
    reopened = edit(
        first,
        1000,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=1,
        events=[*first.events, managed(6, "reopened", 1000, 1)],
    )
    again = edit(
        reopened, 1100, status=p.OrderStatus.cancelled, cancelled_at=at(1100), reopen_count=1
    )
    now = replace(KNOWS, received_at=at(1100))
    assert flags_of(again, reopened, now) == [SyncFlag.permission_missing]


def test_the_event_arriving_later_clears_the_flag() -> None:
    bare = cancel(sent(), with_event=False)
    stored = merge_order(sent(), bare, KNOWS).document
    covered = cancel(sent(), with_event=True)
    assert flags_of(covered, stored) == []
