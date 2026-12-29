"""Since v0.261.0 (#1927, proposed, recommended default "tablets-al-dia"; waiter loop r77): the
location's tablets as the server last heard from them, for a manager closing the day ("¿todo al
día?"). Names devices, never tokens, people or money."""

import datetime as dt
from uuid import UUID

from pydantic import AwareDatetime, Field

from tamal_contracts.common import Model, Name

TABLETS_MAX = 100
"""`TabletStatusList.items` holds at most this many devices: more than a location pairs."""

CONNECTED_WITHIN = dt.timedelta(minutes=3)
"""A device the server heard from within this long (its own clock) is `connected`. A tablet
pulls every few seconds and the server writes `last_seen_at` at most once a minute."""


class TabletStatus(Model):
    """One paired device of the location (an un-paired one is left out)."""

    name: Name
    this_device: bool = Field(
        description="The device the caller's PIN session's token was given through; always "
        "false for an account."
    )
    connected: bool = Field(
        description="The server heard from it within `connected_within_seconds` of "
        "`server_time`, by the server's clock (never the tablet's)."
    )
    last_seen_at: AwareDatetime | None = Field(
        description="When the server last heard from it (written at most once a minute); null "
        "when never since it was paired."
    )
    unsent: int | None = Field(
        ge=0,
        description="What its latest pull said it had not sent yet (`outbox_count`); null when "
        "the server does not know: no pull said it since the pairing or since its last push.",
    )


class TabletStatusList(Model):
    """The location's paired devices, by name."""

    location_id: UUID
    server_time: AwareDatetime = Field(description="The server's clock when it answered.")
    connected_within_seconds: int = Field(
        ge=1, description="How recent `last_seen_at` must be for `connected`."
    )
    items: list[TabletStatus] = Field(max_length=TABLETS_MAX)
