"""#1927 (proposed, recommended default "tablets-al-dia"; waiter loop r77): the location's tablets
as the server last heard from them.

At closing a manager asks "¿todo al día?" of every tablet, not only the one in her hand: a tablet
switched off with sales it never sent keeps them to itself. The server knows when it last heard
from each device (`pos_device.last_seen_at`) and what each one's latest pull said it had not sent
(`outbox_count`, contract section 9). `GET /v1/locations/{id}/tablets` answers with
`tablet_status`, and only to someone who may reopen (`may_see_tablets`, as "Hoy trabajan"); the
mock and the real API share both.
"""

import datetime as dt
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.tablets import CONNECTED_WITHIN, TABLETS_MAX, TabletStatus

SEES_TABLETS = Permission.pos_reopen
"""The permission that is told how the location's tablets are: whoever may reopen."""


def may_see_tablets(permissions: Iterable[Permission | str]) -> bool:
    """True when a holder of `permissions` may be told. An empty list is nobody (a device's
    own token)."""
    return any(str(p) == SEES_TABLETS.value for p in permissions)


@dataclass(frozen=True, slots=True)
class DeviceSeen:
    """What the server keeps of one paired device."""

    id: UUID
    name: str
    paired_at: dt.datetime
    last_seen_at: dt.datetime | None
    outbox_count: int | None
    outbox_reported_at: dt.datetime | None
    """Null when no pull said it since the device's last push began (the push empties it)."""


def _unsent(d: DeviceSeen) -> int | None:
    """The latest report, unless a push came after it, or it is from before the pairing."""
    # TODO: #1958 keep the last known count while a push runs (it empties the report until a pull)
    if d.outbox_count is None or d.outbox_reported_at is None:
        return None
    if d.outbox_reported_at <= d.paired_at:
        return None
    return max(d.outbox_count, 0)


def tablet_status(
    devices: Iterable[DeviceSeen], *, now: dt.datetime, caller_device: UUID | None
) -> list[TabletStatus]:
    """One row per device, by name (case aside), at most `TABLETS_MAX`. `now` is the server's
    clock; `caller_device` the device of the caller's PIN session (None for an account)."""
    ordered = sorted(devices, key=lambda d: (d.name.casefold(), d.name, d.paired_at))
    return [
        TabletStatus(
            name=d.name,
            this_device=d.id == caller_device,
            connected=d.last_seen_at is not None and now - d.last_seen_at <= CONNECTED_WITHIN,
            last_seen_at=d.last_seen_at,
            unsent=_unsent(d),
        )
        for d in ordered[:TABLETS_MAX]
    ]
