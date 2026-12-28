"""#1837 (contract v0.213.0, proposed, "ultima-llamada"): the location's kitchen mark as the API
reads it (`public.pos_kitchen_state`, migration 20261228220000_pos_kitchen_close.sql).

- The sync documents (a snapshot and every pull page) carry the mark that stands as
  `KitchenStatus`: no row is open with no `changed_at`; `closes_at` is the clock plus the minutes
  for a last call and the clock for a close; `ends_at` is null when open. What holds now is the
  reader's to work out (`tamal_pos_core.kitchen.kitchen_status`).
- The push reads the mark from `app.pos_push_context` (a row of kind 'kitchen') and asks whether
  the kitchen reads closed at `received_at`, the server's clock as the push arrives; the rows of
  kind 'station' say which stations are a bar's.
"""

import datetime as dt
import json
import logging
from collections.abc import Mapping
from typing import Any
from uuid import UUID

import psycopg

from tamal_contracts.catalog import StationKind
from tamal_contracts.kitchen import KitchenState, KitchenStatus
from tamal_pos_core.kitchen import KitchenMark, closes_at, kitchen_status

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]

Standing = tuple[KitchenMark, dt.datetime]
"""A mark that stands and when it ends by itself."""


def status_document(standing: Standing | None) -> KitchenStatus:
    """The mark as a snapshot and every pull carry it."""
    if standing is None:
        return KitchenStatus(state=KitchenState.open)
    mark, ends_at = standing
    return KitchenStatus(
        state=mark.state,
        changed_at=mark.changed_at,
        minutes=mark.minutes,
        closes_at=closes_at(mark),
        ends_at=None if mark.state is KitchenState.open else ends_at,
        by=mark.by,
    )


def read_document(conn: Conn, tenant_id: UUID, location_id: UUID) -> KitchenStatus:
    """The location's mark, read in the caller's transaction (the sync scope's, one moment)."""
    row = conn.execute(
        """select state, minutes, changed_at, changed_by, ends_at from public.pos_kitchen_state
           where tenant_id = %s and location_id = %s""",
        (tenant_id, location_id),
    ).fetchone()
    if row is None:
        return status_document(None)
    return status_document((KitchenMark(KitchenState(row[0]), row[2], row[1], row[3]), row[4]))


def from_context(values: Mapping[UUID, str]) -> Standing | None:
    """The 'kitchen' row of `app.pos_push_context` (at most one). One this API cannot read (a
    state it does not know) counts as open: the flag it would raise holds and refuses nothing."""
    for value in values.values():
        try:
            raw = json.loads(value)
            by = raw["by"]
            mark = KitchenMark(
                KitchenState(raw["state"]),
                dt.datetime.fromisoformat(raw["changed_at"]),
                raw["minutes"],
                None if by is None else UUID(by),
            )
            return mark, dt.datetime.fromisoformat(raw["ends_at"])
        except (ValueError, KeyError, TypeError):
            # An error, not a warning: taken as open, no dish sent past the close is flagged.
            log.error("pos_push_context: a kitchen mark this API cannot read, taken as open")
            return None
    return None


def reads_closed(standing: Standing | None, received_at: dt.datetime) -> bool:
    """Whether the kitchen reads closed by the server's clock as the push arrives."""
    if standing is None:
        return False
    return kitchen_status(standing[0], standing[1], received_at)[0] is KitchenState.closed


def station_kinds(values: Mapping[UUID, str]) -> dict[UUID, StationKind]:
    """The rows of kind 'station': each station of the location and its kind. A kind this API
    does not know is left out, so its station counts as a kitchen."""
    kinds: dict[UUID, StationKind] = {}
    for station, kind in values.items():
        try:
            kinds[station] = StationKind(kind)
        except ValueError:
            continue
    return kinds
