"""#1539 (proposed, recommended default): how the corte counts a carried take-off of a sent
dish, and nothing is carried onto a copy on a check that took a payment.

A join (#1444), or the tablet that rang a dish after a fold raced its take-off (#1447), writes
the take-off again on the fold's copy of the dish, by the person on that tablet and nobody's PIN.
The server takes it as the take-off it carries only over facts a tablet writes (the fold, its
`copy_of`, the copy's id and `sent_at`). A modified tablet can write all of them: after a manager
takes a dish off a bill, it folds that bill into another one with a "copy" it sends to the
kitchen again, and carries the take-off on to it. Before #1539 the corte left that void out, so a
second cooked dish went off with no void anywhere; with a manager signed in on it, as many as it
liked. #1552 counted every void of a sent line, the carried one included, so an honest carry
counted twice. Since #1539 item 8 the corte counts a carry once with the take-off it ties it to
from the bills (`test_carried_once_1539.py`); a carry of a carry counts, so a chain hides no
more, and a modified tablet that writes an honest carry's facts exactly hides one dish per
take-off (`docs/decisions/pos-sync.md`)."""

from typing import Any
from uuid import UUID

from fold_world_docs import (
    A,
    C,
    bill,
    carried,
    copy,
    entry,
    ev,
    gone,
    live,
    merged_in,
    out_events,
    push,
    sent,
)
from pos_documents import MANAGER, at, check, line, payment, uid, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shifts import kitchen_voids

FOLD, CARRY = 200, 500
MISSING = SyncFlag.permission_missing
A1 = line(1, price=12000, t=1, item=0)
V1 = sent(3, 61, item=2)
V1_A = copy(V1, A, FOLD)
TAKEN = V1.model_copy(update={"void": void(80, authorized_by=MANAGER)})


def _folded(**a_header: Any) -> dict[UUID, p.Order]:
    """What the server holds once the tablet that rang V1 folded C into A after the manager took
    V1 off C (stamped at :80, before the fold): A holds a sent "copy" of V1, which a modified
    tablet sends to the kitchen again."""
    fold = merged_in(1, FOLD, C, [entry(V1_A.id, V1.id, V1.id)])
    return {
        A: bill(1, [A1, V1_A], [fold], id=A, **a_header),
        C: bill(3, [TAKEN], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A)),
    }


def _carry(held: dict[UUID, p.Order], *, by: UUID | None = None) -> list[p.Order]:
    """The same tablet carries the take-off on to A's copy: its void and a pair of marks."""
    a, c = held[A], held[C]
    off = carried(V1_A, CARRY)
    mark = merged_in(7, CARRY, C, []).model_copy(
        update={"data": {"from_order_id": str(C), "line_count": 0, "carried_take_offs": 1}}
    )
    out = ev(9, "merged_out", CARRY, into_order_id=str(A))
    if by is not None:
        assert off.void is not None
        off = off.model_copy(update={"void": off.void.model_copy(update={"by": by})})
        mark, out = mark.model_copy(update={"by": by}), out.model_copy(update={"by": by})
    lines = [off if x.id == V1_A.id else x for x in a.lines]
    return [
        a.model_copy(update={"lines": lines, "events": [*a.events, mark]}),
        c.model_copy(update={"events": [*c.events, out]}),
    ]


def test_a_carry_that_writes_an_honest_carrys_facts_counts_once() -> None:
    """The server cannot tell this carry from an honest one, so it takes it with no PIN (#1447)
    and A no longer charges the copy. Since #1539 item 8 (proposed, recommended default) the
    corte counts a carry tied to the take-off it carries once (`corte_voids.carried_once`): the
    manager's take-off on C shows, by whoever made it; a modified tablet that sent the "copy" to the
    kitchen again gets one dish per take-off out (the residual, `docs/decisions/pos-sync.md`).
    A carry it cannot tie counts (`test_carried_once_1539.py`)."""
    held = _folded()
    flags, after = push(_carry(held), held)
    assert MISSING not in flags[A]
    assert [x.id for x in live(after[A])] == [A1.id]
    assert kitchen_voids([after[A], after[C]]) == (1, V1.price)
    # With C out of what the corte reads, what A took off counts on A's own.
    assert kitchen_voids([after[A]]) == (1, V1.price)


def test_a_carry_by_a_person_who_may_void_counts_whatever_the_server_held() -> None:
    """A manager signed in on the modified tablet: the fold and the carry in one push prove
    nothing, but she holds `pos.void`, so nothing is held. Since #1539 item 8 the corte ties the
    copy's void to the take-off on C and counts it once: a chain of such carries no longer
    hides more, since a carry backs no other (`test_carried_once_1539.py`)."""
    held = _folded()
    open_c = bill(3, [TAKEN], [], id=C)
    flags, after = push(_carry(held, by=MANAGER), {A: bill(1, [A1], [], id=A), C: open_c})
    assert MISSING not in flags[A]
    assert kitchen_voids([after[A], after[C]])[0] == 1


def test_a_carry_onto_a_copy_on_a_check_that_took_a_payment_is_held() -> None:
    """The tablet carries nothing onto a paid check (#1447); the server no longer takes such a
    void with no PIN either: a dish taken off a check that was paid leaves money to give back, so
    a manager looks (#1539 item 7d). Stored, never refused."""
    held = _folded(payments=[payment(1, 5000, t=150)])
    flags, after = push(_carry(held), held)
    assert MISSING in flags[A]
    assert [x.id for x in live(after[A])] == [A1.id]


def test_a_carry_that_moves_the_copy_off_the_paid_check_in_the_same_push_is_held() -> None:
    """Security round 1: the copy moved to another check of a split in the push that carries
    the void is still a copy on the check that took the payment, as the server held it."""
    held = _folded(checks=[check(1), check(2)], payments=[payment(1, 5000, t=150)])
    pushed = _carry(held)
    moved_off = [
        x.model_copy(
            update={"check_id": uid(1, 2), "changed_at": p.LineChangedAt(check=at(CARRY - 1))}
        )
        if x.id == V1_A.id
        else x
        for x in pushed[0].lines
    ]
    pushed[0] = pushed[0].model_copy(update={"lines": moved_off})
    flags, _ = push(pushed, held)
    assert MISSING in flags[A]


def test_a_payment_stamped_before_the_carry_holds_it_whichever_reaches_the_server_first() -> None:
    """Security round 1: the carry first and the earlier payment later end as both together."""
    held = _folded()
    flags, after = push(_carry(held), held)
    assert MISSING not in flags[A]
    paid = after[A].model_copy(update={"payments": [payment(1, 5000, t=150)]})
    flags, _ = push([paid], after)
    assert MISSING in flags[A]


def test_a_payment_after_the_carry_holds_nothing() -> None:
    """Paid after the dish was taken off: the carry stands, whichever arrives first."""
    held = _folded()
    pushed = _carry(held)
    pushed[0] = pushed[0].model_copy(update={"payments": [payment(1, 5000, t=CARRY + 60)]})
    flags, _ = push(pushed, held)
    assert MISSING not in flags[A]


def test_a_carry_onto_a_copy_on_a_check_whose_payment_was_reversed_is_carried() -> None:
    reversed_pay = payment(1, 5000, t=150).model_copy(
        update={
            "reversal": p.PaymentReversal(
                at=at(160), by=MANAGER, authorized_by=MANAGER, reason_code="wrong_method"
            )
        }
    )
    held = _folded(payments=[reversed_pay])
    flags, _ = push(_carry(held), held)
    assert MISSING not in flags[A]


def _seated(orders: dict[UUID, p.Order] | list[p.Order], seat: int | None) -> Any:
    """`orders` with A's copy of V1 at `seat` (a seat never changes, so held and pushed agree)."""

    def at_seat(order: p.Order) -> p.Order:
        lines = [x.model_copy(update={"seat": seat}) if x.id == V1_A.id else x for x in order.lines]
        return order.model_copy(update={"lines": lines})

    if isinstance(orders, dict):
        return {k: at_seat(v) if k == A else v for k, v in orders.items()}
    return [at_seat(x) if x.id == A else x for x in orders]


EQUAL = {"split_mode": p.SplitMode.equal, "checks": [check(1, (1, 2)), check(2, (2, 2))]}
BY_SEAT = {"split_mode": p.SplitMode.by_seat, "checks": [check(1), check(2)]}
OTHER_PAID = [payment(1, 5000, check_n=2, t=150)]


def test_a_carry_onto_a_copy_in_an_equal_split_with_another_check_paid_is_held() -> None:
    """#1539 item 9 (proposed, recommended default): in an equal split every dish is shared by
    all the checks, so a payment on another check paid part of the copy: a manager looks."""
    held = _folded(**EQUAL, payments=OTHER_PAID)
    flags, after = push(_carry(held), held)
    assert MISSING in flags[A]
    assert [x.id for x in live(after[A])] == [A1.id]


def test_a_carry_onto_a_copy_with_no_seat_in_a_split_by_seat_with_another_check_paid_is_held() -> (
    None
):
    """#1539 item 9: in a split by seat a dish with no seat is shared by all the checks."""
    held = _folded(**BY_SEAT, payments=OTHER_PAID)
    flags, _ = push(_carry(held), held)
    assert MISSING in flags[A]


def test_a_carry_that_seats_a_shared_copy_in_the_same_push_is_held() -> None:
    """TM-2295 (security round 1): a seat can change now. The copy had no seat as the server held
    it, so every check of the split by seat shared it and the other check's payment paid part of
    it; a push that moves it to seat 1 (its seat clock later) while it carries the void is still
    held."""
    held = _folded(**BY_SEAT, payments=OTHER_PAID)
    pushed = _seated(_carry(held), 1)
    seated = [
        x.model_copy(update={"changed_at": p.LineChangedAt(seat=at(CARRY - 1))})
        if x.id == V1_A.id
        else x
        for x in pushed[0].lines
    ]
    pushed[0] = pushed[0].model_copy(update={"lines": seated, "payments": OTHER_PAID})
    flags, _ = push(pushed, held)
    assert MISSING in flags[A]


def test_a_carry_onto_a_seated_copy_with_only_another_seats_check_paid_is_carried() -> None:
    """A seated dish belongs to its own check alone: another seat's payment holds nothing."""
    held = _seated(_folded(**BY_SEAT, payments=OTHER_PAID), 1)
    flags, after = push(_seated(_carry(held), 1), held)
    assert MISSING not in flags[A]
    assert [x.id for x in live(after[A])] == [A1.id]


def test_a_push_that_makes_the_split_equal_while_it_carries_reads_the_other_checks() -> None:
    held = _folded(**BY_SEAT, payments=OTHER_PAID)
    held = _seated(held, 1)  # seated, so the split by seat alone holds nothing
    pushed = _seated(_carry(held), 1)
    pushed[0] = pushed[0].model_copy(
        update={**EQUAL, "changed_at": p.OrderChangedAt(split=at(CARRY - 1))}
    )
    flags, _ = push(pushed, held)
    assert MISSING in flags[A]


def test_a_payment_on_a_check_the_equal_split_dropped_still_holds_a_carry() -> None:
    """An equal split divides the total over its checks; a check no longer in it kept the part
    it was paid, so its payment still covered the dish (proposed, recommended default (a))."""
    dropped = check(3, (3, 3), in_split=False)
    held = _folded(
        split_mode=p.SplitMode.equal,
        checks=[check(1, (1, 3)), check(2, (2, 3)), dropped],
        payments=[payment(1, 5000, check_n=3, t=150)],
    )
    flags, _ = push(_carry(held), held)
    assert MISSING in flags[A]


def test_a_push_that_ends_the_equal_split_while_it_carries_still_reads_the_other_checks() -> None:
    """The split as the server held it or as the push leaves it: a push that turns the equal
    split into a split by dish while it carries the void is still held."""
    held = _folded(**EQUAL, payments=OTHER_PAID)
    pushed = _carry(held)
    pushed[0] = pushed[0].model_copy(
        update={
            "split_mode": p.SplitMode.by_item,
            "checks": [check(1), check(2)],
            "changed_at": p.OrderChangedAt(split=at(CARRY - 1)),
        }
    )
    flags, _ = push(pushed, held)
    assert MISSING in flags[A]
