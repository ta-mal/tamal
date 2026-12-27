"""#1474 (proposed, recommended default): the gaps the review of #1449 left.

- A close that leaves cash with a waiter (`ShiftClose.hand_ins_left`) is a manager's: a closer
  without `pos.reopen` holds the shift `permission_missing`, never refused.
- The waiter a "Recibir" names (`CashMovement.from_staff_id`) must be staff the server knows.
- A payment the server stores as plain drawer cash though the device marked it at the table says
  so in the push result and on the order (`table_cash_cleared`, a mark that stays).
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
    STRANGER,
    WAITER,
    cash,
    line,
    order,
    payment,
    shift,
    shift_close,
)

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_cash_movement, merge_order, merge_shift

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def _closed(by: UUID, left: list[p.HandInLeft]) -> p.Shift:
    close = shift_close(10, by=by).model_copy(update={"hand_ins_left": left})
    return shift(close=close, t=10)


def _shift_flags(doc: p.Shift) -> list[SyncFlag]:
    merged = merge_shift(None, doc, KNOWS)
    assert merged.document is not None
    assert merged.document.flags == merged.result.flags
    return merged.result.flags


def test_a_cashier_who_closes_leaving_a_waiters_cash_holds_the_shift_for_a_manager() -> None:
    left = [p.HandInLeft(staff_id=WAITER, amount=13000)]
    assert SyncFlag.permission_missing in _shift_flags(_closed(CASHIER, left))


def test_a_manager_may_close_leaving_a_waiters_cash() -> None:
    left = [p.HandInLeft(staff_id=WAITER, amount=13000)]
    assert _shift_flags(_closed(MANAGER, left)) == []


def test_a_close_that_leaves_nothing_needs_no_manager() -> None:
    assert _shift_flags(_closed(CASHIER, [])) == []


def test_a_close_that_leaves_cash_with_someone_the_server_does_not_know_is_flagged() -> None:
    left = [p.HandInLeft(staff_id=STRANGER, amount=500)]
    assert SyncFlag.unknown_staff in _shift_flags(_closed(MANAGER, left))


OTHER_MANAGER = UUID(int=17)
WITH_TWO_MANAGERS = replace(KNOWS, staff={**STAFF, OTHER_MANAGER: ROLE_PERMISSIONS[Role.manager]})


def _recount(left: list[p.HandInLeft]) -> p.Shift:
    close = shift_close(20, 160000, by=MANAGER).model_copy(
        update={
            "recount_reason": "Faltó un billete",
            "opening_float": 150000,
            "hand_ins_left": left,
            # #175: the manager closed it, so another manager allows the recount
            "authorized_by": OTHER_MANAGER,
        }
    )
    return shift(close=close, t=20)


def test_a_recount_keeps_what_the_first_close_left_whatever_it_carries() -> None:
    left = [p.HandInLeft(staff_id=WAITER, amount=13000)]
    stored = merge_shift(None, _closed(MANAGER, left), WITH_TWO_MANAGERS).document
    assert stored is not None
    for carried in (left, []):  # the tablet's own recount, then one that dropped it
        answer = merge_shift(stored, _recount(carried), WITH_TWO_MANAGERS)
        assert answer.document is not None and answer.document.close is not None
        assert answer.document.recount is not None  # the recount stands apart
        assert answer.document.close.hand_ins_left == left
        assert SyncFlag.permission_missing not in answer.result.flags


def test_a_close_from_before_v0_92_reads_as_leaving_nothing() -> None:
    raw = _closed(CASHIER, []).model_dump(mode="json")
    del raw["close"]["hand_ins_left"]
    assert p.Shift.model_validate(raw).close is not None
    assert p.Shift.model_validate(raw).close.hand_ins_left == []  # type: ignore[union-attr]


def test_a_receipt_naming_someone_the_server_does_not_know_is_flagged_unknown_staff() -> None:
    receipt = cash(
        1, 13000, kind=p.CashMovementKind.cash_in, reason_code="waiter_hand_in",
        from_staff_id=STRANGER,
    )  # fmt: skip
    merged = merge_cash_movement(None, receipt, KNOWS, shift())
    assert merged.document is not None
    assert SyncFlag.unknown_staff in merged.result.flags


def test_a_receipt_naming_a_known_waiter_is_clean() -> None:
    receipt = cash(
        1, 13000, kind=p.CashMovementKind.cash_in, reason_code="waiter_hand_in",
        from_staff_id=WAITER,
    )  # fmt: skip
    merged = merge_cash_movement(None, receipt, KNOWS, shift())
    assert merged.result.flags == []


def _marked(by: UUID) -> p.Order:
    pay = payment(1, 1160, method="cash", t=100).model_copy(
        update={"created_by": by, "at_table": True}
    )
    return order([line(1, t=100)], payments=[pay], t=100)


def test_the_push_result_says_when_the_server_stored_table_cash_as_drawer_cash() -> None:
    ctx = replace(CTX, table_cash_staff=frozenset({WAITER}))
    merged = merge_order(None, _marked(CASHIER), ctx)
    assert merged.document is not None
    assert merged.document.payments[0].at_table is False
    assert SyncFlag.table_cash_cleared in merged.result.flags
    assert merged.document.flags == merged.result.flags
    # the mark stays: the device that sends the same order again hears it again
    again = merge_order(merged.document, _marked(CASHIER), ctx)
    assert SyncFlag.table_cash_cleared in again.result.flags


def test_a_waiters_table_cash_kept_as_sent_raises_no_mark() -> None:
    ctx = replace(CTX, table_cash_staff=frozenset({WAITER}))
    merged = merge_order(None, _marked(WAITER), ctx)
    assert SyncFlag.table_cash_cleared not in merged.result.flags
