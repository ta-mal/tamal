"""#1475, #1485, #1487 item 3 (proposed, recommended default): what the reviews of #1449 and #1474
left of a waiter's cash at the table.

- #1475: a receipt names the payments it covers (`CashMovement.covers_payment_ids`). A covered
  payment reversed later comes out of the drawer; one no receipt covers is still hers.
- #1485: a reversal says the device it was made on (`PaymentReversal.device_id`, set by the
  server). Her cash reversed on the register of its drawer's shift before "Recibir" was paid back
  from the drawer, so she still owes what she took. A waiter deactivated before her phone synced
  keeps her cash at the table hers (`PushContext.table_cash_staff` holds deactivated waiters).
- #1487 item 3: a close that left cash with a waiter deactivated since is not `unknown_staff`.

Shift `OPEN` is the cashier's tablet (device 0, id 20); a waiter's phone is device 1 (id 21).
Every number is worked out by hand in the comments.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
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
    reversal,
    shift,
    shift_close,
    uid,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_cash_movement, merge_order, merge_shift
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of

OPEN = shift(1)  # float 1,500.00
TABLET = UUID(int=20)
PHONE = UUID(int=21)


def _paid(i: int, amount: int, *, back: p.PaymentReversal | None = None) -> p.Order:
    pay = payment(i, amount, method="cash", t=10 + i, device=1, shift_id=OPEN.id)
    pay = pay.model_copy(update={"created_by": WAITER, "at_table": True, "reversal": back})
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=11 + i, device=1)
    return edit(doc, 11 + i, status=p.OrderStatus.closed, closed_at=at(11 + i), events=[closing])


def _pay_id(i: int) -> UUID:
    return uid(6, i, 1)


def _back(t: float, device: UUID | None) -> p.PaymentReversal:
    return reversal(t, by=CASHIER, authorized_by=MANAGER).model_copy(update={"device_id": device})


def _receipt(
    n: int, amount: int, covers: list[UUID] | None, *, who: UUID = WAITER, t: float = 30
) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=OPEN.id,
        kind=p.CashMovementKind.cash_in,
        amount=amount,
        reason_code="waiter_hand_in",
        from_staff_id=who,
        covers_payment_ids=covers,
        created_at=at(t),
        created_by=CASHIER,
        device_id=TABLET,
    )


def _pending(orders: list[p.Order], moves: list[p.CashMovement]) -> tuple[int, int]:
    """(her "Por entregar", the drawer's expected cash), as the server's corte says them."""
    report = shift_report(OPEN, orders, moves, location_name="Centro", names={}, shifts=[OPEN])
    expected = expected_cash_of(OPEN, orders, moves, shifts=[OPEN])
    assert report.expected_cash == expected
    mine = [h for h in report.hand_ins if h.staff_id == WAITER]
    return (mine[0].pending or 0) if mine else 0, expected


# #1475 ------------------------------------------------------------------------------------------


def test_a_refund_after_a_receipt_with_a_newer_payment_she_holds_reads_right() -> None:
    # the issue's case: Pedro takes 100.00, the cashier receives 100.00 naming it, Pedro takes
    # 50.00 at another table, then the first 100.00 is refunded (from the drawer)
    first = _paid(1, 10000, back=_back(40, TABLET))
    newer = _paid(2, 5000)
    got = _receipt(1, 10000, [_pay_id(1)])
    # the drawer: 1,500.00 + 100.00 received - 100.00 refunded = 1,500.00; Pedro still has 50.00
    assert _pending([first, newer], [got]) == (5000, 150000)


def test_a_covered_payment_refunded_on_her_phone_still_comes_out_of_the_drawer() -> None:
    # the receipt put the 100.00 in the drawer, so its refund is the drawer's whoever made it
    first = _paid(1, 10000, back=_back(40, PHONE))
    assert _pending([first], [_receipt(1, 10000, [_pay_id(1)])]) == (0, 150000)


def test_a_receipt_corrected_below_what_it_covers_leaves_the_rest_with_her() -> None:
    # received 100.00 for her 100.00, then corrected by -30.00: she still owes 30.00, and a
    # second receipt of 30.00 that covers no new payment settles it
    held = _paid(1, 10000)
    got = _receipt(1, 10000, [_pay_id(1)])
    fix = got.model_copy(
        update={
            "id": uid(7, 2), "kind": p.CashMovementKind.correction, "amount": -3000,
            "from_staff_id": None, "covers_payment_ids": None, "corrects_id": got.id,
        }
    )  # fmt: skip
    assert _pending([held], [got, fix]) == (3000, 157000)
    rest = _receipt(3, 3000, [], t=31)
    assert _pending([held], [got, fix, rest]) == (0, 160000)


def test_a_receipt_from_before_v0_93_is_still_counted_by_its_amount() -> None:
    # #1449's rule stands for a receipt that names no payments (null): received 100.00 of her
    # 100.00, the sale is refunded: what was received above what she has left the drawer
    first = _paid(1, 10000, back=reversal(40, by=CASHIER))
    assert _pending([first], [_receipt(1, 10000, None)]) == (0, 150000)


# #1485 item 1 -----------------------------------------------------------------------------------


def test_a_refund_on_the_cashiers_register_before_recibir_went_back_from_her_hand() -> None:
    # #1824 (replaces #1485's rule): Pedro takes 100.00; before "Recibir" the cashier reverses it
    # on the register. The cash was never in the drawer, so it went back from Pedro's hand: he
    # owes nothing and the drawer expects its float
    refunded = _paid(1, 10000, back=_back(40, TABLET))
    assert _pending([refunded], []) == (0, 150000)
    # a receipt (an offline register's) that names it anyway put the 100.00 in the drawer, which
    # gives it back: the drawer is whole (1,500.00 + 100.00 - 100.00)
    assert _pending([refunded], [_receipt(1, 10000, [_pay_id(1)])]) == (0, 150000)


def test_her_cash_she_undoes_herself_on_the_register_never_left_her_hand() -> None:
    # a waiter signed in on the register charges 100.00 and taps "Deshacer cobro": no money moved
    undo = reversal(12, by=WAITER, device_id=TABLET).model_copy(
        update={"reason_code": "undo_charge"}
    )
    taken = _paid(1, 10000, back=undo)
    assert _pending([taken], []) == (0, 150000)


def test_a_payment_that_claims_the_registers_device_moves_nothing() -> None:
    # her phone (tampered) says it took the payment on the register: no device is asked (#1824),
    # so the reversal there still moved no money and she owes nothing
    claims = _paid(1, 10000, back=_back(40, TABLET))
    pay = claims.payments[0].model_copy(update={"device_id": TABLET})
    claims = claims.model_copy(update={"payments": [pay]})
    assert _pending([claims], []) == (0, 150000)


def test_a_receipt_worth_more_than_what_it_covers_is_taken_back() -> None:
    # the register named her payment, but the server stored it as plain drawer cash: the drawer
    # holds the 100.00 once (1,500.00 + 100.00), as #1449 took a receipt's excess back
    plain = _paid(1, 10000)
    pay = plain.payments[0].model_copy(update={"at_table": False})
    plain = plain.model_copy(update={"payments": [pay]})
    assert _pending([plain], [_receipt(1, 10000, [pay.id])]) == (0, 160000)


def test_a_refund_on_her_phone_before_recibir_she_paid_herself() -> None:
    refunded = _paid(1, 10000, back=_back(40, PHONE))
    assert _pending([refunded], []) == (0, 150000)


def test_a_refund_from_before_v0_93_names_no_device_and_reads_as_before() -> None:
    refunded = _paid(1, 10000, back=_back(40, None))
    assert _pending([refunded], []) == (0, 150000)


def test_the_server_says_which_device_a_new_reversal_was_made_on() -> None:
    # device 0 (the tablet) pushes a reversal that claims the waiter's phone: the server keeps
    # the device that pushed it, so a device cannot move a refund out of the drawer by its word
    sent = _paid(1, 10000, back=_back(40, PHONE))
    merged = merge_order(_paid(1, 10000), sent, CTX)
    assert merged.document is not None
    back = merged.document.payments[0].reversal
    assert back is not None and back.device_id == CTX.device_id
    # one the server holds keeps its device, whatever a later push says
    again = merge_order(merged.document, sent, replace(CTX, device_id=PHONE))
    assert again.document is not None
    kept = again.document.payments[0].reversal
    assert kept is not None and kept.device_id == CTX.device_id


# #1485 item 2 and #1487 item 3 ------------------------------------------------------------------

FORMER = UUID(int=99)
"""A waiter deactivated since."""

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def test_a_waiter_deactivated_before_her_phone_synced_keeps_her_cash_at_the_table() -> None:
    doc = _paid(1, 10000)
    pay = doc.payments[0].model_copy(update={"created_by": FORMER})
    doc = doc.model_copy(update={"payments": [pay]})
    ctx = replace(KNOWS, table_cash_staff={WAITER, FORMER}, former_staff={FORMER})
    merged = merge_order(None, doc, ctx)
    assert merged.document is not None
    assert merged.document.payments[0].at_table
    assert SyncFlag.table_cash_cleared not in merged.result.flags


def test_a_close_that_left_cash_with_a_waiter_deactivated_since_is_not_unknown_staff() -> None:
    close = shift_close(10, by=MANAGER).model_copy(
        update={"hand_ins_left": [p.HandInLeft(staff_id=FORMER, amount=13000)]}
    )
    closed = shift(close=close, t=10)
    assert SyncFlag.unknown_staff in (merge_shift(None, closed, KNOWS).result.flags)
    known = merge_shift(None, closed, replace(KNOWS, former_staff={FORMER}))
    assert known.result.flags == []


def test_a_receipt_from_a_waiter_deactivated_since_is_not_unknown_staff() -> None:
    got = _receipt(1, 10000, [_pay_id(1)], who=FORMER)
    assert SyncFlag.unknown_staff in merge_cash_movement(None, got, KNOWS).result.flags
    known = merge_cash_movement(None, got, replace(KNOWS, former_staff={FORMER}))
    assert SyncFlag.unknown_staff not in known.result.flags


def test_a_deactivated_person_still_holds_no_permission() -> None:
    # former staff only names a waiter's cash: a close by a deactivated manager stays flagged
    closed = shift(close=shift_close(10, by=FORMER), t=10)
    flags = merge_shift(None, closed, replace(KNOWS, former_staff={FORMER})).result.flags
    assert SyncFlag.unknown_staff in flags and SyncFlag.permission_missing in flags
