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
    assert merged.result.flags == [SyncFlag.permission_missing]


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
