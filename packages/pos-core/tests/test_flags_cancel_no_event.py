"""#1088: an order pushed as cancelled with dishes already sent (or a payment) and no `cancelled`
event has nobody whose `pos.void` could be checked. It is stored and flagged `permission_missing`
(and `identity_unverified` where the server checks PIN proofs), never refused. A cancel that came
to nothing needs no event, and a `cancelled` event of the current cycle covers it."""

from dataclasses import replace

from pos_documents import CTX, ITEMS, MANAGER, STAFF, at, edit, event, line, order, uid, with_line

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


def cancel(document: p.Order, *, with_event: bool, t: float = 20) -> p.Order:
    events = [*document.events]
    if with_event:
        events.append(event(5, "cancelled", t=t, by=MANAGER))
    return edit(document, t, status=p.OrderStatus.cancelled, cancelled_at=at(t), events=events)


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
        events=[*first.events, event(6, "reopened", t=1000, by=MANAGER)],
    )
    again = edit(
        reopened, 1100, status=p.OrderStatus.cancelled, cancelled_at=at(1100), reopen_count=1
    )
    assert flags_of(again, reopened) == [SyncFlag.permission_missing]


def test_the_event_arriving_later_clears_the_flag() -> None:
    bare = cancel(sent(), with_event=False)
    stored = merge_order(sent(), bare, KNOWS).document
    covered = cancel(sent(), with_event=True)
    assert flags_of(covered, stored) == []
