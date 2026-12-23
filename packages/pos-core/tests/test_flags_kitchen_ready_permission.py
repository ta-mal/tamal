"""TM-1441: `permission_missing` for the Cocina screen's "Listo" (`pos.kitchen`). A `kitchen_ready`
event by a person whose role lacks it is stored and flagged; a cook's own is clean. A cook's sale
actions stay flagged (`pos.sell`), as before."""

from dataclasses import replace
from uuid import UUID

from pos_documents import CTX, ITEMS, STAFF, WAITER, event, line, order

from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import Order, SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

COOK, SUPPORT = UUID(int=15), UUID(int=16)
KNOWS = replace(
    CTX,
    staff=STAFF | {COOK: ROLE_PERMISSIONS[Role.kitchen], SUPPORT: ROLE_PERMISSIONS[Role.support]},
    menu_item_ids=ITEMS,
)


def _flags(pushed: Order) -> list[SyncFlag]:
    merged = merge_order(None, pushed, KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    return merged.result.flags


def _ready(by: UUID) -> Order:
    return order([line(1)], events=[event(1, "kitchen_ready", by=by)])


def test_a_cooks_listo_raises_nothing() -> None:
    assert _flags(_ready(COOK)) == []


def test_a_waiters_listo_raises_nothing() -> None:
    assert _flags(_ready(WAITER)) == []


def test_a_listo_by_someone_without_pos_kitchen_is_stored_and_flagged() -> None:
    assert _flags(_ready(SUPPORT)) == [SyncFlag.permission_missing]


def test_a_cooks_sale_actions_are_still_flagged() -> None:
    assert _flags(order([line(1, by=COOK)])) == [SyncFlag.permission_missing]
    sent = order([line(1)], events=[event(1, "sent", by=COOK)])
    assert _flags(sent) == [SyncFlag.permission_missing]
