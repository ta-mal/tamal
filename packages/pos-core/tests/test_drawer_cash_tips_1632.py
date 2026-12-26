"""#1632 (proposed, recommended default "como-tarjeta", waiter loop r16, extends #1576): a cash tip
taken into a drawer on a waiter's table is owed to that waiter, the same way her card tips are.

- A tip the drawer owes (`owed_by_drawer`): a card tip (#1576), or a cash tip taken into a drawer
  (not `Payment.at_table`) by someone other than the waiter who held the table when it was paid
  (`waiter_at`, #1602's verified hand-overs). A cash tip she took at the table herself is in her
  hand, as before, and so is one she rang into a drawer herself.
- The same `tip_payout` pays it (`pays`): only to that waiter (#1591), the earliest standing one,
  in any order of arrival; one to anybody else pays nothing and is flagged `tip_not_theirs`.
- The corte says what this drawer paid out to waiters (`tips_paid_to_waiters`) and what of its
  tips is still owed to them (`tips_owed_to_waiters`, only where waiters collect). The expected
  cash holds the tip until it is paid out.

Marisol (MANAGER) charges Pedro's (WAITER) table at the register: 579.00 cash with a 57.90 tip.
Shift `OPEN` (id 8-1) has a float of 1,500.00. Fixed clocks: `at(seconds)`.
"""

from dataclasses import replace
from itertools import permutations
from uuid import UUID

from pos_documents import (
    CASHIER,
    MANAGER,
    TABLE,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
)
from test_tip_payout_checks_1591 import ANA, _arrive, _handed
from test_waiter_tips_1576 import CARD, KNOWS, OPEN, OTHER, _paid, _pay_id, _payout

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of
from tamal_pos_core.tip_payout import owed_by_drawer, payout_flags, pays, tips_paid_of

SALE, TIP = 57900, 5790
FLOAT = 150000


def _drawer(n: int = 3, *, by: UUID = MANAGER, tip: int = TIP, t: float = 20,
            table: UUID | None = TABLE) -> p.Order:  # fmt: skip
    """Pedro's table charged in cash at the register by `by`: the cash and its tip in the drawer."""
    pay = payment(n, SALE, method="cash", tip=tip, t=t, shift_id=OPEN.id)
    pay = pay.model_copy(update={"created_by": by, "at_table": False})
    doc = order([line(n, SALE)], payments=[pay], id=UUID(int=900 + n), folio=f"A-{n:04d}",
                table_id=table)  # fmt: skip
    closing = event(n, "closed", t=t + 1)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def _to(who: UUID, covers: list[UUID], *, n: int = 1, t: float = 40, amount: int = TIP,
        into: p.Shift = OPEN, by: UUID = CASHIER) -> p.CashMovement:  # fmt: skip
    pay = _payout(n, amount, covers, into=into, t=t)
    return pay.model_copy(update={"from_staff_id": who, "created_by": by})


def _corte(orders: list[p.Order], moves: list[p.CashMovement], *, collects: bool = True
           ) -> p.ShiftReport:  # fmt: skip
    shifts = [OPEN, OTHER]
    return shift_report(
        OPEN, orders, moves, location_name="Centro", names={}, shifts=shifts,
        waiters_collect=collects,
    )  # fmt: skip


def test_a_cash_tip_taken_at_the_drawer_is_owed_to_the_waiter_of_the_table() -> None:
    doc = _drawer()
    pay = doc.payments[0]
    assert owed_by_drawer(pay, doc)
    # a payout to Pedro pays it, as it pays his card tips
    assert tips_paid_of([_to(WAITER, [pay.id])], orders=[doc]) == {pay.id: _to(WAITER, [pay.id]).id}
    assert pays(_to(WAITER, [pay.id]), pay.id, {pay.id: doc})


def test_a_cash_tip_she_collected_herself_is_in_her_hand_and_owed_by_nobody() -> None:
    at_table = _paid(4, 13000, tip=6000)  # Pedro took it at the table (`at_table`)
    assert not owed_by_drawer(at_table.payments[0], at_table)
    assert tips_paid_of([_to(WAITER, [_pay_id(at_table)])], orders=[at_table]) == {}
    rung_herself = _drawer(5, by=WAITER)  # Pedro rang it into a drawer himself
    assert not owed_by_drawer(rung_herself.payments[0], rung_herself)
    assert tips_paid_of([_to(WAITER, [_pay_id(rung_herself)])], orders=[rung_herself]) == {}
    no_tip = _drawer(6, tip=0)
    assert not owed_by_drawer(no_tip.payments[0], no_tip)


def test_a_counter_sale_with_no_table_owes_nobody_its_cash_tip() -> None:
    """Skeptic review round 1 (proposed): only a cash tip on a table is a waiter's. A counter or
    takeout sale one cashier opened and another charged in cash keeps its tip in the drawer, as
    before, so it never holds the second cashier's close. A card tip is owed as in #1576."""
    counter = _drawer(8, table=None)
    pay = counter.payments[0]
    assert not owed_by_drawer(pay, counter)
    assert tips_paid_of([_to(WAITER, [pay.id])], orders=[counter]) == {}
    assert _corte([counter], []).tips_owed_to_waiters == 0
    card = pay.model_copy(update={"method": p.PaymentMethod.card})
    assert owed_by_drawer(card, edit(counter, 30, payments=[card]))


def test_a_payout_naming_a_payment_the_server_holds_as_reversed_is_flagged() -> None:
    """Security review round 1: a register that has not synced pays a waiter a tip another
    register already reversed: the payout is stored (the cash went) and flagged, card or cash."""
    doc = _drawer()
    gone = doc.payments[0].model_copy(update={"reversal": reversal(30)})
    reversed_doc = edit(doc, 30, payments=[gone])
    late = _to(WAITER, [gone.id], t=40)
    held = _arrive([reversed_doc], late)
    assert SyncFlag.tip_not_theirs in held[late.id].flags
    card = gone.model_copy(update={"method": p.PaymentMethod.card})
    held = _arrive([edit(reversed_doc, 31, payments=[card])], late)
    assert SyncFlag.tip_not_theirs in held[late.id].flags
    # one that arrived before the reversal stays unflagged: it was right when it came
    assert _arrive([doc], late)[late.id].flags == []


def test_another_waiter_cannot_collect_it_and_the_server_flags_the_payout() -> None:
    doc = _drawer()
    to_ana = _to(ANA, [_pay_id(doc)])
    assert tips_paid_of([to_ana], orders=[doc]) == {}
    held = _arrive([doc], to_ana)
    assert SyncFlag.tip_not_theirs in held[to_ana.id].flags
    # a later honest payout to Pedro still pays it, and is not flagged
    honest = _to(WAITER, [_pay_id(doc)], n=2, t=50)
    held = _arrive([doc], to_ana, honest)
    assert tips_paid_of(list(held.values()), orders=[doc]) == {_pay_id(doc): honest.id}
    assert held[honest.id].flags == []


def test_the_table_handed_over_before_the_payment_owes_the_tip_to_the_new_waiter() -> None:
    doc = _handed(_drawer(t=20), 10)  # Pedro gave the table to Ana at second 10, by himself
    pay = doc.payments[0]
    assert tips_paid_of([_to(ANA, [pay.id])], orders=[doc]) == {pay.id: _to(ANA, [pay.id]).id}
    assert tips_paid_of([_to(WAITER, [pay.id])], orders=[doc]) == {}


def test_an_unverified_hand_over_moves_nothing_and_flags_the_payout() -> None:
    """Ana's tablet reassigns Pedro's table to Ana with a hand-over the server marked unproven:
    the tip stays Pedro's, a payout to Ana pays none of it and is flagged, never refused."""
    move = p.OrderEvent(
        id=UUID(int=5010),
        kind=p.OrderEventKind.waiter_changed,
        at=at(10),
        by=ANA,
        device_id=UUID(int=21),
        data={"from": str(WAITER), "to": str(ANA)},
        unproven=True,
    )
    doc = _drawer(t=20)
    doc = edit(doc, 10, assigned_to=ANA, events=[*doc.events, move])
    pay = doc.payments[0]
    to_ana = _to(ANA, [pay.id])
    assert tips_paid_of([to_ana], orders=[doc]) == {}
    assert tips_paid_of([_to(WAITER, [pay.id])], orders=[doc]) == {pay.id: _to(WAITER, [pay.id]).id}
    ctx = replace(KNOWS, tip_orders={pay.id: doc})
    assert SyncFlag.tip_not_theirs in payout_flags(to_ana, ctx)
    # the corte still owes it (to Pedro)
    assert _corte([doc], [to_ana]).tips_owed_to_waiters == TIP


def test_the_corte_shows_owed_then_paid_and_the_drawer_holds_the_tip_until_paid() -> None:
    doc = _drawer()
    before = _corte([doc], [])
    # 1,500.00 + 579.00 + 57.90: the tip is in the drawer
    assert before.expected_cash == FLOAT + SALE + TIP == 213690
    assert (before.tips_owed_to_waiters, before.tips_paid_to_waiters) == (TIP, 0)
    payout = _to(WAITER, [_pay_id(doc)])
    after = _corte([doc], [payout])
    assert after.expected_cash == FLOAT + SALE == 207900
    assert after.expected_cash == expected_cash_of(OPEN, [doc], [payout], shifts=[OPEN, OTHER])
    assert (after.tips_owed_to_waiters, after.tips_paid_to_waiters) == (0, TIP)
    # card tips count the same way
    both = _corte([doc, CARD], [])
    assert both.tips_owed_to_waiters == TIP + 3683


def test_where_waiters_do_not_collect_nothing_is_owed_but_payouts_still_show() -> None:
    doc = _drawer()
    assert _corte([doc], [], collects=False).tips_owed_to_waiters == 0
    paid = _corte([doc], [_to(WAITER, [_pay_id(doc)])], collects=False)
    assert (paid.tips_owed_to_waiters, paid.tips_paid_to_waiters) == (0, TIP)


def test_a_payout_from_another_drawer_pays_it_in_this_corte() -> None:
    doc = _drawer()
    elsewhere = _to(WAITER, [_pay_id(doc)], into=OTHER)
    report = _corte([doc], [elsewhere])
    assert (report.tips_owed_to_waiters, report.tips_paid_to_waiters) == (0, 0)
    assert report.expected_cash == FLOAT + SALE + TIP  # it left the other drawer, not this one


def test_a_reversal_or_a_card_to_cash_reset_leaves_nothing_stale_owed() -> None:
    doc = _drawer()
    gone = doc.payments[0].model_copy(update={"reversal": reversal(30)})
    reversed_doc = edit(doc, 30, payments=[gone])
    assert _corte([reversed_doc], []).tips_owed_to_waiters == 0
    assert not tips_paid_of([], orders=[reversed_doc])
    # #1611: a card with a tip undone, charged again in cash at the drawer with its own tip
    card = payment(7, SALE, method="card", tip=TIP, t=18, shift_id=OPEN.id)
    card = card.model_copy(update={"created_by": MANAGER, "reversal": reversal(19, by=MANAGER)})
    reset = edit(doc, 30, payments=[card, doc.payments[0]])
    report = _corte([reset], [])
    assert report.tips_owed_to_waiters == TIP


def test_two_drawers_paying_it_end_the_same_in_any_order() -> None:
    doc = _drawer()
    first = _to(WAITER, [_pay_id(doc)], n=1, t=40)
    second = _to(WAITER, [_pay_id(doc)], n=2, t=45, into=OTHER)
    wrong = _to(ANA, [_pay_id(doc)], n=3, t=35)
    results = set()
    for moves in permutations([first, second, wrong]):
        report = _corte([doc], list(moves))
        paid = tips_paid_of(list(moves), orders=[doc])
        results.add((tuple(sorted(paid.items())), report.tips_owed_to_waiters,
                     report.tips_paid_to_waiters, report.expected_cash))  # fmt: skip
    assert results == {(((_pay_id(doc), first.id),), 0, TIP * 2, FLOAT + SALE + TIP - TIP * 2)}
    # the second drawer's payout arriving after the first is flagged as paying twice
    held = _arrive([doc], first, second)
    assert SyncFlag.duplicate_hand_in in held[second.id].flags
