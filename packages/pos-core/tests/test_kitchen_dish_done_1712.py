"""#1712 (proposed, recommended default, waiter loop r28): a cook marks one dish of a ticket done
and takes one dish back.

A dish done is a `kitchen_ready` naming only its line; a dish taken back is a `kitchen_recalled`
whose `data.line_ids` names it, so the rest of the "Listo" it names still counts. Two Cocina
tablets pushing to the server in either order end with the same facts and the same dishes ready;
a dish recall by a person without `pos.kitchen` is stored, flagged and counts for nothing. The
shared cases are in `vectors/kitchen_recall.json` and `vectors/remake_replaces.json`.
"""

from dataclasses import replace
from typing import Any
from uuid import UUID

from pos_documents import CTX, ITEMS, STAFF, at, line, order

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import kitchen_ready_lines, merge_order, recalled_ready_events
from tamal_pos_core.kitchen_recall import _taken_back

COOK, COOK2, SUPPORT = UUID(int=15), UUID(int=17), UUID(int=16)
KNOWS = replace(
    CTX,
    staff=STAFF
    | {
        COOK: ROLE_PERMISSIONS[Role.kitchen],
        COOK2: ROLE_PERMISSIONS[Role.kitchen],
        SUPPORT: ROLE_PERMISSIONS[Role.support],
    },
    menu_item_ids=ITEMS,
)
STATION = str(UUID(int=30))
STAFF_NOW = {COOK: {Permission.pos_kitchen}, COOK2: {Permission.pos_kitchen}, SUPPORT: set()}


def _event(
    n: int, kind: str, by: UUID, device: int, t: float, data: dict[str, Any]
) -> p.OrderEvent:
    return p.OrderEvent(
        id=UUID(int=900 + n),
        kind=p.OrderEventKind(kind),
        at=at(t),
        by=by,
        device_id=UUID(int=40 + device),
        data={"station_id": STATION, **data},
    )


def _ids(*lines: p.OrderLine) -> list[str]:
    return [str(x.id) for x in lines]


def _base() -> tuple[p.Order, p.OrderEvent]:
    """Three dishes on one ticket, its "Listo" already on the server."""
    dishes = [line(n) for n in (1, 2, 3)]
    listo = _event(1, "kitchen_ready", COOK, 1, 10, {"line_ids": _ids(*dishes)})
    return order(dishes, events=[listo]), listo


def _push(base: p.Order, *events: p.OrderEvent) -> p.Order:
    latest = max(e.at for e in events)
    return base.model_copy(update={"events": [*base.events, *events], "updated_at": latest})


def _both_orders(first: p.Order, second: p.Order) -> list[p.Order]:
    ends = []
    for a, b in ((first, second), (second, first)):
        one = merge_order(None, a, KNOWS)
        assert one.document is not None
        two = merge_order(one.document, b, KNOWS)
        assert two.result.outcome in {
            PushOutcome.applied,
            PushOutcome.merged,
            PushOutcome.unchanged,
        }
        assert two.document is not None
        ends.append(two.document)
    return ends


def test_two_tablets_each_taking_a_different_dish_back_end_the_same() -> None:
    base, listo = _base()
    one, two, three = base.lines
    tablet_a = _push(
        base,
        _event(
            2,
            "kitchen_recalled",
            COOK,
            1,
            20,
            {"event_ids": [str(listo.id)], "line_ids": _ids(three)},
        ),
    )
    # Tablet B's clock is ten minutes behind: no clock decides.
    tablet_b = _push(
        base,
        _event(
            3,
            "kitchen_recalled",
            COOK2,
            2,
            -600,
            {"event_ids": [str(listo.id)], "line_ids": _ids(two)},
        ),
    )
    ends = _both_orders(tablet_a, tablet_b)
    assert {e.id for e in ends[0].events} == {e.id for e in ends[1].events}
    for end in ends:
        assert kitchen_ready_lines(end, staff=STAFF_NOW) == {one.id}
        assert recalled_ready_events(end, staff=STAFF_NOW) == frozenset()
        # The "Listo" is never rewritten.
        assert next(e for e in end.events if e.id == listo.id) == listo


def test_a_dish_done_and_another_taken_back_on_two_tablets_end_the_same() -> None:
    dishes = [line(n) for n in (1, 2, 3)]
    one, two, three = dishes
    listo = _event(1, "kitchen_ready", COOK, 1, 10, {"line_ids": _ids(one, two)})
    base = order(dishes, events=[listo])
    tablet_a = _push(base, _event(2, "kitchen_ready", COOK, 1, 30, {"line_ids": _ids(three)}))
    tablet_b = _push(
        base,
        _event(
            3,
            "kitchen_recalled",
            COOK2,
            2,
            20,
            {"event_ids": [str(listo.id)], "line_ids": _ids(one)},
        ),
    )
    for end in _both_orders(tablet_a, tablet_b):
        assert kitchen_ready_lines(end, staff=STAFF_NOW) == {two.id, three.id}


def test_a_dish_recall_without_pos_kitchen_is_stored_flagged_and_counts_for_nothing() -> None:
    base, listo = _base()
    recall = _event(
        2,
        "kitchen_recalled",
        SUPPORT,
        1,
        20,
        {"event_ids": [str(listo.id)], "line_ids": _ids(base.lines[0])},
    )
    merged = merge_order(None, _push(base, recall), KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [SyncFlag.permission_missing]
    assert merged.document is not None
    kept = next(e for e in merged.document.events if e.id == recall.id)
    assert kept.data == recall.data
    assert kitchen_ready_lines(merged.document, staff=STAFF_NOW) == {x.id for x in base.lines}


def test_a_dish_recall_keeps_only_the_real_listo_and_its_lines_however_long_its_lists() -> None:
    """A pushed recall naming thousands of made-up events and lines keeps, per "Listo" of the
    order it names, only the lines that "Listo" names: nothing grows with the lists' product."""
    base, listo = _base()
    fakes = [str(UUID(int=10_000 + n)) for n in range(400)]
    recall = _event(
        2,
        "kitchen_recalled",
        COOK,
        1,
        20,
        {
            "event_ids": [*fakes, str(listo.id)],
            "line_ids": [*fakes, str(base.lines[0].id)],
        },
    )
    end = _push(base, recall)
    taken = _taken_back(end, STAFF_NOW, frozenset())
    assert taken.whole == frozenset()
    assert dict(taken.lines) == {listo.id: frozenset({base.lines[0].id})}
    assert kitchen_ready_lines(end, staff=STAFF_NOW) == {base.lines[1].id, base.lines[2].id}
