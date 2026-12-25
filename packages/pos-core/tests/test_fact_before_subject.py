"""#296: a set-once fact (a void, a reversal, a shift close) dated before the thing it acts on
is a reset device clock, never a real fact. It must not take the place of a real one, and the
document gets `clock_skew` (contract 03 section 5.1, rule 2a)."""

from dataclasses import replace

from pos_documents import (
    CASHIER,
    CTX,
    MANAGER,
    at,
    edit,
    line,
    order,
    payment,
    reversal,
    shift,
    shift_close,
    uid,
    void,
    with_line,
    with_payment,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order, merge_shift

L1, P1 = uid(2, 1), uid(6, 1)
LONG_AGO = -10_000_000  # a clock reset far before everything the order holds


def _order_with_line_and_payment() -> p.Order:
    return order([line(1, t=100)], payments=[payment(1, 1160, t=100)], t=100)


def _stored(doc: p.Order) -> p.Order:
    merged = merge_order(None, doc, CTX).document
    assert merged is not None
    return merged


def _push(stored: p.Order, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, CTX).document
    assert merged is not None
    return merged


def test_a_void_dated_before_its_line_does_not_replace_a_real_void() -> None:
    base = _order_with_line_and_payment()
    real = _stored(edit(base, 200, lines=with_line(base, L1, void=void(200, by=MANAGER))))
    reset_clock = edit(base, 210, lines=with_line(base, L1, void=void(LONG_AGO, by=CASHIER)))
    merged = _push(real, reset_clock)
    assert merged.lines[0].void == void(200, by=MANAGER)
    assert SyncFlag.clock_skew in merged.flags
    assert SyncFlag.totals_mismatch not in merged.flags  # the device's own amounts were right


def test_a_void_dated_before_its_line_is_kept_but_flagged_when_there_was_none() -> None:
    """Nothing real to protect: the void is not lost, a person sees the flag."""
    base = _order_with_line_and_payment()
    reset_clock = edit(base, 210, lines=with_line(base, L1, void=void(LONG_AGO)))
    merged = _push(_stored(base), reset_clock)
    assert merged.lines[0].void == void(LONG_AGO)
    assert SyncFlag.clock_skew in merged.flags


def test_a_device_cannot_backdate_the_line_to_make_its_void_pass() -> None:
    base = _order_with_line_and_payment()
    real = _stored(edit(base, 200, lines=with_line(base, L1, void=void(200, by=MANAGER))))
    backdated = with_line(base, L1, void=void(LONG_AGO, by=CASHIER), created_at=at(LONG_AGO - 1))
    merged = _push(real, edit(base, 210, lines=backdated))
    assert merged.lines[0].void == void(200, by=MANAGER)
    assert SyncFlag.clock_skew in merged.flags


def test_a_few_seconds_of_clock_difference_between_tablets_is_no_reset_clock() -> None:
    base = _order_with_line_and_payment()
    real = _stored(edit(base, 200, lines=with_line(base, L1, void=void(200, by=MANAGER))))
    ahead = edit(base, 210, lines=with_line(base, L1, void=void(97, by=CASHIER)))  # 3 s early
    merged = _push(real, ahead)
    assert merged.lines[0].void == void(97, by=CASHIER)  # the earliest stands, as before
    assert SyncFlag.clock_skew not in merged.flags


def test_a_close_dated_before_the_opening_is_kept_but_flagged_on_the_first_push() -> None:
    merged = merge_shift(None, shift(close=shift_close(LONG_AGO, counted=1)), CTX).document
    assert merged is not None
    assert merged.close == shift_close(LONG_AGO, counted=1)
    assert SyncFlag.clock_skew in merged.flags


def test_a_reversal_dated_before_its_payment_does_not_replace_a_real_one() -> None:
    base = _order_with_line_and_payment()
    real = _stored(edit(base, 200, payments=with_payment(base, P1, reversal=reversal(200))))
    reset_clock = edit(base, 210, payments=with_payment(base, P1, reversal=reversal(LONG_AGO)))
    merged = _push(real, reset_clock)
    assert merged.payments[0].reversal == reversal(200, device_id=CTX.device_id)
    assert SyncFlag.clock_skew in merged.flags


def test_a_close_dated_before_the_shift_opened_does_not_replace_the_real_count() -> None:
    real = merge_shift(None, shift(close=shift_close(500, counted=150000)), CTX).document
    assert real is not None
    reset_clock = shift(close=shift_close(LONG_AGO, counted=1), t=600)
    merged = merge_shift(real, reset_clock, CTX).document
    assert merged is not None
    assert merged.close == shift_close(500, counted=150000)
    assert SyncFlag.clock_skew in merged.flags


def test_an_honest_earlier_void_still_wins() -> None:
    """The rule only drops a fact older than its own subject; the earliest real one stands."""
    base = _order_with_line_and_payment()
    later = _stored(edit(base, 300, lines=with_line(base, L1, void=void(300, by=CASHIER))))
    earlier = edit(base, 310, lines=with_line(base, L1, void=void(150, by=MANAGER)))
    merged = _push(later, earlier)
    assert merged.lines[0].void == void(150, by=MANAGER)
    assert SyncFlag.clock_skew not in merged.flags


FUTURE = 8_200  # seconds after the start: two hours ahead of a server clock at second 1000
SERVER_NOW = replace(CTX, received_at=at(1000))


def test_a_subject_dated_in_the_future_does_not_beat_the_real_void() -> None:
    """A tablet whose clock is ahead rings a line and voids it; the real void, earlier than
    its line, must not be thrown away (the line's clock is the one that is wrong)."""
    base = order([line(1, t=FUTURE)], payments=[payment(1, 1160, t=100)], t=FUTURE)
    tablet = merge_order(
        None,
        edit(base, FUTURE + 100, lines=with_line(base, L1, void=void(FUTURE + 100))),
        SERVER_NOW,
    ).document
    assert tablet is not None
    assert SyncFlag.clock_skew in tablet.flags  # its own push is off too (#493)
    real = edit(base, 900, lines=with_line(base, L1, void=void(900, by=MANAGER)))
    merged = merge_order(tablet, real, SERVER_NOW).document
    assert merged is not None
    assert merged.lines[0].void == void(900, by=MANAGER)
    # The exemption itself raises no `clock_skew`: the real void on its own is a right fact.
    alone = merge_order(None, real, SERVER_NOW).document
    assert alone is not None
    assert SyncFlag.clock_skew not in alone.flags


def test_a_shift_opened_in_the_future_does_not_beat_the_real_close() -> None:
    ahead = shift(opened_at=at(FUTURE), close=shift_close(FUTURE + 100, counted=1))
    stored = merge_shift(None, ahead, SERVER_NOW).document
    assert stored is not None
    real = shift(opened_at=at(FUTURE), close=shift_close(900, counted=150000), t=900)
    merged = merge_shift(stored, real, SERVER_NOW).document
    assert merged is not None
    assert merged.close == shift_close(900, counted=150000)
    # The exemption itself raises no `clock_skew` (#493): nothing of the real close is wrong.
    assert SyncFlag.clock_skew not in merged.flags


def test_a_reversal_dated_before_its_payment_is_kept_but_flagged_when_there_was_none() -> None:
    base = _order_with_line_and_payment()
    reset_clock = edit(base, 210, payments=with_payment(base, P1, reversal=reversal(LONG_AGO)))
    merged = _push(_stored(base), reset_clock)
    assert merged.payments[0].reversal == reversal(LONG_AGO, device_id=CTX.device_id)
    assert SyncFlag.clock_skew in merged.flags


def test_a_dropped_close_is_still_recorded_and_holds_the_shift() -> None:
    real = merge_shift(None, shift(close=shift_close(500, counted=150000)), CTX).document
    assert real is not None
    merged = merge_shift(real, shift(close=shift_close(LONG_AGO, counted=1), t=600), CTX).document
    assert merged is not None
    assert merged.close == shift_close(500, counted=150000)  # it never stands
    assert SyncFlag.sync_conflict in merged.flags  # a person picks the count
    assert any(r.close is not None and r.close.counted_cash == 1 for r in merged.received)
