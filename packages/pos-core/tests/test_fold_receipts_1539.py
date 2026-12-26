"""#1539 items 4 and 7 (proposed, recommended default): the server's own receive times order a
take-off against the fold and the carry when the tablets' clocks do not.

Item 4 and item 7, first half: a manager takes C's sent dish off on a tablet whose clock runs
fast, so the take-off is stamped after another tablet's fold of C into A. The server stored the
take-off first: the fold's own `merged` move of the dish is then put back (#620), the take-off
stands on C and A's copy stays charged. The tablet that rang the dish carries it on (#1447), and
the server takes the carry because it received the take-off before the fold (`pos_order_line.
void_received_at` against the fold event's `created_at`), not because of the stamps.

Item 7, second half: a carry stamped more than the clock tolerance before the take-off it
carries (the carrying tablet's clock is slow, or the take-off's fast) is taken when the server
held that take-off before this push: it came first, whatever the stamps say.

Every clock here is fixed: `at(t)` is seconds after the test's own instant."""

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
    stable,
)
from pos_documents import (
    CTX,
    DEVICE0,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    edit,
    event,
    line,
    order,
    pin_session,
    uid,
    void,
    with_line,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.context import PushContext
from tamal_pos_core.shifts import kitchen_voids

MISSING = SyncFlag.permission_missing
FOLD, CARRY = 200, 900
FAST_OFF = FOLD + 400  # the manager's tablet runs 400 s fast: past the 300 s tolerance
A1 = line(1, price=12000, t=1, item=0)
V1 = sent(3, 61, item=2)
V1_A = copy(V1, A, FOLD)


def _raced(off_at: float) -> dict[UUID, p.Order]:
    """What the server holds: C's dish taken off by a manager (stamped `off_at`) and C folded into
    A at FOLD by a tablet that still saw the dish live (A's copy live and sent)."""
    taken = V1.model_copy(update={"void": void(off_at, authorized_by=MANAGER)})
    fold = merged_in(1, FOLD, C, [entry(V1_A.id, V1.id, V1.id)])
    return {
        A: bill(1, [A1, V1_A], [fold], id=A),
        C: bill(3, [taken], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A)),
    }


def _carry(held: dict[UUID, p.Order]) -> list[p.Order]:
    """The ringing tablet's carry (`foldRescue.ts` `carryRaced`) at CARRY."""
    a, c = held[A], held[C]
    lines = [carried(x, CARRY) if x.id == V1_A.id else x for x in a.lines]
    mark = merged_in(7, CARRY, C, []).model_copy(
        update={"data": {"from_order_id": str(C), "line_count": 0, "carried_take_offs": 1}}
    )
    return [
        a.model_copy(update={"lines": lines, "events": [*a.events, mark]}),
        c.model_copy(
            update={"events": [*c.events, ev(9, "merged_out", CARRY, into_order_id=str(A))]}
        ),
    ]


def _receipts(held: dict[UUID, p.Order], off: float, fold: float) -> PushContext:
    """The server's clock when it first stored C's take-off and A's fold event."""
    fold_event = held[A].events[0]
    return replace(
        KNOWS, voids_received={V1.id: at(off)}, events_received={fold_event.id: at(fold)}
    )


def test_a_take_off_stamped_after_the_fold_but_received_before_it_is_carried() -> None:
    held = _raced(FAST_OFF)
    flags, after = push(_carry(held), held, _receipts(held, off=150, fold=160))
    assert MISSING not in flags[A]
    assert [x.id for x in live(after[A])] == [A1.id]
    # Residual (proposed): the corte reads facts only, as the tablet's must equal it, and ties a
    # carry to a take-off stamped up to the tolerance after the fold: this one counts twice (more
    # voids, never fewer).
    assert kitchen_voids([after[A], after[C]])[0] == 2


def test_the_same_carry_with_no_receipts_is_held_by_the_stamps() -> None:
    held = _raced(FAST_OFF)
    flags, _ = push(_carry(held), held)
    assert MISSING in flags[A]


def test_a_take_off_received_after_the_fold_is_held() -> None:
    held = _raced(FAST_OFF)
    flags, _ = push(_carry(held), held, _receipts(held, off=170, fold=160))
    assert MISSING in flags[A]


def test_a_take_off_received_with_the_fold_is_held() -> None:
    held = _raced(FAST_OFF)
    flags, _ = push(_carry(held), held, _receipts(held, off=160, fold=160))
    assert MISSING in flags[A]


def test_a_waiters_take_off_received_first_still_needs_a_manager() -> None:
    held = _raced(FAST_OFF)
    held[C] = held[C].model_copy(update={"lines": [V1.model_copy(update={"void": void(FAST_OFF)})]})
    flags, _ = push(_carry(held), held, _receipts(held, off=150, fold=160))
    assert MISSING in flags[A]


def test_a_receipt_of_a_fold_move_carries_nothing() -> None:
    """The receipt orders a person's take-off only: a fold's own `merged` move is no take-off."""
    held = _raced(FAST_OFF)
    held[C] = held[C].model_copy(update={"lines": [moved(V1, FOLD)]})
    flags, _ = push(_carry(held), held, _receipts(held, off=150, fold=160))
    assert MISSING in flags[A]


# Item 7, second half: a #1444 join whose carry is stamped before the take-off.
JOIN_C, TAP, JOIN_B = 300, 330, 400
B1 = sent(2, 31, item=1)
C1 = sent(13, 61, item=2)
C_A, C_B = copy(C1, A, TAP), copy(C1, B, JOIN_C)
LATE_OFF = void(JOIN_B + 400, authorized_by=MANAGER)  # the manager's tablet runs fast


def _world(taken_off: bool) -> dict[UUID, p.Order]:
    """A and B each hold a fold copy of C's dish; B's copy taken off by a manager (held) or not."""
    c_b = C_B.model_copy(update={"void": LATE_OFF}) if taken_off else C_B
    return {
        A: bill(1, [A1, C_A], [merged_in(1, TAP, C, [entry(C_A.id, C1.id, C1.id)])], id=A),
        B: bill(2, [B1, c_b], [merged_in(2, JOIN_C, C, [entry(C_B.id, C1.id, C1.id)])], id=B),
        C: bill(3, [moved(C1, JOIN_C)], out_events(3, JOIN_C, B), id=C, **gone(3, JOIN_C, B)),
    }


def _join(held: dict[UUID, p.Order]) -> list[p.Order]:
    """B's tablet (its clock right) joins B into A at JOIN_B and carries B's take-off onto A."""
    b_a = copy(B1, A, JOIN_B)
    joined_b = bill(
        2,
        [moved(B1, JOIN_B), C_B.model_copy(update={"void": LATE_OFF})],
        [*held[B].events, *out_events(5, JOIN_B, A)],
        id=B,
        **gone(2, JOIN_B, A),
    )
    lines = [carried(x, JOIN_B) if x.id == C_A.id else x for x in held[A].lines]
    joined_a = bill(
        1,
        [*lines, b_a],
        [*held[A].events, merged_in(7, JOIN_B, B, [entry(b_a.id, B1.id, B1.id)])],
        id=A,
    )
    return [joined_a, joined_b]


def test_a_join_stamped_before_a_take_off_the_server_held_carries_it() -> None:
    held = _world(taken_off=True)
    flags, after = push(_join(held), held)
    assert MISSING not in flags[A]
    assert sorted(x.id for x in live(after[A])) == sorted([A1.id, stable("line", B1.id, A)])


def test_a_join_stamped_before_a_take_off_in_its_own_push_is_held() -> None:
    """The take-off reaches the server with the carry: nothing says which came first but the
    stamps, and they say the carry did."""
    held = _world(taken_off=False)
    flags, _ = push(_join(held), held)
    assert MISSING in flags[A]


# #620 and items 4 and 7: a fold's move that loses to a take-off the server holds.
L1 = uid(2, 1)
CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, MANAGER, t=0)],
)


def _sent_and_taken_off() -> p.Order:
    base = order([line(1), line(2, t=1)])
    sent_doc = edit(base, 5, lines=[x.model_copy(update={"sent_at": at(5)}) for x in base.lines])
    off = void(20, by=WAITER).model_copy(
        update={
            "authorized_by": MANAGER,
            "authorization_proof": authorization(MANAGER, "void", L1, t=20),
        }
    )
    merged = merge_order(None, edit(sent_doc, 20, lines=with_line(sent_doc, L1, void=off)), CHECKED)
    assert merged.result.flags == [] and merged.document is not None
    return merged.document


def _fold_move(held: p.Order, *, marked: bool = True, **move: Any) -> p.Order:
    """Another tablet's fold of the bill, which still saw L1 live: its `merged` move, stamped
    before the take-off (the take-off's clock ran fast), with the fold's `merged_out` mark at
    that instant (`marked`)."""
    fields = {"reason_code": "merged", "by": WAITER, "authorized_by": None,
              "authorization_proof": None, "was_prepared": False} | move  # fmt: skip
    gone_void = void(12, by=WAITER).model_copy(update=fields)
    marks = [event(40, "merged_out", t=12)] if marked else []
    return edit(held, 21, lines=with_line(held, L1, void=gone_void), events=[*held.events, *marks])


def test_a_fold_move_that_loses_to_a_held_take_off_raises_no_identity_flag() -> None:
    held = _sent_and_taken_off()
    merged = merge_order(held, _fold_move(held), CHECKED)
    assert merged.document is not None
    kept = next(x for x in merged.document.lines if x.id == L1)
    assert kept.void == next(x for x in held.lines if x.id == L1).void
    assert SyncFlag.identity_unverified not in merged.result.flags


def test_a_merged_void_with_no_fold_mark_is_still_flagged() -> None:
    """Security review round 1: a `merged` void the pushed bill marks no fold for is no fold's
    move: #620's flag stays."""
    held = _sent_and_taken_off()
    merged = merge_order(held, _fold_move(held, marked=False), CHECKED)
    assert SyncFlag.identity_unverified in merged.result.flags


def test_a_person_void_that_loses_to_a_held_take_off_is_still_flagged() -> None:
    """Only a fold's own move is spared: any other unproven void keeps #620's flag."""
    held = _sent_and_taken_off()
    merged = merge_order(held, _fold_move(held, reason_code="wrong_item"), CHECKED)
    assert SyncFlag.identity_unverified in merged.result.flags
