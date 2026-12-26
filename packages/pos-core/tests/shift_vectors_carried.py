"""#1539 item 8: the shared corte cases of a carried take-off (see `build_shift_vectors.py`). A
carry tied to the take-off it carries counts once; one the corte cannot tie counts, on the server
and on the tablet alike."""

import datetime as dt
from collections.abc import Callable
from typing import Any

from fold_world_docs import A, B, C, carried, entry, merged_in, push
from pos_documents import MANAGER, at, edit, event, payment, shift, uid, void
from test_carried_take_off_counted_1539 import CARRY, FOLD, V1, V1_A, _carry, _folded
from test_merge_fold_void_carry_1444 import OFF as JOIN_OFF
from test_merge_fold_void_carry_1444 import _join as join
from test_merge_fold_void_carry_1444 import _with_carried as with_carried
from test_merge_fold_void_carry_1444 import _world as join_world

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


def _joined() -> list[p.Order]:
    """#1444: the bills once B's tablet joined B into A carrying the take-off on B's copy."""
    held, _, c_a, c_b = join_world("1")
    joined_a, joined_b = join(held, c_b.model_copy(update={"void": JOIN_OFF}), [], [])
    _, after = push([with_carried(joined_a, c_a.id), joined_b], held)
    return [_closed(after[A]), after[B], after[C]]


def _ids_as(a: p.Order, form: Callable[[str], str]) -> p.Order:
    """A with the ids its `merged_in` events from C name (`from_order_id`, each `copy_of` entry's
    copy, dish and line) written in another form, as a device may send them."""

    def entry_as(x: Any) -> Any:
        return {**x, **{k: form(x[k]) for k in ("copy", "dish", "line")}}

    def event_as(e: p.OrderEvent) -> p.OrderEvent:
        if e.kind is not p.OrderEventKind.merged_in or e.data.get("from_order_id") != str(C):
            return e
        data = {**e.data, "from_order_id": form(str(C))}
        data["copy_of"] = [entry_as(x) for x in _entries(e)]
        return e.model_copy(update={"data": data})

    return a.model_copy(update={"events": [event_as(e) for e in a.events]})


def _entries(e: p.OrderEvent) -> list[dict[str, Any]]:
    """The `copy_of` entries of a `merged_in` event, as the test docs write them."""
    found: Any = e.data.get("copy_of", []) if e.kind is p.OrderEventKind.merged_in else []
    return list(found)


def _claimed_twice(a: p.Order, copy_as: Callable[[str], str] = str.upper) -> p.Order:
    """A whose event naming the carry's copy names it first (written `copy_as`) as a copy of
    another line: the first entry of a copy in canonical form is the one read, on the server and
    the tablet."""
    copy = str(V1_A.id)

    def event_as(e: p.OrderEvent) -> p.OrderEvent:
        entries = _entries(e)
        named = [x for x in entries if x.get("copy") == copy]
        if not named:
            return e
        wrong = {**named[0], "copy": copy_as(copy), "line": str(uid(7, 9))}
        return e.model_copy(update={"data": {**e.data, "copy_of": [wrong, *entries]}})

    return a.model_copy(update={"events": [event_as(e) for e in a.events]})


def _line(a: p.Order, **update: Any) -> p.Order:
    lines = [x.model_copy(update=update) if x.id == V1_A.id else x for x in a.lines]
    return a.model_copy(update={"lines": lines})


def _void(a: p.Order, **update: Any) -> p.Order:
    taken = next(x for x in a.lines if x.id == V1_A.id).void
    assert taken is not None
    return _line(a, void=taken.model_copy(update=update))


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
    never_ended = c.model_copy(
        update={
            "status": p.OrderStatus.open,
            "cancelled_at": None,
            "events": [e for e in c.events if e.kind is not p.OrderEventKind.cancelled],
        }
    )
    twin = carried(V1_A.model_copy(update={"id": uid(2, 77)}), CARRY)
    twice = a.model_copy(
        update={
            "lines": [*a.lines, twin],
            "events": [*a.events, merged_in(31, FOLD, C, [entry(twin.id, V1.id, V1.id)])],
        }
    )
    apart = _line(a, sent_at=at(70))
    pinned = _void(a, authorized_by=MANAGER)
    off_by_micros = _void(a, at=at(CARRY) + dt.timedelta(microseconds=400))
    upper = _ids_as(a, str.upper)
    prefixed = _ids_as(a, lambda x: f"uuid:{x}")
    shifts = [shift(1)]
    return [
        (
            "carried_take_off_with_ids_in_capitals",
            "A's events name C, the copy and its version in capital letters: the same ids, so "
            "the carry is tied as in carried_take_off_once (one void).",
            S1, shifts, [upper, c], [], [],
        ),
        (
            "carried_take_off_with_ids_in_another_form",
            "A's events name C, the copy and its version as `uuid:<id>`: no canonical id, so "
            "nothing ties the carry on the server or the tablet, and both count (review round 2).",
            S1, shifts, [prefixed, c], [], [],
        ),
        (
            "carried_take_off_copy_named_twice",
            "A's event names the carry's copy twice, first in capitals as a copy of another line: "
            "the first is read, the version is not C's take-off, so both count (review round 2).",
            S1, shifts, [_claimed_twice(a), c], [], [],
        ),
        (
            "carried_take_off_copy_named_first_in_another_form",
            "A's event names the carry's copy first as `uuid:<id>` of another line, then as it "
            "is: the first entry is no canonical id and is dropped before the entries are "
            "weighed, so the carry is tied (one void, review round 3).",
            S1, shifts, [_claimed_twice(a, lambda x: f"uuid:{x}"), c], [], [],
        ),
        (
            "carried_take_off_by_a_join",
            "A manager took the copy on B off; B's tablet joined B into A and carried the take-off "
            "on to A's copy of the same dish (#1444): one void for it (#1539 item 8).",
            S1, shifts, _joined(), [], [],
        ),
        (
            "carried_take_off_twice",
            "Two copies on A carry one take-off of C: one is tied, the other counts.",
            S1, shifts, [twice, c], [], [],
        ),
        (
            "carried_take_off_sent_apart",
            "A's copy was sent at another instant than C's dish: cooked apart, both count.",
            S1, shifts, [apart, c], [], [],
        ),
        (
            "carried_take_off_with_a_pin",
            "A's void names a manager's authorization: a take-off of its own, both count.",
            S1, shifts, [pinned, c], [], [],
        ),
        (
            "carried_take_off_at_another_microsecond",
            "A's void is 0.4 ms after the mark: no mark at its instant, so both count (instants "
            "compare to the microsecond on the tablet too).",
            S1, shifts, [off_by_micros, c], [], [],
        ),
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
        (
            "carried_take_off_from_a_bill_no_shift_sells",
            "C, merged into A, never ended, so no corte sells it and its take-off shows nowhere: "
            "it backs no carry, and A's carried void counts (#1539 security round 1).",
            S1, shifts, [a, never_ended], [], [],
        ),
    ]  # fmt: skip
