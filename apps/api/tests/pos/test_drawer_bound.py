"""#385: the server reads look for a closed shift's next drawer as far as the rule does.

`tamal_pos_core.drawer_of` takes a register's next shift as a payment's drawer only up to
`NEXT_DRAWER_DAYS` business days after the closed shift's. The reads that load what it decides
on bound their lookups by the same number of days; if one drifted, a shift report and the
snapshot, or two shift reports, could again put the same cash in two drawers.
"""

from mermia_api.pos.order_reads import _SHIFT_REPORT
from mermia_api.pos.sync_read import _DRAWER_ORDERS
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
    # the shifts open at the same time as the report's: another open drawer that may win
    near = f"z.business_date between s.business_date - {days} and s.business_date + {days})"
    assert near in _SHIFT_REPORT
