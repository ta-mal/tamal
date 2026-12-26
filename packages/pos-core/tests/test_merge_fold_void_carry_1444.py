"""#1444 (proposed, recommended default): a join carries a person's void to the other copy of
the same dish on the bill that stays.

Bills A, B, C of one table. C's tablet sent C's dish; B's tablet folded C into B (JOIN_C), A's
tablet's tap folded C into A (TAP): each of A and B holds a copy of the dish, with the id made
from the dish and the bill. A manager takes the copy on B off (all of it, or 1 of 3), then B's
tablet joins B into A (JOIN_B): the join writes the manager's void on A's copy too, by the person
joining with nobody's PIN, at the join's instant. The server takes that void as the manager's,
carried (`carried_voids`): no `permission_missing`, no `sync_conflict`; since #1539 the corte
counts the void on B and its carry on A."""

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
    gone,
    live,
    merged_in,
    moved,
    out_events,
    push,
    sent,
    stable,
)
from pos_documents import MANAGER, at, line, payment, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.carried_voids import fold_sources_needed
from tamal_pos_core.shifts import kitchen_voids

JOIN_C, TAP, VOID, JOIN_B = 300, 330, 360, 400
A1, B1 = sent(1, 1, item=0), sent(2, 31, item=1)
OFF = void(VOID, authorized_by=MANAGER)  # a waiter's void with a manager's PIN


def _world(qty: str) -> tuple[dict[UUID, p.Order], p.OrderLine, p.OrderLine, p.OrderLine]:
    """What the server holds before B's tablet pushes its join, and the dish's three lines."""
    c1 = sent(3, 61, qty, item=2)
    c_a, c_b = copy(c1, A, TAP), copy(c1, B, JOIN_C)
    held = {
        A: bill(1, [A1, c_a], [merged_in(1, TAP, C, [entry(c_a.id, c1.id, c1.id)])], id=A),
        B: bill(2, [B1, c_b], [merged_in(2, JOIN_C, C, [entry(c_b.id, c1.id, c1.id)])], id=B),
        C: bill(3, [moved(c1, JOIN_C)], out_events(3, JOIN_C, B), id=C, **gone(3, JOIN_C, B)),
    }
    return held, c1, c_a, c_b


def _join(
    held: dict[UUID, p.Order],
    c_b: p.OrderLine,
    extra_b: list[p.OrderLine],
    extra_a: list[tuple[p.OrderLine, dict[str, Any]]],
) -> tuple[p.Order, p.Order]:
    """B's tablet's join of B into A, with B's lines after the manager's act."""
    b_a = copy(B1, A, JOIN_B)
    joined_b = bill(
        2,
        [moved(B1, JOIN_B), c_b, *extra_b],
        [*held[B].events, *out_events(5, JOIN_B, A)],
        id=B,
        **gone(2, JOIN_B, A),
    )
    entries = [entry(b_a.id, B1.id, B1.id)] + [e for _, e in extra_a]
    joined_a = bill(
        1,
        [*[x for x in held[A].lines], b_a, *[x for x, _ in extra_a]],
        [*held[A].events, merged_in(7, JOIN_B, B, entries)],
        id=A,
    )
    return joined_a, joined_b


def _with_carried(doc: p.Order, line_id: object, t: float = JOIN_B) -> p.Order:
    lines = [carried(x, t) if x.id == line_id else x for x in doc.lines]
    return bill(1, lines, doc.events, id=A)


def test_a_join_that_carries_onto_a_bill_paid_before_it_is_held() -> None:
    """#1539 item 7d (skeptic round 1): the join still carries onto a bill that stays with a
    payment; the server takes it with no PIN only on a check with no payment by the join's
    instant, so a manager looks at a dish leaving a paid check."""
    held, _, c_a, c_b = _world("1")
    paid = [payment(1, 500, t=JOIN_B - 20)]
    held[A] = held[A].model_copy(update={"payments": paid})
    joined_a, joined_b = _join(held, c_b.model_copy(update={"void": OFF}), [], [])
    carried_a = _with_carried(joined_a, c_a.id).model_copy(update={"payments": paid})
    flags, after = push([carried_a, joined_b], held)
    assert SyncFlag.permission_missing in flags[A]
    assert sorted(x.id for x in live(after[A])) == sorted([A1.id, stable("line", B1.id, A)])


def test_a_whole_void_on_b_is_carried_to_as_copy() -> None:
    held, _, c_a, c_b = _world("1")
    joined_a, joined_b = _join(held, c_b.model_copy(update={"void": OFF}), [], [])
    flags, after = push([_with_carried(joined_a, c_a.id), joined_b], held)
    assert flags[A] == []
    assert flags[B] == []
    assert sorted(x.id for x in live(after[A])) == sorted([A1.id, stable("line", B1.id, A)])
    # The manager's take-off on B and the moves of B's own dish and of C's; since #1539 item 8
    # the carried void on A's copy is tied to B's take-off and counted once.
    assert kitchen_voids([after[A], after[B], after[C]])[0] == 3
    assert kitchen_voids([after[A], after[B]])[0] == 2  # C out of sight: all but C's move
    assert kitchen_voids([after[A]])[0] == 1  # B out of sight: A's carry counts on its own
    # Pushed again later, A alone (B out of sight), it stays accepted.
    flags, _ = push([after[A]], after)
    assert flags[A] == []


def test_a_partial_void_on_b_leaves_the_rest_on_a_once() -> None:
    held, c1, c_a, c_b = _world("3")
    rest = line(90, qty="2", t=VOID, item=2).model_copy(update={"sent_at": c_b.sent_at})
    rest_a = copy(rest, A, JOIN_B, replaces_line_id=c_a.id)
    joined_a, joined_b = _join(
        held,
        c_b.model_copy(update={"void": OFF}),
        [moved(rest, JOIN_B)],
        [(rest_a, entry(rest_a.id, c1.id, rest.id))],
    )
    flags, after = push([_with_carried(joined_a, c_a.id), joined_b], held)
    assert flags[A] == []
    assert flags[B] == []
    on_a = [x for x in live(after[A]) if x.menu_item_id == c1.menu_item_id]
    assert [(x.id, str(x.qty)) for x in on_a] == [(rest_a.id, "2")]


def test_a_void_with_no_void_behind_it_on_b_is_held() -> None:
    held, _, c_a, c_b = _world("1")
    joined_a, joined_b = _join(held, moved(c_b, JOIN_B), [], [])
    flags, _ = push([_with_carried(joined_a, c_a.id), joined_b], held)
    assert SyncFlag.permission_missing in flags[A]


def test_a_carried_void_of_a_void_nobody_allowed_is_held() -> None:
    held, _, c_a, c_b = _world("1")
    joined_a, joined_b = _join(held, c_b.model_copy(update={"void": void(VOID)}), [], [])
    flags, _ = push([_with_carried(joined_a, c_a.id), joined_b], held)
    assert SyncFlag.permission_missing in flags[A]


def test_only_the_copy_of_the_voided_version_is_exempt() -> None:
    held, _, _, c_b = _world("1")
    joined_a, joined_b = _join(held, c_b.model_copy(update={"void": OFF}), [], [])
    flags, _ = push([_with_carried(joined_a, A1.id), joined_b], held)  # A's own dish
    assert SyncFlag.permission_missing in flags[A]


def test_a_void_at_another_instant_than_the_join_is_held() -> None:
    held, _, c_a, c_b = _world("1")
    joined_a, joined_b = _join(held, c_b.model_copy(update={"void": OFF}), [], [])
    flags, _ = push([_with_carried(joined_a, c_a.id, JOIN_B + 5), joined_b], held)
    assert SyncFlag.permission_missing in flags[A]


def test_a_copy_the_joiner_never_pulled_reads_the_fold_behind_it() -> None:
    """Skeptic round 4: B's tablet never pulled A's copy of C's dish, which the server holds sent,
    so its join adds that copy taken off and unsent (`copyState`) and names it in the join's
    `copy_of`. The server merges it onto its sent copy, so the push reads C, the fold behind it
    (`fold_sources_needed`, as the API does), and the void is carried."""
    held, c1, c_a, c_b = _world("1")
    joined_a, joined_b = _join(held, c_b.model_copy(update={"void": OFF}), [], [])
    mine = carried(c_a, JOIN_B).model_copy(update={"sent_at": None, "round_id": None})
    lines = [mine if x.id == c_a.id else x for x in joined_a.lines]
    events = [e for e in joined_a.events if e.data.get("from_order_id") != str(C)]  # no TAP
    join = events[-1]
    mine_of = {k: str(v) for k, v in entry(c_a.id, c1.id, c1.id).items()}
    theirs = join.data["copy_of"]
    assert isinstance(theirs, list)
    entries = [*theirs, mine_of]
    events[-1] = join.model_copy(update={"data": {**join.data, "copy_of": entries}})
    pushed = [bill(1, lines, events, id=A), joined_b]
    stored = {o.id: held[o.id] for o in pushed}
    folded = fold_sources_needed(pushed, stored)
    assert folded == [C]
    request = PushRequest(
        device_id=KNOWS.device_id, location_id=KNOWS.location_id, sent_at=at(900),
        orders=as_json(pushed),
    )  # fmt: skip
    sources = {x: held[x] for x in folded}
    done = merge_push(request, StoredDocuments(orders=stored, fold_sources=sources), KNOWS)
    assert {r.id: r.flags for r in done.results}[A] == []
