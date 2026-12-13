"""#385, #410: the server reads look for a closed shift's next drawer as far as the rule does.

`tamal_pos_core.drawer_of` takes a register's next shift as a payment's drawer only up to
`NEXT_DRAWER_DAYS` open days after the closed shift's business date (`in_drawer_reach`, open
days since v0.19, #410). The reads that load what it decides on test the same thing
(`drawer_sql.in_reach`, with the location's `closed_weekdays`) inside a plain range of
`NEXT_DRAWER_REACH` days; if one drifted, a shift report and the snapshot, or two shift
reports, could again put the same cash in two drawers.
"""

import pytest

from mermia_api.pos.drawer_sql import in_reach, may_take
from mermia_api.pos.order_reads import _SHIFT_REPORT
from mermia_api.pos.sync_read import _DRAWER_ORDERS, _PAYMENT_SHIFTS
from tamal_pos_core.shifts import NEXT_DRAWER_REACH


def test_the_reads_bound_the_next_drawer_as_the_rule_does() -> None:
    days = NEXT_DRAWER_REACH
    # the drawer shift's report and the snapshot: the closed shift, up to `days` before, in reach
    back = f"z.business_date between s.business_date - {days} and s.business_date\n"
    assert back in _SHIFT_REPORT
    assert back in _DRAWER_ORDERS
    assert in_reach("z.business_date", "s.business_date", "s.week") in _SHIFT_REPORT
    assert in_reach("z.business_date", "s.business_date", "l.closed_weekdays") in _DRAWER_ORDERS
    # the closed shift's report: its register's next shifts, up to `days` after, in reach
    assert f"z.business_date between s.business_date and s.business_date + {days}\n" in (
        _SHIFT_REPORT
    )
    assert in_reach("s.business_date", "z.business_date", "s.week") in _SHIFT_REPORT
    # #408: the next drawer of another register's closed shift (the report's `late` payments,
    # and the snapshot's `payment_shifts`), as far as the rule allows
    assert in_reach("l.business_date", "z.business_date", "s.week") in _SHIFT_REPORT
    assert f"d.business_date between n.business_date and n.business_date + {days}\n" in (
        _PAYMENT_SHIFTS
    )
    assert in_reach("n.business_date", "d.business_date", "l.closed_weekdays") in _PAYMENT_SHIFTS
    # the shifts open at the same time as the report's: another open drawer that may win
    near = f"z.business_date between s.business_date - {days} and s.business_date + {days})"
    assert near in _SHIFT_REPORT
    # the report's shift carries its location's closed weekdays
    assert "l.closed_weekdays as week" in _SHIFT_REPORT


def test_the_reads_load_the_first_shift_opened_after_the_cash() -> None:
    """Since v0.23 (ERMO's #410 answer): with no shift of the register open when late cash was
    taken, the first one opened after it is the drawer. Every read that picks or loads a drawer
    keeps a shift that opened after the payment, and none still asks for one opened before."""
    assert may_take("z", "l.taken") in _SHIFT_REPORT
    assert may_take("z", "y.created_at_device") in _SHIFT_REPORT
    assert may_take("d", "y.created_at_device") in _PAYMENT_SHIFTS
    assert "d.opened_at, d.id\n" in _PAYMENT_SHIFTS  # the earliest opened after, then the id
    for sql in (_SHIFT_REPORT, _DRAWER_ORDERS):
        assert "y.created_at_device >= s.opened_at" not in sql
    assert "z.opened_at <= l.taken" not in _SHIFT_REPORT
    for bad in (("z; drop", "l.taken"), ("z", "'2026-12-06'")):
        with pytest.raises(ValueError):
            may_take(*bad)


def test_no_read_keeps_the_old_two_day_bound() -> None:
    """#410: a leftover `- 2` or `<= 2` would cut the reach short of the open-day rule."""
    for sql in (_SHIFT_REPORT, _DRAWER_ORDERS, _PAYMENT_SHIFTS):
        assert "business_date - 2 " not in sql
        assert "business_date + 2" not in sql
        assert "business_date <= 2" not in sql


def test_the_sql_bound_takes_only_column_names_and_caps_its_series() -> None:
    """Security review of #410: the day count is capped on its own, whatever order the planner
    tests the range in (a tablet picks business dates), and only column names go in."""
    sql = in_reach("z.business_date", "s.business_date", "s.week")
    assert f"s.business_date - z.business_date - 1, {NEXT_DRAWER_REACH}))" in sql
    for bad in ("1; drop table x", "'2026-12-05'", "s.week)"):
        with pytest.raises(ValueError):
            in_reach("z.business_date", "s.business_date", bad)


def test_the_late_payments_are_read_once_not_per_shift_row() -> None:
    """#434: `late` is read inside an `exists` for each shift row of the location; folded into
    it, the whole `ours` pipeline ran again per row (1.4 s at 1,500 shifts, 13 ms materialized)."""
    assert "), late as materialized (" in _SHIFT_REPORT
