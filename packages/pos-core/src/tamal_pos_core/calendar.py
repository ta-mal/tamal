"""#1009: the calendar a pushed instant may have, and what happens to one outside it.

A device's clock can be wrong by decades (a reset to 1970, a dead battery, a hostile tablet), and
the arithmetic of the merge (business dates, PIN session windows, a double on the tablet) is not
defined that far out. The server never refuses a sale that already happened, so an instant before
`EARLIEST_INSTANT` or after `LAST_INSTANT` is stored at that edge and its document is flagged
`clock_skew`. An instant that is exactly an edge is flagged too, so the flag is the same when the
stored document comes back in a later push.
"""

import datetime as dt
import json
from typing import Any

from pydantic import BaseModel
from pydantic_core import to_jsonable_python

EARLIEST_INSTANT = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
LAST_INSTANT = dt.datetime(2200, 1, 1, tzinfo=dt.UTC) - dt.timedelta(microseconds=1)


def _clamp(value: Any) -> Any:
    if isinstance(value, dt.datetime):
        return min(max(value, EARLIEST_INSTANT), LAST_INSTANT)
    if isinstance(value, dict):
        return {key: _clamp(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_clamp(item) for item in value]
    return value


def _at_the_edge(value: Any) -> bool:
    if isinstance(value, dt.datetime):
        return value <= EARLIEST_INSTANT or value >= LAST_INSTANT
    if isinstance(value, dict):
        return any(_at_the_edge(item) for item in value.values())
    if isinstance(value, list):
        return any(_at_the_edge(item) for item in value)
    return False


def in_calendar[T: BaseModel](doc: T) -> tuple[T, bool]:
    """The document with every instant held inside the calendar, and whether any was at or past
    its edge (the document is then flagged `clock_skew`). Unchanged when none was."""
    data = doc.model_dump()
    if not _at_the_edge(data):
        return doc, False
    try:
        clamped = type(doc).model_validate_json(
            json.dumps(_clamp(data), default=to_jsonable_python)
        )
    except ValueError:
        # TODO: #1016 refuse it `invalid` (item 4); the PIN proof and the order of far-off facts
        # are items 1 and 2 there.
        return doc, True  # a rule the edge breaks: stored as sent, flagged
    return clamped, True
