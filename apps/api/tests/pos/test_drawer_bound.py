"""#385: the server reads look for a closed shift's next drawer as far as the rule does.

`tamal_pos_core.drawer_of` takes a register's next shift as a payment's drawer only up to
`NEXT_DRAWER_DAYS` business days after the closed shift's. The reads that load what it decides
on bound their lookups by the same number of days; if one drifted, a shift report and the
snapshot, or two shift reports, could again put the same cash in two drawers.
"""

from mermia_api.pos.order_reads import _SHIFT_REPORT
from mermia_api.pos.sync_read import _DRAWER_ORDERS, _PAYMENT_SHIFTS
from tamal_pos_core.shifts import NEXT_DRAWER_DAYS


def test_the_reads_bound_the_next_drawer_as_the_rule_does() -> None:
    days = NEXT_DRAWER_DAYS
    # the drawer shift's report and the snapshot: the closed shift, up to `days` before
    back = f"z.business_date between s.business_date - {days} and s.business_date\n"
    assert back in _SHIFT_REPORT
    assert back in _DRAWER_ORDERS
    # the closed shift's report: its register's next shifts, up to `days` after
    assert f"z.business_date between s.business_date and s.business_date + {days}\n" in (
        _SHIFT_REPORT
    )
    # #408: the next drawer of another register's closed shift (the report's `late` payments,
    # and the snapshot's `payment_shifts`), as many days after as the rule allows
    assert f"z.business_date - l.business_date <= {days}\n" in _SHIFT_REPORT
    assert f"d.business_date - n.business_date <= {days}\n" in _PAYMENT_SHIFTS
    # the shifts open at the same time as the report's: another open drawer that may win
    near = f"z.business_date between s.business_date - {days} and s.business_date + {days})"
    assert near in _SHIFT_REPORT


def test_the_late_payments_are_read_once_not_per_shift_row() -> None:
    """#434: `late` is read inside an `exists` for each shift row of the location; folded into
    it, the whole `ours` pipeline ran again per row (1.4 s at 1,500 shifts, 13 ms materialized)."""
    assert "), late as materialized (" in _SHIFT_REPORT
