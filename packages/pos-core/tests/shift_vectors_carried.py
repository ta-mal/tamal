"""#1539 item 8, #1565: the shared corte cases of a carried take-off (see `build_shift_vectors.py`).
A carry tied to the take-off it carries counts once, and so does a carry of it a join made; one
the corte cannot tie counts, on the server and on the tablet alike."""

import datetime as dt
from collections.abc import Callable
from typing import Any

from fold_world_docs import A, B, C, bill, carried, copy, entry, gone, merged_in, out_events, push
from pos_documents import MANAGER, at, edit, event, line, payment, shift, uid, void
from test_carried_chain_1539 import JOIN, V1_B, _carried_world
from test_carried_chain_1539 import _join as chain_join
from test_carried_take_off_counted_1539 import CARRY, FOLD, V1, V1_A, _carry, _folded
from test_merge_fold_void_carry_1444 import OFF as JOIN_OFF
from test_merge_fold_void_carry_1444 import _join as join
from test_merge_fold_void_carry_1444 import _with_carried as with_carried
from test_merge_fold_void_carry_1444 import _world as join_world

from tamal_contracts import pos as p

S1 = uid(8, 1)
D = uid(9, 4)
CHAIN_FOLD_D = 220
D1 = line(5, price=5000, t=91, item=3)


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


def _joined(renamed: bool = False) -> list[p.Order]:
    """#1444: the bills once B's tablet joined B into A carrying the take-off on B's copy.
    `renamed` (#1565 item 2): B's copy, the take-off, under an id not made from its version."""
    held, _, c_a, c_b = join_world("1")
    joined_a, joined_b = join(held, c_b.model_copy(update={"void": JOIN_OFF}), [], [])
    _, after = push([with_carried(joined_a, c_a.id), joined_b], held)
    b = _renamed(after[B], c_b.id, uid(2, 56)) if renamed else after[B]
    return [_closed(after[A]), b, after[C]]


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


def _born_twice(a: p.Order, born: str) -> p.Order:
    """#1565 item 4: A's event naming the carry's copy names it first, with no birth, as a copy of
    another line, then as it is with the birth `born`: the second wins only when both sides read
    `born` as a birth (one strict RFC 3339 form, within the tolerance, to the microsecond)."""
    copy_id = str(V1_A.id)

    def event_as(e: p.OrderEvent) -> p.OrderEvent:
        entries = _entries(e)
        named = [x for x in entries if x.get("copy") == copy_id]
        if not named:
            return e
        wrong = {k: v for k, v in named[0].items() if k != "at"} | {"line": str(uid(7, 9))}
        kept = [{**x, "at": born} if x.get("copy") == copy_id else x for x in entries]
        return e.model_copy(update={"data": {**e.data, "copy_of": [wrong, *kept]}})

    return a.model_copy(update={"events": [event_as(e) for e in a.events]})


def _chained(third: bool = False) -> list[p.Order]:
    """#1565: C taken off with a manager's PIN while two tablets fold C into A and into B; the
    carry onto A, then A joined into B carrying A's carried void onto B's copy (#1539 item 3).
    `third`: a third tablet folded C into D, and B, joined into D, carries B's carry onto D's."""
    held = _carried_world()
    _, after = push(chain_join(held[A], held[B]), held)
    if not third:
        return [after[A], _closed(after[B]), after[C]]
    v1_d = copy(V1, D, CHAIN_FOLD_D)
    b = bill(
        2, after[B].lines, [*after[B].events, *out_events(30, 700, D)], id=B, **gone(2, 700, D)
    )
    d = bill(
        4,
        [D1, carried(v1_d, 700)],
        [merged_in(40, CHAIN_FOLD_D, C, [entry(v1_d.id, V1.id, V1.id)]), merged_in(42, 700, B, [])],
        id=D,
    )
    return [after[A], b, after[C], _closed(d)]


def _chained_early() -> list[p.Order]:
    """`_chained`, with the join of A into B (its marks and B's carry) stamped before A's carry
    (a slow clock), as `test_corte_carry_tie_1565.py` has it."""
    a, b, c = _chained()
    early = CARRY - 10
    join_marks = {p.OrderEventKind.merged_in, p.OrderEventKind.merged_out}

    def earlier(e: p.OrderEvent) -> p.OrderEvent:
        moves = e.kind in join_marks and e.at == at(JOIN)
        return e.model_copy(update={"at": at(early)}) if moves else e

    b_lines = [carried(x, early) if x.id == V1_B.id else x for x in b.lines]
    b = b.model_copy(update={"lines": b_lines, "events": [earlier(e) for e in b.events]})
    return [a.model_copy(update={"events": [earlier(e) for e in a.events]}), b, c]


def _chained_and_a_reused_id() -> list[p.Order]:
    """`_chained`, and bill D sold in S1 with a take-off a manager authorised whose line reuses
    the id of A's tied carry (#1565 security round 1)."""
    reused = V1.model_copy(update={"id": V1_A.id, "void": void(500, authorized_by=MANAGER)})
    return [*_chained(), _closed(bill(4, [D1, reused], [], id=D))]


def _renamed(doc: p.Order, old: Any, new: Any) -> p.Order:
    """#1565 item 2: `doc` with line `old`, and the `copy_of` entries naming it, renamed `new`:
    an id no longer made from the version it names."""

    def event_as(e: p.OrderEvent) -> p.OrderEvent:
        if e.kind is not p.OrderEventKind.merged_in:
            return e
        named = [{**x, "copy": str(new)} if x.get("copy") == str(old) else x for x in _entries(e)]
        return e.model_copy(update={"data": {**e.data, "copy_of": named}})

    lines = [x.model_copy(update={"id": new}) if x.id == old else x for x in doc.lines]
    return doc.model_copy(update={"lines": lines, "events": [event_as(e) for e in doc.events]})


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
    on_a = next(x for x in a.lines if x.id == V1_A.id)  # with the amounts the server worked out
    twin = carried(on_a.model_copy(update={"id": uid(2, 77)}), CARRY)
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
    fold_at = next(e.at for e in a.events if e.kind is p.OrderEventKind.merged_in)
    born_strict = _born_twice(a, (fold_at - dt.timedelta(seconds=60)).isoformat())
    born_spaced = _born_twice(a, (fold_at - dt.timedelta(seconds=60)).isoformat(sep=" "))
    late = fold_at + dt.timedelta(minutes=5, microseconds=400)
    born_late = _born_twice(a, late.isoformat(timespec="microseconds"))
    renamed_copy = _renamed(a, V1_A.id, uid(2, 55))
    shifts = [shift(1)]
    return [
        (
            "carried_take_off_carried_on_by_a_join",
            "A manager took C's dish off while two tablets folded C into A and into B; the tablet "
            "that rang it carried the take-off onto A's copy, and the join of A into B carried "
            "that carried void onto B's copy (#1539 item 3). One dish taken off: one void (#1565).",
            S1, shifts, _chained(), [], [],
        ),
        (
            "carried_take_off_carried_on_by_two_joins",
            "As carried_take_off_carried_on_by_a_join, and a third tablet folded C into D; B, "
            "joined into D, carried B's carry onto D's copy. A carry tied to a carry backs none: "
            "C's take-off and D's carry count (#1565).",
            S1, shifts, _chained(third=True), [], [],
        ),
        (
            "carried_take_off_carried_on_by_a_join_stamped_before_its_carry",
            "As carried_take_off_carried_on_by_a_join, with the join stamped before A's carry (a "
            "slow clock): A's carry backs nothing yet, so B's carry counts too (#1565 review).",
            S1, shifts, _chained_early(), [], [],
        ),
        (
            "carried_take_off_chain_and_a_take_off_reusing_the_carrys_id",
            "As carried_take_off_carried_on_by_a_join, and bill D's take-off reuses the id of A's "
            "tied carry: the corte leaves a carry out by its bill and line, so D's counts (#1565).",
            S1, shifts, _chained_and_a_reused_id(), [], [],
        ),
        (
            "carried_take_off_onto_a_copy_id_not_made_from_its_version",
            "A's carried copy and its `copy_of` entry carry another id than the one made from the "
            "version and A: no copy of the version, so both count (#1565 item 2).",
            S1, shifts, [renamed_copy, c], [], [],
        ),
        (
            "carried_take_off_by_a_join_from_a_copy_id_not_made_from_its_version",
            "As carried_take_off_by_a_join, with B's copy (the take-off) and its `copy_of` entry "
            "under an id not made from the version and B: it backs nothing, the carry counts "
            "(#1565 item 2).",
            S1, shifts, _joined(renamed=True), [], [],
        ),
        (
            "carried_take_off_copy_born_twice_strict",
            "A's event names the carry's copy first with no birth as a copy of another line, then "
            "with a birth in the strict form a minute before the fold: the birth wins, the carry "
            "is tied (one void, #1565 item 4).",
            S1, shifts, [born_strict, c], [], [],
        ),
        (
            "carried_take_off_copy_born_twice_with_a_space",
            "As carried_take_off_copy_born_twice_strict, with a space for the T in the birth: no "
            "birth on either side, the first entry stands, both count (#1565 item 4).",
            S1, shifts, [born_spaced, c], [], [],
        ),
        (
            "carried_take_off_copy_born_past_the_tolerance",
            "As carried_take_off_copy_born_twice_strict, with the birth 5 minutes and 0.4 ms after "
            "the fold: past the tolerance to the microsecond, no birth, both count (#1565 item 4).",
            S1, shifts, [born_late, c], [], [],
        ),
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
            "Two copies on A carry one take-off of C: one is tied, the other counts (since #1565 "
            "the twin, whose id is not made from the version, is never a copy of it).",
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
