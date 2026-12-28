"""TM-1830 (proposed, recommended default, waiter loop r52): a table whose bill was joined into
another table's bill is still taken while that bill is open. A tablet that had not heard of the
join and opened an order on it afterwards is stored, never refused, and flagged `sync_conflict`
for a manager to merge or move. Worked out from the server's own facts on each push."""

from dataclasses import replace
from typing import Any
from uuid import UUID

from pos_documents import CTX, ITEMS, OTHER_TABLE, STAFF, TABLE, at, order, uid

from tamal_contracts.pos import Order, OrderStatus, SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.joined_table import joined_tables_of

HOST = uid(9, 1)
STALE = uid(9, 2)
JOINED_AT = at(300)
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
JOINED = replace(KNOWS, joined_tables={TABLE: (HOST, JOINED_AT)})


def _stale(**header: Any) -> Order:
    fields: dict[str, Any] = {
        "id": STALE,
        "table_id": TABLE,
        "opened_at": at(600),
        "folio": "A-0002",
    } | header
    return order(**fields)


def _flags(pushed: Order, ctx=JOINED) -> list[SyncFlag]:  # type: ignore[no-untyped-def]
    merged = merge_order(None, pushed, ctx)
    assert merged.result.outcome is PushOutcome.applied
    return merged.result.flags


def test_an_order_opened_on_a_joined_table_after_the_join_is_stored_and_flagged() -> None:
    assert SyncFlag.sync_conflict in _flags(_stale())


def test_it_is_not_flagged_when_the_server_does_not_know_the_joins() -> None:
    assert SyncFlag.sync_conflict not in _flags(_stale(), KNOWS)


def test_an_order_opened_before_the_join_is_not() -> None:
    assert SyncFlag.sync_conflict not in _flags(_stale(opened_at=at(-600)))


def test_two_tablets_clocks_are_not_exact_so_a_close_call_is_flagged() -> None:
    # opened a minute before the join by a tablet whose clock may run slow: a manager looks
    assert SyncFlag.sync_conflict in _flags(_stale(opened_at=at(240)))


def test_the_bill_that_took_the_table_in_and_another_table_are_not() -> None:
    assert SyncFlag.sync_conflict not in _flags(_stale(id=HOST))
    assert SyncFlag.sync_conflict not in _flags(_stale(table_id=OTHER_TABLE))


def _joined_away(n: int, table, into=HOST, at_s=300.0) -> Order:  # type: ignore[no-untyped-def]
    return order(
        id=uid(9, n),
        table_id=table,
        status=OrderStatus.cancelled,
        cancelled_at=at(at_s),
        merged_into_order_id=into,
        folio=f"A-{n:04d}",
    )


def test_the_tables_a_bill_took_in_are_read_from_the_orders_the_server_holds() -> None:
    host = order(id=HOST, table_id=OTHER_TABLE)
    assert joined_tables_of([host, _joined_away(5, TABLE)]) == {TABLE: (HOST, at(300))}
    # two bills took one table: the earlier join stands
    both = [host, _joined_away(5, TABLE, at_s=400), _joined_away(6, TABLE, at_s=350)]
    assert joined_tables_of(both) == {TABLE: (HOST, at(350))}
    # a fold of two bills of one table joins no other table
    assert joined_tables_of([order(id=HOST, table_id=TABLE), _joined_away(5, TABLE)]) == {}
    # the bill that took it in closed: the table is plain again
    closed = order(id=HOST, table_id=OTHER_TABLE, status=OrderStatus.closed, closed_at=at(500))
    assert joined_tables_of([closed, _joined_away(5, TABLE)]) == {}
    # a bill joined into one the server does not hold, and a bill with no table
    assert joined_tables_of([_joined_away(5, TABLE)]) == {}
    assert joined_tables_of([host, _joined_away(5, None)]) == {}


def test_a_chain_of_joins_holds_every_table_for_the_bill_it_ends_at() -> None:
    # Mesa 7 into Mesa 6 (at 200), then Mesa 6 into Mesa 5, the host (at 300)
    seven = UUID(int=77)
    host = order(id=HOST, table_id=OTHER_TABLE)
    six = _joined_away(5, TABLE)
    seven_gone = _joined_away(6, seven, into=six.id, at_s=200)
    got = joined_tables_of([host, six, seven_gone])
    assert got == {TABLE: (HOST, at(300)), seven: (HOST, at(200))}
    # the chain ends at a bill nobody holds open: nothing is taken
    shut = order(id=HOST, table_id=OTHER_TABLE, status=OrderStatus.closed, closed_at=at(500))
    assert joined_tables_of([shut, six, seven_gone]) == {}
    # a forged loop ends nowhere and takes nothing
    a, b = _joined_away(7, TABLE, into=uid(9, 8)), _joined_away(8, seven, into=uid(9, 7))
    assert joined_tables_of([a, b]) == {}


def test_a_bill_nobody_is_waiting_on_any_more_is_not() -> None:
    gone = _stale(status=OrderStatus.cancelled, cancelled_at=at(700), merged_into_order_id=HOST)
    assert SyncFlag.sync_conflict not in _flags(gone)
    assert SyncFlag.sync_conflict not in _flags(_stale(merged_into_order_id=HOST))
