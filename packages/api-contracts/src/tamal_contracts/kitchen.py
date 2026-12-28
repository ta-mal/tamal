"""#1837 (proposed, v0.225.0, recommended default "ultima-llamada"): the kitchen's last call and
its close, for the whole location (docs/tamal/03-api-contract.md section 5.15).

Before, stopping the kitchen at closing meant "Agotar" one dish at a time (2 taps each, about 78
for the demo menu) and the floor was never told. Now Cocina (or a manager) taps:

1. **"Última llamada"**, with a number of minutes (15 by default): every tablet's Mesas shows an
   amber bar "Última llamada · cocina cierra 22:45". New dishes still go.
2. **"Cerrar cocina"**, or nothing at all: at that time the kitchen is closed by itself. The bar
   turns red, "Cocina cerrada". Sending a dish that goes to a kitchen station then asks for a
   manager's PIN (`pos.sold_out`); dishes that go only to a bar station still go.
3. **"Reabrir cocina"** undoes it. A close also ends by itself at the start of the location's
   next business day (the corte's boundary), like an agotado "Por hoy".

The state is one changeable fact of the location with its own clock (`changed_at`), like a dish's
sold-out mark (section 5.11): the latest clock stands; at an equal clock "closed" beats "last
call" beats "open", then the greater person, then the shorter last call, so any number of devices
in any order of arrival end the same. Every reader works out what holds now from the standing
mark and the server's clock (a tablet, its estimate of it): nothing runs at the closing time. The
pure rules are `tamal_pos_core.kitchen`, the tablet's twin `kitchenClose.ts`; the shared vectors
`packages/api-contracts/vectors/kitchen_state.json` hold the server, the mock, the database and the
tablet to them.

The server never refuses a sale that already happened: a dish that goes to a kitchen station and
that the server first learns was sent while the kitchen is closed by its own clock (an offline
tablet's dish sent before the close included) is stored and flags the order `kitchen_closed_sent`,
unless a counted `kitchen_closed_allowed` event of the order names it (a manager's PIN, proven by
the server, whose person holds `pos.sold_out`).
"""

import datetime as dt
from enum import StrEnum
from typing import Self
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from tamal_contracts.common import Model
from tamal_contracts.pin import KITCHEN_SUBJECT
from tamal_contracts.pos import PinSession, Proof

__all__ = [
    "KITCHEN_PROOF_SUBJECT",
    "LAST_CALL_DEFAULT_MINUTES",
    "LAST_CALL_MAX_MINUTES",
    "LAST_CALL_MIN_MINUTES",
    "KitchenMarkResult",
    "KitchenState",
    "KitchenStateRequest",
    "KitchenStatus",
]

LAST_CALL_DEFAULT_MINUTES = 15
LAST_CALL_MIN_MINUTES = 1
LAST_CALL_MAX_MINUTES = 120

KITCHEN_PROOF_SUBJECT = KITCHEN_SUBJECT
"""A manager's PIN proof of a kitchen change signs
`tamal_contracts.pin.kitchen_authorization_message`: this subject, the location, the state, the
minutes of a last call and `changed_at`, so a proof of a last call never passes for a close or a
reopening, nor for a last call of other minutes."""


class KitchenState(StrEnum):
    """What the kitchen takes. `open`: every dish. `last_call`: still every dish, until
    `closes_at`. `closed`: a dish for a kitchen station needs a manager's PIN; a bar's goes."""

    open = "open"
    last_call = "last_call"
    closed = "closed"


class KitchenStateRequest(Model):
    """A change of the kitchen of the device's location, said by one of two ways, never both
    (the same as a dish's sold-out mark, section 5.11):

    - `pin_session`, the PIN session of the person at the screen, who holds `pos.sold_out` (the
      kitchen role, and owner, admin and manager). Its proof must check with this device's keys,
      it must name this device, `changed_at` must be at or after its `started_at` and within its
      12 hours, and the server's clock as it arrives must still be within them (plus the clock
      skew tolerance). Else `403`;
    - a manager's PIN typed on the tablet: `authorization_proof` signs
      `tamal_contracts.pin.kitchen_authorization_message(authorized_by, device, location,
      changed_at, state, minutes)`. The person needs `pos.sold_out` at the device's location."""

    state: KitchenState = Field(
        description='`last_call` ("Última llamada"), `closed` ("Cerrar cocina") or `open` '
        '("Reabrir cocina").'
    )
    minutes: int | None = Field(
        default=None,
        ge=LAST_CALL_MIN_MINUTES,
        le=LAST_CALL_MAX_MINUTES,
        description="Only with `last_call`: how many minutes until the kitchen closes by itself, "
        "counted from `changed_at` (1 to 120). Left out: 15. Never sent with another state.",
    )
    changed_at: AwareDatetime = Field(
        description="When it was tapped, by the device's estimate of the server's clock: the "
        "fact's own clock. The change with the latest one stands. An instant ahead of the "
        "server's clock by more than 5 minutes is refused (`422`), never moved."
    )
    authorized_by: UUID | None = Field(
        default=None, description="The manager who typed their PIN; with `authorization_proof`."
    )
    authorization_proof: Proof | None = None
    pin_session: PinSession | None = Field(
        default=None,
        description="The PIN session of the person who changes it, in place of a manager's "
        "`authorized_by` and proof. Its `flags` are ignored.",
    )

    @model_validator(mode="after")
    def _shape(self) -> Self:
        if self.minutes is not None and self.state is not KitchenState.last_call:
            raise ValueError("minutes go only with last_call")
        manager = self.authorized_by is not None or self.authorization_proof is not None
        if manager and (self.authorized_by is None or self.authorization_proof is None):
            raise ValueError("authorized_by and authorization_proof go together")
        if manager == (self.pin_session is not None):
            raise ValueError("send either a manager's authorized_by and proof, or pin_session")
        return self

    def last_call_minutes(self) -> int | None:
        """The minutes of a last call (15 when left out); None for another state."""
        if self.state is not KitchenState.last_call:
            return None
        return LAST_CALL_DEFAULT_MINUTES if self.minutes is None else self.minutes


class KitchenStatus(Model):
    """The kitchen mark that stands at a location, as the server holds it. What holds at an
    instant is worked out from it (`tamal_pos_core.kitchen.kitchen_status`): the server with its
    own clock, a tablet with its estimate of the server's clock (the pull's `server_time`)."""

    state: KitchenState = Field(
        description="The standing mark's state. `open` with no `changed_at`: nobody ever changed "
        "it. A `last_call` whose `closes_at` has passed reads closed; any mark whose `ends_at` "
        "has passed reads open."
    )
    changed_at: AwareDatetime | None = Field(
        default=None, description="The standing mark's own clock; null when there is none."
    )
    minutes: int | None = Field(
        default=None,
        ge=LAST_CALL_MIN_MINUTES,
        le=LAST_CALL_MAX_MINUTES,
        description="The last call's minutes; null for another state.",
    )
    closes_at: AwareDatetime | None = Field(
        default=None,
        description="When the kitchen closes: `changed_at` plus `minutes` for a last call, "
        '`changed_at` for a close, null when open. What the bar shows ("cocina cierra 22:45", '
        '"Cocina cerrada desde las 22:45").',
    )
    ends_at: AwareDatetime | None = Field(
        default=None,
        description="When the mark ends by itself, decided by the server: the start of the "
        "location's next business day after `changed_at` (its `business_day_cutoff` in its time "
        "zone). Null when open.",
    )
    by: UUID | None = Field(
        default=None, description="Who changed it (the session's person or the manager)."
    )


class KitchenMarkResult(KitchenStatus):
    """The answer to `PUT /v1/pos/kitchen`: what stands after the request, which may not be what
    the request asked for (a change with a later clock already stood)."""

    applied: bool = Field(
        description="True: this request is the change that stands. False: one with a later "
        "`changed_at` stands and this one was kept out; the tablet shows what stands."
    )
    server_time: AwareDatetime = Field(
        description="The server's clock when it answered, to read the answer at."
    )


def last_call_closes_at(changed_at: dt.datetime, minutes: int) -> dt.datetime:
    """When a last call stamped `changed_at` closes the kitchen."""
    return changed_at + dt.timedelta(minutes=minutes)
