"""#1758 (proposed, recommended default "pago-sin-corregir"): a tip payout is never corrected.

The tablet never offers "Corregir" on a `tip_payout` (`correctMovement` refuses). A correction
that points at one anyway (a modified or older tablet) is stored, never refused, and:

- it changes nothing in the drawer, on the server and the tablet alike (`expected_cash_of`, the
  app's `expectedCashOf`), so a payout's effect stays its own amount: never below zero (a
  correction above it would have the drawer receive cash from paying a tip) and never more than
  it paid (a correction below it would pay past the tips it names); a mistake shows in the count;
- it is flagged `tip_amount_mismatch` when it arrives and the server holds the payout; one that
  arrives first has no target the server holds, so it is a manager's (`permission_missing`
  without one), as any such correction (#1524);
- the tip stays paid, and the corte's "Pagadas a meseros" stays the payout's amount.

Pedro (WAITER) charged a 100.00 card sale with a 36.83 tip; Carla (CASHIER) runs the drawer
`OPEN` (float 1,500.00) and paid him the tip: the drawer should hold 1,500.00 - 36.83 = 1,463.17.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, MANAGER, WAITER, at, edit, reversal, uid
from test_tip_payout_checks_1591 import ANA, SHIFTS, TIP, _ctx, _handed, _merge, _to
from test_waiter_tips_1576 import CARD, OPEN, OTHER, _pay_id, _report

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shifts import expected_cash_of
from tamal_pos_core.tip_payout import paid_then_reversed, tips_owed_of, tips_paid_of

PAID = 150000 - TIP  # 1,463.17


def _fix(n: int, amount: int, aim: UUID, *, t: float = 40, by: UUID = CASHIER,
         device: UUID | None = None) -> p.CashMovement:  # fmt: skip
    """A correction of `amount` (its signed effect on the drawer) pointing at `aim`."""
    return p.CashMovement(
        id=uid(4, n),
        shift_id=OPEN.id,
        kind=p.CashMovementKind.correction,
        amount=amount,
        reason_code="error_de_captura",
        corrects_id=aim,
        created_at=at(t),
        created_by=by,
        device_id=device or OPEN.device_id,
    )


def _expected(orders: list[p.Order], moves: list[p.CashMovement]) -> int:
    return expected_cash_of(OPEN, orders, moves, shifts=list(SHIFTS.values()))


def _arrive(orders: list[p.Order], *moves: p.CashMovement) -> dict[UUID, p.CashMovement]:
    """Each movement pushed alone by its own register, `orders` already on the server; a
    correction's target is read from what the server holds by then."""
    held: dict[UUID, p.CashMovement] = {}
    for move in moves:
        ctx = replace(_ctx(orders, list(held.values()), move.device_id), corrected=dict(held))
        held |= {m.id: m for m in _merge(ctx, move)}
    return held


def test_a_correction_never_takes_a_payout_below_zero() -> None:
    payout = _to(WAITER)
    above = _fix(1, TIP + 5000, payout.id)  # +86.83: the payout would read -50.00
    assert _expected([CARD], [payout]) == PAID
    assert _expected([CARD], [payout, above]) == PAID


def test_a_correction_never_makes_a_payout_pay_past_its_tips() -> None:
    payout = _to(WAITER)
    below = _fix(1, -10000, payout.id)  # -100.00: the payout would pay 136.83 for a 36.83 tip
    assert _expected([CARD], [payout, below]) == PAID
    report = _report([CARD], [payout, below])
    assert report.tips_paid_to_waiters == TIP
    # the tip stays paid: nothing more is owed to Pedro
    assert tips_paid_of([payout, below], orders=[CARD]) == {_pay_id(CARD): payout.id}
    assert tips_owed_of(CARD.payments, [CARD], [payout, below]) == 0


def test_the_server_flags_a_correction_of_a_payout_it_holds() -> None:
    payout = _to(WAITER)
    held = _arrive([CARD], payout, _fix(1, TIP + 5000, payout.id))
    assert held[payout.id].flags == []
    assert held[uid(4, 1)].flags == [SyncFlag.tip_amount_mismatch]
    # stored, never refused; and still nothing in the drawer
    assert _expected([CARD], list(held.values())) == PAID


def test_a_managers_correction_of_a_payout_is_flagged_too() -> None:
    payout = _to(WAITER)
    fix = _fix(1, -500, payout.id, by=MANAGER)
    held = _arrive([CARD], payout, fix)
    assert held[fix.id].flags == [SyncFlag.tip_amount_mismatch]
    assert _expected([CARD], list(held.values())) == PAID


def test_a_correction_of_such_a_correction_changes_nothing_either() -> None:
    payout = _to(WAITER)
    first = _fix(1, TIP + 5000, payout.id)
    second = _fix(2, -20000, first.id, t=45)  # through the first, at the payout again
    held = _arrive([CARD], payout, first, second)
    assert held[second.id].flags == [SyncFlag.tip_amount_mismatch]
    assert _expected([CARD], list(held.values())) == PAID
    # #1760 (proposed, "corrige-su-cajon"): a loop of forged corrections corrects nothing in the
    # drawer, so it counts nowhere either (it counted until #1760)
    a = _fix(3, 700, uid(4, 4))
    b = _fix(4, 300, a.id)
    assert _expected([CARD], [payout, a, b]) == PAID


def test_a_correction_in_another_drawer_of_a_payout_changes_nothing_once_marked() -> None:
    # the payout is the other register's; a forged correction names this drawer. Each corte and
    # tablet holds only its own drawer's movements; #1760: its target is not one of them, so it
    # counts nowhere, marked or not
    payout = _to(WAITER, into=OTHER)
    fix = _fix(1, TIP + 5000, payout.id)
    held = _arrive([CARD], payout, fix)
    # #1760: a correction of another drawer's movement is a manager's too
    assert held[fix.id].flags == [SyncFlag.permission_missing, SyncFlag.tip_amount_mismatch]
    assert _expected([CARD], [held[fix.id]]) == 150000
    assert _expected([CARD], list(held.values())) == 150000
    # arriving ahead of the payout it has no target the server holds: a manager's; #1760: and
    # it counts nowhere, its target not in this drawer (it counted until #1760)
    early = _arrive([CARD], fix)
    assert early[fix.id].flags == [SyncFlag.permission_missing]
    assert _expected([CARD], [early[fix.id]]) == 150000


def test_a_correction_of_another_movement_still_counts() -> None:
    payout = _to(WAITER)
    out = p.CashMovement(
        id=uid(3, 1), shift_id=OPEN.id, kind=p.CashMovementKind.cash_out, amount=2000,
        reason_code="compras", created_at=at(35), created_by=CASHIER, device_id=OPEN.device_id,
    )  # fmt: skip
    fix = _fix(1, 500, out.id)  # the cash out was 15.00, not 20.00
    held = _arrive([CARD], payout, out, fix)
    assert held[fix.id].flags == []
    assert _expected([CARD], list(held.values())) == PAID - 2000 + 500


def test_two_registers_end_the_same_in_any_order() -> None:
    # Carla's register pays Pedro; another tablet's correction of that payout arrives before or
    # after it: the drawer is the same, and the correction is flagged either way
    payout = _to(WAITER)
    fix = _fix(1, TIP + 5000, payout.id, device=OTHER.device_id)
    after, before = _arrive([CARD], payout, fix), _arrive([CARD], fix, payout)
    for held in (after, before):
        assert _expected([CARD], list(held.values())) == PAID
        assert held[fix.id].flags != []
        assert held[payout.id].flags == []
    assert SyncFlag.tip_amount_mismatch in after[fix.id].flags
    # ahead of its payout it has no target the server holds: a manager's (#1524)
    assert SyncFlag.permission_missing in before[fix.id].flags


def test_a_payout_after_a_refund_stays_its_own_amount() -> None:
    # the card payment is refunded after the payout; a correction would "take the tip back"
    payout = _to(WAITER)
    gone = CARD.payments[0].model_copy(update={"reversal": reversal(50)})
    refunded = edit(CARD, 50, payments=[gone])
    back = _fix(1, TIP, payout.id, t=55)
    moves = [payout, back]
    assert _expected([refunded], moves) == PAID
    (row,) = paid_then_reversed(refunded.payments, [refunded], moves)
    assert (row.tip, row.payout_id) == (TIP, payout.id)


def test_a_payout_after_a_table_hand_over_stays_its_own_amount() -> None:
    # handed to Ana before the payment: the tip is hers, and so is the payout
    hers = _handed(CARD, 5, to=ANA)
    payout = _to(ANA)
    fix = _fix(1, -TIP, payout.id)
    held = _arrive([hers], payout, fix)
    assert held[fix.id].flags == [SyncFlag.tip_amount_mismatch]
    assert _expected([hers], list(held.values())) == PAID
    assert tips_paid_of(list(held.values()), ANA, orders=[hers]) == {_pay_id(hers): payout.id}
