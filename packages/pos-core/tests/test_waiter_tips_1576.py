"""#1576 (proposed, recommended default "propina-tuya"): a waiter keeps the cash tips she took at
the table, and the cashier pays her card tips from the drawer when she hands in.

- Her hand-in ("Por entregar") is only the cash for sales: a payment at the table is worth its
  `amount` to the drawer, never its `tip` (`table_cash`), in the corte's `pending`, the receipt
  the cashier writes and what a close leaves with her.
- The cashier's "Recibir" also pays her card tips: a `tip_payout` movement that names her
  (`from_staff_id`) and the card payments whose tips it pays (`covers_payment_ids`). It leaves the
  drawer, so the expected cash drops by its amount, whatever its flags (the cash went).
- A card payment's tip is paid by the earliest payout that names it (`tips_paid_of`); a later one
  that names it again is stored and flagged `duplicate_hand_in`, and still left its own drawer.
- A receipt an older tablet wrote with her tips in it counts her tips once: what it received
  above the sale cash it covers is no drawer cash the corte expects.

Shift `OPEN` (id 8-1, device 20) was opened by the cashier with a float of 1,500.00. Pedro (the
waiter, id 11) charged on his phone (device 21). Every number is worked out in the comments.
"""

from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    shift,
    uid,
)
from pydantic import ValidationError
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of, table_cash_of
from tamal_pos_core.table_cash import covered_payments_of
from tamal_pos_core.tip_payout import (
    is_tip_payout,
    paid_twice,
    payouts_of_orders,
    tips_paid_of,
)

OPEN = shift(1)
OTHER = shift(2, device_id=UUID(int=21))
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def _paid(
    i: int, amount: int, *, tip: int = 0, method: str = "cash", table: bool = True
) -> p.Order:
    pay = payment(i, amount, method=method, tip=tip, t=10 + i, device=1, shift_id=OPEN.id)
    pay = pay.model_copy(update={"created_by": WAITER, "at_table": table and method == "cash"})
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=11 + i, device=1)
    return edit(doc, 11 + i, status=p.OrderStatus.closed, closed_at=at(11 + i), events=[closing])


def _pay_id(o: p.Order) -> UUID:
    return o.payments[0].id


def _receipt(n: int, amount: int, covers: list[UUID], *, t: float = 30) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=OPEN.id,
        kind=p.CashMovementKind.cash_in,
        amount=amount,
        reason_code="waiter_hand_in",
        from_staff_id=WAITER,
        covers_payment_ids=covers,
        created_at=at(t),
        created_by=CASHIER,
        device_id=DEVICE0,
    )


def _payout(
    n: int, amount: int, covers: list[UUID], *, into: p.Shift = OPEN, t: float = 31
) -> p.CashMovement:
    return p.CashMovement(
        id=uid(6, n),
        shift_id=into.id,
        kind=p.CashMovementKind.tip_payout,
        amount=amount,
        reason_code="waiter_card_tips",
        from_staff_id=WAITER,
        covers_payment_ids=covers,
        created_at=at(t),
        created_by=CASHIER,
        device_id=into.device_id,
    )


def _report(orders: list[p.Order], moves: list[p.CashMovement]) -> p.ShiftReport:
    shifts = [OPEN, OTHER]
    report = shift_report(OPEN, orders, moves, location_name="Centro", names={}, shifts=shifts)
    assert report.expected_cash == expected_cash_of(OPEN, orders, moves, shifts=shifts)
    return report


# The issue's evening, scaled down: 130.00 of sales in cash at the table with 60.00 of cash tips,
# and a 100.00 card sale with a 36.83 tip.
SALE = _paid(1, 13000, tip=6000)
CARD = _paid(2, 10000, tip=3683, method="card")


def test_her_hand_in_is_only_the_cash_for_sales() -> None:
    report = _report([SALE, CARD], [])
    # the corte still says she took 60.00 of tips in cash, and the card's 36.83 is a card tip
    assert report.hand_ins == [
        p.HandIn(staff_id=WAITER, count=1, amount=13000, tips=6000, received=0, pending=13000)
    ]
    assert report.tips == 9683
    # nothing of it is in the drawer yet: the float
    assert report.expected_cash == 150000
    cash = table_cash_of(OPEN, [SALE, CARD], [], shifts=[OPEN])
    assert cash.by_person[WAITER].collected == 13000
    assert cash.by_person[WAITER].open_payments == ((_pay_id(SALE), 13000),)


def test_receiving_it_puts_the_sale_cash_in_the_drawer_and_settles_her() -> None:
    got = _receipt(1, 13000, [_pay_id(SALE)])
    report = _report([SALE, CARD], [got])
    assert [h.pending for h in report.hand_ins] == [0]
    # 1,500.00 float + 130.00 received
    assert report.expected_cash == 163000


def test_the_card_tip_payout_leaves_the_drawer() -> None:
    got = _receipt(1, 13000, [_pay_id(SALE)])
    paid = _payout(1, 3683, [_pay_id(CARD)])
    report = _report([SALE, CARD], [got, paid])
    # 1,500.00 + 130.00 - 36.83
    assert report.expected_cash == 159317
    # her hand-in does not move: the payout is the drawer's money out, not her cash in
    assert [h.pending for h in report.hand_ins] == [0]
    assert paid in report.cash_movements


def test_a_payout_flagged_for_a_manager_still_left_the_drawer() -> None:
    paid = _payout(1, 3683, [_pay_id(CARD)]).model_copy(
        update={"flags": [SyncFlag.permission_missing, SyncFlag.duplicate_hand_in]}
    )
    assert _report([SALE, CARD], [paid]).expected_cash == 146317


def test_an_older_tablets_receipt_with_her_tips_in_it_counts_the_sale_cash_once() -> None:
    # an app below 0.9.0 asked her for 190.00 (130.00 + 60.00 of tips) and wrote that receipt
    old = _receipt(1, 19000, [_pay_id(SALE)])
    report = _report([SALE, CARD], [old])
    assert [h.pending for h in report.hand_ins] == [0]
    # the drawer expects the sale cash once (1,500.00 + 130.00): her 60.00 of tips is no drawer
    # cash, so the corte shows it as over if she handed it in, never as cash counted twice
    assert report.expected_cash == 163000


def test_a_refund_the_drawer_paid_takes_back_only_the_sale_cash() -> None:
    # the cashier reverses Pedro's covered payment on the register: the drawer gave back the
    # 130.00 it took in; the 60.00 tip was hers and goes back from her hand
    got = _receipt(1, 13000, [_pay_id(SALE)])
    back = reversal(40, by=CASHIER, device_id=DEVICE0)
    gone = edit(SALE, 40, payments=[SALE.payments[0].model_copy(update={"reversal": back})])
    assert _report([gone, CARD], [got]).expected_cash == 150000


def test_tips_paid_keep_the_earliest_payout_in_any_order() -> None:
    first = _payout(1, 3683, [_pay_id(CARD)], t=31)
    later = _payout(2, 3683, [_pay_id(CARD)], into=OTHER, t=35)
    assert tips_paid_of([first, later]) == tips_paid_of([later, first]) == {_pay_id(CARD): first.id}
    # a receipt is no payout
    assert tips_paid_of([_receipt(1, 13000, [_pay_id(SALE)])]) == {}
    assert is_tip_payout(first) and not is_tip_payout(_receipt(1, 13000, []))
    # #1591: the push matches payouts against payouts only (`tip_payout.paid_twice`)
    assert covered_payments_of([later, first]) == {}
    ctx = replace(KNOWS, tip_payouts={first.id: first}, tip_orders={_pay_id(CARD): CARD})
    assert paid_twice(later, ctx) and not paid_twice(first, ctx)


@pytest.mark.parametrize(
    "held", [SyncFlag.permission_missing, SyncFlag.identity_unverified, SyncFlag.unknown_staff]
)
def test_a_payout_held_as_not_a_cashiers_pays_no_tip(held: SyncFlag) -> None:
    # security review: a waiter's own tablet writes a payout of her tips; the server holds it
    # `permission_missing`. It pays nothing, so the cashier's real payout after it is no second one
    forged = _payout(1, 3683, [_pay_id(CARD)], t=31).model_copy(update={"flags": [held]})
    real = _payout(2, 3683, [_pay_id(CARD)], t=35)
    assert tips_paid_of([forged]) == {}
    assert tips_paid_of([real, forged]) == {_pay_id(CARD): real.id}
    ctx = replace(KNOWS, tip_payouts={forged.id: forged})
    assert not paid_twice(real, ctx)
    # its cash still left its drawer
    assert _report([SALE, CARD], [forged]).expected_cash == 146317


def test_a_payout_to_another_waiter_pays_her_nothing() -> None:
    # security review: a payout to Ana that names Pedro's card payment does not pay Pedro
    to_ana = _payout(1, 3683, [_pay_id(CARD)]).model_copy(update={"from_staff_id": CASHIER})
    assert tips_paid_of([to_ana], WAITER) == {}
    assert tips_paid_of([to_ana], CASHIER) == {_pay_id(CARD): to_ana.id}


def test_two_cashiers_paying_the_same_tips_end_the_same_in_any_order() -> None:
    a = _payout(1, 3683, [_pay_id(CARD)], t=31)
    b = _payout(2, 3683, [_pay_id(CARD)], into=OTHER, t=35)
    shifts = {s.id: s for s in (OPEN, OTHER)}

    def arrive(*moves: p.CashMovement) -> dict[UUID, p.CashMovement]:
        stored = StoredDocuments(shifts=shifts)
        held: dict[UUID, p.CashMovement] = {}
        for move in moves:
            ctx = replace(
                KNOWS,
                device_id=move.device_id,
                covered_payments=covered_payments_of(held.values()),
                tip_payouts={m.id: m for m in held.values() if is_tip_payout(m)},
            )
            merged = merge_push(push(move, device_id=move.device_id), stored, ctx)
            held |= {m.id: m for m in merged.cash_movements}
        return held

    one, two = arrive(a, b), arrive(b, a)
    for held in (one, two):
        moves = list(held.values())
        # each drawer paid what it says: 1,500.00 - 36.83 in both
        for drawer in (OPEN, OTHER):
            assert expected_cash_of(drawer, [CARD], moves, shifts=[OPEN, OTHER]) == 146317
        # the earliest payout is the one that paid the tip, whichever arrived first
        assert tips_paid_of(moves) == {_pay_id(CARD): a.id}
        # and exactly one of them is flagged for a manager: the second to arrive
        assert sum(SyncFlag.duplicate_hand_in in m.flags for m in moves) == 1
    assert SyncFlag.duplicate_hand_in in one[b.id].flags
    assert SyncFlag.duplicate_hand_in in two[a.id].flags


def test_a_snapshot_sends_the_payouts_of_the_orders_it_sends() -> None:
    paid = _payout(1, 3683, [_pay_id(CARD)], into=OTHER)
    other = _payout(2, 500, [uid(6, 99)])
    got = _receipt(1, 13000, [_pay_id(SALE)])
    # whatever shift paid it: a device that holds the card's order learns its tip is paid
    assert payouts_of_orders([other, got, paid], [SALE, CARD]) == [paid]
    assert payouts_of_orders([paid], [SALE]) == []


def test_a_payout_names_her_and_the_payments_it_pays() -> None:
    good = _payout(1, 3683, [_pay_id(CARD)])
    for wrong in (
        {"from_staff_id": None, "covers_payment_ids": None},
        {"covers_payment_ids": None},
        {"from_shift_id": OTHER.id},
        {"amount": 0},
    ):
        with pytest.raises(ValidationError):
            p.CashMovement.model_validate(good.model_dump() | wrong)
