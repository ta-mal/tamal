"""#972 (follow-up of #962): a rogue tablet's payments, each inside the cap, together pass
`MAX_CENTS`. The server never refuses a sale that already happened (contract section 5), so the
merge stores the order and flags it `totals_mismatch`; its paid and tip sums stop at the cap
(they read "at least that much") and never turn the push into `out_of_range`."""

import logging

import pytest
from pos_documents import CTX, at, line, order, payment

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

BIG = MAX_CENTS - 10


def test_a_second_devices_payment_past_the_cap_is_stored_and_flagged() -> None:
    first = order([line(1)], payments=[payment(1, BIG, device=0, tip=BIG)])
    stored = merge_order(None, first, CTX)
    assert stored.result.outcome is PushOutcome.applied
    # Another device pushes the same order with its own payment: together they pass the cap.
    # The second device holds only its own payment, so its own amounts pass the models.
    own = [payment(2, BIG, device=1, tip=BIG)]
    second = first.model_copy(update={"payments": own, "updated_at": at(5)})
    merged = merge_order(stored.document, second, CTX)
    assert merged.result.code is None
    assert merged.result.outcome is PushOutcome.merged
    assert SyncFlag.totals_mismatch in merged.result.flags
    assert merged.document is not None
    assert len(merged.document.payments) == 2
    assert merged.document.totals.paid == MAX_CENTS
    assert merged.document.totals.tip == MAX_CENTS
    assert merged.document.checks[0].totals.paid == MAX_CENTS


def test_the_log_names_the_capped_merge_and_no_amount(caplog: pytest.LogCaptureFixture) -> None:
    first = order([line(1)], payments=[payment(1, BIG, device=0, tip=BIG)])
    own = [payment(2, BIG, device=1, tip=BIG)]
    second = first.model_copy(update={"payments": own, "updated_at": at(5)})
    with caplog.at_level(logging.WARNING, logger="tamal_pos_core"):
        merge_order(merge_order(None, first, CTX).document, second, CTX)
    [record] = caplog.records
    text = record.getMessage()
    assert "order merge" in text
    assert "paid" in text and "tip" in text
    assert str(CTX.location_id) in text
    assert str(first.id) in text
    assert str(BIG) not in text and str(MAX_CENTS) not in text


def test_an_order_inside_the_cap_logs_nothing(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="tamal_pos_core"):
        merge_order(None, order([line(1)], payments=[payment(1, 1000)]), CTX)
    assert caplog.records == []


def test_one_push_with_payments_past_the_cap_is_stored_and_flagged() -> None:
    # The device wrote amounts that pass the models; only its payments together pass the cap.
    one = order([line(1)], payments=[payment(1, BIG, device=1, tip=BIG)])
    pays = [payment(n, BIG, device=n, tip=BIG) for n in (1, 2, 3)]
    rogue = one.model_copy(update={"payments": pays})
    done = merge_order(None, rogue, CTX)
    assert done.result.code is None
    assert done.result.outcome is PushOutcome.applied
    assert SyncFlag.totals_mismatch in done.result.flags
    assert done.document is not None
    assert done.document.totals.paid == MAX_CENTS
    assert done.document.totals.due == 1000 - MAX_CENTS


# #975: the same for the lines.


def test_a_second_devices_line_past_the_cap_is_stored_and_flagged() -> None:
    first = order([line(1, BIG)])
    stored = merge_order(None, first, CTX)
    assert stored.result.outcome is PushOutcome.applied
    assert stored.result.flags == []
    second = first.model_copy(update={"lines": [line(2, BIG, device=1)], "updated_at": at(5)})
    merged = merge_order(stored.document, second, CTX)
    assert merged.result.code is None
    assert merged.result.outcome is PushOutcome.merged
    assert SyncFlag.totals_mismatch in merged.result.flags
    assert merged.document is not None
    assert len(merged.document.lines) == 2
    assert merged.document.totals.total == MAX_CENTS
    assert merged.document.totals.gross == MAX_CENTS
    assert merged.document.totals.due == MAX_CENTS
    assert merged.document.checks[0].totals.total == MAX_CENTS


def test_lines_past_the_cap_log_once_and_no_amount(caplog: pytest.LogCaptureFixture) -> None:
    rogue = order([line(1, BIG), line(2, BIG)])
    with caplog.at_level(logging.WARNING, logger="tamal_pos_core"):
        merge_order(None, rogue, CTX)
    [record] = caplog.records
    text = record.getMessage()
    assert "total" in text and "gross" in text
    assert str(rogue.id) in text
    assert str(BIG) not in text and str(MAX_CENTS) not in text


def test_lines_inside_the_cap_are_not_flagged() -> None:
    done = merge_order(None, order([line(1, BIG)]), CTX)
    assert done.result.flags == []
