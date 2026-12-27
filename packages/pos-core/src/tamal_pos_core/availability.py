"""A dish sold out ("agotado") or back: which mark stands, and when a cook may mark one with no
manager's PIN (#1244, #1664; contract section 5.11).

A mark is one fact with its own clock (`changed_at`), like the facts of an order (section 5): the
mark with the latest clock stands, whatever the order of arrival, and at an equal clock "sold out"
wins, so two tablets that disagree end the same on the server and on every tablet whichever
arrives first. The database (`app.pos_set_item_availability`) applies the same rule; the shared
vectors (`packages/api-contracts/vectors/item_availability.json`) hold both to it.

#1664 (proposed, recommended default "cocina-agota"): a person who holds `pos.sold_out` (the
kitchen role, and owner, admin and manager) marks a dish from Cocina in their own PIN session,
with no manager's PIN. The session stands behind the mark only inside its window: the mark is
stamped at or after the PIN and within `pin_session_max` of it, and the server's own clock when
the mark arrives is still inside that window (plus the clock skew tolerance), the rule the push
applies to every act (`identity.all_proven`, #1098). A tablet cannot choose the server's clock,
so a stolen or old session stops marking when its window ends.

#1728 (proposed, recommended default "agotado-por-hoy"): a mark "Por hoy" (`until: day_end`)
ends by itself at the start of the location's next business day after its own clock, the
boundary the corte uses (`sold_out_ends_at`), never the tablet's midnight; "Hasta que lo quite"
(`removed`) stays. Nothing is rewritten at the boundary: every reader asks `shown_available` with
the server's clock (a tablet, its estimate of it). At an equal clock "Hasta que lo quite" beats
"Por hoy" and then the greater person (`by`) stands, so the order of marks is total and any order
of arrival ends the same (shared vectors `packages/pos-core/tests/vectors/sold_out_day.json`).
"""

import datetime as dt
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID
from zoneinfo import ZoneInfo

from tamal_contracts.catalog import SoldOutUntil
from tamal_pos_core.context import (
    DEFAULT_CLOCK_SKEW_TOLERANCE,
    DEFAULT_PIN_SESSION_MAX,
    business_date,
)


@dataclass(frozen=True, slots=True)
class Mark:
    """One mark of one dish: false is sold out, true is back. `until` and `by` (#1728) count only
    for a sold-out mark."""

    is_available: bool
    changed_at: dt.datetime
    until: SoldOutUntil = SoldOutUntil.day_end
    by: UUID | None = None


def _order(mark: Mark) -> tuple[dt.datetime, int, str]:
    """Where a mark sorts: its clock, then back (0) < "Por hoy" (1) < "Hasta que lo quite" (2),
    then who marked it (a back mark names nobody)."""
    if mark.is_available:
        return (mark.changed_at, 0, "")
    kind = 2 if mark.until is SoldOutUntil.removed else 1
    return (mark.changed_at, kind, "" if mark.by is None else str(mark.by))


def mark_stands(held: Mark | None, incoming: Mark) -> bool:
    """Whether `incoming` becomes the mark that stands over `held` (None: no mark with a clock is
    held yet). A later clock wins; at an equal clock "sold out" wins, and (#1728) "Hasta que lo
    quite" over "Por hoy", then the greater `by`, so the same marks end the same in any order. The
    same mark sent twice stands again (and changes nothing)."""
    return held is None or _order(incoming) >= _order(held)


def sold_out_ends_at(changed_at: dt.datetime, timezone: str, cutoff: dt.time) -> dt.datetime:
    """#1728: when a mark "Por hoy" stamped `changed_at` ends by itself: the start (`cutoff`, in
    `timezone`) of the business day after the one `changed_at` belongs to, in UTC."""
    next_day = business_date(changed_at, timezone, cutoff) + dt.timedelta(days=1)
    return dt.datetime.combine(next_day, cutoff, tzinfo=ZoneInfo(timezone)).astimezone(dt.UTC)


def shown_available(is_available: bool, ends_at: dt.datetime | None, now: dt.datetime) -> bool:
    """#1728: whether a dish is for sale at `now` (the server's clock) when its standing mark says
    `is_available` and ends at `ends_at` (None: until someone puts it back)."""
    return is_available or (ends_at is not None and now >= ends_at)


def settle(held: Mark | None, marks: Iterable[Mark]) -> Mark | None:
    """The mark that stands after `marks` arrive in this order over `held`."""
    standing = held
    for mark in marks:
        if mark_stands(standing, mark):
            standing = mark
    return standing


def kitchen_mark_in_window(
    session_started_at: dt.datetime,
    changed_at: dt.datetime,
    received_at: dt.datetime,
    *,
    session_max: dt.timedelta = DEFAULT_PIN_SESSION_MAX,
    clock_skew_tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE,
) -> bool:
    """Whether the PIN session that started at `session_started_at` (the device's clock, signed by
    its proof) stands behind a mark stamped `changed_at` (the device's clock) that the server
    receives at `received_at` (the server's clock). The session starts on the tablet's own clock
    and the mark on its estimate of the server's clock, so the app stamps a mark no earlier than
    the PIN; on a tablet whose clock runs behind, a mark in the session's last minutes can fall
    past `end` and is refused (the tablet puts the dish back and says so: it fails safe). The
    server's clock must still be inside the window, give or take the tolerance."""
    end = session_started_at + session_max
    return session_started_at <= changed_at <= end and received_at <= end + clock_skew_tolerance
