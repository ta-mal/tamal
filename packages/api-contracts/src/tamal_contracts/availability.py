"""#1244 (proposed, v0.58.0): marking a dish sold out ("agotado", 86) from a POS device.

`MenuItem.is_available` is per location. Until v0.58 only the back office wrote it (`PATCH
/v1/menu/items/{id}`, `catalog.write`, an account session). A waiter who learns the avocado ran
out has no manager's laptop at hand, so a manager types their PIN on the tablet instead
(decision D4: the PIN every time, no new waiter permission): `PUT
/v1/pos/menu-items/{menu_item_id}/availability`.

The write is one fact with its own clock, like the facts of an order (section 5): the change with
the latest `changed_at` wins, whatever the order of arrival, so a tablet that was offline can
send its mark hours later and a conflicting "hay de nuevo" from another tablet is settled by the
clocks, not by who arrived last. The back office's own `PATCH` counts as a change at the
server's clock.

#1664 (proposed, v0.145.0, recommended default "cocina-agota"): the cook knows first, so a person
who holds `pos.sold_out` (the kitchen role, and owner, admin and manager) marks a dish from Cocina
with no manager's PIN: the request carries the PIN session they typed their PIN in
(`pin_session`) in place of `authorized_by` and its proof. The server checks the session's proof
with this device's keys and that its window still holds by the server's clock
(`tamal_pos_core.availability.kitchen_mark_in_window`). A manager's PIN now needs `pos.sold_out`
too (every role that held `pos.void` holds it).

#1728 (proposed, v0.168.0, recommended default "agotado-por-hoy"): a mark says how long it lasts
(`until`). "Por hoy" (`day_end`, the default, and what an older app's mark means) ends by itself
at the start of the location's next business day, the boundary the corte uses, decided by the
server from the mark's own clock (`tamal_pos_core.availability.sold_out_ends_at`); "Hasta que lo
quite" (`removed`) stays until someone puts the dish back. At an equal clock "Hasta que lo quite"
wins over "Por hoy", then the greater person, so any order of arrival ends the same.
"""

from typing import Self
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from tamal_contracts.catalog import SoldOut, SoldOutUntil
from tamal_contracts.common import Model
from tamal_contracts.pos import PinSession, Proof

__all__ = [
    "AVAILABILITY_PROOF_SUBJECTS",
    "AVAILABLE_PROOF_SUBJECT",
    "KEPT_SOLD_OUT_PROOF_SUBJECT",
    "SOLD_OUT_PROOF_SUBJECT",
    "ItemAvailability",
    "ItemAvailabilityRequest",
    "SoldOut",
    "SoldOutUntil",
    "proof_subject",
]

SOLD_OUT_PROOF_SUBJECT = "item_sold_out"
"""The manager's PIN proof of a mark signs `tamal_contracts.pin.authorization_message(manager,
device, "item_sold_out", menu_item_id, changed_at)`: its own subject, so no other proof (a
void's, a discount's) marks a dish and no mark's proof does anything else."""
AVAILABLE_PROOF_SUBJECT = "item_available"
"""The same for undoing it ("Hay de nuevo"): a proof that marked a dish sold out cannot put it
back, nor the other way round, since the subject says which."""
KEPT_SOLD_OUT_PROOF_SUBJECT = "item_sold_out_kept"
"""Since v0.168.0 (#1728): a mark "Hasta que lo quite" signs its own subject, so a manager's proof
of a mark "Por hoy" cannot be sent again as one that never ends."""
AVAILABILITY_PROOF_SUBJECTS = (
    SOLD_OUT_PROOF_SUBJECT,
    AVAILABLE_PROOF_SUBJECT,
    KEPT_SOLD_OUT_PROOF_SUBJECT,
)


def proof_subject(is_available: bool, until: SoldOutUntil = SoldOutUntil.day_end) -> str:
    """The subject the proof of this change signs (`until` counts only for a sold-out mark)."""
    if is_available:
        return AVAILABLE_PROOF_SUBJECT
    return KEPT_SOLD_OUT_PROOF_SUBJECT if until is SoldOutUntil.removed else SOLD_OUT_PROOF_SUBJECT


class ItemAvailabilityRequest(Model):
    """A mark of one dish at the device's location, said by one of two ways, never both:

    - a manager's PIN typed on the tablet that asks: `authorization_proof` signs
      `authorization_message(authorized_by, device, proof_subject(is_available), menu_item_id,
      changed_at)`. The person needs `pos.sold_out` (since v0.145.0; `pos.void` before, and every
      role that holds `pos.void` holds it);
    - since v0.145.0 (#1664, proposed): `pin_session`, the PIN session of the person at the
      screen, who holds `pos.sold_out` (a cook on Cocina). Its proof must check with this
      device's keys, it must name this device, `changed_at` must be at or after its `started_at`
      and within the PIN session's 12 hours, and the server's clock as it arrives must still be
      within them (plus the clock skew tolerance). Else `403`."""

    is_available: bool = Field(description="False: sold out ('agotado'). True: back ('hay').")
    changed_at: AwareDatetime = Field(
        description="When the PIN was typed, by the device's clock: the fact's own clock. The "
        "change with the latest one wins. At an equal "
        "clock, sold out wins. An instant ahead of the server's clock by more than the clock "
        "skew tolerance is refused (422), never moved, so a wrong tablet clock cannot pin a "
        "dish for good."
    )
    until: SoldOutUntil = Field(
        default=SoldOutUntil.day_end,
        description="Since v0.168.0 (#1728, proposed): how long a sold-out mark lasts. "
        '`day_end` ("Por hoy", the default and what an older app\'s mark means): until the '
        "start of the location's next business day, by the server. `removed` (\"Hasta que lo "
        "quite\"): until someone puts it back; a manager's proof signs `item_sold_out_kept`. "
        "Ignored when `is_available` is true.",
    )
    authorized_by: UUID | None = Field(
        default=None, description="The manager who typed their PIN; with `authorization_proof`."
    )
    authorization_proof: Proof | None = None
    pin_session: PinSession | None = Field(
        default=None,
        description="Since v0.145.0 (#1664, proposed): the PIN session of the person who marks, "
        "in place of a manager's `authorized_by` and proof. Its `flags` are ignored.",
    )

    @model_validator(mode="after")
    def _one_way(self) -> Self:
        manager = self.authorized_by is not None or self.authorization_proof is not None
        if manager and (self.authorized_by is None or self.authorization_proof is None):
            raise ValueError("authorized_by and authorization_proof go together")
        if manager == (self.pin_session is not None):
            raise ValueError("send either a manager's authorized_by and proof, or pin_session")
        return self


class ItemAvailability(Model):
    """What the server holds for the dish at the location after the request, which may not be
    what the request asked for: a later change already stood."""

    menu_item_id: UUID
    is_available: bool
    changed_at: AwareDatetime | None = Field(
        description="The clock of the change that stands; null when the back office set it "
        "before the server kept one (v0.58)."
    )
    applied: bool = Field(
        description="True: this request is the change that stands. False: a change with a "
        "later `changed_at` stands and this one was kept out; the tablet shows `is_available`."
    )
    sold_out: SoldOut | None = Field(
        default=None,
        description="Since v0.168.0 (#1728, proposed): the mark that keeps the dish sold out "
        "(who, since when, when it ends by itself), as the menu document carries it; null when "
        '`is_available`. `is_available` is as of the server\'s clock: a mark "Por hoy" of an '
        "earlier business day that arrives late reads true.",
    )
