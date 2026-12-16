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

from tamal_contracts.sync import EARLIEST_INSTANT, LAST_INSTANT

# The edges are whole seconds, so both are written as 20 characters (`1970-01-01T00:00:00Z`),
# the shortest the server ever writes an instant: holding an instant at the edge never makes a
# document longer, so it can never push one past `MAX_DOCUMENT_BYTES` (#1016). They live in the
# contract (`tamal_contracts.sync`) so the size check on arrival measures the held form (#1026).
__all__ = ["EARLIEST_INSTANT", "LAST_INSTANT", "in_calendar"]


def _clamp_unchecked(value: Any) -> Any:
    """The same walk over a typed document, with no validation, so it cannot fail."""
    if isinstance(value, dt.datetime):
        return min(max(value, EARLIEST_INSTANT), LAST_INSTANT)
    if isinstance(value, BaseModel):
        changes = {
            name: _clamp_unchecked(getattr(value, name)) for name in type(value).model_fields
        }
        return value.model_copy(update=changes)
    if isinstance(value, dict):
        return {key: _clamp_unchecked(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_clamp_unchecked(item) for item in value]
    return value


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
        # A rule the edge breaks (none does today): the instants are still held at the edge,
        # without the check, so the sale is stored and flagged and no far-off instant is kept.
        return _clamp_unchecked(doc), True
    return clamped, True
