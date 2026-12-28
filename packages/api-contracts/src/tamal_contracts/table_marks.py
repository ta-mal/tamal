"""#1923 (proposed, v0.246.0, recommended default "apartar-mesa", waiter loop r75): a free table
held for a reservation ("Apartada 21:00 · García") or kept out of use ("Fuera de servicio"),
from a POS device: `PUT /v1/pos/tables/{table_id}/marks` (contract section 5.15).

Two facts of a table, each with its own clock (like the facts of an order, section 5): the hold
and the service. The change with the latest `changed_at` wins, whatever the order of arrival
(`tamal_pos_core.table_marks`). They are apart so that who may change one never depends on the
other: anyone on the floor (`pos.sell`) holds a table or takes the hold off; only a manager
(`pos.void`, as for every other manager's act on the floor) puts it out of service or back.

The request carries the PIN session of the person at the screen; the server checks it as it
checks a cook's mark of a dish (section 5.11) and refuses (`403`) a person who may not. A hold
never makes the server refuse or flag a sale: seating a held table always works, and the tablet
that seats it takes the hold off with a change of its own.
"""

from enum import StrEnum
from typing import Self
from uuid import UUID

from pydantic import AwareDatetime, Field, field_validator, model_validator

from tamal_contracts.catalog import (
    HOLD_NAME_MAX,
    HOLD_TIME_PATTERN,
    TableHold,
    TableService,
)
from tamal_contracts.common import Model
from tamal_contracts.permissions import Permission
from tamal_contracts.pos import PinSession

__all__ = [
    "HOLD_NAME_MAX",
    "TableHold",
    "TableMarkKind",
    "TableMarkRequest",
    "TableMarks",
    "TableService",
    "clean_hold_name",
    "permission_for",
]


class TableMarkKind(StrEnum):
    """Which fact of the table a request changes."""

    hold = "hold"
    """Apartar / Quitar apartado: `pos.sell`."""
    out_of_service = "out_of_service"
    """Fuera de servicio / Volver a servicio: `pos.void`."""


def permission_for(kind: TableMarkKind) -> Permission:
    """What the person of the PIN session must hold at the device's location for this change.
    It depends on the fact only, never on what is held, so any order of arrival ends the same."""
    return Permission.pos_sell if kind is TableMarkKind.hold else Permission.pos_void


def clean_hold_name(raw: str | None) -> str | None:
    """The name as stored: spaces trimmed and runs of white space made one, no control
    characters; an empty one is none."""
    if raw is None:
        return None
    text = " ".join("".join(c for c in raw if c.isprintable() or c.isspace()).split())
    return text or None


class TableMarkRequest(Model):
    """One change of one fact of one table of the device's location."""

    kind: TableMarkKind
    on: bool = Field(
        description="hold: true Apartada, false Quitar apartado. out_of_service: true Fuera de "
        "servicio, false Volver a servicio."
    )
    held_for: str | None = Field(
        default=None,
        pattern=HOLD_TIME_PATTERN,
        description='Only with `kind: hold` and `on: true`: "21:00", or null for no hour.',
    )
    name: str | None = Field(
        default=None,
        max_length=HOLD_NAME_MAX * 2,
        description=f"Only with `kind: hold` and `on: true`: a short name (at most {HOLD_NAME_MAX} "
        "characters once trimmed), or null.",
    )
    changed_at: AwareDatetime = Field(
        description="When the person tapped, by the device's estimate of the server's clock: the "
        "fact's own clock. More than 5 minutes ahead of the server's clock: `422`."
    )
    pin_session: PinSession = Field(
        description="The PIN session of the person at the screen, on this device. Its `flags` "
        "are ignored."
    )

    @field_validator("name")
    @classmethod
    def _clean(cls, value: str | None) -> str | None:
        cleaned = clean_hold_name(value)
        if cleaned is not None and len(cleaned) > HOLD_NAME_MAX:
            raise ValueError(f"name: at most {HOLD_NAME_MAX} characters")
        return cleaned

    @model_validator(mode="after")
    def _only_a_hold_has_an_hour_and_a_name(self) -> Self:
        if (self.held_for is not None or self.name is not None) and not (
            self.kind is TableMarkKind.hold and self.on
        ):
            raise ValueError("held_for and name go only with kind hold and on true")
        return self


class TableMarks(Model):
    """What the server holds for the table after the request, which may not be what it asked
    for: a change with a later clock already stood."""

    table_id: UUID
    hold: TableHold | None
    service: TableService | None
    applied: bool = Field(
        description="True: this request's change is the one that stands. False: a later change "
        "of the same fact stands; the tablet shows what this answer holds."
    )
