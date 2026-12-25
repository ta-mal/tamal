"""#1522 (follow-up of #1511, "cualquier-turno", proposed): a waiter's cash charged into a shift
and received in another open shift's drawer (`is_cross_receipt`). The corte of the shift it was
charged in says how much of her cash other drawers received (`HandIn.received_elsewhere`), their
standing corrections applied, never one the server held.

Shifts and builders as in `test_cash_any_shift_1511`: `OLD` (8-1) is where Ana's tablet charged
130.00, `NEW` (8-2) the drawer that received it.
"""

from pos_documents import WAITER
from test_cash_any_shift_1511 import OLD, _fix, _paid, _pay_id, _receipt, _report

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag

HELD = [SyncFlag.permission_missing]


def _row(report: p.ShiftReport) -> p.HandIn:
    [mine] = [h for h in report.hand_ins if h.staff_id == WAITER]
    return mine


def test_the_corte_says_what_another_drawer_received() -> None:
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 13000, [_pay_id(held)])
    row = _row(_report(OLD, [held], [got]))
    assert (row.received, row.received_elsewhere, row.pending) == (0, 13000, 0)
    lowered = _fix(2, got, -3000)
    row = _row(_report(OLD, [held], [got, lowered]))
    assert (row.received_elsewhere, row.pending) == (10000, 3000)


def test_a_held_receipt_or_correction_received_nothing_elsewhere() -> None:
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 13000, [_pay_id(held)])
    flagged = got.model_copy(update={"flags": HELD})
    assert _row(_report(OLD, [held], [flagged])).received_elsewhere == 0
    lowered = _fix(2, got, -3000).model_copy(update={"flags": HELD})
    assert _row(_report(OLD, [held], [got, lowered])).received_elsewhere == 13000
