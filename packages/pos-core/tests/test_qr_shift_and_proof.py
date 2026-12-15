"""#879: the shift a server-made payment goes into, how the report counts it, and the proof a
QR refund's reversal is checked with."""

from dataclasses import replace

from pos_documents import (
    DEVICE0,
    MANAGER,
    PROOF_KEYS,
    SHIFT,
    at,
    authorization,
    line,
    order,
    pin_session,
    shift,
    shift_close,
)
from qr_documents import KNOWS, QR_ACTOR, qr_payment

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order, merge_server_facts, qr_shift_for
from tamal_pos_core.identity import all_proven, new_acts_of_order
from tamal_pos_core.shift_report import shift_report

OPEN = shift(1, opened_at=at(0))
LATER_OPEN = shift(2, opened_at=at(10))
CLOSED = shift(3, opened_at=at(2), close=shift_close(8))


def test_the_latest_open_shift_at_the_decision_takes_the_payment() -> None:
    assert qr_shift_for([OPEN, LATER_OPEN, CLOSED], at(12)) == LATER_OPEN
    # at 5 the later one is not opened yet, and CLOSED (2 to 8) still is open
    assert qr_shift_for([OPEN, LATER_OPEN, CLOSED], at(5)) == CLOSED
    assert qr_shift_for([OPEN, LATER_OPEN], at(5)) == OPEN
    assert qr_shift_for([CLOSED, OPEN], at(9)) == OPEN  # a closed shift is not open at 9


def test_with_no_open_shift_the_latest_opened_one_takes_it() -> None:
    early = shift(4, opened_at=at(1), close=shift_close(5))
    assert qr_shift_for([early, CLOSED], at(20)) == CLOSED
    assert qr_shift_for([], at(20)) is None
    assert qr_shift_for([shift(5, opened_at=at(30))], at(20)) is None  # none opened yet


def test_a_shift_closed_at_the_instant_is_not_open() -> None:
    assert qr_shift_for([CLOSED], at(8)) == CLOSED  # none open: the latest opened
    assert qr_shift_for([CLOSED, OPEN], at(8)) == OPEN


def test_the_report_counts_qr_like_card_lists_its_tips_and_leaves_cash_alone() -> None:
    due = order([line(1)]).totals.total
    stored = merge_order(None, order([line(1)]), KNOWS).document
    assert stored is not None
    done = merge_server_facts(stored, KNOWS, payments=[qr_payment(50, due, tip=100)]).document
    assert done is not None and done.payments[0].shift_id == SHIFT
    home = OPEN.model_copy(update={"id": SHIFT})
    kw = {"location_name": "Centro", "names": {}, "shifts": [home]}
    base = shift_report(home, [stored], [], **kw)  # type: ignore[arg-type]
    paid = shift_report(home, [done], [], **kw)  # type: ignore[arg-type]
    methods = {row.method: row for row in paid.by_method}
    assert methods[p.PaymentMethod.qr].amount == due and methods[p.PaymentMethod.qr].tips == 100
    assert paid.expected_cash == base.expected_cash


def test_a_qr_refund_reversal_is_proved_with_its_own_subject() -> None:
    due = order([line(1)]).totals.total
    stored = merge_order(None, order([line(1)]), KNOWS).document
    assert stored is not None
    with_payment = merge_server_facts(stored, KNOWS, payments=[qr_payment(50, due)]).document
    assert with_payment is not None
    pay = with_payment.payments[0]
    for reason, subject, signed_as in (
        ("qr_refund", "qr_refund", "qr_refund"),
        ("qr_refund", "qr_refund", "reversal"),
        ("wrong_method", "reversal", "reversal"),
    ):
        proof = authorization(MANAGER, signed_as, pay.id, t=7)
        back = p.PaymentReversal(
            at=at(7), by=MANAGER, authorized_by=MANAGER, authorization_proof=proof,
            reason_code=reason,
        )  # fmt: skip
        pushed = with_payment.model_copy(
            update={"payments": [pay.model_copy(update={"reversal": back})]}
        )
        (act,) = [a for a in new_acts_of_order(with_payment, pushed)]
        assert act.subject == subject
        proven = all_proven(
            [act], device_id=DEVICE0, sessions=[pin_session(1, MANAGER, t=0)],
            proof_keys=PROOF_KEYS, session_max=KNOWS.pin_session_max,
        )  # fmt: skip
        assert proven == (subject == signed_as), (reason, signed_as)


def test_the_system_actor_never_needs_a_pin_session() -> None:
    due = order([line(1)]).totals.total
    stored = merge_order(None, order([line(1)]), KNOWS).document
    assert stored is not None
    checking = replace(KNOWS, proof_keys=PROOF_KEYS)  # a device's push would be checked
    done = merge_server_facts(stored, checking, payments=[qr_payment(50, due)])
    assert done.result.outcome is PushOutcome.merged and done.result.flags == []
    assert done.document is not None and done.document.payments[0].created_by == QR_ACTOR
