"""The register's next drawer bound in SQL (#385, open days since contract v0.19, #410).

`tamal_pos_core.shifts.in_drawer_reach` is the rule: a shift may be the next drawer of a
register's closed shift when its business date is not before the closed one's and at most
`NEXT_DRAWER_DAYS` open days after it, never past `NEXT_DRAWER_REACH` calendar days. The server
reads that load what `drawer_of` decides on (`order_reads._SHIFT_REPORT`,
`sync_read._DRAWER_ORDERS`, `sync_read._PAYMENT_SHIFTS`) all test it with `in_reach`, so they
look exactly as far as the rule; each also keeps a plain range of `NEXT_DRAWER_REACH` days on
the indexed side, so the index on `pos_shift (tenant_id, location_id, business_date)` still
narrows the scan. `apps/api/tests/pos/test_drawer_bound.py` pins the reads to this text, and
`test_drawer_bound_db.py` checks it against the rule on every set of closed weekdays.
"""

import re
from typing import Final

from tamal_pos_core.shifts import NEXT_DRAWER_DAYS, NEXT_DRAWER_REACH

REACH: Final = NEXT_DRAWER_REACH
# A column (`z.business_date`), or a column plus a column in parentheses (a test's)
_EXPRESSION: Final = re.compile(r"[a-z_.]+|\([a-z_.]+ \+ [a-z_.]+\)")
_ALIAS: Final = re.compile(r"[a-z_]+")


def in_reach(closed: str, drawer: str, weekdays: str) -> str:
    """SQL that is true when a shift of business date `drawer` may be the next drawer of a
    shift closed on business date `closed`, with `weekdays` the location's `closed_weekdays`
    (`smallint[]`, ISO): as `in_drawer_reach`, the days strictly between count unless closed,
    and the drawer's own day always counts. The three arguments are SQL expressions (column
    names), never values from a request. The series is capped at `NEXT_DRAWER_REACH` days on its
    own, so it stays small whichever order the planner tests the range in."""
    for expression in (closed, drawer, weekdays):
        if not _EXPRESSION.fullmatch(expression):
            raise ValueError(f"not a column expression: {expression!r}")
    return (
        f"({drawer} - {closed} between 0 and {NEXT_DRAWER_REACH}"
        f" and least({drawer} - {closed}, 1)"
        f" + (select count(*) from generate_series(1, least({drawer} - {closed} - 1,"
        f" {NEXT_DRAWER_REACH})) g(n)"
        f" where not (extract(isodow from {closed} + g.n)::smallint = any ({weekdays})))"
        f" <= {NEXT_DRAWER_DAYS})"
    )


def may_take(shift: str, taken: str) -> str:
    """SQL that is true when the shift row `shift` (a table alias) may be the drawer of a
    payment taken at `taken` into an earlier closed shift of its register, as
    `tamal_pos_core.shifts.drawer_of` picks (since contract v0.23, ERMO's #410 answer): it was
    open then, or it opened after (the first opened after takes the cash when none was open).
    Only a shift closed before the payment was taken never does. Both arguments are SQL names,
    never values from a request."""
    if not _ALIAS.fullmatch(shift) or not _EXPRESSION.fullmatch(taken):
        raise ValueError(f"not a column expression: {shift!r}, {taken!r}")
    return (
        f"({shift}.opened_at > {taken} or {shift}.closed_at is null"
        f" or {taken} <= {shift}.closed_at)"
    )
