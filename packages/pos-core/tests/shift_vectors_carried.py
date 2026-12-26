"""#1539 item 8: the shared corte cases of a carried take-off (see `build_shift_vectors.py`). A
carry tied to the take-off it carries counts once; one the corte cannot tie counts, on the server
and on the tablet alike."""

from typing import Any

from fold_world_docs import A, C, merged_in, push
from pos_documents import at, edit, event, payment, shift, uid, void
from test_carried_take_off_counted_1539 import V1_A, _carry, _folded

from tamal_contracts import pos as p

S1 = uid(8, 1)


def _closed(a: p.Order) -> p.Order:
    """A paid and closed in S1 after the carry, so the corte of S1 sells it."""
    pay = payment(1, a.totals.total, method="cash", t=600, shift_id=S1)
    return edit(
        a.model_copy(update={"payments": [pay]}),
        610,
        status=p.OrderStatus.closed,
        closed_at=at(610),
        events=[*a.events, event(30, "closed", t=610)],
    )


def _honest() -> tuple[p.Order, p.Order]:
    held = _folded()
    _, after = push(_carry(held), held)
    return _closed(after[A]), after[C]


def carried_take_offs() -> list[tuple[Any, ...]]:
    a, c = _honest()
    other = [
        x.model_copy(update={"menu_item_id": uid(7, 7)}) if x.id == V1_A.id else x for x in a.lines
    ]
    another_dish = a.model_copy(update={"lines": other})
    chained = c.model_copy(
        update={
            "lines": [x.model_copy(update={"void": void(80)}) for x in c.lines],
            "events": [*c.events, merged_in(8, 80, uid(9, 4), [])],
        }
    )
    shifts = [shift(1)]
    return [
        (
            "carried_take_off_once",
            "A manager took C's sent dish off; the tablet that rang it carried the take-off on to "
            "the copy a fold of C made on A (#1447). One dish taken off: one void (#1539 item 8).",
            S1, shifts, [a, c], [], [],
        ),
        (
            "carried_take_off_on_another_dish",
            "The carried void is on another dish than C's take-off: nothing ties them, both count.",
            S1, shifts, [another_dish, c], [], [],
        ),
        (
            "carried_take_off_of_a_carry",
            "C's void is itself a carry (a mark on C at its instant and by its person): it backs "
            "no other carry, both count.",
            S1, shifts, [a, chained], [], [],
        ),
    ]  # fmt: skip
