"""#1444, review round 3: the carried-void check and the corte read each bill's `copy_of` once,
and look copies up by id, so their work grows with the lines and entries of the bills, never
with their product. Counted, not timed: the `copy_of` entries parsed stay within a small multiple
of the entries the bills hold.

C's tablet sent N dishes; B's tablet folded C into B, A's tap folded C into A; a manager takes
every copy on B off, then B joins A and carries each take-off onto A's copy."""

from collections.abc import Iterable
from uuid import UUID

import pytest
from fold_world_docs import A, B, C, bill, carried, copy, entry, gone, merged_in, moved, push, sent
from fold_world_docs import out_events as outs
from pos_documents import MANAGER, void

from tamal_contracts import pos as p
from tamal_contracts.pos import OrderEvent, OrderEventKind, SyncFlag
from tamal_pos_core import copy_of
from tamal_pos_core.shifts import kitchen_voids

N = 30
JOIN_C, TAP, VOID, JOIN_B = 300, 330, 360, 400
A1, B1 = sent(1, 1, item=0), sent(2, 31, item=1)


def _named(event: OrderEvent) -> int:
    entries = event.data.get("copy_of")
    return (
        len(entries) if event.kind is OrderEventKind.merged_in and isinstance(entries, list) else 0
    )


def _entries(docs: Iterable[p.Order]) -> int:
    return sum(_named(e) for doc in docs for e in doc.events)


@pytest.fixture
def parsed(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The `copy_of` entries `copy_of.copies_in` parses, summed over every call."""
    count = [0]
    real = copy_of.copies_in

    def counting(events: Iterable[OrderEvent], *args: object, **kwargs: object) -> object:
        listed = list(events)
        count[0] += sum(_named(e) for e in listed)
        return real(listed, *args, **kwargs)  # type: ignore[arg-type]

    # #1565 review round 1: the corte reads `copy_of` through `copy_of.canonical_copies`, which
    # calls `copy_of.copies_in`, so one patch counts every parse.
    monkeypatch.setattr(copy_of, "copies_in", counting)
    return count


def _world() -> tuple[dict[UUID, p.Order], list[p.Order]]:
    dishes = [sent(100 + i, 61, item=2) for i in range(N)]
    on_a = [copy(c, A, TAP) for c in dishes]
    on_b = [copy(c, B, JOIN_C) for c in dishes]
    off_b = [x.model_copy(update={"void": void(VOID, authorized_by=MANAGER)}) for x in on_b]

    def made(copies: list[p.OrderLine]) -> list[dict[str, object]]:
        return [entry(x.id, c.id, c.id) for x, c in zip(copies, dishes, strict=True)]

    moves = [moved(c, JOIN_C) for c in dishes]
    held = {
        A: bill(1, [A1, *on_a], [merged_in(1, TAP, C, made(on_a))], id=A),
        B: bill(2, [B1, *off_b], [merged_in(2, JOIN_C, C, made(on_b))], id=B),
        C: bill(3, moves, outs(3, JOIN_C, B), id=C, **gone(3, JOIN_C, B)),
    }
    b_a = copy(B1, A, JOIN_B)
    joined_b = bill(
        2,
        [moved(B1, JOIN_B), *off_b],
        [*held[B].events, *outs(5, JOIN_B, A)],
        id=B,
        **gone(2, JOIN_B, A),
    )
    joined_a = bill(
        1,
        [A1, *(carried(x, JOIN_B) for x in on_a), b_a],
        [*held[A].events, merged_in(7, JOIN_B, B, [entry(b_a.id, B1.id, B1.id)])],
        id=A,
    )
    return held, [joined_a, joined_b]


def test_a_join_carrying_many_take_offs_parses_each_copy_of_a_few_times(
    parsed: list[int],
) -> None:
    held, joined = _world()
    flags, _ = push(joined, held)
    assert SyncFlag.permission_missing not in flags[A]
    # every bill the merge reads, before and after the push
    assert parsed[0] <= 20 * (_entries(held.values()) + _entries(joined))


def test_the_corte_of_many_carried_take_offs_reads_each_copy_of_a_few_times(
    parsed: list[int],
) -> None:
    """#1539 item 8: the corte ties each of A's N carried voids to its take-off on B (by the
    version each copy carries, though every dish is the same), reading each bill's `copy_of`
    once."""
    held, joined = _world()
    _, after = push(joined, held)
    bills = list(after.values())
    parsed[0] = 0
    count, _ = kitchen_voids(bills)
    assert count == kitchen_voids([after[B], after[C]])[0]
    assert parsed[0] <= 3 * _entries(bills)
    # With B out of what the corte reads, A's carries count on A's own.
    assert kitchen_voids([after[A]])[0] == N
