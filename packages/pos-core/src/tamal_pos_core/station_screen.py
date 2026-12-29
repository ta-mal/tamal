"""A station that reads its tickets on the Cocina screen (TM-2116, proposed, recommended default
"recibe-en-pantalla", waiter loop r119; contract section 5.16).

ERMO decided on 2026-12-19 (#1130) that a send with no printer never stops service: the lines are
marked sent and the waiter is told to tell the kitchen by hand. A restaurant that reads every
ticket on the Cocina screen has no printer at all, so it heard that at every send. A station's
`receives_on_screen` (a manager's setting, off by default) says the screen is its printer.

The server keeps, for each device, the station its Cocina screen shows and its own clock of that
device's last pull (`note_screen`; the screen names the station in `screen_station_id`). A pull
that names another station, or none (the screen closed, the cook picked another chip), ends that
device's sighting of the old one at once. Every tablet hears, per station, the latest sighting of
a device still showing it (`station_screens`, in `PullResponse.station_screens`). A send with no
printer counts as reached (`screen_reaches`) only when the setting is on, the tablet's pushes go
through (the send goes up and the screen gets it on its next pull) and a screen was seen less than
`SCREEN_FRESH` ago on the server's clock; otherwise the waiter keeps #1130's warning, so a ticket
is never silently lost. The tablet reads the same rule from the shared vectors
(`tests/vectors/station_screen.json`).
"""

import datetime as dt
from collections.abc import Collection, Mapping
from uuid import UUID

from tamal_contracts.sync import StationScreen

SCREEN_FRESH = dt.timedelta(minutes=2)

# Per device: the station its Cocina screen shows and the server's clock of its last pull.
Sightings = Mapping[UUID, tuple[UUID, dt.datetime]]


def note_screen(
    seen: Sightings,
    device_id: UUID,
    station_id: UUID | None,
    now: dt.datetime,
    *,
    known: Collection[UUID] | None = None,
) -> dict[UUID, tuple[UUID, dt.datetime]]:
    """`seen` after a pull from `device_id` answered at `now` (server time), its Cocina screen
    showing `station_id` (None: it shows none, so its sighting ends). A station outside `known`
    (when given: the location's active stations) ends it too. A clock that went back never moves
    a sighting of the same station back."""
    out = dict(seen)
    if station_id is None or (known is not None and station_id not in known):
        out.pop(device_id, None)
        return out
    before = out.get(device_id)
    if before is not None and before[0] == station_id and before[1] >= now:
        return out
    out[device_id] = (station_id, now)
    return out


def station_screens(seen: Sightings, stations: Collection[UUID] | None) -> list[StationScreen]:
    """What a pull tells: per station of `stations` (None: every one seen), the latest sighting
    of a device still showing it, oldest first, then by id, so two answers of one state match."""
    latest: dict[UUID, dt.datetime] = {}
    for station_id, at in seen.values():
        if stations is not None and station_id not in stations:
            continue
        if station_id not in latest or at > latest[station_id]:
            latest[station_id] = at
    rows = [StationScreen(station_id=sid, seen_at=at) for sid, at in latest.items()]
    return sorted(rows, key=lambda s: (s.seen_at, str(s.station_id)))


def screen_reaches(
    *,
    receives_on_screen: bool,
    seen_at: dt.datetime | None,
    now: dt.datetime,
    online: bool,
) -> bool:
    """Whether a send with no printer to a station counts as reached on its Cocina screen. `now`
    is the server's clock (a tablet: its estimate of it); a screen stamped a hair after `now`
    is fresh."""
    if not receives_on_screen or not online or seen_at is None:
        return False
    return now - seen_at < SCREEN_FRESH
