"""#1444, review round 2: a tablet writes line ids and `copy_of`, so a copy's id proves nothing
alone. A carried void is exempt from `pos.void` only when its line is a fold copy the server held
on the bill that stays before the push: named in the `copy_of` of a `merged_in` event it held
there, from a bill it holds merged into that bill or into the one joining it, which holds that
version of the dish. The bill joining is read on its table as the server held it. A manager's
take-off stamped a little after the join by a fast clock still counts as before it."""

from typing import Any
from uuid import UUID

import pytest
from fold_world_docs import (
    A,
    B,
    C,
    bill,
    carried,
    copy,
    entry,
    gone,
    merged_in,
    out_events,
    push,
    sent,
    stable,
)
from pos_documents import MANAGER, OTHER_TABLE, at, line, uid, void
from test_merge_fold_void_carry_1444 import JOIN_B, TAP, _join, _with_carried, _world

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shifts import kitchen_voids

S, T = uid(9, 7), 400
A1 = sent(1, 1, item=0)
SODA = sent(2, 31, item=1)
OFF = SODA.model_copy(update={"void": void(100, authorized_by=MANAGER)})  # a manager's take-off
MISSING = SyncFlag.permission_missing


def _joined(
    held: dict[UUID, p.Order], x: p.OrderLine, s_lines: list[p.OrderLine], by: UUID | None = None
) -> list[p.Order]:
    """S joined into A at T, A's line `x` taken off there by the person joining, nobody's PIN."""
    after_s = bill(2, s_lines, [*held[S].events, *out_events(5, T, A)], id=S, **gone(2, T, A))
    off, join = carried(x, T), merged_in(7, T, S, [])
    if by is not None:
        assert off.void is not None
        off = off.model_copy(update={"void": off.void.model_copy(update={"by": by})})
        join = join.model_copy(update={"by": by})
    lines = [off if y.id == x.id else y for y in held[A].lines]
    return [bill(1, lines, [*held[A].events, join], id=A), after_s]


def _rung_as_copy(**a: Any) -> tuple[dict[UUID, p.Order], p.OrderLine]:
    """A waiter rings on A a soda like the one a manager took off on S, with the id a fold would
    give S's soda on A, and sends it; nothing was folded."""
    x = sent(5, 200, item=1).model_copy(update={"id": stable("line", SODA.id, A)})
    held = {A: bill(1, [A1, x], [], id=A).model_copy(update=a), S: bill(2, [OFF], [], id=S)}
    return held, x


def test_a_line_rung_with_a_copy_id_no_fold_the_server_held_named_is_held() -> None:
    held, x = _rung_as_copy()
    flags, after = push(_joined(held, x, [OFF]), held)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A], after[S]])[0] == 2  # S's soda and A's
    flags, _ = push([after[A]], after)
    assert MISSING in flags[A]


def test_a_manager_joining_does_not_hide_his_own_take_off_from_the_corte() -> None:
    held, x = _rung_as_copy()
    _, after = push(_joined(held, x, [OFF], by=MANAGER), held)
    assert kitchen_voids([after[A], after[S]])[0] == 2


def test_a_copy_of_from_a_bill_the_server_holds_unmerged_is_held() -> None:
    """A's tablet wrote, before the take-off, a `merged_in` from C naming the rung soda as the
    copy of S's soda; C holds a soda with that line's id but was never merged."""
    held, x = _rung_as_copy()
    fake = merged_in(1, 150, C, [entry(x.id, SODA.id, SODA.id)])
    held[A] = held[A].model_copy(update={"events": [fake]})
    held[C] = bill(3, [SODA], [], id=C)
    flags, after = push(_joined(held, x, [OFF]), held)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A], after[S], after[C]])[0] == 2


def test_an_invented_version_backs_nothing_even_after_a_real_fold() -> None:
    """S holds a soda L made to look like the copy of a version V nobody rang (its id V's on S,
    a `copy_of` of S says so); A holds the soda X with V's id on A, named by a real fold of C
    into A whose C never held V. A manager takes L off; S joins A."""
    v = uid(2, 777)
    soda_l = sent(3, 50, item=1).model_copy(update={"id": stable("line", v, S)})
    l_off = soda_l.model_copy(update={"void": void(100, authorized_by=MANAGER)})
    forged_s = merged_in(9, 40, uid(9, 8), [entry(soda_l.id, v, v)])
    x = sent(5, 200, item=1).model_copy(update={"id": stable("line", v, A)})
    steak = sent(6, 61, item=5)
    real = merged_in(1, 150, C, [entry(x.id, v, v), entry(stable("line", steak.id, A), steak.id,
                                                          steak.id)])  # fmt: skip
    held = {
        A: bill(1, [A1, x, copy(steak, A, 150)], [real], id=A),
        S: bill(2, [l_off], [forged_s], id=S),
        C: bill(3, [steak], out_events(3, 150, A), id=C, **gone(3, 150, A)),
    }
    flags, after = push(_joined(held, x, [l_off]), held)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A], after[S]])[0] == 2


def test_a_bill_moved_to_the_table_in_the_push_that_joins_it_is_held() -> None:
    """The fold world, but B was held on another table: the push that joins it moves it to A's."""
    held, _, c_a, c_b = _world("1")
    held[B] = held[B].model_copy(update={"table_id": OTHER_TABLE})
    c_b_off = c_b.model_copy(update={"void": void(360, authorized_by=MANAGER)})
    joined_a, joined_b = _join(held, c_b_off, [], [])
    moved_b = joined_b.model_copy(update={"changed_at": p.OrderChangedAt(table=at(JOIN_B - 10))})
    flags, after = push([_with_carried(joined_a, c_a.id), moved_b], held)
    assert after[B].table_id == joined_a.table_id
    assert MISSING in flags[A]


def _fast_clock(off_at: float) -> tuple[dict[UUID, list[SyncFlag]], dict[UUID, p.Order]]:
    """The fold world, the manager's take-off on B stamped `off_at` by a fast clock, held before
    B's tablet's join at JOIN_B."""
    held, _, c_a, c_b = _world("1")
    c_b_off = c_b.model_copy(update={"void": void(off_at, authorized_by=MANAGER)})
    held[B] = held[B].model_copy(update={"lines": [held[B].lines[0], c_b_off]})
    joined_a, joined_b = _join(held, c_b_off, [], [])
    return push([_with_carried(joined_a, c_a.id), joined_b], held)


def test_a_take_off_stamped_just_after_the_join_by_a_fast_clock_is_carried() -> None:
    flags, after = _fast_clock(JOIN_B + 10)
    assert flags[A] == []
    # B's take-off and the moves of B's own dish and of C's; A's carried void is tied to B's
    # take-off (up to the clock tolerance after the join) and counted once (#1539 item 8)
    assert kitchen_voids([after[A], after[B], after[C]])[0] == 3


def test_a_take_off_stamped_past_the_clock_tolerance_after_the_join_is_carried_when_held() -> None:
    """#1539 item 7 (proposed, recommended default): the server held the take-off before the
    join's push, so it came first whatever its stamp: carried, nothing held. The corte reads facts
    only and ties a carry up to the tolerance: both voids count (more, never fewer)."""
    flags, after = _fast_clock(JOIN_B + 301)
    assert MISSING not in flags[A]
    assert kitchen_voids([after[A], after[B], after[C]])[0] == 4


@pytest.mark.parametrize("b_sent", [None, 320], ids=["unsent-on-B", "sent-apart-on-B"])
def test_a_take_off_of_a_copy_not_sent_with_the_other_is_held_and_counted(
    b_sent: float | None,
) -> None:
    """C's dish unsent when folded into B and into A; A's tablet then sent A's copy, and B's
    tablet B's copy apart or not at all. A manager takes B's copy off; B joins A. Two kitchen
    tickets, or one on A alone, are not the dish taken off on B (round 3 review: the copy and
    the dish taken off must be sent at one instant): A is held for a manager, and the corte
    counts A's void."""
    c1 = line(3, t=61, item=2)
    c_a = copy(c1, A, TAP, sent_at=at(TAP + 5))
    c_b = copy(c1, B, 300, sent_at=None if b_sent is None else at(b_sent))
    held = {
        A: bill(1, [A1, c_a], [merged_in(1, TAP, C, [entry(c_a.id, c1.id, c1.id)])], id=A),
        B: bill(2, [c_b], [merged_in(2, 300, C, [entry(c_b.id, c1.id, c1.id)])], id=B),
        C: bill(3, [carried(c1, 300, "merged")], out_events(3, 300, B), id=C, **gone(3, 300, B)),
    }
    c_b_off = c_b.model_copy(update={"void": void(360, authorized_by=MANAGER)})
    joined_b = bill(2, [c_b_off], [*held[B].events, *out_events(5, JOIN_B, A)], id=B,
                    **gone(2, JOIN_B, A))  # fmt: skip
    joined_a = bill(1, [A1, carried(c_a, JOIN_B)], [*held[A].events, merged_in(7, JOIN_B, B, [])],
                    id=A)  # fmt: skip
    flags, after = push([joined_a, joined_b], held)
    assert MISSING in flags[A]
    # A's void, and B's when B's copy was sent too
    assert kitchen_voids([after[A], after[B], after[C]])[0] == (1 if b_sent is None else 2)
