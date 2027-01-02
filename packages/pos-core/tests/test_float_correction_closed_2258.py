"""TM-2258 security review round 3: a correction of the float never counts toward a corte the
server already holds, nor toward one whose instant is unusable.

- A correction new to the server, pushed once it holds a close for the shift, is stored flagged
  `shift_closed` and never counts, whatever its device time: a manager who sets the tablet's clock
  back after the corte cannot date one before the count (CLAUDE.md: a time window is enforced by
  the server, never by the device's clock alone).
- A close dated before the opening (even within the clock tolerance) lets no correction count; a
  close dated past the server's clock lets none that arrives with it count. Each is stored and
  flagged `shift_closed`, for the office to clear the float.

Money in centavos: 5000 is $50.00, 50000 is $500.00.
"""

from test_float_correction_2258 import (
    RIGHT,
    TYPED,
    _close_from,
    _report,
    ctx,
    fix,
    fixed,
    merged,
    opened,
)

from tamal_contracts.pos import SyncFlag
from tamal_pos_core import standing_float
from tamal_pos_core.shift_values import floats_the_shift_had

LOWER = 1000  # $10.00: the float lowered after the count, so the drawer seems to have more


def test_a_correction_pushed_after_the_server_holds_the_close_never_counts() -> None:
    # Beto's close at 14:10, summed from the float he opened with, held by the server
    closed = merged(opened(), fixed(close=_close_from(TYPED, TYPED), t=600), ctx(11))
    # Marisol sets the tablet's clock back to 14:05, before the count, and pushes a correction
    late = merged(closed, fixed(fix(1, t=300, amount=LOWER), t=300), ctx(20))
    assert late.float_corrections[0].flags == [SyncFlag.shift_closed]
    assert standing_float(late) == TYPED
    assert SyncFlag.shift_closed in late.flags and SyncFlag.float_corrected not in late.flags
    assert LOWER not in floats_the_shift_had(late)
    report = _report(late, [], [])
    assert report.opening_float == TYPED and report.float_correction is None
    # sent again, with the close too, it stays exactly as stored
    again = merged(
        late, fixed(fix(1, t=300, amount=LOWER), close=_close_from(TYPED, TYPED), t=600), ctx(21)
    )
    assert again.float_corrections == late.float_corrections
    assert standing_float(again) == TYPED


def test_a_correction_that_reaches_the_server_before_or_with_the_close_counts() -> None:
    first = merged(opened(), fixed(fix(1, t=300)), ctx(6))
    then_closed = merged(first, fixed(close=_close_from(RIGHT, RIGHT), t=600), ctx(11))
    together = merged(opened(), fixed(fix(1, t=300), close=_close_from(RIGHT, RIGHT)), ctx(11))
    for doc in (then_closed, together):
        assert doc.float_corrections[0].flags == []
        assert standing_float(doc) == RIGHT
        assert SyncFlag.shift_closed not in doc.flags
        assert SyncFlag.totals_mismatch not in doc.flags


def test_a_close_dated_just_before_the_opening_lets_no_correction_count() -> None:
    # 14:59, a minute before the opening: within the clock tolerance, so not a reset clock
    early = _close_from(TYPED, TYPED, t=-60)
    together = merged(opened(), fixed(fix(1), close=early), ctx(3))
    assert together.close == early and SyncFlag.clock_skew not in together.flags
    assert together.float_corrections[0].flags == [SyncFlag.shift_closed]
    assert standing_float(together) == TYPED and SyncFlag.shift_closed in together.flags
    # a correction held before that close arrived does not count either
    held = merged(opened(), fixed(fix(1)), ctx(3))
    closed = merged(held, fixed(fix(1), close=early), ctx(4))
    assert standing_float(closed) == TYPED
    assert SyncFlag.shift_closed in closed.flags
    assert SyncFlag.float_corrected not in closed.flags
    assert _report(closed, [], []).float_correction is None


def test_a_close_dated_past_the_servers_clock_lets_no_correction_pushed_with_it_count() -> None:
    tolerance = ctx(3).clock_skew_tolerance.total_seconds()
    future = _close_from(RIGHT, RIGHT, t=180 + tolerance + 3600)  # an hour past 14:03
    doc = merged(opened(), fixed(fix(1), close=future), ctx(3))
    assert doc.float_corrections[0].flags == [SyncFlag.shift_closed]
    assert standing_float(doc) == TYPED
    assert SyncFlag.shift_closed in doc.flags and SyncFlag.float_corrected not in doc.flags
    assert SyncFlag.totals_mismatch in doc.flags  # summed from a float that does not count
    # and once it is held, a later one is no better
    later = merged(doc, fixed(fix(2, t=200), t=240), ctx(4))
    assert [c.flags for c in later.float_corrections] == [[SyncFlag.shift_closed]] * 2
    assert standing_float(later) == TYPED
