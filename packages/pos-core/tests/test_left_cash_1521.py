"""#1521 (proposed, "como-el-corte"): what a close records of a waiter's cash
(`left_cash.hand_in_left`) read again with the receipts of other open shifts' drawers
(`left_cash.left_pending`) is the corte's `pending` of the shift with every receipt
(`table_cash`), whichever of them the closing tablet had pulled: the flag on a receipt of the
left cash never hangs on the order receipts arrive in.

Shifts and builders as in `test_cash_any_shift_1511` (`OLD` charged, `NEW` received); fixed clocks.
"""

from itertools import combinations
from uuid import UUID

import pytest
from pos_documents import MANAGER, WAITER, uid
from test_cash_any_shift_1511 import NEW, OLD, _fix, _paid, _pay_id, _receipt

from tamal_contracts import pos as p
from tamal_pos_core.left_cash import hand_in_left, left_by_close, left_pending
from tamal_pos_core.shifts import table_cash_of

P1, P2, P3 = _paid(1, 10000, OLD, 25), _paid(2, 5000, OLD, 26), _paid(3, 2000, OLD, 27)
ORDERS = [P1, P2, P3]


def _own(n: int, amount: int, covers: list[UUID]) -> p.CashMovement:
    """`OLD`'s own cashier's receipt of Ana's cash."""
    doc = _receipt(n, amount, covers, t=40).model_dump() | {
        "shift_id": OLD.id,
        "from_shift_id": None,
    }
    return p.CashMovement.model_validate(doc)


def _away(n: int, amount: int, covers: list[UUID]) -> p.CashMovement:
    return _receipt(n, amount, covers, t=41).model_copy(update={"authorized_by": MANAGER})


def _pending(moves: list[p.CashMovement]) -> int:
    row = table_cash_of(OLD, ORDERS, moves, shifts=[OLD, NEW]).by_person.get(WAITER)
    return row.pending if row is not None else 0


ONE, TWO, THREE = (_pay_id(o) for o in ORDERS)
AWAY = _away(1, 12000, [ONE])
CASES = {
    # reviewer case 1: a receipt above the payment it covers
    "over": ([], [AWAY]),
    # one below it: what it fell short of is still hers
    "short": ([], [_away(1, 7000, [ONE])]),
    # the shift's own receipt fell short; another drawer's above makes it up
    "own short, away over": ([_own(4, 4000, [TWO])], [AWAY]),
    # the shift's own receipt above, another drawer's below: the own spare fills it
    "own spare, away short": ([_own(4, 6000, [TWO])], [_away(1, 9000, [ONE])]),
    # reviewer case 2: a correction lowering a receipt, and one raising it
    "lowered": ([], [AWAY, _fix(5, AWAY, -5000).model_copy(update={"authorized_by": MANAGER})]),
    "raised": ([], [AWAY, _fix(5, AWAY, 3000).model_copy(update={"authorized_by": MANAGER})]),
    # two drawers, two payments
    "two drawers": ([], [_away(1, 10000, [ONE]), _away(2, 1500, [THREE])]),
}


@pytest.mark.parametrize("name", sorted(CASES))
def test_the_close_read_again_is_the_corte_whatever_it_knew(name: str) -> None:
    own, aways = CASES[name]
    every = [*own, *aways]
    live = _pending(every)
    for k in range(len(aways) + 1):
        for known in combinations(aways, k):
            row = table_cash_of(OLD, ORDERS, [*own, *known], shifts=[OLD, NEW]).by_person[WAITER]
            left = hand_in_left(WAITER, row)
            if left is None:  # it left nothing: no receipt of it, nothing to read
                continue
            assert left.amount == row.pending
            assert left_pending(OLD.id, left, every) == live, (name, known)


def test_a_held_receipt_takes_nothing_off() -> None:
    row = table_cash_of(OLD, ORDERS, [], shifts=[OLD, NEW]).by_person[WAITER]
    left = hand_in_left(WAITER, row)
    assert left is not None and left.amount == 17000
    held = AWAY.model_copy(update={"flags": [p.SyncFlag.permission_missing]})
    assert left_pending(OLD.id, left, [held]) == 17000
    assert left_pending(OLD.id, left, [AWAY]) == 7000
    # one of another waiter's cash, or naming another shift, takes nothing off either
    theirs = AWAY.model_copy(update={"from_staff_id": uid(1, 77)})
    assert left_pending(OLD.id, left, [theirs]) == 17000
    assert left_pending(NEW.id, left, [AWAY]) == 17000


def test_a_close_from_before_v0_100_leaves_what_it_says() -> None:
    old = p.HandInLeft(staff_id=WAITER, amount=15000)
    assert left_pending(OLD.id, old, [AWAY]) == 15000
    close = p.ShiftClose.model_validate(
        {
            "at": OLD.opened_at,
            "by": MANAGER,
            "counted_cash": 0,
            "expected_cash": 0,
            "difference": 0,
            "hand_ins_left": [old.model_dump(), old.model_dump()],
        }
    )
    assert left_by_close(OLD.model_copy(update={"close": close}), [AWAY]) == {WAITER: 30000}
    assert left_by_close(OLD, [AWAY]) == {}


def test_the_listed_figures_never_ask_more_than_the_close_could_say() -> None:
    """Security review: a close whose `amount` disagrees with its payments is read by `amount`
    when it says more than they could make, and never above `amount` plus what standing
    corrections of such receipts lowered them by when it says less."""
    huge = [p.LeftPayment(payment_id=ONE, amount=9_000_000_000)]
    small = p.HandInLeft(staff_id=WAITER, amount=100, payments=huge)
    assert left_pending(OLD.id, small, []) == 100
    assert left_pending(OLD.id, small, [_away(1, 50, [ONE])]) == 100
    lowered = _fix(5, _away(1, 50, [ONE]), -30).model_copy(update={"authorized_by": MANAGER})
    assert left_pending(OLD.id, small, [_away(1, 50, [ONE]), lowered]) == 130
    nothing = p.HandInLeft(staff_id=WAITER, amount=50000, payments=[])
    assert left_pending(OLD.id, nothing, []) == 50000
    assert left_pending(OLD.id, nothing.model_copy(update={"short": 50000}), []) == 50000


def test_a_correction_counts_in_its_receipts_shift_only() -> None:
    """Security review: as the snapshot sends them, a correction of another drawer's receipt
    made in some other shift changes nothing."""
    row = table_cash_of(OLD, ORDERS, [], shifts=[OLD, NEW]).by_person[WAITER]
    left = hand_in_left(WAITER, row)
    assert left is not None
    fix = _fix(5, AWAY, -5000).model_copy(update={"authorized_by": MANAGER})
    assert left_pending(OLD.id, left, [AWAY, fix]) == 10000
    elsewhere = fix.model_copy(update={"shift_id": uid(9, 99)})
    assert left_pending(OLD.id, left, [AWAY, elsewhere]) == 7000


def test_a_payment_is_listed_once() -> None:
    twice = [p.LeftPayment(payment_id=ONE, amount=100)] * 2
    with pytest.raises(ValueError, match="listed once"):
        p.HandInLeft(staff_id=WAITER, amount=100, payments=twice)
