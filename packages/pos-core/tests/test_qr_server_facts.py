"""#879: facts the server makes itself (a QR payment, its events, a refund's reversal) and what a
device may never push (contract section 5.10)."""

from pos_documents import MANAGER, edit, event, line, order, reversal
from qr_documents import KNOWS, qr_event, qr_payment, system_reversal

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order, merge_server_facts

BASE = order([line(1)])
DUE = BASE.totals.total


def _stored(*, payments: list[p.Payment] | None = None) -> p.Order:
    first = merge_order(None, BASE, KNOWS).document
    assert first is not None
    if not payments:
        return first
    done = merge_server_facts(first, KNOWS, payments=payments).document
    assert done is not None
    return done


def test_the_servers_own_qr_payment_is_stored_without_a_flag() -> None:
    merged = merge_server_facts(_stored(), KNOWS, payments=[qr_payment(50, DUE)])
    assert merged.result.outcome is PushOutcome.merged
    assert merged.result.flags == []
    assert merged.document is not None
    assert merged.document.totals.paid == DUE and merged.document.totals.due == 0
    assert [x.method for x in merged.document.payments] == [p.PaymentMethod.qr]


def test_the_same_server_fact_twice_changes_nothing() -> None:
    once = _stored(payments=[qr_payment(50, DUE)])
    again = merge_server_facts(once, KNOWS, payments=[qr_payment(50, DUE)])
    assert again.result.outcome is PushOutcome.unchanged and again.document == once


def test_a_qr_payment_a_device_pushes_is_kept_and_flagged() -> None:
    pushed = order([line(1)], payments=[qr_payment(50, DUE)])
    merged = merge_order(None, pushed, KNOWS)
    assert merged.document is not None and len(merged.document.payments) == 1
    assert SyncFlag.permission_missing in merged.result.flags


def test_a_qr_event_a_device_pushes_is_flagged() -> None:
    pushed = order([line(1)], events=[qr_event(60)])
    merged = merge_order(None, pushed, KNOWS)
    assert merged.document is not None and len(merged.document.events) == 1
    assert SyncFlag.permission_missing in merged.result.flags


def test_a_reversal_of_a_qr_payment_a_device_pushes_is_flagged() -> None:
    stored = _stored(payments=[qr_payment(50, DUE)])
    back = stored.payments[0].model_copy(update={"reversal": reversal(7, by=MANAGER)})
    pushed = edit(stored, 7, payments=[back])
    merged = merge_order(stored, pushed, KNOWS)
    assert SyncFlag.permission_missing in merged.result.flags


def test_the_servers_facts_sent_back_as_pulled_raise_nothing() -> None:
    stored = merge_server_facts(
        _stored(), KNOWS, payments=[qr_payment(50, DUE)], events=[qr_event(60)]
    ).document
    assert stored is not None
    again = merge_order(stored, stored, KNOWS)
    assert again.result.outcome is PushOutcome.unchanged and again.result.flags == []


def test_the_flag_of_a_device_made_qr_fact_stays_after_another_device_pushes() -> None:
    forged = merge_order(None, order([line(1)], payments=[qr_payment(50, DUE)]), KNOWS)
    assert forged.document is not None
    other = edit(forged.document, 20, events=[*forged.document.events, event(70, "sent", t=20)])
    later = merge_order(forged.document, other, KNOWS)
    assert SyncFlag.permission_missing in later.result.flags


def test_a_refund_the_server_writes_is_not_flagged_and_sent_back_raises_nothing() -> None:
    stored = _stored(payments=[qr_payment(50, DUE)])
    refund = p.PaymentReversal(
        at=reversal(7).at, by=MANAGER, authorized_by=MANAGER, reason_code="qr_refund"
    )
    done = merge_server_facts(stored, KNOWS, reversals={stored.payments[0].id: refund})
    assert done.result.flags == [] and done.document is not None
    assert done.document.totals.paid == 0
    again = merge_order(done.document, done.document, KNOWS)
    assert again.result.outcome is PushOutcome.unchanged and again.result.flags == []


def test_a_device_cannot_replace_the_servers_refund_with_an_earlier_reversal() -> None:
    stored = _stored(payments=[qr_payment(50, DUE)])
    refund = p.PaymentReversal(
        at=reversal(9).at, by=MANAGER, authorized_by=MANAGER, reason_code="qr_refund"
    )
    refunded = merge_server_facts(stored, KNOWS, reversals={stored.payments[0].id: refund})
    assert refunded.document is not None
    forged = refunded.document.payments[0].model_copy(update={"reversal": reversal(7)})
    pushed = edit(refunded.document, 10, payments=[forged])
    merged = merge_order(refunded.document, pushed, KNOWS)
    assert SyncFlag.permission_missing in merged.result.flags


def test_a_system_reversal_holds_the_order_for_a_person() -> None:
    """DECISION (proposed): `capture_failed` and `provider_refund` reversals are written by the
    system actor, who does not hold `pos.void`: the order is held `permission_missing`."""
    stored = _stored(payments=[qr_payment(50, DUE)])
    for reason in ("capture_failed", "provider_refund"):
        done = merge_server_facts(
            stored, KNOWS, reversals={stored.payments[0].id: system_reversal(reason)}
        )
        assert done.result.flags == [SyncFlag.permission_missing], reason
        assert done.document is not None and done.document.totals.paid == 0


def test_the_server_never_refuses_a_payment_on_a_cancelled_order() -> None:
    cancelled = edit(_stored(), 3, status=p.OrderStatus.cancelled, cancelled_at=reversal(3).at)
    stored = merge_order(_stored(), cancelled, KNOWS).document
    assert stored is not None
    done = merge_server_facts(stored, KNOWS, payments=[qr_payment(50, DUE)])
    assert done.document is not None and len(done.document.payments) == 1
    assert SyncFlag.sync_conflict in done.result.flags
