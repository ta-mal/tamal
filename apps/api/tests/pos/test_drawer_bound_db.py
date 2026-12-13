"""#410: the reads' SQL test of the next-drawer bound (`drawer_sql.in_reach`) answers as the
rule (`tamal_pos_core.shifts.in_drawer_reach`) does, for every set of closed weekdays the
database allows (none to six), from every weekday, a day before the closed shift to a few days
past `NEXT_DRAWER_REACH`."""

import datetime as dt
from typing import Any

import pytest

from mermia_api.pos.drawer_sql import in_reach
from tamal_pos_core.shifts import NEXT_DRAWER_REACH, in_drawer_reach

pytestmark = pytest.mark.db

START = dt.date(2026, 12, 5)


def test_the_sql_bound_is_the_rule(conn: Any) -> None:
    sql = f"""
with w as (
  select m, array(select x::smallint from generate_series(1, 7) x
                  where (m >> (x - 1)) & 1 = 1 order by x) as days
  from generate_series(0, 126) m
), q as (
  select w.m, w.days, %(start)s::date + s as c, g
  from w, generate_series(0, 6) s, generate_series(-1, %(last)s) g
)
select q.m, q.c, q.g, {in_reach("q.c", "(q.c + q.g)", "q.days")} from q"""
    rows = conn.execute(sql, {"start": START, "last": NEXT_DRAWER_REACH + 3}).fetchall()
    conn.rollback()
    assert len(rows) == 127 * 7 * (NEXT_DRAWER_REACH + 5)
    wrong = [
        (m, c, g, got)
        for m, c, g, got in rows
        if got
        is not in_drawer_reach(
            c, c + dt.timedelta(g), [x for x in range(1, 8) if (m >> (x - 1)) & 1]
        )
    ]
    assert wrong == []
