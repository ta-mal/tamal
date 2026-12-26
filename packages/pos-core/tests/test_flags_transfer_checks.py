"""TM-850 (follow-ups of #170): what the server checks about a move of table and a hand-over to
another waiter. The sale is stored either way; the flag is for a manager (contract 5, rule 1).

- the person an order is assigned to may sell (`pos.sell`): `permission_missing`;
- the table an order sits on belongs to the order's location: `sync_conflict`.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CTX,
    ITEMS,
    MANAGER,
    OTHER_TABLE,
    STAFF,
    TABLE,
    WAITER,
    event,
    line,
    order,
)

from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import Order, SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

KITCHEN = UUID(int=15)
ELSEWHERE = UUID(int=16)
KNOWS = replace(CTX, staff=STAFF | {KITCHEN: ROLE_PERMISSIONS[Role.kitchen]}, menu_item_ids=ITEMS)
TABLES = replace(KNOWS, table_ids=frozenset({TABLE, OTHER_TABLE}))


def _flags(pushed: Order, ctx=KNOWS) -> list[SyncFlag]:  # type: ignore[no-untyped-def]
    merged = merge_order(None, pushed, ctx)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.document is not None
    return merged.result.flags


def _handed(to: UUID) -> Order:
    """Waiter hands her order to `to` (#1602: a hand-over with its `from` and `to`)."""
    move = event(1, "waiter_changed", by=WAITER)
    move = move.model_copy(update={"data": {"from": str(WAITER), "to": str(to)}})
    return order([line(1)], assigned_to=to, events=[move])


def test_an_order_handed_to_someone_who_may_sell_raises_nothing() -> None:
    assert _flags(_handed(MANAGER)) == []


def test_an_order_handed_to_someone_who_may_not_sell_is_stored_and_flagged() -> None:
    assert _flags(_handed(KITCHEN)) == [SyncFlag.permission_missing]


def test_an_order_assigned_to_a_person_the_server_does_not_know_is_only_unknown_staff() -> None:
    assert _flags(_handed(ELSEWHERE)) == [SyncFlag.unknown_staff]


def test_a_table_of_the_location_raises_nothing() -> None:
    assert _flags(order([line(1)], table_id=TABLE, table_label="1"), TABLES) == []


def test_a_table_of_another_location_is_stored_and_flagged() -> None:
    moved = order([line(1)], table_id=UUID(int=999), table_label="9")
    assert _flags(moved, TABLES) == [SyncFlag.sync_conflict]


def test_an_order_with_no_table_is_not_checked() -> None:
    assert _flags(order([line(1)], table_id=None, table_label=None), TABLES) == []


def test_when_the_tables_are_not_known_none_is_checked() -> None:
    assert _flags(order([line(1)], table_id=UUID(int=999), table_label="9")) == []
