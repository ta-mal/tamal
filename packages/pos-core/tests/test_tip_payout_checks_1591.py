"""#1591 (proposed, recommended default): a payout of card tips pays only the waiter who earned
them, and the server flags one that does not match the tips it names.

- A card tip is the waiter's who held the order when the payment was made (`waiter_at`, the
  order's `waiter_changed` events, else `assigned_to`). A standing `tip_payout` pays it only when
  it names that waiter (`from_staff_id`): one to anybody else leaves it owed to her, in every
  device and the server alike, whatever order the documents arrive in (`tips_paid_of`).
- When the payout arrives and the server holds the payments it names, it is flagged
  `tip_not_theirs` (a payment that is not a card tip of its waiter, or of another location) and
  `tip_amount_mismatch` (its amount is not the sum of their tips). One a cashier writes to herself
  is `tip_paid_self`. None of them refuses it: its cash left the drawer.
- Payouts are matched only against payouts (`duplicate_hand_in`), receipts only against receipts.

Pedro (WAITER) charged a 100.00 card sale with a 36.83 tip on his phone; Carla (CASHIER) runs the
drawer; Ana (ANA) is another waiter.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, ITEMS, MANAGER, STAFF, WAITER, at, edit, uid
from test_flags_shifts_and_push import push
from test_waiter_tips_1576 import (
    CARD,
    KNOWS,
    OPEN,
    OTHER,
    SALE,
    _paid,
    _pay_id,
    _payout,
    _receipt,
)

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.context import PushContext
from tamal_pos_core.shifts import expected_cash_of
from tamal_pos_core.table_cash import covered_payments_of
from tamal_pos_core.tip_payout import tips_paid_of, waiter_at

ANA = UUID(int=15)
OTHER_CASHIER = UUID(int=16)
PEOPLE = {
    **STAFF,
    ANA: ROLE_PERMISSIONS[Role.waiter],
    OTHER_CASHIER: ROLE_PERMISSIONS[Role.cashier],
}
SHIFTS = {s.id: s for s in (OPEN, OTHER)}
TIP = 3683


def _to(who: UUID, n: int = 1, *, t: float = 31, into: p.Shift = OPEN, amount: int = TIP,
        covers: list[UUID] | None = None, by: UUID = CASHIER) -> p.CashMovement:  # fmt: skip
    pay = _payout(n, amount, covers or [_pay_id(CARD)], into=into, t=t)
    return pay.model_copy(update={"from_staff_id": who, "created_by": by})


def _handed(doc: p.Order, t: float, *, to: UUID = ANA, frm: UUID = WAITER) -> p.Order:
    move = p.OrderEvent(
        id=uid(5, int(t)),
        kind=p.OrderEventKind.waiter_changed,
        at=at(t),
        by=frm,
        device_id=doc.device_id,
        data={"from": str(frm), "to": str(to)},
    )
    return edit(doc, t, assigned_to=to, events=[*doc.events, move])


def _ctx(orders: list[p.Order], held: list[p.CashMovement], device: UUID) -> PushContext:
    return replace(
        KNOWS,
        staff=PEOPLE,
        menu_item_ids=ITEMS,
        device_id=device,
        covered_payments=covered_payments_of(held),
        tip_payouts={m.id: m for m in held if m.kind is p.CashMovementKind.tip_payout},
        tip_orders={pay.id: o for o in orders for pay in o.payments},
    )


def _merge(ctx: PushContext, *docs: p.Order | p.CashMovement) -> list[p.CashMovement]:
    """The documents pushed together by the drawer's own register."""
    request = push(*docs, device_id=ctx.device_id)
    return merge_push(request, StoredDocuments(shifts=SHIFTS), ctx).cash_movements


def _arrive(orders: list[p.Order], *moves: p.CashMovement) -> dict[UUID, p.CashMovement]:
    """Each movement pushed alone by its own register, with `orders` already on the server."""
    held: dict[UUID, p.CashMovement] = {}
    for move in moves:
        ctx = _ctx(orders, list(held.values()), move.device_id)
        held |= {m.id: m for m in _merge(ctx, move)}
    return held


def test_a_payout_to_someone_else_leaves_her_tip_owed() -> None:
    to_carla = _to(CASHIER)
    assert tips_paid_of([to_carla], orders=[CARD]) == {}
    assert tips_paid_of([to_carla], CASHIER, orders=[CARD]) == {}
    honest = _to(WAITER, 2, t=40)
    # the honest one pays it, though the other is earlier
    assert tips_paid_of([to_carla, honest], orders=[CARD]) == {_pay_id(CARD): honest.id}
    assert tips_paid_of([honest, to_carla], WAITER, orders=[CARD]) == {_pay_id(CARD): honest.id}


def test_a_tip_is_the_waiters_who_held_the_table_when_it_was_paid() -> None:
    paid_at = CARD.payments[0].created_at
    later = _handed(CARD, 40)  # handed to Ana after Pedro was paid: still Pedro's
    assert waiter_at(later, paid_at) == WAITER
    assert tips_paid_of([_to(ANA)], orders=[later]) == {}
    assert tips_paid_of([_to(WAITER)], orders=[later]) == {_pay_id(CARD): _to(WAITER).id}
    earlier = _handed(CARD, 5)  # handed to Ana before the payment: Ana's
    assert waiter_at(earlier, paid_at) == ANA
    assert tips_paid_of([_to(WAITER)], orders=[earlier]) == {}


def test_a_payout_naming_no_card_tip_pays_nothing() -> None:
    cash = _to(WAITER, covers=[_pay_id(SALE)])
    assert tips_paid_of([cash], orders=[SALE, CARD]) == {}


def test_without_the_order_a_payout_still_reads_as_paying() -> None:
    # a device or push that does not hold the order cannot tell whose tip it is
    assert tips_paid_of([_to(CASHIER)]) == {_pay_id(CARD): _to(CASHIER).id}


def test_the_server_flags_a_payout_to_someone_else() -> None:
    held = _arrive([CARD], _to(CASHIER))
    (forged,) = held.values()
    assert forged.flags == [SyncFlag.tip_not_theirs, SyncFlag.tip_paid_self]
    # its cash still left the drawer: 1,500.00 - 36.83
    assert expected_cash_of(OPEN, [CARD], [forged], shifts=list(SHIFTS.values())) == 146317


def test_an_honest_payout_is_not_flagged_and_pays_her() -> None:
    held = _arrive([CARD], _to(WAITER))
    (honest,) = held.values()
    assert honest.flags == []
    assert tips_paid_of([honest], WAITER, orders=[CARD]) == {_pay_id(CARD): honest.id}


def test_the_server_flags_an_amount_that_is_not_the_tips() -> None:
    (more,) = _arrive([CARD], _to(WAITER, amount=TIP + 5000)).values()
    assert more.flags == [SyncFlag.tip_amount_mismatch]
    # without the payment on the server nothing can be told
    (early,) = _arrive([], _to(WAITER, amount=TIP + 5000)).values()
    assert early.flags == []


def test_a_payment_of_another_location_is_not_theirs() -> None:
    ctx = replace(_ctx([], [], OPEN.device_id), tips_elsewhere=frozenset({_pay_id(CARD)}))
    assert _merge(ctx, _to(WAITER))[0].flags == [SyncFlag.tip_not_theirs]
    elsewhere = frozenset({_pay_id(CARD)})
    assert tips_paid_of([_to(WAITER)], orders=[CARD], elsewhere=elsewhere) == {}


def test_a_cashier_paying_herself_is_flagged_unless_a_manager_authorized_it() -> None:
    mine = _handed(CARD, 5, to=CASHIER)  # Carla served the table herself
    (self_paid,) = _arrive([mine], _to(CASHIER)).values()
    assert self_paid.flags == [SyncFlag.tip_paid_self]
    vouched = _to(CASHIER).model_copy(update={"authorized_by": MANAGER})
    (ok,) = _arrive([mine], vouched).values()
    assert SyncFlag.tip_paid_self not in ok.flags


def test_a_payout_in_the_same_push_as_its_order_is_checked() -> None:
    ctx = _ctx([], [], OPEN.device_id)
    (payout,) = _merge(ctx, CARD, _to(CASHIER))
    assert SyncFlag.tip_not_theirs in payout.flags


def test_two_registers_end_the_same_in_any_order() -> None:
    # Carla's register pays Pedro's tip to herself first; the other register pays Pedro
    forged = _to(CASHIER, 1, t=31)
    honest = _to(WAITER, 2, t=35, into=OTHER)
    one, two = _arrive([CARD], forged, honest), _arrive([CARD], honest, forged)
    for held in (one, two):
        moves = list(held.values())
        assert tips_paid_of(moves, orders=[CARD]) == {_pay_id(CARD): honest.id}
        assert held[forged.id].flags == [SyncFlag.tip_not_theirs, SyncFlag.tip_paid_self]
        assert held[honest.id].flags == []
    # and with the order arriving after both, what is paid is the same
    late = _arrive([], forged, honest)
    assert tips_paid_of(list(late.values()), orders=[CARD]) == {_pay_id(CARD): honest.id}


def test_two_honest_payouts_still_flag_the_second() -> None:
    a, b = _to(WAITER, 1, t=31), _to(WAITER, 2, t=35, into=OTHER)
    for first, second in ((a, b), (b, a)):
        held = _arrive([CARD], first, second)
        assert SyncFlag.duplicate_hand_in in held[second.id].flags
        assert SyncFlag.duplicate_hand_in not in held[first.id].flags


def test_a_second_payout_after_a_late_hand_over_is_still_flagged() -> None:
    # review round 1: Pedro was paid; a hand-over to Ana from before the payment arrives later
    # (real, or backdated by its giver or receiver, #1602), so Caja offers the tip to Ana: her
    # payout is a second one
    held = _arrive([CARD], _to(WAITER, 1, t=31))
    handed = _handed(CARD, 5)
    ctx = _ctx([handed], list(held.values()), OPEN.device_id)
    (second,) = _merge(ctx, _to(ANA, 2, t=40))
    assert second.flags == [SyncFlag.duplicate_hand_in]
    # what is paid follows who earned it: Ana is owed it, so the second payout pays it
    moves = [*held.values(), second]
    assert tips_paid_of(moves, orders=[handed]) == {_pay_id(CARD): second.id}


def test_a_payout_to_herself_before_the_order_never_makes_the_honest_one_a_second() -> None:
    # review round 2: Carla's payout to herself arrives before Pedro's order (no tip_not_theirs
    # then); his honest payout after the order arrived is no second payout of his tip
    held = _arrive([], _to(CASHIER, 1, t=31))
    ctx = _ctx([CARD], list(held.values()), OPEN.device_id)
    (honest,) = _merge(ctx, _to(WAITER, 2, t=40))
    assert honest.flags == []


def test_a_payout_flagged_for_one_foreign_id_still_paid_the_rest() -> None:
    # review round 2: P1 pays Pedro's tip and names Ana's too (flagged); P2 pays Pedro's again
    anas = _handed(_paid(3, 5000, tip=500, method="card"), 5)
    first = _to(WAITER, 1, t=31, amount=TIP + 500, covers=[_pay_id(CARD), _pay_id(anas)])
    held = _arrive([CARD, anas], first)
    assert held[first.id].flags == [SyncFlag.tip_not_theirs]
    ctx = _ctx([CARD, anas], list(held.values()), OTHER.device_id)
    (second,) = _merge(ctx, _to(WAITER, 2, t=40, into=OTHER))
    assert second.flags == [SyncFlag.duplicate_hand_in]


def test_a_silent_reassign_after_a_payout_never_makes_a_second_one_clean() -> None:
    # security review round 3: Pedro opened and kept the table and was paid; a modified tablet
    # pushes the order reassigned to Ana with no hand-over, and a payout to her of his tip
    held = _arrive([CARD], _to(WAITER, 1, t=31))
    ctx = _ctx([CARD], list(held.values()), OTHER.device_id)
    moved = edit(CARD, 40, assigned_to=ANA)
    (second,) = _merge(ctx, moved, _to(ANA, 2, t=41, into=OTHER))
    # the tip stays Pedro's (`waiter_at` reads no reassign without a hand-over), so it pays
    # nothing; were it read as Ana's, Pedro opened the table, so it would be a second payout
    assert second.flags == [SyncFlag.tip_not_theirs]
    assert tips_paid_of([*held.values(), second], orders=[moved]) == {_pay_id(CARD): _to(WAITER).id}


def test_a_reassign_without_a_hand_over_never_takes_her_tip() -> None:
    # security review: a modified tablet moves Pedro's paid order to Ana with no hand-over,
    # then pays his tip to her; the tip stays his
    moved = edit(CARD, 40, assigned_to=ANA)
    assert waiter_at(moved, CARD.payments[0].created_at) == WAITER
    assert tips_paid_of([_to(ANA)], orders=[moved]) == {}
    (to_ana,) = _merge(_ctx([CARD], [], OPEN.device_id), moved, _to(ANA, t=41))
    assert SyncFlag.tip_not_theirs in to_ana.flags
    # after a hand-over, a reassign to someone no hand-over named is the last one's `to`
    handed = edit(_handed(CARD, 5), 40, assigned_to=OTHER_CASHIER)
    assert waiter_at(handed, CARD.payments[0].created_at) == ANA


def test_a_reassign_back_to_an_earlier_holder_never_takes_her_tip() -> None:
    # security review: Ana opened the table and handed it to Pedro, who was paid; a modified
    # tablet sets it back to Ana with no hand-over. Ana opened it and was named by no hand-over
    # since she gave it away, so the reassign is not backed: the tip stays Pedro's
    paid_at = CARD.payments[0].created_at
    hers = edit(CARD, 1, opened_by=ANA, assigned_to=ANA)
    handed = _handed(hers, 5, to=WAITER, frm=ANA)
    back = edit(handed, 40, assigned_to=ANA)
    assert waiter_at(back, paid_at) == WAITER
    # Pedro to Ana and back to Pedro, then set to Ana again: still Pedro's
    again = _handed(_handed(CARD, 5), 6, to=WAITER, frm=ANA)
    assert waiter_at(again, paid_at) == WAITER
    assert waiter_at(edit(again, 40, assigned_to=ANA), paid_at) == WAITER


def test_a_silent_reassign_then_a_real_hand_over_never_takes_her_tip() -> None:
    # security review: Pedro was paid; a modified tablet sets the table to Ana with no
    # hand-over, then Ana hands it on with her own PIN: before the first hand-over the table
    # was who opened it, so the tip stays Pedro's
    paid_at = CARD.payments[0].created_at
    moved = edit(CARD, 30, assigned_to=ANA)
    on = _handed(moved, 40, to=OTHER_CASHIER, frm=ANA)
    assert waiter_at(on, paid_at) == WAITER


def test_a_silent_reassign_to_a_middle_holder_after_reversed_clocks_takes_no_tip() -> None:
    # security review: Pedro to Ana, then Ana to the cashier, whose event's clock came out
    # earlier (#1275); a modified tablet then sets the table to Ana with no hand-over. The
    # events' order is the tablets' clocks, so it backs nobody: the cashier still holds it
    first = _handed(CARD, 50, to=ANA, frm=WAITER)
    both = _handed(first, 49, to=OTHER_CASHIER, frm=ANA)
    assert waiter_at(edit(both, 70, assigned_to=ANA), at(60)) == OTHER_CASHIER


def test_a_tip_between_two_hand_overs_with_reversed_clocks_reads_as_the_openers() -> None:
    # the cost (#1602): Pedro to Ana on a fast tablet (clock 50); Ana takes a card payment
    # (clock 45) and hands to the cashier (clock 47). #1602: both chain in their real order, and
    # no hand-over takes effect before the one that gave its `from` the table (no tablet clock
    # tells which side the payment was on), so the payment reads as Pedro's
    first = _handed(CARD, 50, to=ANA, frm=WAITER)
    both = _handed(first, 47, to=OTHER_CASHIER, frm=ANA)
    assert waiter_at(both, at(45)) == WAITER


def test_hand_overs_back_and_forth_after_a_silent_reassign_never_take_an_earlier_tip() -> None:
    # security review: Pedro opened and serves; the table is set to Ana with no hand-over; a
    # card tip is paid; later the app hands Ana to Pedro and Pedro to Ana. The tip stays his
    paid_at = CARD.payments[0].created_at
    moved = edit(CARD, 30, assigned_to=ANA)
    back = _handed(moved, 40, to=WAITER, frm=ANA)
    again = _handed(back, 41, to=ANA, frm=WAITER)
    assert waiter_at(again, paid_at) == WAITER


def test_a_silent_reassign_then_a_hand_over_there_and_back_never_takes_her_tip() -> None:
    # review: Pedro was paid; a modified tablet sets the table to Ana with no hand-over; in the
    # app Ana hands it to the cashier and the cashier back to her. No hand-over leads to Ana
    # from Pedro, who opened it, so before them the table is still his
    paid_at = CARD.payments[0].created_at
    moved = edit(CARD, 30, assigned_to=ANA)
    there = _handed(moved, 40, to=OTHER_CASHIER, frm=ANA)
    back = _handed(there, 41, to=ANA, frm=OTHER_CASHIER)
    assert waiter_at(back, paid_at) == WAITER


def test_assigned_to_alone_never_picks_the_holder_after_a_broken_history() -> None:
    # security review: a silent reassign to Ana, then the app's own hand-over from her to the
    # cashier, then silent reassigns to Pedro or to the cashier: assigned_to alone moves nothing
    moved = edit(CARD, 10, assigned_to=ANA)
    handed = _handed(moved, 20, to=OTHER_CASHIER, frm=ANA)
    to_pedro = edit(handed, 30, assigned_to=WAITER)
    to_cashier = edit(handed, 30, assigned_to=OTHER_CASHIER)
    assert waiter_at(to_pedro, at(60)) == waiter_at(to_cashier, at(60))


def test_quick_hand_overs_with_clocks_out_of_order_end_with_the_last_holder() -> None:
    # #1275: Pedro to Ana to the cashier on a fast tablet; the events' clocks came out reversed
    paid_at = CARD.payments[0].created_at
    first = _handed(CARD, 50, to=ANA, frm=WAITER)
    both = _handed(first, 49, to=OTHER_CASHIER, frm=ANA)  # Ana to the cashier, clock earlier
    assert both.assigned_to == OTHER_CASHIER
    assert waiter_at(both, at(60)) == OTHER_CASHIER
    assert waiter_at(both, paid_at) is not None


def test_a_payment_left_unread_cannot_hide_a_payout() -> None:
    # security review round 2: a flood of made-up ids pushes Pedro's past the push's limits
    ctx = replace(_ctx([], [], OPEN.device_id), tips_unread=frozenset({_pay_id(CARD)}))
    assert _merge(ctx, _to(WAITER, amount=1))[0].flags == [SyncFlag.tip_amount_mismatch]


def test_an_unknown_id_does_not_hide_a_payout_short_of_the_tips() -> None:
    # security review round 1: a payout of 1 centavo naming Pedro's tip and an id the server
    # never holds is still short of the tip it holds
    short = _to(WAITER, amount=1, covers=[_pay_id(CARD), uid(9, 999)])
    (held,) = _arrive([CARD], short).values()
    assert held.flags == [SyncFlag.tip_amount_mismatch]


def test_only_a_manager_clears_a_cashier_paying_herself() -> None:
    mine = _handed(CARD, 5, to=CASHIER)
    other_cashier = _to(CASHIER).model_copy(update={"authorized_by": OTHER_CASHIER})
    (held,) = _arrive([mine], other_cashier).values()
    assert SyncFlag.tip_paid_self in held.flags


def test_payouts_and_receipts_are_matched_apart() -> None:
    # a payout naming Pedro's cash payment (only a buggy or forged tablet writes one) never makes
    # the cashier's later honest receipt of that cash a second one
    bad = _to(WAITER, covers=[_pay_id(SALE)])
    assert covered_payments_of([bad]) == {}
    got = _receipt(1, 13000, [_pay_id(SALE)])
    held = _arrive([SALE, CARD], bad, got)
    assert held[got.id].flags == []
    # nor does a receipt naming his card payment make the honest payout of its tip a second one
    odd = _receipt(2, 100, [_pay_id(CARD)])
    held = _arrive([SALE, CARD], odd, _to(WAITER, 3))
    assert SyncFlag.duplicate_hand_in not in held[_to(WAITER, 3).id].flags
