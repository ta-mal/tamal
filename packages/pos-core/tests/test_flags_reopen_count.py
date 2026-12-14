"""#837: a `reopen_count` higher than the number of `reopened` events has no event whose `by`
could be checked for `pos.reopen`. The order is stored and flagged `permission_missing`, never
refused. A merged reopening (two devices reopening the same check, one count) is not flagged."""

from dataclasses import replace

from pos_documents import CTX, ITEMS, MANAGER, STAFF, WAITER, at, edit, event, line, order

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def flags_of(document: p.Order, stored: p.Order | None = None) -> list[SyncFlag]:
    merged = merge_order(stored, document, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    return merged.result.flags


def closed() -> p.Order:
    return edit(
        order([line(1)]),
        10,
        status=p.OrderStatus.closed,
        closed_at=at(10),
        events=[event(1, "closed", t=10)],
    )


def test_a_raised_reopen_count_with_no_reopened_event_is_stored_and_flagged() -> None:
    pushed = edit(closed(), 20, status=p.OrderStatus.open, closed_at=None, reopen_count=1)
    merged = merge_order(closed(), pushed, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected
    assert merged.document is not None and merged.document.reopen_count == 1  # stored
    assert set(merged.result.flags) == {SyncFlag.permission_missing, SyncFlag.identity_unverified}


def test_spare_events_of_a_merged_reopening_do_not_pay_for_a_later_bare_count() -> None:
    """Two tablets reopened as the manager (count 1, two events); closed again; then a push
    raises the count to 2 with no new event. The old events must not cover it."""

    def reopened_on(device: int) -> p.Order:
        return edit(
            closed(),
            20 + device,
            status=p.OrderStatus.open,
            closed_at=None,
            reopen_count=1,
            events=[
                event(1, "closed", t=10),
                event(10 + device, "reopened", t=20 + device, device=device, by=MANAGER),
            ],
        )

    one = merge_order(closed(), reopened_on(1), KNOWS).document
    assert one is not None
    both = merge_order(one, reopened_on(2), KNOWS).document
    assert both is not None and len(both.events) == 3
    again = edit(
        both,
        40,
        status=p.OrderStatus.closed,
        closed_at=at(40),
        events=[*both.events, event(30, "closed", t=40)],
    )
    shut = merge_order(both, again, KNOWS).document
    assert shut is not None and shut.status is p.OrderStatus.closed
    bare = edit(shut, 50, status=p.OrderStatus.open, closed_at=None, reopen_count=2)
    flags = flags_of(bare, stored=shut)
    assert SyncFlag.permission_missing in flags and SyncFlag.identity_unverified in flags
    # the hold stays on the next push, which brings nothing new
    held = merge_order(shut, bare, KNOWS).document
    assert held is not None
    assert SyncFlag.identity_unverified in flags_of(held, stored=held)


def test_one_new_event_does_not_pay_for_a_count_that_jumps_by_two() -> None:
    stored = edit(closed(), 15, status=p.OrderStatus.open, closed_at=None, reopen_count=1)
    stored = edit(
        stored,
        15,
        events=[*stored.events, event(5, "reopened", t=15, by=MANAGER)],
    )
    one_new = edit(
        stored,
        30,
        reopen_count=3,
        events=[*stored.events, event(6, "reopened", t=30, by=MANAGER)],
    )
    flags = flags_of(one_new, stored=stored)
    assert SyncFlag.permission_missing in flags and SyncFlag.identity_unverified in flags
    two_new = edit(
        stored,
        30,
        reopen_count=3,
        events=[
            *stored.events,
            event(6, "reopened", t=30, by=MANAGER),
            event(7, "reopened", t=31, by=MANAGER),
        ],
    )
    assert flags_of(two_new, stored=stored) == []


def test_a_reopening_with_its_event_by_a_manager_raises_nothing() -> None:
    pushed = edit(
        closed(),
        20,
        status=p.OrderStatus.open,
        closed_at=None,
        reopen_count=1,
        events=[event(1, "closed", t=10), event(2, "reopened", t=20, by=MANAGER)],
    )
    assert flags_of(pushed, stored=closed()) == []


def test_two_devices_reopening_the_same_check_merge_to_one_reopening_unflagged() -> None:
    def reopened_on(device: int) -> p.Order:
        return edit(
            closed(),
            20 + device,
            status=p.OrderStatus.open,
            closed_at=None,
            reopen_count=1,
            events=[
                event(1, "closed", t=10),
                event(10 + device, "reopened", t=20 + device, device=device, by=MANAGER),
            ],
        )

    first = merge_order(closed(), reopened_on(1), KNOWS).document
    assert first is not None
    assert flags_of(reopened_on(2), stored=first) == []


def test_a_reopened_event_by_a_waiter_is_still_flagged_as_before() -> None:
    pushed = edit(
        closed(),
        20,
        status=p.OrderStatus.open,
        closed_at=None,
        reopen_count=1,
        events=[event(1, "closed", t=10), event(2, "reopened", t=20, by=WAITER)],
    )
    assert flags_of(pushed, stored=closed()) == [SyncFlag.permission_missing]
