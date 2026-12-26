"""#1543 (proposed): a waiter's tap on "Lista para servir" adds a `served` event naming the dishes.

It is a fact like any other event: added by id, never rewritten. A dish is served from the earliest
`served` event that names it, so two tablets that both tap it, in either order of arrival, end
with the same events and the same answer. Its person needs `pos.sell`: stored and flagged
`permission_missing` without it, never refused.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import CTX, ITEMS, STAFF, WAITER, at, event, line, order, uid

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order, served_at

COOK = UUID(int=15)
KNOWS = replace(CTX, staff=STAFF | {COOK: ROLE_PERMISSIONS[Role.kitchen]}, menu_item_ids=ITEMS)


def _served(
    n: int, lines: list[int], *, t: float, device: int = 0, by: UUID = WAITER
) -> p.OrderEvent:
    base = event(n, "served", t=t, device=device, by=by)
    return base.model_copy(update={"data": {"line_ids": [str(uid(2, x)) for x in lines]}})


def _with(document: p.Order, *events: p.OrderEvent) -> p.Order:
    return document.model_copy(update={"events": [*document.events, *events]})


def _merged(stored: p.Order | None, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, KNOWS)
    assert merged.result.outcome in {PushOutcome.applied, PushOutcome.merged}, merged.result
    assert merged.result.flags == []
    assert merged.document is not None
    return merged.document


BASE = order([line(1), line(2)], events=[event(1, "sent", t=10)])


def test_a_waiters_served_mark_raises_nothing() -> None:
    merged = merge_order(None, _with(BASE, _served(2, [1, 2], t=60)), KNOWS)
    assert merged.result.flags == []


def test_a_served_mark_by_someone_without_pos_sell_is_stored_and_flagged() -> None:
    pushed = _with(BASE, _served(2, [1, 2], t=60, by=COOK))
    merged = merge_order(None, pushed, KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [SyncFlag.permission_missing]
    assert merged.document is not None
    assert [e.kind for e in merged.document.events][-1] is p.OrderEventKind.served


def test_two_tablets_that_tap_served_end_the_same_in_either_order() -> None:
    stored = _merged(None, BASE)
    # Tablet A taps at 30 s for the first dish; tablet B, not yet synced, taps at 60 s for both.
    a = _with(stored, _served(2, [1], t=30, device=1))
    b = _with(stored, _served(3, [1, 2], t=60, device=2))

    a_then_b = _merged(_merged(stored, a), b)
    b_then_a = _merged(_merged(stored, b), a)

    assert [e.id for e in a_then_b.events] == [e.id for e in b_then_a.events]
    assert served_at(a_then_b) == served_at(b_then_a) == {uid(2, 1): at(30), uid(2, 2): at(60)}


def test_the_earliest_served_mark_stands_and_a_later_one_moves_nothing() -> None:
    document = _with(BASE, _served(2, [1], t=90), _served(3, [1], t=45))
    assert served_at(document) == {uid(2, 1): at(45)}


def test_a_dish_no_served_mark_names_is_not_served() -> None:
    assert served_at(BASE) == {}
    assert served_at(_with(BASE, _served(2, [1], t=60))) == {uid(2, 1): at(60)}


def test_ids_that_are_not_line_ids_are_skipped() -> None:
    odd = event(2, "served", t=60).model_copy(
        update={"data": {"line_ids": ["not-an-id", 7, str(uid(2, 2))]}}
    )
    assert served_at(_with(BASE, odd)) == {uid(2, 2): at(60)}
    assert served_at(_with(BASE, event(3, "served", t=60))) == {}
