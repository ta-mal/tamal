"""TM-2278 (proposed, recommended default "salida-aviso", waiter loop r156): a Salida of more than
the drawer held follows Retiro's rule (#1656).

- A Salida is a `cash_out`. One typed with a slipped zero (900.00 for 90.00) leaves the drawer
  below zero; the corte then reads "Sobra" by a round number nobody had.
- The server stores it and never refuses it: cash that left is a fact.
- The corte marks it (`ShiftReport.over_drawer_cash_outs`): on a corte whose expected cash is
  below zero, each Salida (less its corrections) at least as large as the amount below zero, so
  the drawer would not be below zero without it. Read from the documents alone, so any order of
  arrival ends the same. The tablet's `apps/app/src/local/overDrawer.ts` is the same rule (shared
  corte vectors).

Shift `OPEN` (id 8-1) opens with a float of 1,500.00. Every number is worked out in the comments.
"""

from dataclasses import replace
from itertools import permutations
from typing import Any

from pos_documents import CTX, STAFF, at, cash, edit, event, line, order, payment, shift, uid

from tamal_contracts import pos as p
from tamal_contracts.pos import SAFE_DROP_REASON
from tamal_pos_core import merge_cash_movement
from tamal_pos_core.over_drawer import over_drawer_cash_outs
from tamal_pos_core.shift_report import shift_report

OPEN = shift(1)  # float 1,500.00
KNOWS = replace(CTX, staff=STAFF)


def _out(n: int, amount: int, *, t: float = 20, **fields: Any) -> p.CashMovement:
    return cash(n, amount, shift_id=OPEN.id, t=t, reason_code="supplies", **fields)


def _fix(n: int, of: p.CashMovement, amount: int, *, t: float = 40) -> p.CashMovement:
    return cash(n, amount, shift_id=OPEN.id, t=t, kind=p.CashMovementKind.correction,
                corrects_id=of.id, reason_code=of.reason_code)  # fmt: skip


def _drop(n: int, amount: int, *, t: float = 30) -> p.CashMovement:
    return cash(n, amount, shift_id=OPEN.id, t=t, kind=p.CashMovementKind.withdrawal,
                reason_code=SAFE_DROP_REASON)  # fmt: skip


def _sale(n: int, amount: int, *, t: float = 10) -> p.Order:
    pay = payment(n, amount, method="cash", t=t, shift_id=OPEN.id)
    doc = order([line(n, amount)], payments=[pay], id=uid(9, n), folio=f"A-{n:04d}")
    closing = event(n, "closed", t=t + 1)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def _report(orders: list[p.Order], moves: list[p.CashMovement]) -> p.ShiftReport:
    return shift_report(OPEN, orders, moves, location_name="Centro", names={}, shifts=[OPEN])


def test_a_salida_of_more_than_the_drawer_is_stored_never_refused() -> None:
    typo = _out(1, 200000)  # 2,000.00 typed out of a drawer of 1,500.00
    stored = merge_cash_movement(None, typo, KNOWS)
    assert stored.result.code is None, stored.result
    assert stored.document == typo


def test_the_corte_marks_the_salida_that_took_the_drawer_below_zero() -> None:
    typo = _out(1, 200000)
    report = _report([], [typo])
    # 1,500.00 - 2,000.00 = -500.00: the Salida alone took it below zero
    assert report.expected_cash == -50000
    assert report.over_drawer_cash_outs == [typo.id]
    # no drop on this corte: Retiro's own mark stays out of it
    assert report.safe_drops_over == 0


def test_a_drawer_at_or_above_zero_marks_nothing() -> None:
    assert _report([], [_out(1, 150000)]).over_drawer_cash_outs == []  # exactly 0.00 left
    # a sale that came in covers it
    assert _report([_sale(1, 60000)], [_out(1, 200000)]).over_drawer_cash_outs == []
    assert _report([], []).over_drawer_cash_outs == []


def test_a_corrected_salida_is_read_as_corrected() -> None:
    typo = _out(1, 200000)
    # Corregir to 90.00: 1,910.00 back in the drawer, which is above zero again
    assert _report([], [typo, _fix(2, typo, 191000)]).over_drawer_cash_outs == []
    # a correction that leaves it at 1,600.00: still 100.00 below zero, still marked
    report = _report([], [typo, _fix(2, typo, 40000)])
    assert report.expected_cash == -10000
    assert report.over_drawer_cash_outs == [typo.id]


def test_only_a_salida_large_enough_to_explain_the_gap_is_marked() -> None:
    small, big = _out(1, 5000, t=10), _out(2, 160000, t=20)
    report = _report([], [small, big])
    # 1,500.00 - 50.00 - 1,600.00 = -150.00: 50.00 alone does not explain it, 1,600.00 does
    assert report.expected_cash == -15000
    assert report.over_drawer_cash_outs == [big.id]
    # a drop took it below zero: Retiro's mark says so; a small Salida is not blamed
    report = _report([], [_drop(3, 160000), small])
    assert report.safe_drops_over == 15000
    assert report.over_drawer_cash_outs == []
    # two Salidas, each large enough: both marked, in id order
    one, two = _out(1, 100000), _out(2, 100000)
    assert _report([], [two, one]).over_drawer_cash_outs == [one.id, two.id]


def test_only_salidas_of_this_shift_are_marked() -> None:
    other = cash(1, 900000, shift_id=uid(8, 2), reason_code="supplies")
    assert over_drawer_cash_outs(OPEN.id, [other], -50000) == []
    # an entry, a withdrawal for another reason or a tip payout is no Salida
    moves = [
        cash(2, 900000, shift_id=OPEN.id, kind=p.CashMovementKind.withdrawal, reason_code="change"),
        cash(3, 900000, shift_id=OPEN.id, kind=p.CashMovementKind.cash_in, reason_code="change"),
    ]
    assert over_drawer_cash_outs(OPEN.id, moves, -50000) == []


def test_any_order_of_arrival_ends_the_same() -> None:
    typo, small = _out(1, 200000, t=20), _out(2, 5000, t=30)
    moves = [typo, small, _fix(3, small, 1000, t=40)]
    orders = [_sale(1, 10000, t=10)]
    report = _report(orders, moves)
    for m in permutations(moves):
        assert _report(orders, list(m)) == report
    # 1,500.00 + 100.00 - 2,000.00 - 40.00 = -440.00
    assert report.expected_cash == -44000
    assert report.over_drawer_cash_outs == [typo.id]
