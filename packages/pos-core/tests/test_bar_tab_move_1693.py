"""#1693: a bar tab (an order with no table) moves to a free table, no PIN.

The tablet sets the table (`changed_at.table`) and turns the channel to "dine_in"
(`changed_at.channel`) and adds a `table_changed` with `from_channel` and no `from_table_*`.
The server stores it as any move: the dishes, payments, name and waiter stay; two devices end
the same in any order of arrival; a move by someone without `pos.sell` is stored and flagged
`permission_missing`, never refused.
"""

from dataclasses import replace
from itertools import permutations
from typing import Any
from uuid import UUID

from pos_documents import (
    CTX,
    ITEMS,
    OTHER_TABLE,
    STAFF,
    TABLE,
    WAITER,
    edit,
    event,
    line,
    order,
    payment,
)

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

KITCHEN = UUID(int=15)
KNOWS = replace(CTX, staff=STAFF | {KITCHEN: ROLE_PERMISSIONS[Role.kitchen]}, menu_item_ids=ITEMS)


def bar_tab() -> p.Order:
    """ "Don Memo" at the bar: two dishes and a payment, no table."""
    return order(
        [line(1, 4500), line(2, 4500)],
        payments=[payment(1, 2000, method="cash")],
        events=[event(1, "opened")],
        channel=p.OrderChannel.takeout,
        name="Don Memo",
    )


def moved(base: p.Order, t: float, table: UUID, label: str, *, by: UUID = WAITER) -> p.Order:
    """The tablet's move of `base` at second `t` (`transferDocs.moveTable`)."""
    data: dict[str, Any] = {"to_table_id": str(table), "to_table_label": label}
    if base.table_id is None:
        data["from_channel"] = base.channel.value
    else:
        data |= {"from_table_id": str(base.table_id), "from_table_label": base.table_label}
    seat = event(100 + int(t), "table_changed", t=t, by=by).model_copy(update={"data": data})
    changes: dict[str, Any] = {"table_id": table, "table_label": label}
    if base.table_id is None:
        changes["channel"] = p.OrderChannel.dine_in
    return edit(base, t, events=[*base.events, seat], **changes)


def server(*pushes: p.Order) -> tuple[p.Order, list[SyncFlag]]:
    stored: p.Order | None = None
    flags: list[SyncFlag] = []
    for pushed in pushes:
        merged = merge_order(stored, pushed, KNOWS)
        assert merged.result.outcome is not PushOutcome.rejected
        assert merged.document is not None
        stored, flags = merged.document, merged.result.flags
    assert stored is not None
    return stored, flags


def any_order(base: p.Order, *devices: p.Order) -> p.Order:
    results = [server(base, *arrival) for arrival in permutations(devices)]
    assert all(result == results[0] for result in results)
    return results[0][0]


def test_a_bar_tab_moved_to_a_free_table_keeps_its_dishes_payments_name_and_waiter() -> None:
    base = bar_tab()
    seated, flags = server(base, moved(base, 10, TABLE, "5"))
    assert flags == []
    assert (seated.table_id, seated.table_label) == (TABLE, "5")
    assert seated.channel is p.OrderChannel.dine_in
    assert seated.changed_at.table is not None and seated.changed_at.channel is not None
    assert seated.lines == base.lines and seated.payments == base.payments
    assert (seated.name, seated.assigned_to, seated.folio) == ("Don Memo", WAITER, base.folio)
    assert seated.totals == base.totals
    assert [x.kind for x in seated.events] == [
        p.OrderEventKind.opened,
        p.OrderEventKind.table_changed,
    ]
    assert seated.events[-1].data["from_channel"] == "takeout"


def test_two_devices_that_move_the_same_tab_end_on_the_later_table_in_any_order() -> None:
    base = bar_tab()
    a = moved(base, 10, TABLE, "5")
    b = moved(base, 20, OTHER_TABLE, "6")
    merged = any_order(base, a, b)
    assert (merged.table_id, merged.table_label) == (OTHER_TABLE, "6")
    assert merged.channel is p.OrderChannel.dine_in
    assert len([x for x in merged.events if x.kind is p.OrderEventKind.table_changed]) == 2


def test_a_device_that_never_saw_the_move_cannot_undo_it_with_its_own_changes() -> None:
    """B, offline, adds a dish and a payment to the tab after A seated it: both stand."""
    base = bar_tab()
    a = moved(base, 10, TABLE, "5")
    b = edit(
        base,
        20,
        lines=[*base.lines, line(3, 3000, t=20, device=2)],
        payments=[*base.payments, payment(2, 1000, t=20, device=2)],
    )
    merged = any_order(base, a, b)
    assert (merged.table_id, merged.channel) == (TABLE, p.OrderChannel.dine_in)
    assert merged.name == "Don Memo"
    assert len(merged.lines) == 3 and len(merged.payments) == 2


def test_deshacer_after_the_move_takes_it_back_off_the_table_in_any_order() -> None:
    """A seats it at 10 and takes it back at 12 ("Deshacer"); B moves it to Mesa 6 at 11."""
    base = bar_tab()
    a = moved(base, 10, TABLE, "5")
    back = event(130, "table_changed", t=12).model_copy(
        update={
            "data": {"from_table_id": str(TABLE), "from_table_label": "5", "to_channel": "takeout"}
        }
    )
    a = edit(
        a,
        12,
        table_id=None,
        table_label=None,
        channel=p.OrderChannel.takeout,
        events=[*a.events, back],
    )
    b = moved(base, 11, OTHER_TABLE, "6")
    merged = any_order(base, a, b)
    assert (merged.table_id, merged.channel) == (None, p.OrderChannel.takeout)


def test_a_move_by_someone_who_may_not_sell_is_stored_and_flagged() -> None:
    base = bar_tab()
    seated, flags = server(base, moved(base, 10, TABLE, "5", by=KITCHEN))
    assert seated.table_id == TABLE
    assert flags == [SyncFlag.permission_missing]
