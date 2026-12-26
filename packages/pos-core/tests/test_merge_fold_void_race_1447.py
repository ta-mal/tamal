"""#1447 (proposed, recommended default): a take-off that raced a fold is carried on.

A manager takes C's sent dish off with her PIN while another tablet, which still saw the dish
live, folds C into A: the server keeps the earlier void (the manager's) on C, and A's copy of the
dish stays live and charged. The tablet that rang the dish, once it sees C folded away, carries
the take-off on to A's copy as the stranded-dish rescue moves dishes (`foldRescue.ts`): a
`merged_out` on C and a `merged_in` on A at one instant, and the copy's void by the person on that
tablet, at that instant, nobody's PIN. The server takes it as the take-off it carries only when it
held the fold that made the copy (C merged into A, the copy named in that fold's `copy_of`) and
the take-off is stamped before that fold; otherwise A is held `permission_missing`. Since #1539
item 8 the corte counts the carried void on A once with C's take-off when it ties the two."""

from dataclasses import replace
from typing import Any
from uuid import UUID

from fold_world_docs import (
    KNOWS,
    A,
    B,
    C,
    bill,
    carried,
    copy,
    entry,
    ev,
    gone,
    live,
    merged_in,
    moved,
    out_events,
    push,
    sent,
)
from pos_documents import MANAGER, at, line, uid, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.carried_voids import fold_sources_needed
from tamal_pos_core.shifts import kitchen_voids

FOLD, CARRY = 200, 500
MISSING = SyncFlag.permission_missing
A1 = line(1, price=12000, t=1, item=0)
V1 = sent(3, 61, item=2)
V1_A = copy(V1, A, FOLD)


def _held(off: p.LineVoid | None = None, **v1_a: Any) -> dict[UUID, p.Order]:
    """What the server holds once both tablets pushed: C with the manager's take-off (stamped at
    :80, before the fold), folded into A at FOLD by a tablet that still saw the dish live (A's
    copy live and sent)."""
    taken = V1.model_copy(update={"void": off or void(80, authorized_by=MANAGER)})
    a_copy = V1_A.model_copy(update=v1_a)
    fold = merged_in(1, FOLD, C, [entry(V1_A.id, V1.id, V1.id)])
    return {
        A: bill(1, [A1, a_copy], [fold], id=A),
        C: bill(3, [taken], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A)),
    }


def _carry(held: dict[UUID, p.Order], *, out: bool = True, t: float = CARRY) -> list[p.Order]:
    """The maker's tablet carries the take-off on: the copy's void and a pair of marks at `t`."""
    a, c = held[A], held[C]
    lines = [carried(x, t) if x.id == V1_A.id else x for x in a.lines]
    mark = merged_in(7, t, C, []).model_copy(
        update={"data": {"from_order_id": str(C), "line_count": 0, "carried_take_offs": 1}}
    )
    marks = [ev(9, "merged_out", t, into_order_id=str(A))] if out else []
    return [
        a.model_copy(update={"lines": lines, "events": [*a.events, mark]}),
        c.model_copy(update={"events": [*c.events, *marks]}),
    ]


def test_a_take_off_that_raced_a_fold_is_carried_to_the_copy_with_no_pin() -> None:
    held = _held()
    flags, after = push(_carry(held), held)
    assert MISSING not in flags[A]
    assert MISSING not in flags[C]
    assert [x.id for x in live(after[A])] == [A1.id]
    # #1539 item 8: the corte counts the take-off on C once; A's carry is tied to it. With C out
    # of what the corte reads, A's carry counts on A's own.
    assert kitchen_voids([after[A], after[C]])[0] == 1
    assert kitchen_voids([after[A]])[0] == 1


def test_a_carry_pushed_by_a_tablet_that_did_not_ring_the_dish_is_held() -> None:
    """Security round 1: only the tablet that rang the dish carries it on."""
    held = _held()
    flags, after = push(_carry(held), held, replace(KNOWS, device_id=uid(2, 99)))
    assert MISSING in flags[A]
    # #1539 item 8: the corte reads facts, not flags (they depend on what arrived first): the
    # carry is tied to C's take-off and counts once; a manager sees A held.
    assert kitchen_voids([after[A], after[C]])[0] == 1


def test_a_carry_at_the_rescues_own_marks_with_the_rest_of_a_partial_void() -> None:
    """A manager took 1 of 3 off C (the rest, 2, a new line sent at the same instant); a tablet
    that still saw the 3 folded C into A. The tablet that rang the dish moves the rest on (the
    rescue) and carries the take-off at the same marks: A charges the 2 once, nothing held."""
    whole = sent(3, 61, qty="3", item=2)
    off = whole.model_copy(update={"void": void(80, authorized_by=MANAGER)})
    rest = sent(4, 80, qty="2", item=2).model_copy(update={"sent_at": whole.sent_at})
    whole_a = copy(whole, A, FOLD)
    held = {
        A: bill(
            1, [A1, whole_a], [merged_in(1, FOLD, C, [entry(whole_a.id, whole.id, whole.id)])], id=A
        ),
        C: bill(3, [off, rest], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A)),
    }
    rest_a = copy(rest, A, CARRY)
    rescue = merged_in(7, CARRY, C, [entry(rest_a.id, rest.id, rest.id)])
    a, c = held[A], held[C]
    lines = [carried(x, CARRY) if x.id == whole_a.id else x for x in a.lines]
    pushed = [
        a.model_copy(update={"lines": [*lines, rest_a], "events": [*a.events, rescue]}),
        c.model_copy(
            update={
                "lines": [off, moved(rest, CARRY)],
                "events": [*c.events, ev(9, "merged_out", CARRY, into_order_id=str(A))],
            }
        ),
    ]
    flags, after = push(pushed, held)
    assert MISSING not in flags[A]
    assert SyncFlag.sync_conflict not in flags[A]
    assert [(x.id, str(x.qty)) for x in live(after[A])] == [(A1.id, "1"), (rest_a.id, "2")]
    # #1539 item 8: A's carried void took the same 1 of 3 as C's take-off: counted once, on C.
    assert kitchen_voids([after[A], after[C]]) == kitchen_voids([after[C]])


def test_the_push_reads_the_folded_bill_it_needs() -> None:
    held = _held()
    pushed_a = _carry(held)[0]
    assert fold_sources_needed([pushed_a], {A: held[A]}) == [C]


def test_a_take_off_stamped_after_the_fold_is_no_race() -> None:
    """Stamped more than the clock tolerance (5 minutes) after the fold: the fold did not race
    it, so nothing is carried; A is held and both voids count."""
    held = _held(off=void(FOLD + 301, authorized_by=MANAGER))
    flags, after = push(_carry(held, t=FOLD + 700), held)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A], after[C]])[0] == 2


def test_a_take_off_stamped_a_little_after_the_fold_by_a_fast_clock_is_lost() -> None:
    """The fold writes its own `merged` void at its instant and the earlier void stands (rule 2b):
    a take-off a fast clock stamps after the fold is lost on C, so there is nothing to carry and
    A's copy stays live for a manager to take off there (#1539; review round 2). The clock
    tolerance only lets the carry's own instant fall a little before the take-off's."""
    taken = V1.model_copy(update={"void": void(FOLD + 60, authorized_by=MANAGER)})
    _, held = push(
        [bill(3, [taken], [], id=C)], {A: bill(1, [A1], [], id=A), C: bill(3, [V1], [], id=C)}
    )
    fold_a = bill(1, [A1, V1_A], [merged_in(1, FOLD, C, [entry(V1_A.id, V1.id, V1.id)])], id=A)
    fold_c = bill(3, [moved(V1, FOLD)], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A))
    _, after = push([fold_a, fold_c], held)
    lost = after[C].lines[0].void
    assert lost is not None and lost.reason_code == "merged"
    assert [x.id for x in live(after[A])] == [A1.id, V1_A.id]


def test_a_waiters_take_off_of_a_sent_dish_carries_no_exemption() -> None:
    held = _held(off=void(80))
    flags, _ = push(_carry(held), held)
    assert MISSING in flags[A]


def test_a_copy_sent_apart_is_held() -> None:
    held = _held(sent_at=at(70))
    flags, _ = push(_carry(held), held)
    assert MISSING in flags[A]


def test_a_carry_with_no_mark_on_the_folded_bill_is_held() -> None:
    held = _held()
    flags, _ = push(_carry(held, out=False), held)
    assert MISSING in flags[A]


def test_a_fold_the_server_did_not_hold_proves_nothing() -> None:
    """The fold and the carry in one push: the copy was not a fold copy the server held."""
    held = _held()
    open_c = bill(3, [held[C].lines[0]], [], id=C)
    first = {A: bill(1, [A1], [], id=A), C: open_c}
    flags, _ = push(_carry(held), first)
    assert MISSING in flags[A]


def test_a_bill_folded_into_another_bill_carries_nothing_here() -> None:
    held = _held()
    held[C] = held[C].model_copy(update={"merged_into_order_id": B})
    flags, _ = push(_carry(held), held)
    assert MISSING in flags[A]


def test_a_take_off_of_another_dish_carries_nothing() -> None:
    other = sent(4, 61, item=3).model_copy(update={"void": void(80, authorized_by=MANAGER)})
    held = _held()
    held[C] = held[C].model_copy(update={"lines": [V1.model_copy(update={"void": None}), other]})
    flags, _ = push(_carry(held), held)
    assert MISSING in flags[A]


def test_a_carried_void_accepted_once_stays_accepted() -> None:
    held = _held()
    _, after = push(_carry(held), held)
    flags, again = push([after[A]], {A: after[A], C: after[C]})
    assert MISSING not in flags[A]
    assert [x.id for x in live(again[A])] == [A1.id]


def test_a_take_off_on_a_fold_copy_of_c_carries_on_too() -> None:
    """C's line is itself a fold copy (of a dish rung on another bill): its version is named in
    C's `copy_of`, and A's copy is that version's."""
    origin = uid(9, 6)
    v0 = sent(5, 20, item=2)
    on_c = copy(v0, C, 40).model_copy(update={"void": void(80, authorized_by=MANAGER)})
    on_a = copy(v0, A, FOLD)
    into_c = merged_in(2, 40, origin, [entry(on_c.id, v0.id, v0.id)])
    held = {
        A: bill(1, [A1, on_a], [merged_in(1, FOLD, C, [entry(on_a.id, v0.id, v0.id)])], id=A),
        C: bill(3, [on_c], [into_c, *out_events(3, FOLD, A)], id=C, **gone(3, FOLD, A)),
    }
    a, c = held[A], held[C]
    mark = merged_in(7, CARRY, C, [])
    pushed = [
        a.model_copy(
            update={
                "lines": [carried(x, CARRY) if x.id == on_a.id else x for x in a.lines],
                "events": [*a.events, mark],
            }
        ),
        c.model_copy(
            update={"events": [*c.events, ev(9, "merged_out", CARRY, into_order_id=str(A))]}
        ),
    ]
    flags, after = push(pushed, held)
    assert MISSING not in flags[A]
    assert kitchen_voids([after[A], after[C]])[0] == 1  # C's take-off; A's carry tied to it
