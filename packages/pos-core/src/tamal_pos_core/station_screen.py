"""A station that reads its tickets on the Cocina screen (TM-2116, proposed, recommended default
"recibe-en-pantalla", waiter loop r119; contract section 5.15).

ERMO decided on 2026-12-19 (#1130) that a send with no printer never stops service: the lines are
marked sent and the waiter is told to tell the kitchen by hand. A restaurant that reads every
ticket on the Cocina screen has no printer at all, so it heard that at every send. A station's
`receives_on_screen` (a manager's setting, off by default) says the screen is its printer.

The server keeps, for each station, its own clock of the last pull of a Cocina screen showing it
(`note_screen`; the screen names the station in `screen_station_id`) and tells every tablet
(`station_screens`, in `PullResponse.station_screens`). A send with no printer counts as reached
(`screen_reaches`) only when the setting is on, the tablet is online (the send goes up and the
screen gets it on its next pull) and a screen was seen less than `SCREEN_FRESH` ago on the
server's clock; otherwise the waiter keeps #1130's warning, so a ticket is never silently lost.
The tablet reads the same rule from the shared vectors (`tests/vectors/station_screen.json`).
"""

import datetime as dt
from collections.abc import Collection, Iterable, Mapping
from uuid import UUID

from tamal_contracts.sync import StationScreen

SCREEN_FRESH = dt.timedelta(minutes=2)


def note_screen(
    seen: Mapping[UUID, dt.datetime],
    station_id: UUID | None,
    now: dt.datetime,
    *,
    known: Collection[UUID] | None = None,
) -> dict[UUID, dt.datetime]:
    """`seen` after a pull answered at `now` (server time) from a device showing the Cocina
    screen of `station_id` (None: it shows none). A station outside `known` (when given: the
    location's active stations) is not noted. A clock that went back never moves a screen back."""
    out = dict(seen)
    if station_id is None or (known is not None and station_id not in known):
        return out
    before = out.get(station_id)
    if before is None or now > before:
        out[station_id] = now
    return out


def station_screens(
    seen: Mapping[UUID, dt.datetime], stations: Iterable[UUID] | None
) -> list[StationScreen]:
    """What a pull tells: the screens of `stations` (None: every station noted), oldest first,
    then by id, so two answers of the same state are the same."""
    wanted = None if stations is None else set(stations)
    rows = [
        StationScreen(station_id=sid, seen_at=at)
        for sid, at in seen.items()
        if wanted is None or sid in wanted
    ]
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
