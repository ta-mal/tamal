"""#1565 (proposed, recommended default): the corte's carry tie counts a chained carry once, reads
versions only from copy ids made from them, and costs no more for forged decoys.

1. #1539 item 3 (#1588): a manager takes C's dish off while two tablets fold C into A and into B;
   the ringing tablet carries the take-off onto A's copy, and the join of A into B carries that
   carried void onto B's copy. One dish was taken off, but the corte tied a carry only to a
   take-off, never to a carry, so B's carry counted as a void of its own. Now a carry the corte
   tied to a take-off backs one carry of its own (a carry of a carry); a carry tied to a carry
   backs none, so a chain hides no more than the server accepts with no PIN (one join on).
2. A copy id counts as a version's copy only when it is made from that version and its bill
   (`copy_of.stable_id`), on the carry's bill and on the take-off's, as `copy_of.versions_of`.
3. Take-offs are looked up by what a carry shares with them and the version it carries, so a
   forged bill full of decoy take-offs with one key costs a carry nothing to read."""

import itertools
from collections.abc import Callable
from typing import Any
from uuid import UUID

import pytest
from fold_world_docs import B, C, bill, carried, copy, entry, gone, merged_in, out_events, push
from pos_documents import MANAGER, at, uid, void
from test_carried_chain_1539 import JOIN, V1, V1_A, V1_B, _carried_world, _join
from test_carried_take_off_counted_1539 import CARRY, FOLD, _carry, _folded
from test_merge_fold_void_carry_1444 import OFF as JOIN_OFF
from test_merge_fold_void_carry_1444 import _join as join_into_a
from test_merge_fold_void_carry_1444 import _with_carried as with_carried
from test_merge_fold_void_carry_1444 import _world as join_world

from tamal_contracts import pos as p
from tamal_pos_core import corte_voids
from tamal_pos_core.corte_voids import carried_once
from tamal_pos_core.shifts import kitchen_voids

A = uid(9, 1)
D = uid(9, 4)
FOLD_D, JOIN_D = 220, 700


def _chained() -> dict[UUID, p.Order]:
    """C taken off with a manager's PIN, folded into A and B; the carry onto A, then A joined
    into B carrying A's carried void onto B's copy (`test_carried_chain_1539.py`)."""
    held = _carried_world()
    _, after = push(_join(held[A], held[B]), held)
    return after


def test_a_carry_of_a_carry_counts_once_with_its_take_off_in_any_order() -> None:
    after = _chained()
    docs = [after[A], after[B], after[C]]
    for each in itertools.permutations(docs):
        assert kitchen_voids(list(each)) == (1, V1.price)
    assert carried_once(docs) == {(A, V1_A.id), (B, V1_B.id)}


def test_a_take_off_of_another_bill_under_a_tied_carrys_id_still_counts() -> None:
    """#1565 security round 1: the corte leaves a carry out by its bill and line, so a take-off
    on another bill that reuses the id of a carry the corte tied still counts there."""
    after = _chained()
    docs = [after[A], after[B], after[C]]
    reused = V1.model_copy(update={"id": V1_A.id, "void": void(900, authorized_by=MANAGER)})
    d = bill(4, [reused], [], id=D)
    assert kitchen_voids([*docs, d]) == (2, 2 * V1.price)


def test_a_carry_of_a_carry_whose_carry_is_not_read_counts() -> None:
    """A missing from what the corte reads: B's carry ties to nothing, both C's and B's count."""
    after = _chained()
    assert kitchen_voids([after[B], after[C]]) == (2, 2 * V1.price)


def test_a_carry_of_a_carry_stamped_before_its_carry_counts() -> None:
    """B's carry is taken before A's carry by its instant (a slow clock): A's carry backs nothing
    yet, so B's counts; a void counted twice beats a cooked dish hidden."""
    after = _chained()
    early = CARRY - 10
    join_marks = {p.OrderEventKind.merged_in, p.OrderEventKind.merged_out}

    def earlier(e: p.OrderEvent) -> p.OrderEvent:
        moves = e.kind in join_marks and e.at == at(JOIN)
        return e.model_copy(update={"at": at(early)}) if moves else e

    b_lines = [carried(x, early) if x.id == V1_B.id else x for x in after[B].lines]
    b = after[B].model_copy(
        update={"lines": b_lines, "events": [earlier(e) for e in after[B].events]}
    )
    a = after[A].model_copy(update={"events": [earlier(e) for e in after[A].events]})
    assert kitchen_voids([a, b, after[C]]) == (2, 2 * V1.price)


def test_a_carry_of_a_carry_of_a_carry_counts() -> None:
    """A third tablet folded C into D; B, joined into D, carries B's carry onto D's copy. The
    server takes no carry through two joins with no PIN, and the corte ties none: C's take-off
    and D's carry count."""
    after = _chained()
    v1_d = copy(V1, D, FOLD_D)
    b = bill(
        2,
        after[B].lines,
        [*after[B].events, *out_events(30, JOIN_D, D)],
        id=B,
        **gone(2, JOIN_D, D),
    )
    d = bill(
        4,
        [carried(v1_d, JOIN_D)],
        [
            merged_in(40, FOLD_D, C, [entry(v1_d.id, V1.id, V1.id)]),
            merged_in(42, JOIN_D, B, []),
        ],
        id=D,
    )
    assert kitchen_voids([after[A], b, after[C], d]) == (2, 2 * V1.price)


def _honest_raced() -> dict[UUID, p.Order]:
    held = _folded()
    _, after = push(_carry(held), held)
    return after


def _renamed(doc: p.Order, old: UUID, new: UUID) -> p.Order:
    """`doc` with line `old` and the `copy_of` entries naming it as a copy renamed to `new`."""

    def event_as(e: p.OrderEvent) -> p.OrderEvent:
        entries: Any = e.data.get("copy_of")
        if not isinstance(entries, list):
            return e
        named = [{**x, "copy": str(new)} if x.get("copy") == str(old) else x for x in entries]
        return e.model_copy(update={"data": {**e.data, "copy_of": named}})

    lines = [x.model_copy(update={"id": new}) if x.id == old else x for x in doc.lines]
    return doc.model_copy(update={"lines": lines, "events": [event_as(e) for e in doc.events]})


def test_a_carry_whose_id_is_not_made_from_its_version_counts() -> None:
    after = _honest_raced()
    forged = _renamed(after[A], V1_A.id, uid(2, 55))
    assert kitchen_voids([forged, after[C]]) == (2, 2 * V1.price)


def test_a_take_off_whose_id_is_not_made_from_its_version_backs_nothing() -> None:
    """#1444: B's copy, taken off by a manager, carried onto A's copy by the join. B's line
    renamed (its `copy_of` entry too) is no copy of the version: the carry counts."""
    held, _, c_a, c_b = join_world("1")
    joined_a, joined_b = join_into_a(held, c_b.model_copy(update={"void": JOIN_OFF}), [], [])
    _, after = push([with_carried(joined_a, c_a.id), joined_b], held)
    honest = kitchen_voids([after[A], after[B], after[C]])[0]
    assert carried_once([after[A], after[B], after[C]]) == {(A, c_a.id)}
    forged = _renamed(after[B], c_b.id, uid(2, 56))
    assert carried_once([after[A], forged, after[C]]) == set()
    assert kitchen_voids([after[A], forged, after[C]])[0] == honest + 1


N = 60


@pytest.fixture
def backs(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """How many take-offs `carried_once` weighs against a carry, summed over every call."""
    count = [0]
    real: Callable[..., bool] = corte_voids._Corte.backs

    def counting(self: Any, *args: Any) -> bool:
        count[0] += 1
        return real(self, *args)

    monkeypatch.setattr(corte_voids._Corte, "backs", counting)
    return count


def test_forged_decoys_with_one_key_cost_a_carry_nothing(backs: list[int]) -> None:
    """C holds N decoys of the dish taken off before the real take-off, each its own version;
    A holds N carries of other versions at the carry's mark. Each carry reads only the take-offs
    of its own version, so the work grows with the carries, never with carries times decoys."""
    after = _honest_raced()
    decoys = [
        V1.model_copy(update={"id": uid(5, i), "void": void(70, authorized_by=MANAGER)})
        for i in range(N)
    ]
    c = after[C].model_copy(update={"lines": [*after[C].lines, *decoys]})
    versions = [uid(6, i) for i in range(N)]
    carries = [carried(copy(V1, A, FOLD, version=w), CARRY) for w in versions]
    named = merged_in(
        60, FOLD, C, [entry(x.id, w, w) for x, w in zip(carries, versions, strict=True)]
    )
    a = after[A].model_copy(
        update={"lines": [*after[A].lines, *carries], "events": [*after[A].events, named]}
    )
    assert carried_once([a, c]) == {(A, V1_A.id)}
    assert backs[0] <= 2 * (N + 1)
