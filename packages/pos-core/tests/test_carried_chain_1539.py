"""#1539 item 3 (proposed, recommended default): a join that carries a carried void.

A manager takes C's sent dish off with her PIN while two tablets, which still saw it live, fold C
into A and into B (bills of one table): the server holds C merged into A, and each of A and B
holds a copy of the dish. The tablet that rang the dish carries the take-off on to A's copy
(#1447). B's copy stays charged until A and B are joined: the join of A into B carries A's
carried void (nobody's PIN on it) onto B's copy. The server takes that void as the take-off at
its origin, C's, when it held A's carry, B's copy is a fold copy it held of C's dish, and C's
take-off would itself be allowed on B's copy; anything short of that is held
`permission_missing`, as before."""

from dataclasses import replace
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
from pos_documents import MANAGER, line, uid, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.carried_voids import fold_sources_needed

FOLD, FOLD_B, CARRY, JOIN = 200, 210, 500, 600
MISSING = SyncFlag.permission_missing
OTHER = replace(KNOWS, device_id=uid(2, 99))  # a tablet that did not ring the dish
D = uid(9, 4)
A1 = line(1, price=12000, t=1, item=0)
B1 = line(2, price=9000, t=31, item=1)
V1 = sent(3, 61, item=2)
V1_A, V1_B = copy(V1, A, FOLD), copy(V1, B, FOLD_B)
A1_B = copy(A1, B, JOIN)


def _folded(off: p.LineVoid | None = None) -> dict[UUID, p.Order]:
    """C taken off (by default by a manager's PIN, at :80) and folded into A and into B."""
    taken = V1.model_copy(update={"void": off or void(80, authorized_by=MANAGER)})
    return {
        A: bill(1, [A1, V1_A], [merged_in(1, FOLD, C, [entry(V1_A.id, V1.id, V1.id)])], id=A),
        B: bill(2, [B1, V1_B], [merged_in(2, FOLD_B, C, [entry(V1_B.id, V1.id, V1.id)])], id=B),
        C: bill(3, [taken], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A)),
    }


def _carry(held: dict[UUID, p.Order]) -> list[p.Order]:
    """The ringing tablet carries C's take-off onto A's copy (#1447): a pair of marks at CARRY."""
    a, c = held[A], held[C]
    mark = merged_in(7, CARRY, C, []).model_copy(
        update={"data": {"from_order_id": str(C), "line_count": 0, "carried_take_offs": 1}}
    )
    return [
        a.model_copy(
            update={
                "lines": [carried(x, CARRY) if x.id == V1_A.id else x for x in a.lines],
                "events": [*a.events, mark],
            }
        ),
        c.model_copy(
            update={"events": [*c.events, ev(9, "merged_out", CARRY, into_order_id=str(A))]}
        ),
    ]


def _join(a: p.Order, b: p.Order) -> list[p.Order]:
    """A's tablet joins A into B: A's live dish moves, its carried copy stays off on A and its
    void goes onto B's copy (`foldCopies.ts` `withCarriedVoids`), by the person joining."""
    lines_a = [moved(x, JOIN) if x.id == A1.id else x for x in a.lines]
    joined_a = bill(1, lines_a, [*a.events, *out_events(20, JOIN, B)], id=A, **gone(1, JOIN, B))
    lines_b = [carried(y, JOIN) if y.id == V1_B.id else y for y in b.lines]
    joined_b = bill(
        2,
        [*lines_b, A1_B],
        [*b.events, merged_in(22, JOIN, A, [entry(A1_B.id, A1.id, A1.id)])],
        id=B,
    )
    return [joined_a, joined_b]


def _carried_world(off: p.LineVoid | None = None) -> dict[UUID, p.Order]:
    held = _folded(off)
    flags, after = push(_carry(held), held)
    assert (MISSING in flags[A]) is (off is not None)  # the carry onto A, as since #1447
    return after


def test_a_join_that_carries_an_accepted_carry_takes_it_as_the_origins_take_off() -> None:
    held = _carried_world()
    joined = _join(held[A], held[B])
    flags, after = push(joined, held)
    assert MISSING not in flags[B]
    assert sorted(x.id for x in live(after[B])) == sorted([B1.id, A1_B.id])
    # The push reads the bill behind B's fold copy (C) when it names only A and B.
    assert C in fold_sources_needed([joined[1]], {A: held[A], B: held[B]})
    # Pushed again later, B alone, it stays accepted.
    flags, _ = push([after[B]], after)
    assert MISSING not in flags[B]


def test_a_carry_of_a_waiters_take_off_with_no_pin_stays_held() -> None:
    held = _carried_world(off=void(80))
    flags, _ = push(_join(held[A], held[B]), held)
    assert MISSING in flags[B]


def test_a_void_on_a_with_no_take_off_at_its_origin_stays_held() -> None:
    """C's dish was moved by the fold, never taken off: a void someone wrote on A's copy at a
    `merged_in` instant carries no take-off, and B's copy stays for a manager."""
    held = _folded()
    held[C] = held[C].model_copy(update={"lines": [moved(V1, FOLD)]})
    _, held = push(_carry(held), held)
    flags, _ = push(_join(held[A], held[B]), held)
    assert MISSING in flags[B]


def test_a_carry_and_its_join_in_one_push_end_the_same() -> None:
    """A's carry reaches the server in the push that joins A into B (an outbox sent late): this
    push proves A's carry (the joiner's PIN session), and B ends as when they came apart."""
    held = _folded()
    carry_a, carry_c = _carry(held)
    flags, after = push([*_join(carry_a, held[B]), carry_c], held)
    assert MISSING not in flags[B]
    assert sorted(x.id for x in live(after[B])) == sorted([B1.id, A1_B.id])


def test_a_carry_and_its_join_in_one_push_from_another_tablet_stay_held() -> None:
    """Review round 1: a carry new with the push needs the tablet that rang the dish (#1447)."""
    held = _folded()
    carry_a, carry_c = _carry(held)
    flags, _ = push([*_join(carry_a, held[B]), carry_c], held, OTHER)
    assert MISSING in flags[B]


def test_a_carry_as_own_rules_refuse_carries_nothing_in_one_push_or_two() -> None:
    """Skeptic round 2: the server holds C merged into B, not A, so #1447 does not take the
    ringing tablet's carry onto A; joining A into B, in the same push or the next, leaves B
    held."""
    held = _folded()
    held[C] = held[C].model_copy(update={"merged_into_order_id": B})
    carry_a, carry_c = _carry(held)
    flags, _ = push([*_join(carry_a, held[B]), carry_c], held)
    assert MISSING in flags[A]
    assert MISSING in flags[B]
    _, apart = push([carry_a, carry_c], held)
    flags, _ = push(_join(apart[A], apart[B]), apart)
    assert MISSING in flags[B]


def test_a_carry_at_a_mark_from_a_made_up_bill_carries_nothing_in_one_push() -> None:
    """Security round 2: the ringing tablet's carry on A at a `merged_in` from a bill D that
    never existed, in one push with the join."""
    held = _folded()
    a = held[A]
    carry_a = a.model_copy(
        update={
            "lines": [carried(x, CARRY) if x.id == V1_A.id else x for x in a.lines],
            "events": [*a.events, merged_in(7, CARRY, D, [])],
        }
    )
    flags, _ = push(_join(carry_a, held[B]), held)
    assert MISSING in flags[B]


def test_a_carry_the_server_held_for_a_manager_carries_nothing() -> None:
    """Security round 1: a carry pushed by a tablet that did not ring the dish is held on A;
    joining A into B from the ringing tablet does not clear B's copy with it."""
    held = _folded()
    _, held = push(_carry(held), held, OTHER)
    assert MISSING in held[A].flags
    flags, _ = push(_join(held[A], held[B]), held)
    assert MISSING in flags[B]


def test_a_bill_a_tablet_made_up_backs_nothing() -> None:
    """Skeptic round 1: a new bill D with a line of the copy's id, its own `copy_of` and a void
    at its own mark, joined into A (the bill C is merged into) from a tablet that did not ring
    the dish."""
    held = _folded()
    d1 = carried(copy(V1, D, JOIN - 50), JOIN - 50)
    forged = bill(
        4,
        [d1],
        [merged_in(30, JOIN - 50, C, [entry(d1.id, V1.id, V1.id)]), *out_events(32, JOIN, A)],
        id=D,
        **gone(4, JOIN, A),
    )
    a = held[A]
    joined_a = a.model_copy(
        update={
            "lines": [carried(x, JOIN) if x.id == V1_A.id else x for x in a.lines],
            "events": [*a.events, merged_in(40, JOIN, D, [])],
        }
    )
    flags, _ = push([joined_a, forged], held, OTHER)
    assert MISSING in flags[A]


def test_an_origin_take_off_stamped_after_the_carry_carries_nothing() -> None:
    """C's take-off stamped more than the clock tolerance after A's carry backs no carry."""
    held = _folded(off=void(CARRY + 400, authorized_by=MANAGER))
    carry_a, carry_c = _carry(held)
    flags, _ = push([*_join(carry_a, held[B]), carry_c], held)
    assert MISSING in flags[B]


def test_a_copy_on_b_sent_apart_stays_held() -> None:
    held = _carried_world()
    held[B] = held[B].model_copy(
        update={
            "lines": [
                x.model_copy(update={"sent_at": V1.created_at}) if x.id == V1_B.id else x
                for x in held[B].lines
            ]
        }
    )
    flags, _ = push(_join(held[A], held[B]), held)
    assert MISSING in flags[B]
