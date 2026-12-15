"""#848: an order stored open whose latest `closed` event is later than its latest `reopened`
one stands closed in its own history. It is stored, never refused, and flagged `sync_conflict`
(a person looks), whichever order the devices arrived in."""

from dataclasses import replace

from pos_documents import CTX, ITEMS, MANAGER, STAFF, at, edit, event, line, order

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def flags_of(document: p.Order, stored: p.Order | None = None) -> list[SyncFlag]:
    merged = merge_order(stored, document, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    return merged.result.flags


def open_with_close(*events: p.OrderEvent) -> p.Order:
    return edit(order([line(1)]), 10, events=[event(1, "closed", t=10), *events])


def test_an_open_order_with_a_later_closed_event_is_stored_and_flagged() -> None:
    merged = merge_order(None, open_with_close(), KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected
    assert merged.document is not None
    assert merged.document.status is p.OrderStatus.open  # stored as sent
    assert merged.result.flags == [SyncFlag.sync_conflict]


def test_a_closed_event_after_the_reopening_is_flagged_too() -> None:
    pushed = open_with_close(event(2, "reopened", t=-1000, by=MANAGER))
    pushed = edit(pushed, 10, reopen_count=1)
    assert flags_of(pushed) == [SyncFlag.sync_conflict]


def test_an_open_order_with_a_later_closed_at_is_flagged() -> None:
    pushed = edit(order([line(1)]), 10, closed_at=at(10))
    assert flags_of(pushed) == [SyncFlag.sync_conflict]


def test_a_reopened_order_is_fine_and_so_is_one_never_closed() -> None:
    reopened = open_with_close(event(2, "reopened", t=15, by=MANAGER))
    assert flags_of(edit(reopened, 15, reopen_count=1)) == []
    assert flags_of(order([line(1)])) == []


def test_a_reopening_stamped_a_little_before_the_close_by_a_slow_clock_is_fine() -> None:
    """The closing tablet runs fast, the reopening one is right: inside the clock tolerance
    (5 minutes) the reopening still counts, so a valid reopening is not held."""
    reopened = edit(
        open_with_close(event(2, "reopened", t=5, by=MANAGER)), 10, reopen_count=1
    )  # closed at 10 s, reopened at 5 s
    assert flags_of(reopened) == []
    assert flags_of(open_with_close(event(2, "reopened", t=10 - 301, by=MANAGER))) == [
        SyncFlag.sync_conflict
    ]  # not reopen_count: the count check is a different rule; here it is beyond the tolerance


def test_the_flag_goes_when_the_reopening_arrives_in_any_order() -> None:
    held = open_with_close()
    reopened = edit(
        held, 15, reopen_count=1, events=[*held.events, event(2, "reopened", t=15, by=MANAGER)]
    )
    assert flags_of(held) == [SyncFlag.sync_conflict]
    first = merge_order(held, reopened, KNOWS).document
    assert first is not None
    assert flags_of(held, stored=first) == []  # the stale copy arriving later changes nothing
    assert flags_of(reopened, stored=held) == []
    assert flags_of(reopened) == []
