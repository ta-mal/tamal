"""#1511 (proposed, recommended default "cualquier-turno"): a cashier receives a waiter's cash she
took at the table in ANOTHER open shift of the location (the shift her tablet charged into).

- The receipt is a `cash_in` in the receiving shift that names her (`from_staff_id`), the shift
  the cash was charged in (`from_shift_id`) and the payments (`covers_payment_ids`): its cash is
  in the receiving drawer's expected cash and no hand-in there; in the charged shift the covered
  payments are hers to hand over no more, and they stay that shift's sales.
- It is a cashier's (`pos.cash_movement`), not a manager's; it never counts as received after a
  close; a receipt covering a payment another stored receipt covers is `duplicate_hand_in`.

Shift `OLD` (id 8-1, device 20) is an open shift nobody closed; `NEW` (id 8-2, device 21) the
cashier's newest, both float 1,500.00. Ana's tablet charged 130.00 into `OLD`.
"""

from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    shift,
    shift_close,
    uid,
)
from pydantic import ValidationError
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import StoredDocuments, merge_cash_movement, merge_push
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of, left_receipts
from tamal_pos_core.table_cash import (
    covered_payments_of,
    left_received_of,
    received_after_close,
)

OLD = shift(1, t=20)
NEW = shift(2, t=30, device_id=UUID(int=21))
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def _paid(i: int, amount: int, into: p.Shift, t: float) -> p.Order:
    pay = payment(i, amount, method="cash", t=t, device=1, shift_id=into.id)
    pay = pay.model_copy(update={"created_by": WAITER, "at_table": True})
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=t + 1, device=1)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def _pay_id(o: p.Order) -> UUID:
    return o.payments[0].id


def _receipt(
    n: int, amount: int, covers: list[UUID], *, into: p.Shift = NEW, t: float = 40
) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=into.id,
        kind=p.CashMovementKind.cash_in,
        amount=amount,
        reason_code="waiter_hand_in",
        from_staff_id=WAITER,
        from_shift_id=OLD.id,
        covers_payment_ids=covers,
        created_at=at(t),
        created_by=CASHIER,
        device_id=DEVICE0,
    )


def _fix(n: int, of: p.CashMovement, amount: int) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=of.shift_id,
        kind=p.CashMovementKind.correction,
        amount=amount,
        reason_code="counted_wrong",
        corrects_id=of.id,
        created_at=at(50),
        created_by=CASHIER,
        device_id=DEVICE0,
    )


def _report(of: p.Shift, orders: list[p.Order], moves: list[p.CashMovement]) -> p.ShiftReport:
    shifts = [OLD, NEW]
    report = shift_report(of, orders, moves, location_name="Centro", names={}, shifts=shifts)
    assert report.expected_cash == expected_cash_of(of, orders, moves, shifts=shifts)
    return report


def _pending(report: p.ShiftReport) -> int | None:
    [mine] = [h for h in report.hand_ins if h.staff_id == WAITER]
    return mine.pending


def test_the_newest_drawer_receives_cash_charged_into_an_older_open_shift() -> None:
    held = _paid(1, 13000, OLD, 25)
    before = _report(OLD, [held], [])
    assert (_pending(before), before.expected_cash) == (13000, 150000)
    got = _receipt(1, 13000, [_pay_id(held)])
    # the receiving drawer: 1,500.00 float + 130.00; no hand-in of its own
    now = _report(NEW, [held], [got])
    assert (now.expected_cash, now.hand_ins) == (163000, [])
    # the shift it was charged in: still its sale, nothing pending, its drawer as it was
    after = _report(OLD, [held], [got])
    assert _pending(after) == 0
    assert after.expected_cash == 150000
    assert [m.amount for m in after.by_method if m.method is p.PaymentMethod.cash] == [13000]


def test_only_the_payments_it_covers_leave_her_hand_in_the_old_shift() -> None:
    first, second = _paid(1, 13000, OLD, 25), _paid(2, 5000, OLD, 26)
    got = _receipt(1, 13000, [_pay_id(first)])
    assert _pending(_report(OLD, [first, second], [got])) == 5000


def test_a_correction_that_lowers_it_leaves_the_rest_hers() -> None:
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 13000, [_pay_id(held)])
    # corrected by -30.00 in the receiving drawer: she still has 30.00 to hand over
    assert _pending(_report(OLD, [held], [got, _fix(2, got, -3000)])) == 3000
    assert _report(NEW, [held], [got, _fix(2, got, -3000)]).expected_cash == 160000


def test_it_makes_up_what_the_shifts_own_receipt_fell_short_of() -> None:
    held = _paid(1, 13000, OLD, 25)
    own = _receipt(1, 13000, [_pay_id(held)], t=40).model_dump() | {
        "shift_id": OLD.id,
        "from_shift_id": None,
    }
    mine = p.CashMovement.model_validate(own)
    lowered = _fix(2, mine, -3000)
    assert _pending(_report(OLD, [held], [mine, lowered])) == 3000
    # the newest drawer receives the 30.00 still owed: it names no payment (all are covered)
    rest = _receipt(3, 3000, [], t=45)
    assert _pending(_report(OLD, [held], [mine, lowered, rest])) == 0
    assert _report(NEW, [held], [mine, lowered, rest]).expected_cash == 153000


def test_the_shifts_own_receipt_makes_up_what_it_fell_short_of() -> None:
    """Skeptic round 1: the other drawer's receipt is corrected down; the old shift's own cashier
    receives the 30.00 still owed (naming no payment): it stays in the old drawer, she owes 0."""
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 13000, [_pay_id(held)])
    lowered = _fix(2, got, -3000)
    assert _pending(_report(OLD, [held], [got, lowered])) == 3000
    own = _receipt(3, 3000, [], t=45).model_dump() | {"shift_id": OLD.id, "from_shift_id": None}
    rest = p.CashMovement.model_validate(own)
    after = _report(OLD, [held], [got, lowered, rest])
    assert (_pending(after), after.expected_cash) == (0, 153000)


def test_a_receipt_naming_drawer_cash_makes_up_nothing() -> None:
    """Security round 2: a receipt here above what it covers because it names a payment the
    server stored as plain drawer cash is taken back, whatever another drawer fell short of."""
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 100, [_pay_id(held)])
    own = _receipt(3, 5000, [uid(9, 9)], t=45).model_dump() | {
        "shift_id": OLD.id,
        "from_shift_id": None,
    }
    after = _report(OLD, [held], [got, p.CashMovement.model_validate(own)])
    assert (_pending(after), after.expected_cash) == (12900, 150000)


def test_it_is_never_received_after_a_close() -> None:
    got = _receipt(1, 13000, [uid(9, 1)])
    assert received_after_close(OLD.id, [got]) == {}
    assert left_received_of([got]) == {}


def test_it_is_a_cashiers_not_a_managers() -> None:
    flags = merge_cash_movement(None, _receipt(1, 13000, [uid(9, 1)]), KNOWS).result.flags
    assert SyncFlag.permission_missing not in flags
    assert SyncFlag.duplicate_hand_in not in flags


def test_naming_a_shift_the_server_holds_closed_is_still_a_managers() -> None:
    """Security review: a closed corte's cash keeps #1487's manager rule, payments named or not."""
    closed = shift(1, t=60, close=shift_close(60, 150000))
    held = replace(KNOWS, closed_shifts={OLD.id: closed})
    alone = merge_cash_movement(None, _receipt(1, 13000, [uid(9, 1)]), held).result.flags
    assert SyncFlag.permission_missing in alone
    with_manager = _receipt(2, 13000, [uid(9, 1)]).model_copy(update={"authorized_by": MANAGER})
    assert SyncFlag.permission_missing not in (
        merge_cash_movement(None, with_manager, held).result.flags
    )


def test_one_flagged_as_not_a_cashiers_receives_nothing_in_the_shift_it_names() -> None:
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 13000, [_pay_id(held)]).model_copy(
        update={"flags": [SyncFlag.permission_missing]}
    )
    assert _pending(_report(OLD, [held], [got])) == 13000
    # its cash is still in its own drawer
    assert _report(NEW, [held], [got]).expected_cash == 163000


def test_a_payment_another_receipt_covers_is_flagged_received_twice() -> None:
    held = replace(KNOWS, covered_payments={uid(9, 1): uid(7, 9)})
    flags = merge_cash_movement(None, _receipt(1, 13000, [uid(9, 1)]), held).result.flags
    assert SyncFlag.duplicate_hand_in in flags
    # its own id is not another receipt (the same receipt sent again)
    mine = replace(KNOWS, covered_payments={uid(9, 1): uid(7, 1)})
    again = merge_cash_movement(None, _receipt(1, 13000, [uid(9, 1)]), mine).result.flags
    assert SyncFlag.duplicate_hand_in not in again


def test_two_receipts_of_one_payment_in_one_push_flag_the_second() -> None:
    first = _receipt(1, 13000, [uid(9, 1)])
    # the old shift's own cashier receives the same payment later
    own = _receipt(2, 13000, [uid(9, 1)], t=41).model_dump() | {
        "shift_id": OLD.id,
        "from_shift_id": None,
    }
    second = p.CashMovement.model_validate(own)
    merged = merge_push(
        push(first, second, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (OLD, NEW)}),
        KNOWS,
    )
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.duplicate_hand_in not in flags[first.id]
    assert SyncFlag.duplicate_hand_in in flags[second.id]


def test_covered_payments_keep_the_earliest_receipt() -> None:
    late = _receipt(2, 13000, [uid(9, 1)], t=45)
    early = _receipt(1, 13000, [uid(9, 1), uid(9, 2)], t=40)
    assert covered_payments_of([late, early]) == {uid(9, 1): early.id, uid(9, 2): early.id}


def test_a_snapshot_sends_the_receipts_that_name_an_open_shift() -> None:
    got = _receipt(1, 13000, [uid(9, 1)])
    fixed = _fix(2, got, -3000)
    assert left_receipts([got, fixed], [OLD]) == [got, fixed]


@pytest.mark.parametrize(
    "update",
    [
        {"kind": p.CashMovementKind.write_off, "reason_code": "lost"},
        {"from_shift_id": NEW.id},
        {"from_staff_id": None},
    ],
)
def test_it_has_one_shape(update: dict[str, object]) -> None:
    good = _receipt(1, 13000, [uid(9, 1)]).model_dump()
    with pytest.raises(ValidationError):
        p.CashMovement.model_validate(good | update)
