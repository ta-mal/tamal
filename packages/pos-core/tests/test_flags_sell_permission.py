"""TM-838: `permission_missing` for selling (`pos.sell`): a line added, a send to the kitchen or a
split change by a person whose role lacks it. The sale is stored either way; the flag is for a
manager. Same shape as taking a payment without `pos.pay`."""

from dataclasses import replace
from uuid import UUID

from pos_documents import CTX, ITEMS, STAFF, WAITER, event, line, order

from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import Order, SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

KITCHEN = UUID(int=15)
KNOWS = replace(CTX, staff=STAFF | {KITCHEN: ROLE_PERMISSIONS[Role.kitchen]}, menu_item_ids=ITEMS)


def _flags(pushed: Order) -> list[SyncFlag]:
    merged = merge_order(None, pushed, KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.document is not None
    return merged.result.flags


def test_a_line_added_by_someone_who_may_sell_raises_nothing() -> None:
    assert _flags(order([line(1)])) == []


def test_a_line_added_by_someone_who_may_not_sell_is_stored_and_flagged() -> None:
    assert _flags(order([line(1, by=KITCHEN)])) == [SyncFlag.permission_missing]


def test_sending_to_the_kitchen_needs_pos_sell() -> None:
    assert _flags(order([line(1)], events=[event(1, "sent", by=WAITER)])) == []
    sent = order([line(1)], events=[event(1, "sent", by=KITCHEN)])
    assert _flags(sent) == [SyncFlag.permission_missing]


def test_changing_the_split_needs_pos_sell() -> None:
    assert _flags(order([line(1)], events=[event(1, "split_changed", by=WAITER)])) == []
    split = order([line(1)], events=[event(1, "split_changed", by=KITCHEN)])
    assert _flags(split) == [SyncFlag.permission_missing]
