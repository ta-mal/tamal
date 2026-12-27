"""#1656 (proposed, recommended default "retiro-fuerte", waiter loop r19): a cash drop to the safe.

- A drop is a `withdrawal` with the reason `SAFE_DROP_REASON`: it leaves the drawer, so the
  drawer's expected cash ("Debía haber", and Caja's "Efectivo en caja ahora") falls by its amount.
- The corte sums the drops apart (`ShiftReport.safe_drops`, their corrections applied), never
  with a bank deposit or another cash out.
- A drop of more than the drawer holds is stored and flagged, never refused: the corte says by
  how much the drops left the drawer below zero (`ShiftReport.safe_drops_over`).
- It needs `pos.cash_movement`, its maker's or a manager's who typed a PIN, checked by the server.
- Read from the documents alone, so any order of arrival ends the same.

Shift `OPEN` (id 8-1) opens with a float of 1,500.00. Every number is worked out in the comments.
"""

from dataclasses import replace
from itertools import permutations
from typing import Any

from pos_documents import (
    CASHIER,
    CTX,
    MANAGER,
    STAFF,
    WAITER,
    at,
    cash,
    edit,
    event,
    line,
    order,
    payment,
    shift,
    uid,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SAFE_DROP_REASON, SyncFlag
from tamal_pos_core import merge_cash_movement
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of

OPEN = shift(1)  # float 1,500.00
KNOWS = replace(CTX, staff=STAFF)


def _drop(n: int, amount: int, *, t: float = 30, **fields: Any) -> p.CashMovement:
    return cash(
        n,
        amount,
        shift_id=OPEN.id,
        t=t,
        kind=p.CashMovementKind.withdrawal,
        reason_code=SAFE_DROP_REASON,
        **fields,
    )


def _out(n: int, amount: int, reason: str, *, t: float = 20) -> p.CashMovement:
    return cash(n, amount, shift_id=OPEN.id, t=t, reason_code=reason)


def _fix(n: int, of: p.CashMovement, amount: int, *, t: float = 40) -> p.CashMovement:
    return cash(
        n,
        amount,
        shift_id=OPEN.id,
        t=t,
        kind=p.CashMovementKind.correction,
        corrects_id=of.id,
        reason_code=of.reason_code,
    )


def _sale(n: int, amount: int, *, t: float = 10, device: int = 0) -> p.Order:
    pay = payment(n, amount, method="cash", t=t, device=device, shift_id=OPEN.id)
    doc = order([line(n, amount)], payments=[pay], id=uid(9, n), folio=f"A-{n:04d}")
    closing = event(n, "closed", t=t + 1, device=device)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def _report(orders: list[p.Order], moves: list[p.CashMovement]) -> p.ShiftReport:
    report = shift_report(OPEN, orders, moves, location_name="Centro", names={}, shifts=[OPEN])
    assert report.expected_cash == expected_cash_of(OPEN, orders, moves, shifts=[OPEN])
    return report


# The drawer: a drop leaves it, and Debía haber falls by the same amount --------------------------


def test_a_drop_lowers_the_drawer_and_debia_haber_by_its_amount() -> None:
    orders = [_sale(1, 50000)]
    deposit = _out(1, 20000, "bank_deposit")
    before = _report(orders, [deposit])
    # 1,500.00 float + 500.00 cash - 200.00 to the bank = 1,800.00
    assert before.expected_cash == 180000
    after = _report(orders, [deposit, _drop(2, 100000)])
    # less the 1,000.00 drop = 800.00
    assert after.expected_cash == before.expected_cash - 100000 == 80000
    assert after.safe_drops == 100000
    assert after.safe_drops_over == 0


# The corte: drops apart from deposits and other cash outs ----------------------------------------


def test_the_corte_sums_the_drops_apart_from_deposits_and_other_cash_outs() -> None:
    moves = [
        _out(1, 20000, "bank_deposit"),  # a real bank run: a cash out, no drop
        _out(2, 5000, "supplies"),
        # a withdrawal for another reason is no drop either
        cash(3, 7000, shift_id=OPEN.id, kind=p.CashMovementKind.withdrawal, reason_code="change"),
        _drop(4, 50000, t=30),
        _drop(5, 100000, t=35),
    ]
    report = _report([_sale(1, 300000)], moves)
    assert report.safe_drops == 150000  # 500.00 + 1,000.00
    # 1,500.00 + 3,000.00 - 200.00 - 50.00 - 70.00 - 1,500.00 = 2,680.00
    assert report.expected_cash == 268000
    # the corte still lists every movement of the shift, the drops among them
    assert {m.id for m in report.cash_movements} == {m.id for m in moves}


def test_a_correction_of_a_drop_changes_its_corte_line_and_the_drawer_alike() -> None:
    typo = _drop(1, 100000)  # typed 1,000.00 for 100.00
    fixed = _fix(2, typo, 90000)  # 900.00 back into the drawer
    report = _report([], [typo, fixed])
    assert report.safe_drops == 10000
    assert report.expected_cash == 150000 - 10000
    # a correction of another movement is no drop
    other = _out(3, 5000, "supplies")
    report = _report([], [typo, fixed, other, _fix(4, other, 5000)])
    assert report.safe_drops == 10000


# More than the drawer holds: stored and flagged, never refused -----------------------------------


def test_a_drop_of_more_than_the_drawer_holds_is_kept_and_flagged_in_the_corte() -> None:
    over = _drop(1, 200000)  # 2,000.00 out of a drawer of 1,500.00
    stored = merge_cash_movement(None, over, KNOWS)
    assert stored.result.code is None, stored.result  # never refused
    report = _report([], [over])
    assert report.expected_cash == -50000
    assert report.safe_drops == 200000
    assert report.safe_drops_over == 50000
    assert [m.id for m in report.cash_movements] == [over.id]
    # the sale that came in later covers it: the drawer is above zero, nothing is flagged
    assert _report([_sale(1, 60000)], [over]).safe_drops_over == 0


def test_the_flag_says_how_far_the_drawer_is_below_zero_and_blames_no_one_movement() -> None:
    # review R1: a drop the drawer covered, then a supplier paid from it: the corte's drops section
    # says how far "Debía haber" is below zero (all of it), not that the drop was too big
    drop, out = _drop(1, 100000), _out(2, 80000, "supplier_payment")
    report = _report([], [drop, out])
    # 1,500.00 - 1,000.00 - 800.00 = -300.00
    assert report.expected_cash == -30000
    assert report.safe_drops_over == 30000
    # a small drop beside a large cash out: the whole 600.00 below zero, not the drop's 100.00
    report = _report([], [_out(1, 200000, "supplier_payment"), _drop(2, 10000)])
    assert report.expected_cash == -60000
    assert report.safe_drops_over == 60000
    # with no drop the drops section is not printed and nothing is flagged there
    assert _report([], [_out(1, 200000, "supplier_payment")]).safe_drops_over == 0


# The server checks who may take cash out --------------------------------------------------------


def test_a_drop_needs_the_cash_permission_checked_by_the_server() -> None:
    # a waiter holds no `pos.cash_movement`: stored and flagged, never refused
    alone = merge_cash_movement(None, _drop(1, 50000, created_by=WAITER), KNOWS).result
    assert alone.code is None
    assert SyncFlag.permission_missing in alone.flags
    # with a manager's PIN, or by the cashier, no flag
    allowed = _drop(2, 50000, created_by=WAITER, authorized_by=MANAGER)
    assert SyncFlag.permission_missing not in merge_cash_movement(None, allowed, KNOWS).result.flags
    own = _drop(3, 50000, created_by=CASHIER)
    assert merge_cash_movement(None, own, KNOWS).result.flags == []
    # a flagged drop still left the drawer: the corte counts its cash as gone
    report = _report([], [_drop(1, 50000, created_by=WAITER, flags=[SyncFlag.permission_missing])])
    assert report.safe_drops == 50000
    assert report.expected_cash == 100000


# Any order of arrival ends the same --------------------------------------------------------------


def test_two_devices_in_any_order_end_the_same() -> None:
    # the counter tablet drops 1,000.00 and fixes a typo of the next one; a waiter's phone (device
    # 1) charges 400.00 into the same drawer; the corte reads the same whichever arrives first
    first, typo = _drop(1, 100000, t=30), _drop(2, 300000, t=50)
    moves = [first, typo, _fix(3, typo, 250000, t=55)]
    orders = [_sale(1, 40000, t=20, device=1), _sale(2, 10000, t=40)]
    report = _report(orders, moves)
    for o in permutations(orders):
        for m in permutations(moves):
            assert _report(list(o), list(m)) == report
    # 1,500.00 + 400.00 + 100.00 - 1,000.00 - 500.00 = 500.00; drops 1,000.00 + 500.00
    assert report.expected_cash == 50000
    assert report.safe_drops == 150000
    assert report.safe_drops_over == 0
    # stored one by one in any order, each drop keeps the same flags (none)
    for m in permutations([first, typo]):
        assert [merge_cash_movement(None, x, KNOWS).result.flags for x in m] == [[], []]
