"""#1539 item 8 (proposed, recommended default): the corte counts an honest carried take-off once.

A join (#1444), or the tablet that rang a dish after a fold raced its take-off (#1447), writes a
person's take-off again on the fold's copy of the dish (a carried void). Since #1552 the corte
counted both, so owners saw more voids than happened. Now the corte ties each carried void to the
take-off it carries, from the documents it reads, never from what a device says: the copy's
`merged_in` mark at the void's instant and by its person names the bill S it came from, and S
holds that dish, sent at the copy's instant, taken off by a person (no fold's move, no carry of
its own) before the carry, for the same units. Each take-off backs one carry at most. Anything
else counts: the take-off missing, another dish, another send, other units, a carry of a carry,
a second carry of one take-off. Pure: the same documents in any order end the same."""

import itertools
from decimal import Decimal
from uuid import UUID

from fold_world_docs import (
    A,
    C,
    bill,
    carried,
    copy,
    entry,
    ev,
    gone,
    merged_in,
    out_events,
    push,
    sent,
)
from pos_documents import MANAGER, at, uid, void
from test_carried_take_off_counted_1539 import CARRY, FOLD, V1, V1_A, _carry, _folded

from tamal_contracts import pos as p
from tamal_pos_core.corte_voids import MAX_MARK_SOURCES
from tamal_pos_core.shifts import kitchen_voids

B = uid(9, 2)


def _honest() -> dict[UUID, p.Order]:
    held = _folded()
    _, after = push(_carry(held), held)
    return after


def _with_line(doc: p.Order, line_id: UUID, **update: object) -> p.Order:
    lines = [x.model_copy(update=update) if x.id == line_id else x for x in doc.lines]
    return doc.model_copy(update={"lines": lines})


def test_an_honest_carry_counts_once() -> None:
    """The manager's take-off on C counts; its carry on A's copy is the same dish taken off."""
    after = _honest()
    assert kitchen_voids([after[A], after[C]]) == (1, V1.price)


def test_a_carry_whose_take_off_sold_in_another_shift_counts_there_only() -> None:
    """A's shift reads C (sold in another shift) to tie the carry, and counts nothing for it."""
    after = _honest()
    assert kitchen_voids([after[A]], known=[after[C]]) == (0, 0)
    assert kitchen_voids([after[C]], known=[after[A]]) == (1, V1.price)


def test_a_carry_with_its_take_off_missing_counts() -> None:
    after = _honest()
    assert kitchen_voids([after[A]]) == (1, V1.price)


def test_a_carry_onto_another_dish_counts() -> None:
    after = _honest()
    other = _with_line(after[A], V1_A.id, menu_item_id=uid(7, 7))
    assert kitchen_voids([other, after[C]])[0] == 2


def test_a_carry_onto_a_dish_sent_apart_counts() -> None:
    """A copy sent at another instant was cooked apart: its void is no carry of C's."""
    after = _honest()
    other = _with_line(after[A], V1_A.id, sent_at=at(70))
    assert kitchen_voids([other, after[C]])[0] == 2


def test_a_carry_naming_a_bill_without_that_take_off_counts() -> None:
    """The mark names a bill the corte holds with nothing of that dish taken off."""
    after = _honest()
    events = [
        e.model_copy(update={"data": {**e.data, "from_order_id": str(B)}})
        if e.kind is p.OrderEventKind.merged_in and e.at == at(CARRY)
        else e
        for e in after[A].events
    ]
    forged = after[A].model_copy(update={"events": events})
    assert kitchen_voids([forged, after[C], bill(2, [], [], id=B)])[0] == 2


def test_a_void_with_no_mark_at_its_instant_counts() -> None:
    after = _honest()
    events = [e for e in after[A].events if e.at != at(CARRY)]
    assert kitchen_voids([after[A].model_copy(update={"events": events}), after[C]])[0] == 2


def test_a_carry_at_a_mark_naming_too_many_bills_counts() -> None:
    """Security round 1: a mark naming more bills than an honest one is never tied, so a forged
    bill cannot make the corte read the take-offs of many bills per carry."""
    after = _honest()
    extra = [merged_in(20 + n, CARRY, uid(9, 50 + n), []) for n in range(MAX_MARK_SOURCES)]
    crowded = after[A].model_copy(update={"events": [*after[A].events, *extra]})
    assert kitchen_voids([crowded, after[C]])[0] == 2
    fewer = crowded.model_copy(update={"events": [*after[A].events, *extra[1:]]})
    assert kitchen_voids([fewer, after[C]])[0] == 1


def test_a_void_with_a_pin_is_no_carry_and_counts() -> None:
    """A take-off a manager's PIN authorized on the copy is a take-off of its own."""
    after = _honest()
    taken = next(x for x in after[A].lines if x.id == V1_A.id).void
    assert taken is not None
    pinned = _with_line(after[A], V1_A.id, void=taken.model_copy(update={"authorized_by": MANAGER}))
    assert kitchen_voids([pinned, after[C]])[0] == 2


def test_a_carry_backed_by_a_fold_move_counts() -> None:
    """The fold's own `merged` void of a dish it moved is no person's take-off."""
    after = _honest()
    moved = _with_line(after[C], V1.id, void=void(80).model_copy(update={"reason_code": "merged"}))
    assert kitchen_voids([after[A], moved])[0] == 2


def test_a_carry_of_a_carry_counts() -> None:
    """C's void is itself a carry (a mark on C at its instant and by its person): it backs none,
    so a chain never hides more than one dish per take-off."""
    after = _honest()
    chained = after[C].model_copy(
        update={
            "lines": [x.model_copy(update={"void": void(80)}) for x in after[C].lines],
            "events": [*after[C].events, merged_in(8, 80, uid(9, 4), [])],
        }
    )
    assert kitchen_voids([after[A], chained])[0] == 2


def test_one_take_off_backs_one_carry() -> None:
    """A second bill carrying the same take-off on its own copy counts: one take-off, one carry."""
    after = _honest()
    twin = carried(V1_A.model_copy(update={"id": uid(2, 77)}), CARRY)
    fold = merged_in(9, FOLD, C, [entry(twin.id, V1.id, V1.id)])
    a = after[A].model_copy(
        update={"lines": [*after[A].lines, twin], "events": [*after[A].events, fold]}
    )
    assert kitchen_voids([a, after[C]])[0] == 2


def test_a_copy_no_fold_names_counts() -> None:
    """A's `copy_of` no longer names the copy: nothing says it is a copy of C's dish."""
    after = _honest()
    events = [e for e in after[A].events if e.at != at(FOLD)]
    assert kitchen_voids([after[A].model_copy(update={"events": events}), after[C]])[0] == 2


def test_a_dish_rung_on_c_backs_no_copy_a_fold_of_another_bill_names() -> None:
    """The fold that names A's copy came from another bill, not from C: C's rung dish backs it
    only through a fold of C (#1444 security round 4)."""
    after = _honest()
    events = [
        e.model_copy(update={"data": {**e.data, "from_order_id": str(B)}})
        if e.at == at(FOLD)
        else e
        for e in after[A].events
    ]
    assert kitchen_voids([after[A].model_copy(update={"events": events}), after[C]])[0] == 2


def test_a_carry_of_other_units_than_the_take_off_counts() -> None:
    """The manager took 1 of 2 off C; a carry of both units on A's copy is no carry of it."""
    two = sent(3, 61, qty="2", item=2)
    rest = two.model_copy(
        update={
            "id": uid(2, 70),
            "qty": Decimal("1"),
            "created_at": at(80),
            "created_by": MANAGER,
        }
    )
    c = bill(
        3,
        [two.model_copy(update={"void": void(80, by=MANAGER)}), rest],
        [*out_events(5, FOLD, A), ev(7, "merged_out", CARRY, into_order_id=str(A))],
        id=C,
        **gone(3, FOLD, A),
    )
    two_a = copy(two, A, FOLD)
    a = bill(
        1,
        [carried(two_a, CARRY)],
        [merged_in(1, FOLD, C, [entry(two_a.id, two.id, two.id)]), merged_in(7, CARRY, C, [])],
        id=A,
    )
    assert kitchen_voids([a, c])[0] == 2
    # the same units: once
    whole = c.model_copy(update={"lines": [c.lines[0]]})
    assert kitchen_voids([a, whole])[0] == 1


def test_any_order_of_documents_and_pushes_ends_the_same() -> None:
    """The corte reads documents, not their arrival: the carry before C's mark or after it, and
    the documents in any order, end at one count."""
    held = _folded()
    a, c = _carry(held)
    _, first = push([a], held)
    _, first = push([c], first)
    _, second = push([c], held)
    _, second = push([a], second)
    # (the server's flags may differ: a carry it cannot tie yet is held for a manager, #1539 1)
    assert first[A].lines == second[A].lines and first[C].lines == second[C].lines
    for docs in itertools.permutations([first[A], first[C]]):
        assert kitchen_voids(list(docs)) == (1, V1.price)
    for docs in itertools.permutations([second[A], second[C]]):
        assert kitchen_voids(list(docs)) == (1, V1.price)
    # C as held before the carry's mark (no `merged_out` at it): the carry is not tied yet
    assert kitchen_voids([first[A]], known=[held[C]]) == (1, V1.price)
