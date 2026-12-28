"""#1762: a "Listo" is written on the tablet at the tap, and "Deshacer" adds the recall that takes
it back; a "Lista para servir" a closed page left is saved again with the event id of its tap.

So a tablet that closes, reloads or dies may push the same facts again: a repeat of the same
document, an older copy after a newer one, or the same `served` event saved twice by the tablet.
Facts are added by id, so every way ends with the same events and the same answer, with no flag.
"""

import itertools
from dataclasses import replace
from uuid import UUID

from pos_documents import CTX, ITEMS, STAFF, WAITER, event, line, order, uid

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import kitchen_ready_lines, merge_order, served_at

COOK = UUID(int=15)
KNOWS = replace(CTX, staff=STAFF | {COOK: ROLE_PERMISSIONS[Role.kitchen]}, menu_item_ids=ITEMS)
STATION = str(UUID(int=30))
KITCHEN = {COOK: {Permission.pos_kitchen}}

SENT = order([line(1)], events=[event(1, "sent", t=10)])
READY = event(2, "kitchen_ready", t=60, by=COOK).model_copy(
    update={"data": {"station_id": STATION, "line_ids": [str(uid(2, 1))]}}
)
UNDO = event(3, "kitchen_recalled", t=62, by=COOK).model_copy(
    update={"data": {"station_id": STATION, "event_ids": [str(READY.id)]}}
)
SERVED = event(4, "served", t=90, by=WAITER).model_copy(
    update={"data": {"line_ids": [str(uid(2, 1))]}}
)


def _with(*events: p.OrderEvent) -> p.Order:
    return SENT.model_copy(update={"events": [*SENT.events, *events]})


def _push_all(pushes: tuple[p.Order, ...]) -> p.Order:
    stored: p.Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, KNOWS)
        # A repeat, or an older copy, changes nothing: `unchanged`, never refused.
        assert merged.result.outcome in {
            PushOutcome.applied,
            PushOutcome.merged,
            PushOutcome.unchanged,
        }, merged.result
        assert merged.result.flags == []
        assert merged.document is not None
        stored = merged.document
    assert stored is not None
    return stored


def _ids(document: p.Order) -> list[UUID]:
    return sorted(e.id for e in document.events)


def test_a_listo_pushed_twice_is_one_fact() -> None:
    once = _push_all((_with(READY),))
    twice = _push_all((_with(READY), _with(READY)))
    assert _ids(twice) == _ids(once)
    assert kitchen_ready_lines(twice, staff=KITCHEN) == {uid(2, 1)}


def test_a_listo_and_its_deshacer_end_the_same_in_any_order_and_repeat() -> None:
    pushes = (_with(READY), _with(READY, UNDO), _with(READY, UNDO))
    ends = {tuple(_ids(_push_all(order))) for order in itertools.permutations(pushes)}
    assert len(ends) == 1
    for order_of_arrival in itertools.permutations(pushes):
        assert kitchen_ready_lines(_push_all(order_of_arrival), staff=KITCHEN) == set()


def test_a_served_mark_saved_twice_with_its_taps_id_is_one_event() -> None:
    once = _push_all((_with(READY, SERVED),))
    for order_of_arrival in itertools.permutations(
        (_with(READY), _with(READY, SERVED), _with(READY, SERVED))
    ):
        again = _push_all(order_of_arrival)
        assert _ids(again) == _ids(once)
        assert [e.id for e in again.events if e.kind is p.OrderEventKind.served] == [SERVED.id]
        assert served_at(again) == served_at(once)
