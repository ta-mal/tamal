"""#1521 (proposed, recommended default "como-el-corte"): a shift closed before another open
shift's receipt of a waiter's cash reached its tablet (#1511, `is_cross_receipt`) listed that
cash as left with her (`ShiftClose.hand_ins_left`). Since v0.100.0 the close records her payments
with their worth (`HandInLeft.payments`, `short`, `spare`), and what it left is read as the corte
reads it now (`left_cash.left_by_close`): a late receipt takes off at most the worth of the
payments it covers, and a correction that lowers one puts the cash back.

- A receipt of the left cash above that is `duplicate_hand_in`, whichever arrives first, and
  the snapshot's `left_shifts` drops an older shift once it is all received.
- The reviewer's two cases of #1525: Ana holds P1 = 100.00 and P2 = 50.00; a 120.00 receipt of
  P1 arrives after a close that left 150.00 (50.00 is left, so a manager's 50.00 receipt is no
  second one, and more is); a manager lowers a receipt the close knew of by 50.00 (30.00 more
  is left with her).

Shifts as in `test_cash_any_shift_1511`: `OLD` (8-1) is where Ana's tablet charged, `NEW` (8-2)
the open drawer that received P1; `LATER` (8-3) receives what the close left. Fixed clocks.
"""

import datetime as dt
from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, DEVICE0, MANAGER, WAITER, at, shift, shift_close, uid
from test_cash_any_shift_1511 import KNOWS, NEW, OLD, _fix, _paid, _pay_id, _receipt
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import LEFT_SHIFTS_DAYS
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.shifts import left_shifts
from tamal_pos_core.table_cash import left_received_of

P1, P2 = _paid(1, 10000, OLD, 25), _paid(2, 5000, OLD, 26)
LATER = shift(3, t=70, device_id=UUID(int=22))
LISTED = [
    p.LeftPayment(payment_id=_pay_id(P1), amount=10000),
    p.LeftPayment(payment_id=_pay_id(P2), amount=5000),
]


def _closed(amount: int) -> p.Shift:
    """`OLD` closed by a manager, leaving `amount` with Ana and listing P1 and P2."""
    left = p.HandInLeft(staff_id=WAITER, amount=amount, payments=LISTED)
    close = shift_close(60, by=MANAGER).model_copy(update={"hand_ins_left": [left]})
    return shift(1, t=60, close=close)


KNEW_NOTHING = _closed(15000)
"""The close made before the 120.00 receipt reached the closing tablet."""
KNEW = _closed(5000)
"""The close made after it: P2 is all that is left."""


def _late(n: int = 1, amount: int = 12000, covers: UUID | None = None) -> p.CashMovement:
    """`NEW`'s receipt of Ana's cash (P1 unless `covers`), made while `OLD` was open: a
    manager's, so it stands."""
    receipt = _receipt(n, amount, [covers or _pay_id(P1)], t=50)
    return receipt.model_copy(update={"authorized_by": MANAGER})


def _left(n: int, amount: int) -> p.CashMovement:
    """`LATER`'s receipt of the cash the close of `OLD` left with Ana (a manager's)."""
    return p.CashMovement(
        id=uid(7, n),
        shift_id=LATER.id,
        kind=p.CashMovementKind.cash_in,
        amount=amount,
        reason_code="waiter_hand_in",
        from_staff_id=WAITER,
        from_shift_id=OLD.id,
        created_at=at(80),
        created_by=CASHIER,
        authorized_by=MANAGER,
        device_id=DEVICE0,
    )


def _flags(
    closed: p.Shift, stored: list[p.CashMovement], *pushed: p.CashMovement
) -> dict[UUID, list[SyncFlag]]:
    """The flags the server gives `pushed`, holding `closed`, `NEW`, `LATER` and `stored`, read
    as the real API reads them (`push_apply`, skeptic review): only what names the shifts the
    push's movements name, or that the movements its corrections point at name."""
    aims = {m.corrects_id for m in pushed if m.corrects_id is not None}
    corrected = {m.id: m for m in stored if m.id in aims}
    named = {m.from_shift_id for m in [*pushed, *corrected.values()] if m.from_shift_id}
    naming = {m.id for m in stored if m.from_shift_id in named}
    loaded = [m for m in stored if m.id in naming or m.corrects_id in naming]
    merged = merge_push(
        push(*pushed, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (closed, NEW, LATER)}),
        replace(
            KNOWS,
            left_received=left_received_of(loaded),
            cross_receipts={m.id: m for m in loaded},
            corrected=corrected,
        ),
    )
    return {r.id: r.flags for r in merged.results}


def _twice(flags: list[SyncFlag]) -> bool:
    return SyncFlag.duplicate_hand_in in flags


def test_a_late_receipt_above_what_it_covers_takes_off_only_that() -> None:
    """Reviewer case 1: the close left 150.00 and knew of no receipt; the 120.00 one of P1
    leaves 50.00. A manager's 50.00 receipt is the only one; more is a second receipt of the
    same cash. As if the close had known of it, so the flag does not hang on the order."""
    late = _late()
    for closed in (KNEW_NOTHING, KNEW):
        assert not _twice(_flags(closed, [late], _left(2, 5000))[uid(7, 2)])
        assert _twice(_flags(closed, [late], _left(2, 5001))[uid(7, 2)])
        assert _twice(_flags(closed, [late], _left(2, 15000))[uid(7, 2)])
    # the late receipt earlier in the same push counts too
    flags = _flags(KNEW_NOTHING, [], late, _left(2, 15000))
    assert (_twice(flags[late.id]), _twice(flags[uid(7, 2)])) == (False, True)


def test_a_late_receipt_of_cash_already_received_is_the_second_one() -> None:
    """The other order: the close's 150.00 was received, then the 120.00 receipt of P1 made
    while the shift was open arrives. Two drawers count P1: the late one is flagged."""
    got = _left(2, 15000)
    assert _twice(_flags(KNEW_NOTHING, [got], _late())[uid(7, 1)])
    # held as a cashier's (the named shift is closed): stored, still told apart
    cashiers = _late().model_copy(update={"authorized_by": None})
    flags = _flags(KNEW_NOTHING, [got], cashiers)[uid(7, 1)]
    assert _twice(flags) and SyncFlag.permission_missing in flags
    # only 50.00 received of it: the late receipt leaves exactly that, no second receipt
    assert not _twice(_flags(KNEW_NOTHING, [_left(2, 5000)], _late())[uid(7, 1)])
    # a payment the close does not list takes nothing off
    other = _late(covers=uid(9, 99))
    assert not _twice(_flags(KNEW_NOTHING, [got], other)[uid(7, 1)])


def test_a_correction_lowering_a_known_receipt_puts_the_cash_back() -> None:
    """Reviewer case 2: the close knew of the 120.00 receipt (50.00 left); a manager lowers it
    to 70.00, so P1 is 30.00 short and 80.00 is left with Ana. A cashier's correction after the
    close is held and lowers nothing."""
    late = _late()
    lowered = _fix(3, late, -5000).model_copy(update={"authorized_by": MANAGER})
    for stored in ([late, lowered], [late]):
        pushed = [_left(2, 8000)] if len(stored) == 2 else [lowered, _left(2, 8000)]
        assert not _twice(_flags(KNEW, stored, *pushed)[uid(7, 2)])
    assert _twice(_flags(KNEW, [late, lowered], _left(2, 8001))[uid(7, 2)])
    held = _fix(3, late, -5000)
    assert _twice(_flags(KNEW, [late], held, _left(2, 8000))[uid(7, 2)])
    assert SyncFlag.permission_missing in _flags(KNEW, [late], held)[held.id]


def test_a_correction_raising_a_receipt_of_cash_already_received_is_flagged() -> None:
    """Skeptic review: the close knew of a 70.00 receipt of P1, so 80.00 was left, and a manager
    received it. A manager's +50.00 correction of that receipt then takes what is left to 50.00:
    the same cash received twice, whichever arrives first."""
    seventy = _late(amount=7000)
    close = _closed(8000)
    raised = _fix(3, seventy, 5000).model_copy(update={"authorized_by": MANAGER})
    got = _left(2, 8000)
    assert _twice(_flags(close, [seventy, got], raised)[raised.id])
    assert _twice(_flags(close, [seventy, raised], got)[got.id])
    # one that lowers it takes nothing off: no flag
    lowered = _fix(3, seventy, -1000).model_copy(update={"authorized_by": MANAGER})
    assert not _twice(_flags(close, [seventy, got], lowered)[lowered.id])


def test_an_older_shift_leaves_the_snapshot_once_its_cash_is_all_received() -> None:
    """`left_shifts`: past `LEFT_SHIFTS_DAYS` a closed shift stays only while what it left is
    not all received; a late receipt counts as the corte reads it."""
    now = at(60) + dt.timedelta(days=LEFT_SHIFTS_DAYS + 1)
    late = _late()
    assert left_shifts([KNEW_NOTHING], [late, _left(2, 5000)], now=now) == []
    assert left_shifts([KNEW_NOTHING], [late, _left(2, 4999)], now=now) == [KNEW_NOTHING]
    lowered = _fix(3, late, -5000).model_copy(update={"authorized_by": MANAGER})
    assert left_shifts([KNEW], [late, lowered, _left(2, 5000)], now=now) == [KNEW]
    assert left_shifts([KNEW], [late, lowered, _left(2, 8000)], now=now) == []
