"""#1592 (proposed, recommended default "pagada-sin-ganar"): a payment refunded or reversed after
a payout already paid its tip to the waiter.

- The tip stays paid: no payout is undone and nothing is owed to her again (`tips_owed_of` skips
  a reversed payment, as before). The cash left the drawer and she has it.
- The corte of the payment's drawer lists it as paid but no longer earned
  (`ShiftReport.tips_paid_reversed`, `tips_paid_reversed_items`, `tip_payout.paid_then_reversed`):
  the waiter, the payout that paid it, the tip. A manager reads it and decides.
- It is read from the documents alone (the payment's set-once reversal and the payouts, added by
  id), so a refund that arrives before or after the payout, from any device in any order, ends
  the same. A payout that arrives after the server holds the reversal is still flagged
  `tip_not_theirs` when it arrives (#1632).

Pedro (WAITER) is paid his card tip of 36.83 (`CARD`, #1576) or the cash tip of 57.90 taken at
the drawer on his table (#1632) by Carla (CASHIER). Fixed clocks: `at(seconds)`.
"""

from itertools import permutations

from pos_documents import MANAGER, WAITER, at, edit, reversal
from test_drawer_cash_tips_1632 import FLOAT, SALE, TIP, _corte, _drawer, _to
from test_tip_payout_checks_1591 import ANA, _arrive
from test_waiter_tips_1576 import CARD, KNOWS, OTHER, _pay_id

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.tip_payout import paid_then_reversed, tips_owed_of, tips_paid_of

CARD_TIP = 3683


def _reversed(doc: p.Order, t: float = 50) -> p.Order:
    """The order's only payment refunded at second `t` by the manager."""
    gone = doc.payments[0].model_copy(update={"reversal": reversal(t, by=MANAGER)})
    return edit(doc, t, payments=[gone])


def test_a_card_refund_after_the_payout_shows_the_tip_as_paid_but_no_longer_earned() -> None:
    payout = _to(WAITER, [_pay_id(CARD)], amount=CARD_TIP, t=40)
    refunded = _reversed(CARD, 50)
    report = _corte([refunded], [payout])
    assert report.tips_paid_reversed == CARD_TIP
    assert report.tips_paid_reversed_items == [
        p.TipPaidReversed(
            order_id=CARD.id, folio=CARD.folio, payment_id=_pay_id(CARD),
            method=p.PaymentMethod.card, tip=CARD_TIP, staff_id=WAITER, payout_id=payout.id,
            reversed_at=at(50),
        )
    ]  # fmt: skip
    # never owed again, never clawed back: the payout still counts as paid out of the drawer
    assert report.tips_owed_to_waiters == 0
    assert report.tips_paid_to_waiters == CARD_TIP
    assert report.expected_cash == FLOAT - CARD_TIP
    assert tips_owed_of(refunded.payments, [refunded], [payout]) == 0
    # the payout still holds the tip it paid, so no other payout can pay it again
    assert tips_paid_of([payout], orders=[refunded]) == {_pay_id(CARD): payout.id}


def test_a_refund_before_the_payout_ends_the_same_and_the_late_payout_is_flagged() -> None:
    refunded_first = _reversed(CARD, 30)
    payout = _to(WAITER, [_pay_id(CARD)], amount=CARD_TIP, t=40)
    report = _corte([refunded_first], [payout])
    assert report.tips_paid_reversed == CARD_TIP
    assert [i.payout_id for i in report.tips_paid_reversed_items] == [payout.id]
    # the server held the reversal when the payout came: flagged on arrival (#1632)
    held = _arrive([refunded_first], payout)
    assert SyncFlag.tip_not_theirs in held[payout.id].flags


def test_a_cash_tip_taken_at_the_drawer_refunded_after_its_payout_is_listed() -> None:
    doc = _drawer()
    payout = _to(WAITER, [_pay_id(doc)], t=40)
    refunded = _reversed(doc, 50)
    report = _corte([refunded], [payout])
    assert report.tips_paid_reversed == TIP
    (row,) = report.tips_paid_reversed_items
    assert (row.method, row.tip, row.staff_id, row.payout_id) == (
        p.PaymentMethod.cash, TIP, WAITER, payout.id,
    )  # fmt: skip
    # the sale and its tip went back to the customer and the tip also went to Pedro: the drawer
    # really is short of the tip twice over, and the corte says why
    assert report.expected_cash == FLOAT - TIP
    assert report.tips_owed_to_waiters == 0
    assert _corte([doc], [payout]).expected_cash == FLOAT + SALE  # before the refund


def test_nothing_is_listed_without_a_reversal_or_without_a_payout_that_paid_it() -> None:
    payout = _to(WAITER, [_pay_id(CARD)], amount=CARD_TIP, t=40)
    assert _corte([CARD], [payout]).tips_paid_reversed_items == []
    assert _corte([_reversed(CARD)], []).tips_paid_reversed == 0
    # a payout to another waiter paid nothing of it (#1591), so nothing was paid unearned
    to_ana = _to(ANA, [_pay_id(CARD)], amount=CARD_TIP, t=40)
    assert _corte([_reversed(CARD)], [to_ana]).tips_paid_reversed == 0
    # a payout held as not a cashier's pays nothing either (`payout_stands`)
    held = payout.model_copy(update={"flags": [SyncFlag.permission_missing]})
    assert _corte([_reversed(CARD)], [held]).tips_paid_reversed == 0


def test_the_payment_s_drawer_lists_it_whichever_drawer_paid_the_tip() -> None:
    elsewhere = _to(WAITER, [_pay_id(CARD)], amount=CARD_TIP, t=40, into=OTHER)
    report = _corte([_reversed(CARD)], [elsewhere])
    assert report.tips_paid_reversed == CARD_TIP
    assert report.tips_paid_to_waiters == 0  # the cash left the other drawer


def test_any_order_of_arrival_and_any_device_ends_the_same() -> None:
    """Two registers: one took the card and its tip, another refunded it; a third paid the tip
    out. Whatever reaches the server or a tablet first, and whichever payouts it holds, the
    corte and the list end the same."""
    payout = _to(WAITER, [_pay_id(CARD)], amount=CARD_TIP, t=40)
    second = _to(WAITER, [_pay_id(CARD)], n=2, amount=CARD_TIP, t=45, into=OTHER)
    refunded = _reversed(CARD, 50)
    results = set()
    for moves in permutations([payout, second]):
        report = _corte([refunded], list(moves))
        rows = paid_then_reversed(refunded.payments, [refunded], list(moves))
        results.add((report.tips_paid_reversed, tuple(r.payout_id for r in rows),
                     tuple(i.payout_id for i in report.tips_paid_reversed_items)))  # fmt: skip
    # the earliest payout is the one that paid it, the other paid twice (`duplicate_hand_in`)
    assert results == {(CARD_TIP, (payout.id,), (payout.id,))}
    # a refund dated before the payout or after it is the same set-once fact on the payment
    early, late = _corte([_reversed(CARD, 30)], [payout]), _corte([_reversed(CARD, 60)], [payout])
    assert early.tips_paid_reversed == late.tips_paid_reversed == CARD_TIP


def test_the_paying_and_the_refunding_tablets_merge_to_the_same_list_in_either_order() -> None:
    """The register that took the card and the one that refunded it push their copies of the
    order in either order: the stored order, and so the corte, end the same."""
    refunded = _reversed(CARD, 50)
    payout = _to(WAITER, [_pay_id(CARD)], amount=CARD_TIP, t=40)
    ends = set()
    for pushes in permutations([CARD, refunded]):
        held: p.Order | None = None
        for pushed in pushes:
            held = merge_order(held, pushed, KNOWS).document
        assert held is not None
        report = _corte([held], [payout])
        ends.add(
            (report.tips_paid_reversed, tuple(i.payout_id for i in report.tips_paid_reversed_items))
        )
    assert ends == {(CARD_TIP, (payout.id,))}


def test_two_refunds_in_the_same_millisecond_list_by_payment_id_as_the_tablet_does() -> None:
    """Skeptic review round 1: the tablet reads an instant to the millisecond (`Date.parse`), so
    two refunds within one millisecond are listed by the payment's id on both."""
    card, drawer = CARD, _drawer()
    first, second = sorted([card, drawer], key=lambda d: str(_pay_id(d)))
    # the payment listed first by id is refunded later within the same millisecond
    docs = [_reversed(first, 50.0009), _reversed(second, 50.0001)]
    payouts = [
        _to(WAITER, [_pay_id(card)], amount=CARD_TIP, t=40),
        _to(WAITER, [_pay_id(drawer)], n=2, t=41),
    ]
    payments = [pay for d in docs for pay in d.payments]
    rows = paid_then_reversed(payments, docs, payouts)
    assert [r.payment_id for r in rows] == [_pay_id(first), _pay_id(second)]
