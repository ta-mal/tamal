"""#1539 item 1 (proposed, recommended default): a join's carry that reached the server before
the sent copy it carries onto.

Bills A, B, C of one table. B's tablet folded C into B (JOIN_C); A's tablet's tap folded C into A
too (TAP), offline. A manager takes B's copy off (VOID) and B's tablet, which never saw A's copy,
joins B into A (JOIN_B): its copy of the dish on A has the id A's tablet gave its own copy, and
goes taken off and unsent (no kitchen void, no PIN). A's tablet then pushes its fold, without B:
the copy on A becomes sent, under the void the join carried. Before #1539 item 1 the server could
not tie that void to the manager's take-off and held A `permission_missing`; now it does, as when
the fold reaches the server first (`late_copies.sent_late`). Anything it cannot tie still holds A.
"""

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
)
from pos_documents import MANAGER, WAITER, at, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.carried_voids import fold_sources_needed
from tamal_pos_core.shifts import kitchen_voids

JOIN_C, TAP, VOID, JOIN_B = 300, 330, 360, 400
A1, B1 = sent(1, 1, item=0), sent(2, 31, item=1)
C1 = sent(3, 61, item=2)
C_A, C_B = copy(C1, A, TAP), copy(C1, B, JOIN_C)


def _held() -> dict[UUID, p.Order]:
    """The server before B's join: A without its tablet's fold, B holding C's copy."""
    return {
        A: bill(1, [A1], [], id=A),
        B: bill(2, [B1, C_B], [merged_in(2, JOIN_C, C, [entry(C_B.id, C1.id, C1.id)])], id=B),
        C: bill(3, [moved(C1, JOIN_C)], out_events(3, JOIN_C, B), id=C, **gone(3, JOIN_C, B)),
    }


def _b_join(off: p.LineVoid) -> tuple[p.Order, p.Order]:
    """B's tablet: B's copy taken off (`off`), then B joined into A, A's copy off and unsent."""
    b_a = copy(B1, A, JOIN_B)
    joined_b = bill(
        2,
        [moved(B1, JOIN_B), C_B.model_copy(update={"void": off})],
        [*_held()[B].events, *out_events(5, JOIN_B, A)],
        id=B,
        **gone(2, JOIN_B, A),
    )
    gone_copy = carried(C_A.model_copy(update={"created_at": at(JOIN_B), "sent_at": None}), JOIN_B)
    entries = [entry(b_a.id, B1.id, B1.id), entry(C_A.id, C1.id, C1.id)]
    joined_a = bill(1, [A1, b_a, gone_copy], [merged_in(7, JOIN_B, B, entries)], id=A)
    return joined_a, joined_b


def _a_fold(source: UUID = C, **copy_more: Any) -> tuple[p.Order, p.Order]:
    """A's tablet: its tap's fold of C into A, its copy sent and live (A's tablet never saw B's
    join), pushed with C as it saw it, without B."""
    c_a = C_A.model_copy(update=copy_more)
    folded_a = bill(1, [A1, c_a], [merged_in(9, TAP, source, [entry(c_a.id, C1.id, C1.id)])], id=A)
    folded_c = bill(3, [moved(C1, TAP)], out_events(10, TAP, A), id=C, **gone(3, TAP, A))
    return folded_a, folded_c


def test_a_carry_stored_before_its_copy_was_sent_is_tied_to_the_take_off() -> None:
    joined_a, joined_b = _b_join(void(VOID, authorized_by=MANAGER))
    flags, held = push([joined_a, joined_b], _held())
    assert flags[A] == []  # an unsent copy taken off needs no PIN
    folded_a, folded_c = _a_fold()
    flags, after = push([folded_a, folded_c], held)
    assert SyncFlag.permission_missing not in flags[A]
    assert [x.id for x in live(after[A])] == [A1.id, joined_a.lines[1].id]
    # the take-off on B and the moves of B's own dish and of C's (as for #1444); A's carry is
    # tied to B's take-off and counted once
    assert kitchen_voids([after[A], after[B], after[C]])[0] == 3
    # pushed again later, A alone, it stays accepted
    flags, _ = push([after[A]], after)
    assert flags[A] == []


def test_either_order_of_arrival_ends_the_same() -> None:
    joined = _b_join(void(VOID, authorized_by=MANAGER))
    folded = _a_fold()
    flags_1, first = push(list(folded), _held())
    flags_1, first = push(list(joined), first)
    flags_2, second = push(list(joined), _held())
    flags_2, second = push(list(folded), second)
    assert SyncFlag.permission_missing not in flags_1[A]
    assert SyncFlag.permission_missing not in flags_2[A]
    assert [x.id for x in live(first[A])] == [x.id for x in live(second[A])]
    corte = [kitchen_voids([docs[A], docs[B], docs[C]]) for docs in (first, second)]
    assert corte[0] == corte[1]


def test_a_carry_of_a_waiters_own_take_off_stays_held() -> None:
    """The take-off on B had no manager's PIN: carried or not, the sent copy's void needs
    `pos.void`, so A is held for a manager."""
    joined_a, joined_b = _b_join(void(VOID, by=WAITER))
    _, held = push([joined_a, joined_b], _held())
    flags, _ = push(list(_a_fold()), held)
    assert SyncFlag.permission_missing in flags[A]


def test_a_take_off_on_a_bill_whose_acts_were_not_proven_stays_held() -> None:
    """B is held `identity_unverified`: its take-off may not be the manager's, so it backs no
    carry and A is held for a manager."""
    joined_a, joined_b = _b_join(void(VOID, authorized_by=MANAGER))
    _, held = push([joined_a, joined_b], _held())
    held[B] = held[B].model_copy(update={"flags": [SyncFlag.identity_unverified]})
    flags, _ = push(list(_a_fold()), held)
    assert SyncFlag.permission_missing in flags[A]


def test_a_copy_sent_apart_from_its_dish_stays_held() -> None:
    """A's copy sent at another instant than C's dish was cooked apart: held for a manager."""
    joined_a, joined_b = _b_join(void(VOID, authorized_by=MANAGER))
    _, held = push([joined_a, joined_b], _held())
    flags, _ = push(list(_a_fold(sent_at=at(TAP))), held)
    assert SyncFlag.permission_missing in flags[A]


def test_a_fold_from_a_bill_the_server_never_held_stays_held() -> None:
    """The fold behind the sent copy names a bill the server did not hold before this push: a
    tablet writes `copy_of`, so nothing ties the copy to C's dish and A is held."""
    joined_a, joined_b = _b_join(void(VOID, authorized_by=MANAGER))
    _, held = push([joined_a, joined_b], _held())
    folded_a, _ = _a_fold(source=UUID(int=777))
    flags, _ = push([folded_a], held)
    assert SyncFlag.permission_missing in flags[A]


def test_the_api_reads_the_joined_bill_the_push_leaves_out() -> None:
    """The push names A and C; the server reads B too (`fold_sources_needed`), so the real API,
    which loads only what a push names and those, ties the carry the same."""
    joined_a, joined_b = _b_join(void(VOID, authorized_by=MANAGER))
    _, held = push([joined_a, joined_b], _held())
    folded_a, folded_c = _a_fold()
    stored = {A: held[A], C: held[C]}
    assert fold_sources_needed([folded_a, folded_c], stored) == [B]
    request = PushRequest(
        device_id=KNOWS.device_id, location_id=KNOWS.location_id, sent_at=at(900),
        orders=as_json([folded_a, folded_c]),
    )  # fmt: skip
    done = merge_push(request, StoredDocuments(orders=stored, fold_sources={B: held[B]}), KNOWS)
    flags = {r.id: r.flags for r in done.results}
    assert SyncFlag.permission_missing not in flags[A]
