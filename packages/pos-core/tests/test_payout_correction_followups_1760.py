"""#1760 (proposed, recommended default "corrige-su-cajon"), follow-ups of #1758
("pago-sin-corregir"): a correction counts in a drawer only when it corrects, through its chain
of corrections, a movement of that drawer that is not a tip payout.

The tablet writes a correction in its movement's own shift (`correctMovement`) and never of a
payout, so a correction whose chain leaves its drawer (a movement of another drawer, one not held
yet, never sent or refused) or loops is not a tablet's: it counts nowhere, read from the drawer's
own movements alone, so any order of arrival on any number of devices ends with the same drawer.
The server still flags a correction of a payout as it arrives, now through a whole chain of the
corrections it holds (`tip_amount_mismatch`); stored, never refused.

Pedro (WAITER) charged a 100.00 card sale with a 36.83 tip; Carla (CASHIER) runs the drawer
`OPEN` (float 1,500.00); `OTHER` is another register's drawer.
"""

import itertools
from dataclasses import replace
from uuid import UUID

from pos_documents import MANAGER, WAITER, at, uid
from test_payout_corrected_1758 import PAID, _expected, _fix
from test_tip_payout_checks_1591 import SHIFTS, TIP, _ctx, _merge, _to
from test_waiter_tips_1576 import CARD, OPEN, OTHER

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shifts import expected_cash_of

FLOAT = 150000


def _there(fix: p.CashMovement) -> p.CashMovement:
    """The same correction written in the other register's drawer, by that register."""
    return fix.model_copy(update={"shift_id": OTHER.id, "device_id": OTHER.device_id})


def _arrive(*moves: p.CashMovement) -> dict[UUID, p.CashMovement]:
    """Each movement pushed alone by its own register, the card sale already on the server; a
    correction's target is read from what the server holds by then."""
    held: dict[UUID, p.CashMovement] = {}
    for move in moves:
        ctx = replace(_ctx([CARD], list(held.values()), move.device_id), corrected=dict(held))
        held |= {m.id: m for m in _merge(ctx, move)}
    return held


def _other(moves: list[p.CashMovement]) -> int:
    return expected_cash_of(OTHER, [CARD], moves, shifts=list(SHIFTS.values()))


def test_a_correction_in_another_drawer_arriving_before_its_payout_counts_nowhere() -> None:
    payout = _to(WAITER, into=OTHER)
    fix = _fix(1, TIP + 5000, payout.id)  # in Carla's drawer, of the other register's payout
    early = _arrive(fix)
    assert _expected([CARD], list(early.values())) == FLOAT
    held = _arrive(fix, payout)
    assert _expected([CARD], list(held.values())) == FLOAT
    assert _other(list(held.values())) == FLOAT - TIP
    # still stored, never refused; a manager's (#1524), its target not held when it arrived
    assert held[fix.id].flags == [SyncFlag.permission_missing]


def test_a_chained_correction_whose_middle_link_came_first_is_flagged() -> None:
    payout = _to(WAITER)
    first = _fix(1, TIP + 5000, payout.id)
    second = _fix(2, -20000, first.id, t=45)
    held = _arrive(first, payout, second)
    assert SyncFlag.tip_amount_mismatch not in held[first.id].flags  # it came before the payout
    assert held[second.id].flags == [SyncFlag.tip_amount_mismatch]
    assert _expected([CARD], list(held.values())) == PAID


def test_a_chain_through_another_drawer_is_flagged_and_counts_nowhere() -> None:
    payout = _to(WAITER)
    middle = _there(_fix(1, TIP + 5000, payout.id))
    last = _fix(2, -20000, middle.id, t=45)
    held = _arrive(payout, middle, last)
    # in another drawer than its target: a manager's too (skeptic review round 1)
    assert held[middle.id].flags == [SyncFlag.permission_missing, SyncFlag.tip_amount_mismatch]
    assert SyncFlag.tip_amount_mismatch in held[last.id].flags
    assert _expected([CARD], list(held.values())) == PAID
    assert _other(list(held.values())) == FLOAT


def test_a_forged_loop_of_corrections_counts_nowhere() -> None:
    payout = _to(WAITER)
    a = _fix(3, 700, uid(4, 4))
    b = _fix(4, 300, a.id)
    assert _expected([CARD], [payout, a, b]) == PAID


def test_a_correction_of_a_movement_never_sent_counts_nowhere() -> None:
    fix = _fix(1, 5000, uid(3, 99))
    held = _arrive(fix)
    assert held[fix.id].flags == [SyncFlag.permission_missing]
    assert _expected([CARD], list(held.values())) == FLOAT


def test_any_order_of_arrival_on_two_registers_ends_the_same() -> None:
    # Carla's register pays Pedro; the other register sends a correction of that payout in its
    # own drawer, Carla's register one of that correction and one of the payout: in every order,
    # both drawers end the same and no correction ever counts in either, at any step. (A flag is
    # set as each arrives, from what the server holds by then: it may differ by order.)
    payout = _to(WAITER)
    there = _there(_fix(1, TIP + 5000, payout.id))
    chained = _fix(2, -20000, there.id, t=45)
    direct = _fix(3, 4000, payout.id, t=50)
    ends: set[tuple[int, int]] = set()
    for order in itertools.permutations([payout, there, chained, direct]):
        held: dict[UUID, p.CashMovement] = {}
        for n in range(1, len(order) + 1):
            held = _arrive(*order[:n])
            paid = payout.id in held
            assert _expected([CARD], list(held.values())) == (PAID if paid else FLOAT)
            assert _other(list(held.values())) == FLOAT
        ends.add((_expected([CARD], list(held.values())), _other(list(held.values()))))
    assert ends == {(PAID, FLOAT)}


def test_a_cashiers_correction_of_another_drawers_movement_is_a_managers() -> None:
    # skeptic review round 1: it counts in no drawer (nor in the expense), so the server marks it
    # for a manager as it marks one whose target it does not hold (#1524)
    out = p.CashMovement(
        id=uid(3, 2), shift_id=OTHER.id, kind=p.CashMovementKind.cash_out, amount=2000,
        reason_code="compras", created_at=at(35), created_by=OTHER.opened_by,
        device_id=OTHER.device_id,
    )  # fmt: skip
    mine = _fix(1, 500, out.id)
    held = _arrive(out, mine)
    assert held[mine.id].flags == [SyncFlag.permission_missing]
    assert _expected([CARD], list(held.values())) == FLOAT
    assert _other(list(held.values())) == FLOAT - 2000
    theirs = _fix(2, 500, out.id, by=MANAGER)
    assert _arrive(out, theirs)[theirs.id].flags == []
    # the same correction in the cash out's own drawer is the cashier's, and counts
    same = _there(_fix(3, 500, out.id))
    held = _arrive(out, same)
    assert held[same.id].flags == []
    assert _other(list(held.values())) == FLOAT - 2000 + 500


def test_a_correction_of_a_cash_out_still_counts_once_both_arrive() -> None:
    out = p.CashMovement(
        id=uid(3, 1), shift_id=OPEN.id, kind=p.CashMovementKind.cash_out, amount=2000,
        reason_code="compras", created_at=at(35), created_by=OPEN.opened_by,
        device_id=OPEN.device_id,
    )  # fmt: skip
    fix = _fix(1, 500, out.id)
    for order in ((out, fix), (fix, out)):
        assert _expected([CARD], list(_arrive(*order).values())) == FLOAT - 2000 + 500
