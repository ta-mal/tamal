"""What the server knows when a push arrives.

The merge itself needs only the stored document and the pushed one. The flags need more: the
catalog, the staff, the clock. The caller loads that and hands it over here, so the engine
stays free of any database. Leave a field empty and the checks that need it are skipped.
"""

import datetime as dt
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass, field
from uuid import UUID
from zoneinfo import ZoneInfo

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import PinSession, Shift

DEFAULT_CLOCK_SKEW_TOLERANCE = dt.timedelta(minutes=5)
# How long after a PIN was typed the server still takes that person's work on that device as
# theirs. The app locks after minutes without a tap; this only has to be longer than any
# stretch a person works without the app locking, and short enough that a PIN typed in the
# morning says nothing about the evening.
DEFAULT_PIN_SESSION_MAX = dt.timedelta(hours=12)


@dataclass(frozen=True, slots=True, kw_only=True)
class PushContext:
    location_id: UUID
    """The location of the device's token. A document of another location is rejected."""

    received_at: dt.datetime | None = None
    """The server's clock. None: `clock_skew` is never raised."""

    sent_at: dt.datetime | None = None
    """`PushRequest.sent_at`, the device's clock. `merge_push` fills it in."""

    clock_skew_tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE

    menu_item_ids: Collection[UUID] | None = None
    """The items of the catalog. None: `unknown_menu_item` is never raised."""

    staff: Mapping[UUID, Collection[Permission]] | None = None
    """Every known staff member and what they may do. None: `unknown_staff` and
    `permission_missing` are never raised."""

    business_date_of: Callable[[dt.datetime], dt.date] | None = None
    """The location's business date for an instant (see `business_date`). None: the device's
    business date is kept as sent."""

    closed_shifts: Mapping[UUID, Shift] = field(default_factory=dict)
    """Shifts that were closed on the server before this push, by id. `merge_push` adds the
    closed ones among the stored shifts it is given."""

    # TODO: the real push endpoint must always pass device_id and proof_keys, never None.
    device_id: UUID | None = None
    """The device of the token. `merge_push` takes the request's when this is left out."""

    proof_keys: Mapping[UUID, bytes] | None = None
    """For the device that is pushing: each person's proof key (`tamal_contracts.pin.proof_key`
    of that device's verifier key and that person's pin key). None: nobody's identity is
    checked and `identity_unverified` is never raised."""

    pin_sessions: Collection[PinSession] = ()
    """The PIN sessions of the pushing device that the server holds with a good proof.
    `merge_push` adds the ones the push itself brings."""

    pin_session_max: dt.timedelta = DEFAULT_PIN_SESSION_MAX


def business_date(at: dt.datetime, timezone: str, cutoff: dt.time) -> dt.date:
    """The business date of an instant: before the cutoff, a sale belongs to the day before."""
    local = at.astimezone(ZoneInfo(timezone))
    day = local.date()
    return day - dt.timedelta(days=1) if local.time() < cutoff else day
