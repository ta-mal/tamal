"""#1137, #1287: the demo's orders are recent when a developer or tester runs the mock.

The demo restaurant lives on a fixed day (`demo.TODAY`, a Tuesday in 2026-12), so a tablet that
pulls it days later shows "Mesa 4: abierta 466 h". Run by hand (`TAMAL_ENV=development`, the
documented command), the mock moves every instant and business date of the seeded documents by
one amount, so the open table was opened `OPEN_MINUTES_AGO` minutes ago and everything keeps its
distance from it (the shift opened before, the closed table before that). Tests and the browser
suite set `TAMAL_MOCK_DEMO_CLOCK=fixed` (or do not set `TAMAL_ENV`) and keep the fixed day.
"""

import datetime as dt
import os
import re
from collections.abc import Mapping
from typing import Any

from mermia_fixtures import tamal as t

ENV = "TAMAL_MOCK_DEMO_CLOCK"
"""`fixed`: keep the demo's own day. Otherwise it moves to now when `TAMAL_ENV` is `development`."""
OPEN_MINUTES_AGO = 25
"""How long ago the demo's open table (Mesa 4) was opened, to the minute."""

_INSTANT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def moves(environ: Mapping[str, str] = os.environ) -> bool:
    return environ.get("TAMAL_ENV") == "development" and environ.get(ENV) != "fixed"


def shift_for(
    now: dt.datetime, anchor: dt.datetime, minutes_ago: int = OPEN_MINUTES_AGO
) -> tuple[dt.timedelta, int]:
    """How far to move the demo so `anchor` (the open table's `opened_at`) falls `minutes_ago`
    before `now`, and how many whole days its business date moves with it (the business day
    ends at `t.BUSINESS_DAY_CUTOFF` local time, as in the location)."""
    target = now.astimezone(t.TZ).replace(second=0, microsecond=0) - dt.timedelta(
        minutes=minutes_ago
    )
    delta = target - anchor.astimezone(t.TZ)

    def business_day(instant: dt.datetime) -> dt.date:
        local = instant.astimezone(t.TZ)
        cutoff = dt.timedelta(
            hours=t.BUSINESS_DAY_CUTOFF.hour, minutes=t.BUSINESS_DAY_CUTOFF.minute
        )
        return (local - cutoff).date()

    return delta, (business_day(target) - business_day(anchor)).days


def moved(value: Any, delta: dt.timedelta, days: int) -> Any:
    """`value` (parsed JSON) with every instant moved by `delta` and every plain date by `days`."""
    if isinstance(value, dict):
        return {key: moved(item, delta, days) for key, item in value.items()}
    if isinstance(value, list):
        return [moved(item, delta, days) for item in value]
    if isinstance(value, str):
        if _INSTANT.match(value):
            return (dt.datetime.fromisoformat(value) + delta).isoformat()
        if _DATE.match(value):
            return (dt.date.fromisoformat(value) + dt.timedelta(days=days)).isoformat()
    return value
