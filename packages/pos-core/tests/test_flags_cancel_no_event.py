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


def test_a_real_cancel_before_another_tablets_reopen_of_its_cycle_is_held() -> None:
    """The accepted cost (proposed, #1088): two tablets reopen one cycle; one cancels with its
    event, the other reopened later by its clock (or ran fast). Device clocks cannot tell this
    from a bare cancel after a reopening, so the check is held for a manager, never refused,
    and any order of arrival ends the same."""
    base = sent()
    reopened_b = edit(
        base, 1000, reopen_count=1, events=[event(6, "reopened", t=1000, device=1, by=MANAGER)]
    )
    cancelled_b = edit(
        reopened_b,
        1100,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(1100),
        events=[*reopened_b.events, event(7, "cancelled", t=1100, device=1, by=MANAGER)],
    )
    late_reopen = edit(
        base, 3000, reopen_count=1, events=[event(8, "reopened", t=3000, device=2, by=MANAGER)]
    )
    assert flags_of(cancelled_b, base) == []  # alone, the real cancel covers itself
    held = [SyncFlag.permission_missing]
    stored = merge_order(base, cancelled_b, KNOWS).document
    assert flags_of(late_reopen, stored) == held
    stored = merge_order(base, late_reopen, KNOWS).document
    assert flags_of(cancelled_b, stored) == held


def test_a_reopen_soon_after_a_cancel_does_not_cover_a_bare_second_cancel() -> None:
    first = cancel(sent(), with_event=True, t=20)
    reopened = edit(
        first,
        200,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=1,
        events=[*first.events, event(6, "reopened", t=200, by=MANAGER)],
    )
    again = edit(
        reopened, 400, status=p.OrderStatus.cancelled, cancelled_at=at(400), reopen_count=1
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
        events=[*first.events, event(6, "reopened", t=1000, by=MANAGER)],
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
            event(6, "reopened", t=1000, by=MANAGER),
            event(7, "reopened", t=1500, device=1, by=MANAGER),
        ],
    )
    second = edit(
        reopened,
        3000,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(3000),
        events=[*reopened.events, event(8, "cancelled", t=3000, by=MANAGER)],
    )
    again = edit(
        second,
        5000,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=2,
        events=[*second.events, event(9, "reopened", t=5000, by=MANAGER)],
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
        events=[*first.events, event(6, "reopened", t=1000, by=MANAGER)],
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
